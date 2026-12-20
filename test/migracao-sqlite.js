'use strict';
/* Compatibilidade com o servidor antigo:
 * 1) contas.json antigo migra pro SQLite (hash/progresso intactos, .bak);
 * 2) data/rpg.db já existente (schema antigo) é lido sem perder conta;
 * 3) progresso antigo volta como `legado` e é arquivado antes do 1º PUT novo;
 * 4) schema exato da tabela contas + WAL; restart não duplica. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { assert, subirServidor, pedir } = require('./ajuda');

function contaAntiga(username, password, gold) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { username, salt, hash, createdAt: '2026-12-19T00:00:00.000Z',
    profile: { name: username, gold, level: 3, equippedSkin: 'verde_floresta', introVista: true } };
}

(async () => {
  // ---- parte 1: migração do contas.json ----
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-migracao-'));
  const JSON_FILE = path.join(dir, 'contas.json');
  const DB_FILE = path.join(dir, 'contas.db'); // derivado do DATA_FILE, como no servidor antigo
  fs.writeFileSync(JSON_FILE, JSON.stringify({ version: 2,
    legacyProfiles: { tokenVelho: { name: 'Antigo', gold: 7 } },
    accounts: { caio: contaAntiga('Caio', 'senha-do-caio', 1000), bia: contaAntiga('Bia', 'senha-da-bia', 42) } }));

  const srv = subirServidor(18102, { DATA_FILE: JSON_FILE });
  await srv.iniciar();
  assert(fs.existsSync(DB_FILE), 'banco SQLite criado ao lado do contas.json');
  assert(!fs.existsSync(JSON_FILE) && fs.existsSync(JSON_FILE + '.bak'), 'contas.json virou .bak (não foi apagado)');

  let db = new Database(DB_FILE, { readonly: true });
  const colunas = db.prepare('PRAGMA table_info(contas)').all().map(c => c.name);
  assert(JSON.stringify(colunas) === JSON.stringify(
    ['username_key', 'username', 'salt', 'hash', 'criado_em', 'progresso', 'atualizado_em']),
    'schema da tabela contas idêntico ao antigo');
  assert(db.pragma('journal_mode', { simple: true }) === 'wal', 'journal_mode WAL ligado');
  assert(db.prepare('SELECT COUNT(*) AS n FROM contas').get().n === 2, '2 contas migradas');
  assert(db.prepare('SELECT COUNT(*) AS n FROM legados').get().n === 1, 'perfil legado arquivado');
  db.close();

  let r = await pedir(18102, 'POST', '/api/login', { corpo: { username: 'CAIO', password: 'senha-do-caio' } });
  assert(r.status === 200 && r.dados.session, 'login da conta migrada funciona');
  const sessao = r.dados.session;
  assert((await pedir(18102, 'POST', '/api/cadastro', { corpo: { username: 'caio', password: 'outra-senha' } })).status === 409,
    'cadastro duplicado da conta migrada recusado');

  // progresso antigo: perfil null + legado visível, nada apagado
  r = await pedir(18102, 'GET', '/api/perfil', { session: sessao });
  assert(r.dados.perfil === null && r.dados.legado && r.dados.legado.gold === 1000,
    'progresso antigo volta como legado (não se perde)');
  // primeiro PUT do cliente novo arquiva o legado antes de sobrescrever
  r = await pedir(18102, 'PUT', '/api/perfil', { session: sessao, corpo: { perfil: { 'rpg-save': '{"ouro":1000}' } } });
  assert(r.status === 200, 'PUT do perfil novo ok');
  r = await pedir(18102, 'GET', '/api/perfil', { session: sessao });
  assert(r.dados.perfil['rpg-save'] === '{"ouro":1000}' && !r.dados.legado, 'perfil novo passa a valer');
  db = new Database(DB_FILE, { readonly: true });
  const arquivado = db.prepare("SELECT perfil FROM legados WHERE token = 'conta:caio'").get();
  assert(arquivado && JSON.parse(arquivado.perfil).gold === 1000,
    'progresso antigo arquivado na tabela legados antes da sobrescrita');
  const bia = db.prepare("SELECT progresso FROM contas WHERE username_key = 'bia'").get();
  assert(JSON.parse(bia.progresso).gold === 42, 'conta da Bia intacta (escrita só na conta alterada)');
  db.close();

  // restart lendo do banco: não importa de novo, não duplica
  await srv.parar();
  await srv.iniciar();
  db = new Database(DB_FILE, { readonly: true });
  assert(db.prepare('SELECT COUNT(*) AS n FROM contas').get().n === 2, 'restart não duplicou contas');
  db.close();
  r = await pedir(18102, 'POST', '/api/login', { corpo: { username: 'Bia', password: 'senha-da-bia' } });
  assert(r.status === 200, 'login da Bia após restart');
  await srv.parar();
  fs.rmSync(dir, { recursive: true, force: true });

  // ---- parte 2: rpg.db de produção já existente (schema antigo, com dados) ----
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-db-existente-'));
  const DB2 = path.join(dir2, 'rpg.db');
  const antigo = contaAntiga('Tony', 'senha-do-tony', 777);
  const seed = new Database(DB2);
  seed.pragma('journal_mode = WAL');
  seed.exec(`CREATE TABLE contas (
      username_key TEXT PRIMARY KEY, username TEXT NOT NULL, salt TEXT NOT NULL,
      hash TEXT NOT NULL, criado_em TEXT NOT NULL, progresso TEXT NOT NULL,
      atualizado_em TEXT NOT NULL);
    CREATE UNIQUE INDEX contas_username_ci ON contas (username COLLATE NOCASE);
    CREATE TABLE legados (token TEXT PRIMARY KEY, perfil TEXT NOT NULL);
    CREATE TABLE meta (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);`);
  seed.prepare(`INSERT INTO contas VALUES ('tony','Tony',?,?, '2026-12-19T00:00:00.000Z', ?, '2026-12-19T00:00:00.000Z')`)
    .run(antigo.salt, antigo.hash, JSON.stringify(antigo.profile));
  seed.close();

  const srv2 = subirServidor(18103, { DB_FILE: DB2, DATA_FILE: path.join(dir2, 'contas.json') });
  await srv2.iniciar();
  r = await pedir(18103, 'POST', '/api/login', { corpo: { username: 'tony', password: 'senha-do-tony' } });
  assert(r.status === 200, 'conta do rpg.db existente entra sem reset de senha');
  r = await pedir(18103, 'GET', '/api/perfil', { session: r.dados.session });
  assert(r.dados.legado && r.dados.legado.gold === 777, 'progresso do rpg.db existente preservado');
  await srv2.parar();
  fs.rmSync(dir2, { recursive: true, force: true });

  console.log('\nMigração + SQLite compatível: OK');
})().catch(e => { console.error(e); process.exit(1); });
