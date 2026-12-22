'use strict';
/*
 * RPG de Masmorras ONLINE — servidor (HTTP + WebSocket).
 *
 * Decisão central (sensação local): o CLIENTE simula o jogo (movimento,
 * combate, inimigos). O servidor NÃO simula a masmorra. Ele é a autoridade
 * só do que precisa ser compartilhado e confiável:
 *   - contas (usuário + senha scrypt) e progresso salvo na conta;
 *   - presença no lobby compartilhado (quem está onde, ~10 Hz, só quem mudou);
 *   - time por clique (convite/aceite/recusa/expiração, máx. 4);
 *   - portal puxando o time pra mesma instância (destino + seed);
 *   - duelo 1x1 por clique no lobby (convite/aceite, arena separada, relay
 *     de dano/invocação só entre os dois; servidor decide o fim: morte,
 *     desistência ou desconexão — sem perda de loot/progresso);
 *   - relay dentro da instância: o HOST (quem puxou o time, ou o primeiro
 *     que entrou) transmite o snapshot de inimigos/boss pros membros, e os
 *     membros mandam dano/ação pro host. O servidor valida pertencimento,
 *     tamanho e ritmo — mas não confere a simulação do host.
 *
 * Compatibilidade: o banco é o MESMO data/rpg.db do servidor antigo
 * (tabela contas com o mesmo schema, hash scrypt igual), então as contas
 * atuais continuam entrando. O progresso antigo (perfil do servidor velho)
 * não é apagado: ele volta em GET /api/perfil como `legado` e é arquivado
 * na tabela `legados` antes do primeiro PUT do cliente novo.
 *
 * Protocolo completo em PROTOCOLO.md. Nenhum segredo neste arquivo.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const os = require('os');
const dgram = require('dgram');
const { WebSocketServer, WebSocket } = require('ws');
const Database = require('better-sqlite3');

const PORT = Number(process.env.PORT || 8090);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
// Banco SQLite (data/rpg.db). DATA_FILE continua aceito como caminho do
// contas.json ANTIGO (migração + testes): o .db nasce ao lado dele,
// exatamente como no servidor antigo.
const LEGACY_JSON = process.env.DATA_FILE || path.join(__dirname, 'data', 'contas.json');
const DB_FILE = process.env.DB_FILE
  || (process.env.DATA_FILE ? LEGACY_JSON.replace(/\.json$/i, '') + '.db'
                            : path.join(__dirname, 'data', 'rpg.db'));

const PROTOCOLO_VERSAO = 1;
const MAX_TIME = 4;                       // time de até 4, por clique no lobby
const CONVITE_TTL_MS = Number(process.env.RPG_CONVITE_TTL_MS || 30_000);
const CONVITE_COOLDOWN_MS = Number(process.env.RPG_CONVITE_COOLDOWN_MS || 12_000);
const PRESENCA_TICK_MS = 16;              // broadcast de presença coalescido (só quem mudou); tick de 50 ms quantizava a chegada e fazia o remoto pular
const PERFIL_MAX_BYTES = 512 * 1024;      // teto do JSON de progresso salvo
const PERFIL_MAX_CHAVES = 200;
const WS_MAX_PAYLOAD = 512 * 1024;        // frame maior que isso derruba a conexão
const SNAPSHOT_MAX_BYTES = 128 * 1024;    // snapshot do host (inimigos/boss)
const RELAY_MAX_BYTES = 16 * 1024;        // dano/ação/evento/drop/morte...
const WS_LIMITE_POR_SEGUNDO = 120;        // mensagens/s por conexão (presença+snapshot cabem folgado)
const WS_MAX_CONEXOES = 200;
const DESTINOS = ['gladiador', 'dragao', 'furia', 'demonio', 'cavaleiro', 'biblioteca'];
const DUELO_TTL_MS = Number(process.env.RPG_DUELO_TTL_MS || CONVITE_TTL_MS);       // convite de duelo expira em ~30 s
const DUELO_COOLDOWN_MS = Number(process.env.RPG_DUELO_COOLDOWN_MS || CONVITE_COOLDOWN_MS); // anti-spam igual ao de time
const DUELO_MAX_MS = Number(process.env.RPG_DUELO_MAX_MS || 30 * 60 * 1000); // teto de segurança da arena (30 min)
const DUELO_CONTAGEM_MS = Number(process.env.RPG_DUELO_CONTAGEM_MS || 3000); // 3-2-1-LUTEM sincronizado pelo servidor

// ------------------------------------------------------------------ banco
/* SQLite (better-sqlite3, WAL): cada escrita é um UPDATE só da conta que
 * mudou — nada de regravar todas as contas. Schema idêntico ao do servidor
 * antigo, incluindo as tabelas legados/meta que já existem no rpg.db atual. */
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS contas (
    username_key TEXT PRIMARY KEY,               -- usuário em minúsculas
    username     TEXT NOT NULL,
    salt         TEXT NOT NULL,
    hash         TEXT NOT NULL,                  -- scrypt, igual ao servidor antigo
    criado_em    TEXT NOT NULL,
    progresso    TEXT NOT NULL,                  -- JSON: perfil salvo pelo cliente ('null' = nada salvo)
    atualizado_em TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS contas_username_ci
    ON contas (username COLLATE NOCASE);
  CREATE TABLE IF NOT EXISTS legados (
    token  TEXT PRIMARY KEY,                     -- perfis antigos arquivados
    perfil TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meta (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sync_tokens (
    token_hash   TEXT PRIMARY KEY,              -- só o hash; o token puro vai uma vez pro servidor local
    username_key TEXT NOT NULL,
    criado_em    TEXT NOT NULL,
    ultimo_uso   TEXT
  );
  CREATE TABLE IF NOT EXISTS sessoes (
    token_hash   TEXT PRIMARY KEY,              -- só o hash; o token puro fica no aparelho
    username_key TEXT NOT NULL,
    username     TEXT NOT NULL,
    criado_em    INTEGER NOT NULL,              -- ms
    expira_em    INTEGER NOT NULL,              -- ms; renova com o uso (janela deslizante)
    ultimo_uso   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessoes_conta ON sessoes (username_key, criado_em);
  CREATE TABLE IF NOT EXISTS sincronizacao (
    username_key TEXT PRIMARY KEY,              -- conta deste servidor ligada ao global
    token        TEXT NOT NULL,                 -- token de sync emitido pelo global (só desta conta)
    base_hash    TEXT NOT NULL,                 -- hash do perfil na última sincronização combinada
    aviso        TEXT,                          -- recado pro jogador (conflito etc.), consumido no login
    atualizado_em TEXT NOT NULL
  );
  INSERT OR IGNORE INTO meta (chave, valor) VALUES ('schema', '1');
`);
const stmt = {
  buscarConta: db.prepare('SELECT username_key, username, salt, hash, criado_em, progresso FROM contas WHERE username_key = ?'),
  contarContas: db.prepare('SELECT COUNT(*) AS n FROM contas'),
  contarLegados: db.prepare('SELECT COUNT(*) AS n FROM legados'),
  inserirConta: db.prepare(`
    INSERT INTO contas (username_key, username, salt, hash, criado_em, progresso, atualizado_em)
    VALUES (@key, @username, @salt, @hash, @agora, 'null', @agora)`),
  upsertContaMigracao: db.prepare(`
    INSERT INTO contas (username_key, username, salt, hash, criado_em, progresso, atualizado_em)
    VALUES (@key, @username, @salt, @hash, @criadoEm, @progresso, @agora)
    ON CONFLICT(username_key) DO UPDATE SET
      username = excluded.username, salt = excluded.salt, hash = excluded.hash,
      progresso = excluded.progresso, atualizado_em = excluded.atualizado_em`),
  atualizarProgresso: db.prepare(`
    UPDATE contas SET progresso = @progresso, atualizado_em = @agora WHERE username_key = @key`),
  atualizarSenha: db.prepare(`
    UPDATE contas SET salt = @salt, hash = @hash, atualizado_em = @agora WHERE username_key = @key`),
  arquivarLegado: db.prepare(`
    INSERT OR IGNORE INTO legados (token, perfil) VALUES (@token, @perfil)`),
  upsertLegadoMigracao: db.prepare(`
    INSERT INTO legados (token, perfil) VALUES (@token, @perfil)
    ON CONFLICT(token) DO UPDATE SET perfil = excluded.perfil`),
  lerMeta: db.prepare('SELECT valor FROM meta WHERE chave = ?'),
  gravarMeta: db.prepare(`INSERT INTO meta (chave, valor) VALUES (@chave, @valor)
    ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor`),
};

/* Rei Demônio evolui sozinho (Caio, 2026-12-20): cada ida NOVA na
 * masmorra dele sobe o nível dele, guardado na tabela meta deste
 * servidor (sobrevive a restart/deploy, não mexe em conta nenhuma).
 * Sem teto (Caio, 2026-12-20: "foca em remover limite de level do rei
 * demonio") — a curva de vida/dano é linear e devagar (reiDemonioEscala
 * no cliente), então crescer sem fim nunca vira impossível, só mais
 * encorpado com o tempo.
 *
 * CADA pessoa que entra conta passinho(s) (Caio: time de 4 entrando
 * junto sobe 4 — ou mais, ver abaixo). Passo normal é 1. Mas "o
 * progresso é mais rápido se o jogador tem nível mais alto que o
 * boss" (Caio): pra cada 5 níveis que o jogador está ACIMA do Rei no
 * momento da entrada, mais 1 passinho naquela entrada — até um teto de
 * 5 passinhos por entrada, pra nunca virar um salto súbito mesmo com
 * alguém muito overlevelado entrando (continua "devagar, sem saltos",
 * só que o devagar anda mais rápido quando o time já está forte
 * demais pro nível atual dele). */
function reiAvancoPorEntrada(nivelJogador, nivelReiAtual) {
  const acima = Math.max(0, Math.round(nivelJogador || 1) - nivelReiAtual);
  return clamp(1 + Math.floor(acima / 5), 1, 5);
}
function reiDemonioEstado() {
  let dados = null;
  try {
    const linha = stmt.lerMeta.get('rei_demonio');
    dados = linha ? JSON.parse(linha.valor) : null;
  } catch { dados = null; }
  const nivel = Math.max(1, Math.round(Number(dados && dados.nivel) || 1));
  const entradas = Math.max(0, Math.round(Number(dados && dados.entradas) || 0));
  return { nivel, entradas };
}
function evoluirReiDemonio(nivelJogador) {
  const antes = reiDemonioEstado();
  const avanco = reiAvancoPorEntrada(nivelJogador, antes.nivel);
  const depois = {
    nivel: antes.nivel + avanco,
    entradas: antes.entradas + 1,
  };
  stmt.gravarMeta.run({ chave: 'rei_demonio', valor: JSON.stringify(depois) });
  return { ...depois, subiu: depois.nivel > antes.nivel };
}

/* Migração automática do contas.json: só na primeira subida (banco vazio),
 * igual ao servidor antigo. Importa contas (hash + progresso intactos) e
 * legados numa transação, confere a contagem e renomeia o JSON pra .bak —
 * nunca apaga. Se o banco já tem contas, o JSON é ignorado. */
function migrarContasJson() {
  if (!fs.existsSync(LEGACY_JSON)) return;
  if (stmt.contarContas.get().n > 0 || stmt.contarLegados.get().n > 0) return;
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(LEGACY_JSON, 'utf8')) || {}; }
  catch (e) {
    console.error(`[banco] Não consegui ler ${LEGACY_JSON} pra migrar (${e.message}). ` +
      'O arquivo ficou onde está e o jogo subiu com o banco vazio.');
    return;
  }
  const contasJson = (parsed.accounts && typeof parsed.accounts === 'object') ? parsed.accounts : {};
  const legadosJson = (parsed.accounts && typeof parsed.accounts === 'object')
    ? (parsed.legacyProfiles || {}) : parsed; // formato antigo: { token: perfil }
  const agora = new Date().toISOString();
  let importadas = 0;
  db.transaction(() => {
    for (const [key, acc] of Object.entries(contasJson)) {
      if (!acc || typeof acc.username !== 'string' || !acc.salt || !acc.hash) continue;
      stmt.upsertContaMigracao.run({ key: key.toLowerCase(), username: acc.username,
        salt: acc.salt, hash: acc.hash, criadoEm: acc.createdAt || agora,
        progresso: JSON.stringify(acc.profile != null ? acc.profile : null), agora });
      importadas++;
    }
    for (const [token, perfil] of Object.entries(legadosJson || {}))
      stmt.upsertLegadoMigracao.run({ token, perfil: JSON.stringify(perfil || {}) });
  })();
  const noBanco = stmt.contarContas.get().n;
  if (noBanco !== importadas) {
    console.error(`[banco] Migração conferiu errado: ${importadas} contas no JSON, ${noBanco} no banco. JSON mantido.`);
    return;
  }
  let bak = LEGACY_JSON + '.bak';
  if (fs.existsSync(bak)) bak = `${LEGACY_JSON}.${Date.now()}.bak`;
  fs.renameSync(LEGACY_JSON, bak);
  console.log(`[banco] Migração concluída: ${importadas} conta(s) do contas.json foram pro SQLite ` +
    `(${DB_FILE}). O JSON antigo virou ${path.basename(bak)} (backup, pode apagar depois).`);
}
migrarContasJson();

// ----------------------------------------------------------------- contas
// Senha: scrypt (Node) com salt aleatório por conta; só o hash fica salvo.
// Parâmetros idênticos aos do servidor antigo — conta velha entra sem reset.
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
function hashSenha(senha, saltHex) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(senha, Buffer.from(saltHex, 'hex'), SCRYPT.keylen,
      { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p },
      (err, key) => err ? reject(err) : resolve(key.toString('hex')));
  });
}
const DUMMY_SALT = '00'.repeat(16);
const DUMMY_HASH = '00'.repeat(SCRYPT.keylen);

const USERNAME_RE = /^[A-Za-z0-9_]{3,18}$/;
function validarCredenciais(username, password) {
  if (typeof username !== 'string' || !USERNAME_RE.test(username))
    return 'Nome de usuário inválido: use de 3 a 18 letras, números ou _ (sem espaço).';
  if (typeof password !== 'string' || password.length < 6 || password.length > 64)
    return 'Senha inválida: use de 6 a 64 caracteres.';
  return null;
}

/* Sessões persistentes (Caio, 2026-12-20: "a rota lembrar do login
 * sempre se o usuario for pra mesma rede com os amigos"). Antes a
 * sessão vivia só na memória: reiniciar o servidor (deploy, queda de
 * luz na casa do amigo) deslogava todo mundo e abrir o endereço local
 * outro dia pedia senha de novo. Agora a sessão mora no SQLite — só o
 * HASH do token, igual sync_tokens — e sobrevive a restart nos dois
 * servidores (global e local). Token opaco de 32 bytes no aparelho,
 * validade de 90 dias com janela deslizante: usar renova, então quem
 * joga sempre nunca vê tela de login; quem some por 90 dias entra de
 * novo. Revogável de verdade: "Sair" apaga a linha aqui e o token do
 * aparelho. Teto de 10 sessões por conta (aparelhos), as mais velhas
 * caem — token vazado não vira porta eterna nem lista infinita. */
const SESSAO_MS = Number(process.env.RPG_SESSAO_MS || 90 * 24 * 60 * 60 * 1000);
const SESSAO_RENOVA_MS = Math.floor(SESSAO_MS / 3); // renova quando falta < 1/3
const SESSAO_MAX_POR_CONTA = 10;
const hashSessao = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const stmtSessao = {
  inserir: db.prepare(`INSERT INTO sessoes
      (token_hash, username_key, username, criado_em, expira_em, ultimo_uso)
      VALUES (@hash, @key, @username, @agora, @expira, @agora)`),
  buscar: db.prepare('SELECT * FROM sessoes WHERE token_hash = ?'),
  renovar: db.prepare('UPDATE sessoes SET expira_em = @expira, ultimo_uso = @agora WHERE token_hash = @hash'),
  tocar: db.prepare('UPDATE sessoes SET ultimo_uso = @agora WHERE token_hash = @hash'),
  apagar: db.prepare('DELETE FROM sessoes WHERE token_hash = ?'),
  podarVencidas: db.prepare('DELETE FROM sessoes WHERE expira_em < ?'),
  podarConta: db.prepare(`DELETE FROM sessoes WHERE username_key = @key AND token_hash NOT IN
      (SELECT token_hash FROM sessoes WHERE username_key = @key
       ORDER BY criado_em DESC LIMIT ${SESSAO_MAX_POR_CONTA})`),
};
function criarSessao(key, username) {
  const token = crypto.randomBytes(32).toString('hex');
  const agora = Date.now();
  stmtSessao.inserir.run({ hash: hashSessao(token), key, username,
    agora, expira: agora + SESSAO_MS });
  stmtSessao.podarConta.run({ key });
  return token;
}
function sessaoValida(token) {
  if (typeof token !== 'string' || !token) return null;
  const hash = hashSessao(token);
  const s = stmtSessao.buscar.get(hash);
  if (!s) return null;
  const agora = Date.now();
  if (s.expira_em < agora) { stmtSessao.apagar.run(hash); return null; }
  let expira = s.expira_em;
  if (expira - agora < SESSAO_RENOVA_MS) {
    expira = agora + SESSAO_MS; // janela deslizante: usar renova
    stmtSessao.renovar.run({ hash, expira, agora });
  } else if (agora - s.ultimo_uso > 24 * 60 * 60 * 1000) {
    stmtSessao.tocar.run({ hash, agora }); // no máx. 1 escrita/dia por sessão
  }
  return { key: s.username_key, username: s.username, expira };
}
function encerrarSessao(token) {
  if (typeof token === 'string' && token) stmtSessao.apagar.run(hashSessao(token));
}
stmtSessao.podarVencidas.run(Date.now());
setInterval(() => stmtSessao.podarVencidas.run(Date.now()), 60 * 60 * 1000).unref();

// Rate limit básico por IP. Atrás do túnel todo mundo chega de 127.0.0.1,
// então o IP real vem do cabeçalho do proxy quando ele existe.
function ipDoPedido(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf) return cf.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff) return xff.split(',')[0].trim();
  return req.socket.remoteAddress || 'desconhecido';
}
const tentativasAuth = new Map(); // ip -> [timestamps]
function authLimitado(ip) {
  const t = Date.now();
  const lista = (tentativasAuth.get(ip) || []).filter(x => t - x < 5 * 60 * 1000);
  lista.push(t);
  tentativasAuth.set(ip, lista);
  return lista.length > 30; // 30 tentativas de cadastro/login por IP a cada 5 min
}
const escritasPerfil = new Map(); // key -> [timestamps]
function perfilLimitado(key) {
  const t = Date.now();
  const lista = (escritasPerfil.get(key) || []).filter(x => t - x < 60 * 1000);
  lista.push(t);
  escritasPerfil.set(key, lista);
  return lista.length > 120; // salvar progresso 2x/s já é exagero; 120/min é o teto
}

// ------------------------------------------------------------------- HTTP
function enviarJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(obj));
}
function lerCorpo(req, limiteBytes) {
  return new Promise((resolve, reject) => {
    const partes = [];
    let total = 0, estourou = false;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > limiteBytes) { estourou = true; return; } // continua drenando, sem guardar
      partes.push(chunk);
    });
    req.on('end', () => estourou
      ? reject(Object.assign(new Error('corpo grande demais'), { status: 413 }))
      : resolve(Buffer.concat(partes).toString('utf8')));
    req.on('error', reject);
  });
}
async function lerJson(req, limiteBytes) {
  const texto = await lerCorpo(req, limiteBytes);
  if (!texto) return {};
  return JSON.parse(texto);
}
function tokenBearer(req) {
  const auth = req.headers.authorization || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

/* Perfil salvo = as chaves do localStorage do jogo offline:
 * { "chave": "valor em string", ... }. Validação de forma: objeto simples,
 * valores só string, teto de chaves e de tamanho total. */
function validarPerfil(perfil) {
  if (perfil === null) return null; // null = apagar o progresso salvo
  if (!perfil || typeof perfil !== 'object' || Array.isArray(perfil))
    return 'Perfil inválido: envie um objeto com as chaves salvas do jogo.';
  const chaves = Object.keys(perfil);
  if (chaves.length > PERFIL_MAX_CHAVES)
    return `Perfil inválido: no máximo ${PERFIL_MAX_CHAVES} chaves salvas.`;
  for (const chave of chaves) {
    if (!chave || chave.length > 128)
      return 'Perfil inválido: chave salva com nome grande demais.';
    if (typeof perfil[chave] !== 'string')
      return `Perfil inválido: o valor de "${chave}" precisa ser texto (string).`;
  }
  if (Buffer.byteLength(JSON.stringify(perfil), 'utf8') > PERFIL_MAX_BYTES)
    return `Progresso grande demais: o limite é ${Math.round(PERFIL_MAX_BYTES / 1024)} KB.`;
  return null;
}
function ehPerfilNovo(valor) {
  // formato novo = objeto em que todo valor é string (chaves do localStorage)
  return !!valor && typeof valor === 'object' && !Array.isArray(valor)
    && Object.values(valor).every(v => typeof v === 'string');
}


/* Sincronização natural global <-> local (Caio, 2026-12-20): jogador
 * não faz nada. Entra no servidor local com a MESMA conta do global:
 * se a conta não existe aqui, este servidor confere a senha no global
 * (server-to-server, https), traz o progresso e guarda um token de
 * sincronização só daquela conta. Depois, salvar aqui empurra pro
 * global e logar aqui puxa o que mudou lá.
 * Anti-duplicação/conflito: compare-and-swap por hash da última base
 * combinada. Mudou nos dois lados desde a base = conflito: vale o
 * global, a cópia local é arquivada em legados e o jogador é avisado.
 * Nunca mistura os dois (misturar item é duplicar item).
 * Cheat, honesto: o perfil já é montado pelo cliente e o dono da conta
 * já pode salvar perfil editado no global com a própria sessão — o
 * token de sync não abre poder novo: só lê/escreve o perfil da própria
 * conta, com a mesma validação de forma/tamanho e CAS. Quem opera o
 * servidor local guarda esse token (é a confiança de jogar na casa do
 * amigo); no global fica só o hash, e trocar a senha não revoga —
 * revogação é apagar de sync_tokens. */
const SERVIDOR_GLOBAL = (process.env.SERVIDOR_GLOBAL ||
  'https://rpg.caiomultiversando.com.br').replace(/\/$/, '');
const SYNC_DEBOUNCE_MS = Number(process.env.SYNC_DEBOUNCE_MS || 3000);
const hashTexto = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const hashPerfilTexto = texto => hashTexto(texto || 'null');
/* Regressão catastrófica (Caio, 2026-12-22): uma conta de verdade (speyci,
 * nível 448) caiu pra nível 1 duas vezes — a primeira por um bug de
 * sincronização (corrigido), a segunda por um PUT em /api/sync/perfil
 * que passou no CAS (hash bateu) mas trazia um perfil muito mais fraco
 * que o atual. CAS garante que ninguém mexeu NO MEIO do caminho, não que
 * o conteúdo faz sentido — então isso aqui é a segunda trava: perfil
 * grande de verdade (>1000 caracteres — tem progresso real) encolhendo
 * pra menos de 40% do tamanho não é sincronização normal, é alguém
 * empurrando um perfil novo/vazio por engano ou com o lado errado.
 * Limiar propositalmente frouxo: nunca trava perda normal de item/ouro
 * gastando, só o "virou conta nova" que não devia acontecer sozinho. */
function pareceRegressaoCatastrofica(perfilAtualStr, perfilNovoStr) {
  const atualLen = perfilAtualStr ? perfilAtualStr.length : 0;
  const novoLen = perfilNovoStr ? perfilNovoStr.length : 0;
  return atualLen > 1000 && novoLen < atualLen * 0.4;
}
const stmtSync = {
  buscarLigacao: db.prepare('SELECT * FROM sincronizacao WHERE username_key = ?'),
  salvarLigacao: db.prepare(`INSERT INTO sincronizacao
      (username_key, token, base_hash, aviso, atualizado_em)
      VALUES (@key, @token, @baseHash, @aviso, @agora)
    ON CONFLICT(username_key) DO UPDATE SET token = excluded.token,
      base_hash = excluded.base_hash, aviso = excluded.aviso,
      atualizado_em = excluded.atualizado_em`),
  atualizarBase: db.prepare(`UPDATE sincronizacao SET base_hash = @baseHash,
      atualizado_em = @agora WHERE username_key = @key`),
  guardarAviso: db.prepare('UPDATE sincronizacao SET aviso = @aviso WHERE username_key = @key'),
  consumirAviso: db.prepare('UPDATE sincronizacao SET aviso = NULL WHERE username_key = @key'),
  atualizarToken: db.prepare(`UPDATE sincronizacao SET token = @token,
      atualizado_em = @agora WHERE username_key = @key`),
  inserirToken: db.prepare(`INSERT INTO sync_tokens (token_hash, username_key, criado_em)
      VALUES (@hash, @key, @agora)`),
  buscarToken: db.prepare('SELECT * FROM sync_tokens WHERE token_hash = ?'),
  usarToken: db.prepare('UPDATE sync_tokens SET ultimo_uso = @agora WHERE token_hash = @hash'),
  podarTokens: db.prepare(`DELETE FROM sync_tokens WHERE username_key = @key AND token_hash NOT IN
      (SELECT token_hash FROM sync_tokens WHERE username_key = @key
       ORDER BY criado_em DESC LIMIT 5)`),
};
async function fetchGlobal(caminho, opcoes = {}) {
  const ctrl = new AbortController();
  const prazo = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(SERVIDOR_GLOBAL + caminho, {
      ...opcoes, signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json',
        'x-masmorras-sync': '1', ...(opcoes.headers || {}) },
    });
    const dados = await r.json().catch(() => ({}));
    return { status: r.status, dados };
  } finally { clearTimeout(prazo); }
}
function perfilDaConta(conta) {
  try {
    const salvo = JSON.parse(conta.progresso);
    return ehPerfilNovo(salvo) ? salvo : null;
  } catch { return null; }
}
const syncTimers = new Map();
function agendarSync(key) {
  if (SERVIDOR_GLOBAL === '0') return;
  clearTimeout(syncTimers.get(key));
  syncTimers.set(key, setTimeout(() => {
    syncTimers.delete(key);
    sincronizarConta(key).catch(e =>
      console.log('[sync] ' + key + ': ' + e.message));
  }, SYNC_DEBOUNCE_MS).unref());
}
async function sincronizarConta(key) {
  const ligacao = stmtSync.buscarLigacao.get(key);
  const conta = stmt.buscarConta.get(key);
  if (!ligacao || !conta) return { estado: 'sem-ligacao' };
  const remoto = await fetchGlobal('/api/sync/perfil', {
    headers: { Authorization: 'Bearer ' + ligacao.token } });
  if (remoto.status === 401) return { estado: 'token-recusado' };
  if (!remoto.dados.ok) return { estado: 'global-fora' };
  const perfilLocal = perfilDaConta(conta);
  const hashLocal = hashPerfilTexto(JSON.stringify(perfilLocal));
  const hashRemoto = remoto.dados.hash;
  const agora = new Date().toISOString();
  if (hashLocal === hashRemoto) {
    stmtSync.atualizarBase.run({ key, baseHash: hashLocal, agora });
    return { estado: 'igual' };
  }
  if (hashRemoto === ligacao.base_hash) {
    // só o local mudou: empurra com CAS na base combinada
    const envio = await fetchGlobal('/api/sync/perfil', { method: 'PUT',
      headers: { Authorization: 'Bearer ' + ligacao.token },
      body: JSON.stringify({ perfil: perfilLocal, baseHash: ligacao.base_hash }) });
    if (envio.dados.ok) {
      stmtSync.atualizarBase.run({ key, baseHash: envio.dados.hash, agora });
      return { estado: 'enviado' };
    }
    if (envio.status !== 409) return { estado: 'global-fora' };
    // 409: alguém mexeu no global no meio do caminho -> conflito abaixo
    return resolverConflitoSync(key, conta, envio.dados);
  }
  if (hashLocal === ligacao.base_hash) {
    // só o global mudou: puxa
    stmt.atualizarProgresso.run({ key,
      progresso: JSON.stringify(remoto.dados.perfil), agora });
    stmtSync.atualizarBase.run({ key, baseHash: hashRemoto, agora });
    return { estado: 'recebido' };
  }
  return resolverConflitoSync(key, conta, remoto.dados);
}
function resolverConflitoSync(key, conta, remotoDados) {
  const agora = new Date().toISOString();
  if (pareceRegressaoCatastrofica(conta.progresso, JSON.stringify(remotoDados.perfil))) {
    console.log(`[sync] ${key}: conflito recusado — o lado remoto parecia ` +
      `uma regressão suspeita, local mantido`);
    return { estado: 'conflito-recusado' };
  }
  const textoAviso = 'Teu progresso mudou no servidor do jogo e aqui ao ' +
    'mesmo tempo, recruta. Valeu o do servidor do jogo; a cópia daqui ' +
    'ficou guardada no servidor local.';
  db.transaction(() => {
    stmt.upsertLegadoMigracao.run({
      token: 'sync-conflito:' + key + ':' + Date.now(),
      perfil: conta.progresso });
    stmt.atualizarProgresso.run({ key,
      progresso: JSON.stringify(remotoDados.perfil), agora });
    stmtSync.salvarLigacao.run({ key,
      token: stmtSync.buscarLigacao.get(key).token,
      baseHash: remotoDados.hash, aviso: textoAviso, agora });
  })();
  const jogador = typeof jogadores !== 'undefined' ? jogadores.get(key) : null;
  if (jogador) aviso(jogador, textoAviso);
  return { estado: 'conflito', aviso: textoAviso };
}
/* login local com conta que só existe no global: confere lá, traz tudo */
async function importarContaDoGlobal(username, password) {
  if (SERVIDOR_GLOBAL === '0') return null;
  const login = await fetchGlobal('/api/login', { method: 'POST',
    body: JSON.stringify({ username, password }) });
  if (!login.dados.ok || !login.dados.session) return null;
  const auth = { Authorization: 'Bearer ' + login.dados.session };
  const [perfilResp, tokenResp] = await Promise.all([
    fetchGlobal('/api/perfil', { headers: auth }),
    fetchGlobal('/api/sync/autorizar', { method: 'POST', headers: auth, body: '{}' }),
  ]);
  if (!tokenResp.dados.ok || !tokenResp.dados.token) return null;
  const perfil = perfilResp.dados.perfil || null;
  const key = username.toLowerCase();
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await hashSenha(password, salt);
  const agora = new Date().toISOString();
  db.transaction(() => {
    stmt.inserirConta.run({ key, username: login.dados.username || username,
      salt, hash, agora });
    stmt.atualizarProgresso.run({ key, progresso: JSON.stringify(perfil), agora });
    stmtSync.salvarLigacao.run({ key, token: tokenResp.dados.token,
      baseHash: hashPerfilTexto(JSON.stringify(perfil)),
      aviso: 'Progresso trazido do servidor do jogo, recruta. ' +
        'O que ganhar aqui volta pra lá sozinho.', agora });
  })();
  return stmt.buscarConta.get(key);
}
/* conta local antiga sem ligação: liga na primeira entrada com a
 * mesma senha do global e reconcilia sem misturar */
async function ligarContaAoGlobal(username, password) {
  const key = username.toLowerCase();
  if (SERVIDOR_GLOBAL === '0' || stmtSync.buscarLigacao.get(key)) return;
  const login = await fetchGlobal('/api/login', { method: 'POST',
    body: JSON.stringify({ username, password }) });
  if (!login.dados.ok || !login.dados.session) return;
  const auth = { Authorization: 'Bearer ' + login.dados.session };
  const [perfilResp, tokenResp] = await Promise.all([
    fetchGlobal('/api/perfil', { headers: auth }),
    fetchGlobal('/api/sync/autorizar', { method: 'POST', headers: auth, body: '{}' }),
  ]);
  if (!tokenResp.dados.ok || !tokenResp.dados.token) return;
  const conta = stmt.buscarConta.get(key);
  const perfilLocal = perfilDaConta(conta);
  const perfilRemoto = perfilResp.dados.perfil || null;
  const hashLocal = hashPerfilTexto(JSON.stringify(perfilLocal));
  const hashRemoto = hashPerfilTexto(JSON.stringify(perfilRemoto));
  const agora = new Date().toISOString();
  if (perfilLocal === null || hashLocal === hashRemoto) {
    db.transaction(() => {
      if (perfilLocal === null)
        stmt.atualizarProgresso.run({ key,
          progresso: JSON.stringify(perfilRemoto), agora });
      stmtSync.salvarLigacao.run({ key, token: tokenResp.dados.token,
        baseHash: hashRemoto,
        aviso: 'Conta ligada ao servidor do jogo, recruta: progresso ' +
          'sincroniza sozinho dos dois lados.', agora });
    })();
  } else {
    // os dois têm progresso diferente: vale o global, local arquivado
    stmtSync.salvarLigacao.run({ key, token: tokenResp.dados.token,
      baseHash: hashLocal, aviso: null, agora });
    resolverConflitoSync(key, conta, { perfil: perfilRemoto, hash: hashRemoto });
  }
}

/* Login que viaja junto na troca de servidor (Caio, 2026-12-20): um
 * toque em "procurar servidor nesta rede" / "ir pro servidor do jogo"
 * já entra logado do outro lado, sem digitar a senha de novo. O passe
 * (ticket) é de USO ÚNICO, vive 2 minutos, viaja no fragmento da URL
 * (#entrar=...) — fragmento não vai pro servidor nem pra log — e o
 * cliente apaga ele da barra de endereço assim que lê. No registro
 * fica só o hash, igual token de sync.
 * Quem guarda os passes é o GLOBAL, nos dois sentidos:
 *  - global -> local: o global emite (sessão do jogador), o cliente
 *    navega pro local com o passe, e o servidor local resgata ele
 *    server-to-server no global (que consome e devolve conta+perfil+
 *    token de sync fresco). Conta que não existe no local nasce
 *    importada; conta local antiga SEM ligação não é tomada à força
 *    (pode ser de outra pessoa com o mesmo nome) — entra uma vez com
 *    a senha, liga, e daí em diante o passe funciona.
 *  - local -> global: o global não alcança o servidor da casa do
 *    amigo, então quem registra o passe é o próprio local, na hora
 *    de emitir, usando o token de sync da conta como prova. O
 *    cliente navega pro global e o global consome o passe aqui. */
const TICKET_TTL_MS = Number(process.env.RPG_TICKET_TTL_MS || 2 * 60 * 1000);
const ticketsEntrada = new Map(); // hash -> { key, username, expira }
function guardarTicket(hash, key, username) {
  const t = Date.now();
  for (const [h, reg] of ticketsEntrada) if (reg.expira < t) ticketsEntrada.delete(h);
  ticketsEntrada.set(hash, { key, username, expira: t + TICKET_TTL_MS });
}
function consumirTicket(ticket) {
  if (typeof ticket !== 'string' || !/^[0-9a-f]{64}$/.test(ticket)) return null;
  const hash = hashTexto(ticket);
  const reg = ticketsEntrada.get(hash);
  ticketsEntrada.delete(hash); // uso único: queimou, mesmo se venceu
  if (!reg || reg.expira < Date.now()) return null;
  return reg;
}
function ehServidorGlobal(req) {
  if (SERVIDOR_GLOBAL === '0') return true;
  try { return String(req.headers.host || '') === new URL(SERVIDOR_GLOBAL).host; }
  catch { return false; }
}
const ERRO_TICKET = 'Esse passe de entrada já foi usado ou venceu, ' +
  'recruta. Volta pra aba de onde você veio e toca de novo pra trocar ' +
  'de servidor — ou entra aqui com tua conta e senha.';
function respostaLoginTicket(res, conta) {
  const ligacao = stmtSync.buscarLigacao.get(conta.username_key);
  const avisoSync = ligacao && ligacao.aviso ? ligacao.aviso : null;
  if (avisoSync) stmtSync.consumirAviso.run({ key: conta.username_key });
  return enviarJson(res, 200, { ok: true, username: conta.username,
    session: criarSessao(conta.username_key, conta.username),
    expiraEm: Date.now() + SESSAO_MS,
    sincronizacao: { ligado: !!ligacao, aviso: avisoSync } });
}

/* Descoberta pelo servidor global — jogador só de celular (Caio,
 * 2026-12-20): masmorras.local não resolve no Android e QR exige outra
 * tela. O navegador também não deixa a página https oficial sondar a
 * rede de casa (mixed content; Local Network Access é permissão nova
 * e ainda não é caminho confiável no Chrome Android), PWA/service
 * worker não mudam isso e WebRTC só expõe candidatos .local
 * ofuscados. Então quem faz a ponte é o servidor global:
 *  - todo servidor com endereço de rede de casa se anuncia no global
 *    a cada 15 s (só endereço privado RFC1918 + nº de jogadores;
 *    nome genérico, nunca hostname da máquina);
 *  - o global guarda a presença por 45 s junto do IP público de onde
 *    o anúncio chegou;
 *  - quem abre o jogo oficial LOGADO e sai pelo MESMO IP público
 *    (mesma Wi-Fi) vê "servidor nesta rede" e entra com um toque.
 * Privacidade: endereço da casa só aparece pra conta logada saindo
 * pelo mesmo IP público, e some em 45 s sem anúncio. Ressalva honesta:
 * rede com IP público compartilhado (CGNAT de operadora, escola,
 * shopping) pode mostrar o servidor pra estranho da mesma saída —
 * ele só entra se estiver de fato na mesma rede local, e o endereço
 * é um IP privado genérico. ANUNCIAR_REDE=0 desliga o anúncio
 * (opt-out de quem hospeda). O registro tem segredo por servidor:
 * ninguém sequestra nem apaga o anúncio dos outros. */
const REDE_TTL_MS = Number(process.env.RPG_REDE_TTL_MS || 45_000);
const presencasRede = new Map(); // id -> { ipPublico, segredoHash, enderecos, jogadores, expira }
const registrosRede = new Map(); // ip -> [timestamps] (anti-spam)
function ehIpRedeCasa(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m || m.slice(1).some(x => Number(x) > 255)) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}
function enderecosRedeCasa() {
  return ipsRedeLocal().filter(ehIpRedeCasa).map(ip => `http://${ip}:${PORT}/`);
}
function presencasRedeAtivas(ipPublico) {
  const agora = Date.now();
  const lista = [];
  for (const [id, p] of presencasRede) {
    if (p.expira < agora) { presencasRede.delete(id); continue; }
    if (p.ipPublico === ipPublico)
      lista.push({ endereco: p.enderecos[0], enderecos: p.enderecos,
        jogadores: p.jogadores });
  }
  return lista;
}
const anuncioSegredo = crypto.randomBytes(24).toString('hex');
async function anunciarRedeNoGlobal() {
  if (process.env.ANUNCIAR_REDE === '0' || SERVIDOR_GLOBAL === '0') return;
  const enderecos = enderecosRedeCasa();
  if (!enderecos.length) return; // sem rede de casa (nuvem): nada a anunciar
  try {
    await fetchGlobal('/api/rede/registrar', { method: 'POST',
      body: JSON.stringify({ id: descobertaId, segredo: anuncioSegredo,
        enderecos,
        jogadores: typeof jogadores !== 'undefined' ? jogadores.size : 0 }) });
  } catch { /* global fora: tenta de novo no próximo ciclo, sem ruído */ }
}
function iniciarAnuncioRede() {
  if (process.env.ANUNCIAR_REDE === '0' || SERVIDOR_GLOBAL === '0') return;
  setTimeout(anunciarRedeNoGlobal, 1000).unref();
  setInterval(anunciarRedeNoGlobal, 15_000).unref();
}

async function tratarApi(req, res, url) {
  const rota = url.pathname;
  try {
    if (rota === '/api/rei-demonio' && req.method === 'GET') {
      // nível atual do Rei neste servidor (portal/livro mostram antes
      // de entrar; quem evolui é a ida nova, no usarPortal)
      return enviarJson(res, 200, { ok: true, rei: reiDemonioEstado() });
    }
    if (rota === '/api/rede/registrar' && req.method === 'POST') {
      const ip = ipDoPedido(req);
      const agora = Date.now();
      const recentes = (registrosRede.get(ip) || []).filter(t => agora - t < 60_000);
      recentes.push(agora); registrosRede.set(ip, recentes);
      if (recentes.length > 30)
        return enviarJson(res, 429, { ok: false, erro: 'Anúncios demais.' });
      let dados;
      try { dados = await lerJson(req, 4096); }
      catch { return enviarJson(res, 400, { ok: false, erro: 'Pedido inválido.' }); }
      const id = String((dados && dados.id) || '');
      const segredo = String((dados && dados.segredo) || '');
      if (!/^[a-z0-9-]{8,64}$/i.test(id) || segredo.length < 32)
        return enviarJson(res, 400, { ok: false, erro: 'Pedido inválido.' });
      const enderecos = [];
      for (const bruto of (Array.isArray(dados.enderecos) ? dados.enderecos : []).slice(0, 4)) {
        let u; try { u = new URL(String(bruto)); } catch { continue; }
        if (u.protocol !== 'http:' || !ehIpRedeCasa(u.hostname)) continue;
        const porta = Number(u.port || 80);
        if (!(porta > 0 && porta < 65536)) continue;
        const limpo = `http://${u.hostname}:${porta}/`;
        if (!enderecos.includes(limpo)) enderecos.push(limpo);
      }
      if (!enderecos.length)
        return enviarJson(res, 400, { ok: false,
          erro: 'Só endereço de rede de casa pode ser anunciado.' });
      const existente = presencasRede.get(id);
      if (existente && existente.expira > agora &&
          existente.segredoHash !== hashTexto(segredo))
        return enviarJson(res, 403, { ok: false, erro: 'Esse anúncio é de outro servidor.' });
      presencasRede.set(id, { ipPublico: ip, segredoHash: hashTexto(segredo),
        enderecos, jogadores: Math.max(0, Math.min(200, Number(dados.jogadores) || 0)),
        expira: agora + REDE_TTL_MS });
      return enviarJson(res, 200, { ok: true, expiraEmSeg: Math.round(REDE_TTL_MS / 1000) });
    }
    if (rota === '/api/rede/procurar' && req.method === 'GET') {
      // só conta logada, e só servidor anunciado da mesma saída pública
      const s = sessaoValida(tokenBearer(req));
      if (!s) return enviarJson(res, 401, { ok: false,
        erro: 'Entra na tua conta pra procurar servidor nesta rede, recruta.' });
      return enviarJson(res, 200, { ok: true,
        servidores: presencasRedeAtivas(ipDoPedido(req)),
        salas: salasRedeAtivas(ipDoPedido(req)) });
    }
    if (rota === '/api/ticket/emitir' && req.method === 'POST') {
      const s = sessaoValida(tokenBearer(req));
      if (!s) return enviarJson(res, 401, { ok: false,
        erro: 'Tua sessão expirou, recruta. Entra de novo pra trocar de servidor já logado.' });
      const ticket = crypto.randomBytes(32).toString('hex');
      if (ehServidorGlobal(req)) {
        guardarTicket(hashTexto(ticket), s.key, s.username);
        return enviarJson(res, 200, { ok: true, ticket, username: s.username });
      }
      // servidor local: registra o passe no global com o token de sync
      const ligacao = stmtSync.buscarLigacao.get(s.key);
      if (!ligacao) return enviarJson(res, 409, { ok: false, erro:
        'Pra levar teu login junto, entra uma vez aqui com a mesma ' +
        'conta e senha do servidor do jogo, recruta. Depois disso a ' +
        'troca entra sozinha.' });
      let registro;
      try {
        registro = await fetchGlobal('/api/ticket/registrar', { method: 'POST',
          headers: { Authorization: 'Bearer ' + ligacao.token },
          body: JSON.stringify({ ticketHash: hashTexto(ticket) }) });
      } catch (e) {
        return enviarJson(res, 502, { ok: false, erro:
          'Não consegui avisar o servidor do jogo agora, recruta. ' +
          'Confere a internet e toca de novo — ou vai mesmo assim e ' +
          'entra lá com tua senha.' });
      }
      if (!registro.dados.ok) return enviarJson(res, 502, { ok: false, erro:
        'O servidor do jogo não aceitou preparar teu login agora, ' +
        'recruta. Toca de novo pra ir mesmo assim e entrar com tua senha.' });
      return enviarJson(res, 200, { ok: true, ticket, username: s.username });
    }
    if (rota === '/api/ticket/registrar' && req.method === 'POST') {
      // só servidor local com token de sync da conta registra passe
      const registro = stmtSync.buscarToken.get(hashTexto(tokenBearer(req)));
      if (!registro) return enviarJson(res, 401, { ok: false, erro: 'Token de sincronização inválido.' });
      let dados;
      try { dados = await lerJson(req, 4096); }
      catch { return enviarJson(res, 400, { ok: false, erro: 'Pedido inválido.' }); }
      if (!dados || !/^[0-9a-f]{64}$/.test(String(dados.ticketHash || '')))
        return enviarJson(res, 400, { ok: false, erro: 'Pedido inválido.' });
      const conta = stmt.buscarConta.get(registro.username_key);
      if (!conta) return enviarJson(res, 401, { ok: false, erro: 'Conta não encontrada.' });
      guardarTicket(dados.ticketHash, conta.username_key, conta.username);
      return enviarJson(res, 200, { ok: true });
    }
    if (rota === '/api/ticket/resgatar' && req.method === 'POST') {
      // server-to-server: o local apresenta o passe, o global consome
      // e devolve conta + perfil + token de sync fresco pra ligar
      if (req.headers['x-masmorras-sync'] !== '1')
        return enviarJson(res, 403, { ok: false, erro: 'Rota só entre servidores.' });
      let dados;
      try { dados = await lerJson(req, 4096); }
      catch { return enviarJson(res, 400, { ok: false, erro: 'Pedido inválido.' }); }
      const reg = consumirTicket(dados && dados.ticket);
      if (!reg) return enviarJson(res, 401, { ok: false, erro: ERRO_TICKET });
      const conta = stmt.buscarConta.get(reg.key);
      if (!conta) return enviarJson(res, 401, { ok: false, erro: ERRO_TICKET });
      const tokenSync = crypto.randomBytes(32).toString('hex');
      const agora = new Date().toISOString();
      stmtSync.inserirToken.run({ hash: hashTexto(tokenSync), key: reg.key, agora });
      stmtSync.podarTokens.run({ key: reg.key });
      return enviarJson(res, 200, { ok: true, username: conta.username,
        perfil: perfilDaConta(conta), tokenSync });
    }
    if (rota === '/api/ticket/entrar' && req.method === 'POST') {
      if (authLimitado(ipDoPedido(req)))
        return enviarJson(res, 429, { ok: false, erro: 'Muitas tentativas. Espere alguns minutos e tente de novo.' });
      let dados;
      try { dados = await lerJson(req, 4096); }
      catch { return enviarJson(res, 400, { ok: false, erro: 'Pedido inválido.' }); }
      if (!dados || !/^[0-9a-f]{64}$/.test(String(dados.ticket || '')))
        return enviarJson(res, 400, { ok: false, erro: ERRO_TICKET });
      if (ehServidorGlobal(req)) {
        const reg = consumirTicket(dados.ticket);
        if (!reg) return enviarJson(res, 401, { ok: false, erro: ERRO_TICKET });
        const conta = stmt.buscarConta.get(reg.key);
        if (!conta) return enviarJson(res, 401, { ok: false, erro: ERRO_TICKET });
        return respostaLoginTicket(res, conta);
      }
      // servidor local: conta com esse nome aqui sem ligação não é
      // tomada à força — confere ANTES de queimar o passe
      const nomeDica = typeof dados.username === 'string' ? dados.username.trim() : '';
      if (USERNAME_RE.test(nomeDica)) {
        const existente = stmt.buscarConta.get(nomeDica.toLowerCase());
        if (existente && !stmtSync.buscarLigacao.get(nomeDica.toLowerCase()))
          return enviarJson(res, 409, { ok: false, erro:
            'Já existe uma conta com esse nome neste servidor local, ' +
            'recruta, e ela ainda não foi ligada ao servidor do jogo. ' +
            'Entra uma vez aqui com tua conta e senha que ela liga — ' +
            'depois a troca entra sozinha.' });
      }
      let resgate;
      try {
        resgate = await fetchGlobal('/api/ticket/resgatar', { method: 'POST',
          body: JSON.stringify({ ticket: dados.ticket }) });
      } catch (e) {
        return enviarJson(res, 502, { ok: false, erro:
          'O servidor do jogo não respondeu pra confirmar teu login, ' +
          'recruta. Confere a internet deste computador e toca de ' +
          'novo na aba de onde você veio — ou entra aqui com tua senha.' });
      }
      if (!resgate.dados.ok)
        return enviarJson(res, resgate.status === 401 ? 401 : 502,
          { ok: false, erro: resgate.dados.erro || ERRO_TICKET });
      const username = resgate.dados.username;
      const key = String(username).toLowerCase();
      let conta = stmt.buscarConta.get(key);
      const agora = new Date().toISOString();
      if (!conta) {
        // nasce importada, igual login com senha; a senha local é
        // aleatória até o jogador entrar com a do global uma vez
        // (o login confere lá e atualiza o hash daqui)
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = await hashSenha(crypto.randomBytes(24).toString('hex'), salt);
        const perfil = resgate.dados.perfil || null;
        db.transaction(() => {
          stmt.inserirConta.run({ key, username, salt, hash, agora });
          stmt.atualizarProgresso.run({ key, progresso: JSON.stringify(perfil), agora });
          stmtSync.salvarLigacao.run({ key, token: resgate.dados.tokenSync,
            baseHash: hashPerfilTexto(JSON.stringify(perfil)),
            aviso: 'Entrou com teu login do servidor do jogo, recruta — ' +
              'progresso junto, sem digitar senha.', agora });
        })();
        conta = stmt.buscarConta.get(key);
      } else if (stmtSync.buscarLigacao.get(key)) {
        stmtSync.atualizarToken.run({ key, token: resgate.dados.tokenSync, agora });
        try { await sincronizarConta(key); }
        catch (e) { console.log('[ticket] sync ' + key + ': ' + e.message); }
        conta = stmt.buscarConta.get(key);
      } else {
        return enviarJson(res, 409, { ok: false, erro:
          'Já existe uma conta com esse nome neste servidor local, ' +
          'recruta, e ela ainda não foi ligada ao servidor do jogo. ' +
          'Entra uma vez aqui com tua conta e senha que ela liga.' });
      }
      return respostaLoginTicket(res, conta);
    }
    if (rota === '/api/sync/autorizar' && req.method === 'POST') {
      const s = sessaoValida(tokenBearer(req));
      if (!s) return enviarJson(res, 401, { ok: false, erro: 'Sessão expirada. Entre de novo.' });
      const token = crypto.randomBytes(32).toString('hex');
      const agora = new Date().toISOString();
      stmtSync.inserirToken.run({ hash: hashTexto(token), key: s.key, agora });
      stmtSync.podarTokens.run({ key: s.key });
      return enviarJson(res, 200, { ok: true, token });
    }
    if (rota === '/api/sync/perfil') {
      const registro = stmtSync.buscarToken.get(hashTexto(tokenBearer(req)));
      if (!registro) return enviarJson(res, 401, { ok: false, erro: 'Token de sincronização inválido.' });
      stmtSync.usarToken.run({ hash: registro.token_hash, agora: new Date().toISOString() });
      const conta = stmt.buscarConta.get(registro.username_key);
      if (!conta) return enviarJson(res, 401, { ok: false, erro: 'Conta não encontrada.' });
      const perfilAtual = perfilDaConta(conta);
      const hashAtual = hashPerfilTexto(JSON.stringify(perfilAtual));
      if (req.method === 'GET')
        return enviarJson(res, 200, { ok: true, perfil: perfilAtual, hash: hashAtual });
      if (req.method === 'PUT') {
        if (perfilLimitado(registro.username_key))
          return enviarJson(res, 429, { ok: false, erro: 'Sincronizando rápido demais.' });
        let dados;
        try { dados = await lerJson(req, PERFIL_MAX_BYTES + 64 * 1024); }
        catch (e) { return enviarJson(res, e.status === 413 ? 413 : 400,
          { ok: false, erro: 'Pedido inválido.' }); }
        const invalido = validarPerfil(dados && dados.perfil);
        if (invalido) return enviarJson(res, 400, { ok: false, erro: invalido });
        if (dados.baseHash !== hashAtual)
          return enviarJson(res, 409, { ok: false, erro: 'conflito',
            perfil: perfilAtual, hash: hashAtual });
        const perfilAtualTexto = JSON.stringify(perfilAtual);
        const perfilNovoTexto = JSON.stringify(dados.perfil);
        if (pareceRegressaoCatastrofica(perfilAtualTexto, perfilNovoTexto)) {
          console.log(`[sync] ${registro.username_key}: PUT recusado — ` +
            `regressão suspeita (${perfilAtualTexto.length} -> ${perfilNovoTexto.length} caracteres)`);
          return enviarJson(res, 409, { ok: false, erro: 'regressao-suspeita',
            perfil: perfilAtual, hash: hashAtual });
        }
        const agora = new Date().toISOString();
        // Arquiva o progresso atual antes de sobrescrever — mesma rede de
        // segurança do PUT /api/perfil. Sem isso, um push via sync (PUT
        // aqui) trocava o progresso sem deixar NENHUM rastro pra recuperar
        // se o conteúdo recebido fosse mais fraco que o que já existia
        // (aconteceu de verdade com uma conta: nível 448 -> nível 1, sem
        // nenhum "legados" guardando o que se perdeu).
        //
        // Buraco achado depois (2026-12-22): a checagem usava `perfilAtual`
        // (perfilDaConta(conta), que só devolve objeto pro formato NOVO) em
        // vez do valor bruto de `conta.progresso`. Conta que ainda guardava
        // progresso no formato ANTIGO do servidor caía em `perfilAtual ===
        // null`, pulava o arquivamento inteiro, e a sobrescrita seguinte
        // apagava esse save antigo sem cópia nenhuma em `legados` — exata
        // mesma falha que essa rede de segurança devia fechar. Agora
        // reanalisa o valor BRUTO (igual resolverConflitoSync já fazia) e
        // arquiva sempre que for um objeto de verdade, novo ou antigo.
        db.transaction(() => {
          let perfilAtualBruto = null;
          try { perfilAtualBruto = JSON.parse(conta.progresso); } catch { perfilAtualBruto = null; }
          if (perfilAtualBruto && typeof perfilAtualBruto === 'object')
            stmt.upsertLegadoMigracao.run({
              token: 'sync-perfil-sobrescrito:' + registro.username_key + ':' + Date.now(),
              perfil: conta.progresso });
          stmt.atualizarProgresso.run({ key: registro.username_key,
            progresso: JSON.stringify(dados.perfil), agora });
        })();
        return enviarJson(res, 200, { ok: true,
          hash: hashPerfilTexto(JSON.stringify(dados.perfil)), atualizadoEm: agora });
      }
      return enviarJson(res, 405, { ok: false, erro: 'Método não permitido.' });
    }
    if (rota === '/api/eu') {
      if (req.method !== 'GET') return enviarJson(res, 405, { ok: false, erro: 'Método não permitido.' });
      const s = sessaoValida(tokenBearer(req));
      if (!s) return enviarJson(res, 401, { ok: false, erro: 'Sessão expirada. Entre de novo.' });
      return enviarJson(res, 200, { ok: true, username: s.username, expiraEm: s.expira });
    }

    if (rota === '/api/perfil') {
      const s = sessaoValida(tokenBearer(req));
      if (!s) return enviarJson(res, 401, { ok: false, erro: 'Sessão expirada. Entre de novo.' });
      if (req.method === 'GET') {
        const conta = stmt.buscarConta.get(s.key);
        if (!conta) return enviarJson(res, 401, { ok: false, erro: 'Conta não encontrada. Entre de novo.' });
        let salvo = null;
        try { salvo = JSON.parse(conta.progresso); } catch { salvo = null; }
        if (ehPerfilNovo(salvo)) return enviarJson(res, 200, { ok: true, perfil: salvo });
        // Nada salvo no formato novo. Se existe progresso do servidor antigo,
        // ele volta como `legado` (não é apagado nem escondido).
        const legado = (salvo && typeof salvo === 'object') ? salvo : null;
        return enviarJson(res, 200, legado ? { ok: true, perfil: null, legado } : { ok: true, perfil: null });
      }
      if (req.method === 'PUT') {
        if (perfilLimitado(s.key))
          return enviarJson(res, 429, { ok: false, erro: 'Salvando rápido demais. Espera um pouquinho.' });
        let dados;
        try { dados = await lerJson(req, PERFIL_MAX_BYTES + 64 * 1024); }
        catch (e) {
          return enviarJson(res, e.status === 413 ? 413 : 400,
            { ok: false, erro: e.status === 413
              ? `Progresso grande demais: o limite é ${Math.round(PERFIL_MAX_BYTES / 1024)} KB.`
              : 'Pedido inválido.' });
        }
        if (!dados || typeof dados !== 'object' || !('perfil' in dados))
          return enviarJson(res, 400, { ok: false, erro: 'Pedido inválido: envie { "perfil": { ... } }.' });
        const invalido = validarPerfil(dados.perfil);
        if (invalido) return enviarJson(res, 400, { ok: false, erro: invalido });
        const conta = stmt.buscarConta.get(s.key);
        if (!conta) return enviarJson(res, 401, { ok: false, erro: 'Conta não encontrada. Entre de novo.' });
        const agora = new Date().toISOString();
        db.transaction(() => {
          // Antes de sobrescrever progresso do servidor antigo, arquiva ele
          // na tabela legados — a conta nunca perde o que já tinha.
          let atual = null;
          try { atual = JSON.parse(conta.progresso); } catch { atual = null; }
          if (atual && typeof atual === 'object' && !ehPerfilNovo(atual))
            stmt.arquivarLegado.run({ token: 'conta:' + s.key, perfil: conta.progresso });
          stmt.atualizarProgresso.run({ key: s.key, progresso: JSON.stringify(dados.perfil), agora });
        })();
        agendarSync(s.key);
        return enviarJson(res, 200, { ok: true, atualizadoEm: agora });
      }
      return enviarJson(res, 405, { ok: false, erro: 'Método não permitido.' });
    }

    if (rota === '/api/logout') {
      if (req.method !== 'POST') return enviarJson(res, 405, { ok: false, erro: 'Método não permitido.' });
      encerrarSessao(tokenBearer(req)); // sair revoga de verdade, no banco
      try {
        const dados = await lerJson(req, 4096);
        if (dados && typeof dados.session === 'string') encerrarSessao(dados.session);
      } catch { /* logout sem corpo válido continua valendo */ }
      return enviarJson(res, 200, { ok: true });
    }

    if (rota === '/api/cadastro' || rota === '/api/login') {
      if (req.method !== 'POST') return enviarJson(res, 405, { ok: false, erro: 'Método não permitido.' });
      if (authLimitado(ipDoPedido(req)))
        return enviarJson(res, 429, { ok: false, erro: 'Muitas tentativas. Espere alguns minutos e tente de novo.' });
      let dados;
      try { dados = await lerJson(req, 4096); }
      catch (e) {
        return enviarJson(res, e.status === 413 ? 413 : 400,
          { ok: false, erro: e.status === 413 ? 'Pedido grande demais.' : 'Pedido inválido.' });
      }
      const username = typeof dados.username === 'string' ? dados.username.trim() : '';
      const password = dados.password;
      const invalido = validarCredenciais(username, password);
      if (invalido) return enviarJson(res, 400, { ok: false, erro: invalido });
      const key = username.toLowerCase();

      if (rota === '/api/cadastro') {
        if (stmt.buscarConta.get(key))
          return enviarJson(res, 409, { ok: false, erro: 'Esse nome de usuário já existe. Escolha outro ou faça login.' });
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = await hashSenha(password, salt);
        try {
          stmt.inserirConta.run({ key, username, salt, hash, agora: new Date().toISOString() });
        } catch (e) {
          if (String(e.message).includes('UNIQUE'))
            return enviarJson(res, 409, { ok: false, erro: 'Esse nome de usuário já existe. Escolha outro ou faça login.' });
          throw e;
        }
        return enviarJson(res, 201, { ok: true, username, session: criarSessao(key, username), expiraEm: Date.now() + SESSAO_MS });
      }

      // login: roda o scrypt mesmo se o usuário não existe, pra não vazar quem tem conta
      let conta = stmt.buscarConta.get(key);
      const pedidoSync = req.headers['x-masmorras-sync'] === '1';
      if (!conta && !pedidoSync) {
        // conta só existe no global? traz ela pra cá com o progresso
        try { conta = await importarContaDoGlobal(username, password); }
        catch (e) { console.log('[sync] importar ' + key + ': ' + e.message); }
      }
      const hash = await hashSenha(password, conta ? conta.salt : DUMMY_SALT);
      const esperado = Buffer.from(conta ? conta.hash : DUMMY_HASH, 'hex');
      const obtido = Buffer.from(hash, 'hex');
      let ok = !!conta && esperado.length === obtido.length && crypto.timingSafeEqual(esperado, obtido);
      if (!ok && conta && !pedidoSync && SERVIDOR_GLOBAL !== '0' &&
          stmtSync.buscarLigacao.get(key)) {
        // conta ligada que nasceu pelo passe de entrada (senha local
        // aleatória) ou senha trocada no global: confere lá e, se a
        // senha é a do global, atualiza o hash daqui
        try {
          const confere = await fetchGlobal('/api/login', { method: 'POST',
            body: JSON.stringify({ username, password }) });
          if (confere.dados.ok) {
            const salt = crypto.randomBytes(16).toString('hex');
            stmt.atualizarSenha.run({ key, salt,
              hash: await hashSenha(password, salt),
              agora: new Date().toISOString() });
            conta = stmt.buscarConta.get(key);
            ok = true;
          }
        } catch (e) { console.log('[ticket] conferir senha ' + key + ': ' + e.message); }
      }
      if (!ok) return enviarJson(res, 401, { ok: false, erro: 'Usuário ou senha incorretos.' });
      if (!pedidoSync) {
        // liga/reconcilia com o global sem travar a entrada se ele cair
        try {
          await ligarContaAoGlobal(username, password);
          if (stmtSync.buscarLigacao.get(key)) await sincronizarConta(key);
        } catch (e) { console.log('[sync] login ' + key + ': ' + e.message); }
      }
      const ligacao = stmtSync.buscarLigacao.get(key);
      const avisoSync = ligacao && ligacao.aviso ? ligacao.aviso : null;
      if (avisoSync) stmtSync.consumirAviso.run({ key });
      return enviarJson(res, 200, { ok: true, username: conta.username,
        session: criarSessao(key, conta.username), expiraEm: Date.now() + SESSAO_MS,
        sincronizacao: { ligado: !!ligacao, aviso: avisoSync } });
    }

    return enviarJson(res, 404, { ok: false, erro: 'Rota não encontrada.' });
  } catch (e) {
    console.error('Erro na API:', e.message);
    if (!res.headersSent) enviarJson(res, 500, { ok: false, erro: 'Erro no servidor. Tente de novo.' });
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

/* ---------------------------------------------- estático: gzip + ETag/304
 * O cliente é um arquivo só e pesado (index.html ~716K, online.js ~152K).
 * Sem compressão isso levava 5,9-6,8 s pelo túnel — o /saude responde em
 * 0,45 s, então o gargalo era o peso, não a rede. Aqui o arquivo é lido uma
 * vez, guardado em memória já gzipado e carimbado com ETag: a primeira
 * carga cai ~73% e a recarga vira um 304 vazio.
 *
 * Cache invalida por mtime+tamanho (editou o arquivo, a próxima resposta já
 * é a nova). Áudio e imagem não comprimem (já são formatos comprimidos) e
 * arquivo grande demais não entra em memória — vai direto do disco. */
const COMPRIMIVEL = /^(text\/|application\/(json|javascript)|image\/svg)/;
const GZIP_MIN_BYTES = 1024;          // abaixo disso o cabeçalho não compensa
const CACHE_MAX_BYTES = 4 * 1024 * 1024; // teto por arquivo (notebook de 4 GB)
const estaticoCache = new Map();      // caminho -> { mtimeMs, size, mime, etag, dados, gz }

function lerEstatico(completo, cb) {
  fs.stat(completo, (err, st) => {
    if (err || !st.isFile()) return cb(err || new Error('não é arquivo'));
    const emCache = estaticoCache.get(completo);
    if (emCache && emCache.mtimeMs === st.mtimeMs && emCache.size === st.size)
      return cb(null, emCache);
    if (st.size > CACHE_MAX_BYTES) {
      return fs.readFile(completo, (e2, dados) => {
        if (e2) return cb(e2);
        cb(null, { mtimeMs: st.mtimeMs, size: st.size, dados, gz: null, etag: null,
          mime: MIME[path.extname(completo).toLowerCase()] || 'application/octet-stream' });
      });
    }
    fs.readFile(completo, (e2, dados) => {
      if (e2) return cb(e2);
      const mime = MIME[path.extname(completo).toLowerCase()] || 'application/octet-stream';
      const etag = '"' + crypto.createHash('sha1').update(dados).digest('base64').slice(0, 22) + '"';
      const entrada = { mtimeMs: st.mtimeMs, size: st.size, mime, etag, dados, gz: null };
      if (COMPRIMIVEL.test(mime) && dados.length >= GZIP_MIN_BYTES) {
        zlib.gzip(dados, { level: zlib.constants.Z_BEST_COMPRESSION }, (e3, gz) => {
          if (!e3 && gz.length < dados.length) entrada.gz = gz;
          estaticoCache.set(completo, entrada);
          cb(null, entrada);
        });
        return;
      }
      estaticoCache.set(completo, entrada);
      cb(null, entrada);
    });
  });
}

function aceitaGzip(req) {
  const ae = req.headers['accept-encoding'];
  return typeof ae === 'string' && /\bgzip\b/.test(ae);
}


/* Servidor local sem adivinhar IP (Caio, 2026-12-20): ao subir, o
 * servidor anuncia os endereços da rede de casa no console; e quem já
 * está na rede (host local/privado) pode pedir a lista em
 * GET /api/rede-local pra tela mostrar o endereço de compartilhar.
 * Pedido vindo pelo túnel (Host público) NÃO recebe: o IP da rede de
 * casa não é assunto da internet. */
function ehIpPrivadoOuLocal(ip) {
  const v = String(ip || '').replace(/^::ffff:/, '');
  if (v === '::1' || v === 'localhost') return true;
  const m = /^(\d{1,3})\.(\d{1,3})\./.exec(v);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 10 || a === 127 || (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127);
}
function ipsRedeLocal() {
  const lista = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces || []) {
      if (iface.family === 'IPv4' && !iface.internal &&
          ehIpPrivadoOuLocal(iface.address))
        lista.push(iface.address);
    }
  }
  // MASMORRAS_IP força o endereço anunciado (rede estranha/teste)
  if (process.env.MASMORRAS_IP && ehIpPrivadoOuLocal(process.env.MASMORRAS_IP))
    lista.push(process.env.MASMORRAS_IP);
  return [...new Set(lista)];
}
function enderecosRedeLocal() {
  return ipsRedeLocal().map(ip => `http://${ip}:${PORT}/`);
}

/* Descoberta automática na rede (Caio, 2026-12-20): "o jogo n deveria
 * ja detectar quem ta mesma rede e conectalos sozinho n?"
 * O que o navegador permite de verdade: página https NÃO sonda a rede
 * de casa (mixed content + Private Network Access), e navegador nenhum
 * escuta broadcast/mDNS por JavaScript. Então a descoberta mora no
 * servidor, em duas frentes sem dependência nova:
 *  1) mDNS (dgram puro): o servidor responde pelo nome fixo
 *     masmorras.local na rede — Windows/macOS/iOS e Linux com Avahi
 *     resolvem .local sem instalar nada; Android/Chrome em geral NÃO
 *     resolve .local, por isso o endereço com IP continua na tela.
 *     Se outro servidor já usa o nome, este vira masmorras-2.local etc.
 *  2) Broadcast UDP entre servidores: cada servidor anuncia presença
 *     na rede e escuta os outros; quem já abriu um servidor local vê
 *     os vizinhos na tela (via /api/rede-local, que segue 403 pro
 *     túnel — IP da casa não vaza pra internet).
 * DESCOBERTA=0 desliga os dois (testes/ambientes sem rede). */
const DESCOBERTA_LIGADA = process.env.DESCOBERTA !== '0';
const MDNS_PORTA = Number(process.env.MDNS_PORT || 5353);
const MDNS_GRUPO = '224.0.0.251';
const BROADCAST_PORTA = Number(process.env.DESCOBERTA_PORT || 48090);
const descobertaId = crypto.randomBytes(6).toString('hex');
let nomeLocalBase = 'masmorras';
let nomeLocalSufixo = 1;
const nomeLocal = () =>
  (nomeLocalSufixo > 1 ? `${nomeLocalBase}-${nomeLocalSufixo}` : nomeLocalBase) + '.local';
const vizinhosRede = new Map(); // id -> { nome, endereco, jogadores, vistoEm }
function vizinhosAtivos() {
  const agora = Date.now();
  const lista = [];
  for (const [id, v] of vizinhosRede) {
    if (agora - v.vistoEm > 16000) { vizinhosRede.delete(id); continue; }
    lista.push({ nome: v.nome, endereco: v.endereco, jogadores: v.jogadores });
  }
  return lista;
}
/* --- mDNS mínimo: só o que o jogo precisa (A, PTR, SRV, TXT) --- */
function mdnsCodificarNome(nome) {
  const partes = [];
  for (const rotulo of String(nome).replace(/\.$/, '').split('.')) {
    const b = Buffer.from(rotulo, 'utf8');
    partes.push(Buffer.from([b.length]), b);
  }
  partes.push(Buffer.from([0]));
  return Buffer.concat(partes);
}
function mdnsLerNome(buf, offset) {
  const rotulos = [];
  let pos = offset, fim = null, saltos = 0;
  while (pos < buf.length && saltos < 10) {
    const len = buf[pos];
    if (len === 0) { if (fim === null) fim = pos + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (fim === null) fim = pos + 2;
      pos = ((len & 0x3f) << 8) | buf[pos + 1];
      saltos++; continue;
    }
    rotulos.push(buf.toString('utf8', pos + 1, pos + 1 + len));
    pos += 1 + len;
  }
  return { nome: rotulos.join('.').toLowerCase(), fim: fim === null ? pos : fim };
}
function mdnsRegistro(nome, tipo, ttl, dados, cacheFlush) {
  const cab = Buffer.alloc(10);
  cab.writeUInt16BE(tipo, 0);
  cab.writeUInt16BE(cacheFlush ? 0x8001 : 1, 2); // classe IN (+flush)
  cab.writeUInt32BE(ttl, 4);
  cab.writeUInt16BE(dados.length, 8);
  return Buffer.concat([mdnsCodificarNome(nome), cab, dados]);
}
function mdnsResposta() {
  const ips = ipsRedeLocal();
  const registros = [];
  const instancia = `Masmorras Online._masmorras._tcp.local`;
  for (const ip of ips)
    registros.push(mdnsRegistro(nomeLocal(), 1, 120,
      Buffer.from(ip.split('.').map(Number)), true));
  registros.push(mdnsRegistro('_masmorras._tcp.local', 12, 120,
    mdnsCodificarNome(instancia), false));
  const srv = Buffer.alloc(6);
  srv.writeUInt16BE(0, 0); srv.writeUInt16BE(0, 2); srv.writeUInt16BE(PORT, 4);
  registros.push(mdnsRegistro(instancia, 33, 120,
    Buffer.concat([srv, mdnsCodificarNome(nomeLocal())]), true));
  const txt = Buffer.from('jogo=masmorras-online');
  registros.push(mdnsRegistro(instancia, 16, 120,
    Buffer.concat([Buffer.from([txt.length]), txt]), true));
  const cab = Buffer.alloc(12);
  cab.writeUInt16BE(0x8400, 2); // resposta autoritativa
  cab.writeUInt16BE(registros.length, 6);
  return Buffer.concat([cab, ...registros]);
}
let mdnsSocket = null;
function mdnsAnunciar() {
  if (!mdnsSocket || !ipsRedeLocal().length) return;
  try { mdnsSocket.send(mdnsResposta(), MDNS_PORTA, MDNS_GRUPO); } catch {}
}
function iniciarMdns() {
  if (!DESCOBERTA_LIGADA) return;
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  mdnsSocket = sock;
  sock.on('error', e => {
    console.log('[rede local] nome ' + nomeLocal() + ' indisponível (' +
      e.code + '); endereço com IP continua valendo.');
    try { sock.close(); } catch {}
    if (mdnsSocket === sock) mdnsSocket = null;
  });
  sock.on('message', (msg, rinfo) => {
    try {
      if (msg.length < 12) return;
      const flags = msg.readUInt16BE(2);
      const ehResposta = !!(flags & 0x8000);
      const perguntas = msg.readUInt16BE(4);
      const respostas = msg.readUInt16BE(6);
      let pos = 12;
      const pedidos = [];
      for (let i = 0; i < perguntas && pos < msg.length; i++) {
        const { nome, fim } = mdnsLerNome(msg, pos);
        if (fim + 4 > msg.length) return;
        pedidos.push({ nome, tipo: msg.readUInt16BE(fim),
          unicast: !!(msg.readUInt16BE(fim + 2) & 0x8000) });
        pos = fim + 4;
      }
      if (ehResposta) {
        // conflito: outro servidor já responde pelo nosso nome com IP
        // que não é nosso -> vira masmorras-2.local (e assim por diante)
        for (let i = 0; i < respostas && pos < msg.length; i++) {
          const { nome, fim } = mdnsLerNome(msg, pos);
          if (fim + 10 > msg.length) return;
          const tipo = msg.readUInt16BE(fim);
          const tam = msg.readUInt16BE(fim + 8);
          const dados = msg.subarray(fim + 10, fim + 10 + tam);
          if (nome === nomeLocal() && tipo === 1 && tam === 4) {
            const ip = [...dados].join('.');
            if (!ipsRedeLocal().includes(ip) && nomeLocalSufixo < 20) {
              nomeLocalSufixo++;
              console.log('[rede local] nome ocupado na rede; este ' +
                'servidor agora é ' + nomeLocal());
              setTimeout(mdnsAnunciar, 300).unref();
            }
          }
          pos = fim + 10 + tam;
        }
        return;
      }
      const meu = nomeLocal();
      const interessa = pedidos.some(p =>
        (p.nome === meu && (p.tipo === 1 || p.tipo === 255)) ||
        (p.nome === '_masmorras._tcp.local' && (p.tipo === 12 || p.tipo === 255)) ||
        (p.nome.endsWith('._masmorras._tcp.local') &&
          (p.tipo === 33 || p.tipo === 16 || p.tipo === 255)));
      if (!interessa || !ipsRedeLocal().length) return;
      const querUnicast = rinfo.port !== MDNS_PORTA ||
        pedidos.some(p => p.unicast);
      const resp = mdnsResposta();
      if (querUnicast) sock.send(resp, rinfo.port, rinfo.address);
      else sock.send(resp, MDNS_PORTA, MDNS_GRUPO);
    } catch { /* pacote estranho na rede: ignora */ }
  });
  sock.bind(MDNS_PORTA, () => {
    try { sock.setMulticastTTL(255); sock.setMulticastLoopback(true); } catch {}
    for (const ip of ipsRedeLocal()) {
      try { sock.addMembership(MDNS_GRUPO, ip); } catch {}
    }
    mdnsAnunciar();
    setTimeout(mdnsAnunciar, 1000).unref();
  });
  setInterval(mdnsAnunciar, 60000).unref();
}
/* --- broadcast entre servidores: quem mais está nesta rede --- */
let broadcastSocket = null;
function iniciarBroadcast() {
  if (!DESCOBERTA_LIGADA) return;
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  broadcastSocket = sock;
  sock.on('error', () => { try { sock.close(); } catch {} });
  sock.on('message', (msg, rinfo) => {
    try {
      const d = JSON.parse(msg.toString('utf8'));
      if (!d || d.jogo !== 'masmorras-online' || d.id === descobertaId) return;
      if (!ehIpPrivadoOuLocal(rinfo.address)) return;
      const porta = Number(d.porta);
      if (!(porta > 0 && porta < 65536)) return;
      vizinhosRede.set(String(d.id).slice(0, 32), {
        nome: String(d.nome || 'Servidor na rede').slice(0, 40),
        endereco: `http://${rinfo.address}:${porta}/`,
        jogadores: Number(d.jogadores) || 0,
        vistoEm: Date.now(),
      });
    } catch { /* não é anúncio do jogo */ }
  });
  sock.bind(BROADCAST_PORTA, () => {
    try { sock.setBroadcast(true); } catch {}
    const anunciar = () => {
      const pacote = Buffer.from(JSON.stringify({
        jogo: 'masmorras-online', id: descobertaId,
        nome: os.hostname(), porta: PORT,
        jogadores: typeof jogadores !== 'undefined' ? jogadores.size : 0,
      }));
      const destinos = new Set(['255.255.255.255']);
      for (const ip of ipsRedeLocal()) {
        const p = ip.split('.'); p[3] = '255';
        destinos.add(p.join('.'));
      }
      for (const destino of destinos)
        try { sock.send(pacote, BROADCAST_PORTA, destino); } catch {}
    };
    anunciar();
    setInterval(anunciar, 5000).unref();
  });
}
function pedidoEhDaRedeLocal(req) {
  const host = String(req.headers.host || '').split(':')[0].toLowerCase();
  const hostLocal = host === 'localhost' || host.endsWith('.local') ||
    ehIpPrivadoOuLocal(host);
  return hostLocal && ehIpPrivadoOuLocal(req.socket.remoteAddress);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  // Servidor local na rede de casa (Caio, 2026-12-20): a página pode
  // estar em outra origem (oficial ou outro aparelho) e trocar pra cá
  // nas configs. CORS libera a API; autenticação continua por token
  // no header, sem cookie, então liberar origem não vaza sessão.
  if (url.pathname.startsWith('/api/') || url.pathname === '/saude') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  }
  if (url.pathname === '/api/rede-local') {
    if (!pedidoEhDaRedeLocal(req))
      return enviarJson(res, 403, { ok: false,
        erro: 'Endereço da rede local só pra quem já está nela.' });
    return enviarJson(res, 200, { ok: true, porta: PORT,
      nomeLocal: nomeLocal(),
      enderecoNome: `http://${nomeLocal()}:${PORT}/`,
      enderecos: enderecosRedeLocal(),
      vizinhos: vizinhosAtivos() });
  }
  if (url.pathname.startsWith('/api/')) { tratarApi(req, res, url); return; }
  if (url.pathname === '/saude') {
    return enviarJson(res, 200, { ok: true, servico: 'rpg-masmorras-online',
      jogadores: jogadores.size, times: times.size, instancias: instancias.size,
      redes: typeof salasRede !== 'undefined' ? salasRede.size : 0,
      duelos: duelos.size,
      uptime: Math.round(process.uptime()) });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('método não permitido');
  }
  let arquivo;
  try { arquivo = decodeURIComponent(url.pathname === '/' ? 'index.html' : url.pathname.slice(1)); }
  catch { res.writeHead(400); return res.end('pedido inválido'); }
  arquivo = path.normalize(arquivo).replace(/^(\.\.[/\\])+/, '');
  const completo = path.join(PUBLIC_DIR, arquivo);
  if (!completo.startsWith(PUBLIC_DIR + path.sep) && completo !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('proibido');
  }
  lerEstatico(completo, (err, f) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      return res.end('não encontrado');
    }
    const cab = { 'Content-Type': f.mime, 'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff' };
    if (f.etag) {
      cab.ETag = f.etag;
      // recarga do jogador: mesmo ETag = 304 vazio, sem reenviar 716K
      const seNenhum = req.headers['if-none-match'];
      if (seNenhum && seNenhum.split(',').some(t => t.trim() === f.etag)) {
        res.writeHead(304, cab);
        return res.end();
      }
    }
    const usarGz = f.gz && aceitaGzip(req);
    const corpo = usarGz ? f.gz : f.dados;
    if (f.gz) cab.Vary = 'Accept-Encoding';
    if (usarGz) cab['Content-Encoding'] = 'gzip';
    cab['Content-Length'] = corpo.length;
    res.writeHead(200, cab);
    res.end(req.method === 'HEAD' ? undefined : corpo);
  });
});

// -------------------------------------------------------------- WebSocket
/* Estado em memória (não vai pro banco): quem está online, times e
 * instâncias. Reiniciar o servidor derruba todo mundo pro login/lobby —
 * progresso continua salvo na conta. */
const jogadores = new Map();   // token (usuário minúsculo) -> jogador
const times = new Map();       // timeId -> { id, membros:Set<token>, instanciaId }
const instancias = new Map();  // instanciaId -> { id, destino, seed, hostToken, membros:Map<token,seq>, timeId }
const convites = new Map();    // alvoToken -> { de, deNome, expiraEm }
const conviteCooldown = new Map(); // "de>alvo" -> timestamp até quando não pode convidar de novo
const duelos = new Map();      // dueloId -> { id, a, b, criadoEm } (arena 1x1)
/* Servidor desta rede criado no navegador (Caio, 2026-12-20): chegou
 * numa casa sem servidor instalado, um toque cria a sala daquela rede.
 * O global só APRESENTA: registra quem é o anfitrião, quem entrou e
 * entrega a sinalização WebRTC carimbada — presença de luta, snapshot,
 * dano e ação andam DIRETO entre os aparelhos na Wi-Fi (data channel),
 * com este relay como reserva quando a rede bloqueia ligação direta
 * (isolamento de clientes). Conta/progresso seguem no global, então
 * entrar/sair da sala não muda de página nem pede senha. Rede local é
 * OPCIONAL: quem não entra segue no lobby global, sem ver a sala. */
const salasRede = new Map();   // redeId -> { id, hostToken, hostNome, ipPublico, membros:Set<token>, criadoEm }
const REDE_MAX_JOGADORES = 12; // malha P2P no celular do anfitrião tem teto são
const convitesDuelo = new Map();   // alvoToken -> { de, deNome, expiraEm }
const dueloCooldown = new Map();   // "de>alvo" -> timestamp (anti-spam do duelo)
let seqGlobal = 0;
const novoId = prefixo => prefixo + '_' + crypto.randomBytes(6).toString('hex');

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const numeroFinito = v => (typeof v === 'number' && Number.isFinite(v)) ? v : null;
const PADRAO_CURTO = /^[A-Za-z0-9_:-]{1,40}$/;
function textoCurto(v, padrao) {
  return (typeof v === 'string' && PADRAO_CURTO.test(v)) ? v : padrao;
}
function tamanhoJson(valor) {
  try { return Buffer.byteLength(JSON.stringify(valor), 'utf8'); } catch { return Infinity; }
}
function enviar(jogador, obj) {
  if (jogador && jogador.ws.readyState === WebSocket.OPEN) {
    try { jogador.ws.send(JSON.stringify(obj)); } catch { /* conexão morrendo; o close limpa */ }
  }
}
function aviso(jogador, mensagem) { enviar(jogador, { type: 'aviso', mensagem }); }
function erro(jogador, codigo, mensagem) { enviar(jogador, { type: 'erro', codigo, mensagem }); }

function salaDoJogador(j) {
  if (j.dueloId) return 'duelo';
  if (!j.instanciaId) return 'lobby';
  const inst = instancias.get(j.instanciaId);
  if (!inst) return 'lobby';
  return inst.destino === 'biblioteca' ? 'biblioteca' : 'masmorra:' + inst.destino;
}
function presencaPublica(j) {
  const inst = j.instanciaId ? instancias.get(j.instanciaId) : null;
  const p = { token: j.token, nome: j.nome, x: j.x, y: j.y, sala: salaDoJogador(j),
    ambiente: j.ambiente, nivel: j.nivel, skin: j.skin, timeId: j.timeId,
    instanciaId: j.instanciaId, dueloId: j.dueloId || null, redeId: j.redeId || null,
    host: !!inst && inst.hostToken === j.token, morto: j.morto };
  if (j.direcao !== null) p.direcao = j.direcao;
  if (j.anim) p.anim = j.anim;
  if (j.vx !== null) p.vx = j.vx;
  if (j.vy !== null) p.vy = j.vy;
  // carimbo do emissor: base do buffer de interpolação do cliente
  // (movimento suave sem depender do jitter de chegada)
  if (j.em) p.em = j.em;
  // tropa chamada no lobby: até 8 servos visíveis pros outros (Caio,
  // 2026-12-20). Lista vazia VAI junto: é ela que apaga os fantasmas
  // quando o dono dispensa — omitir deixava a tropa fantasma na tela.
  if (!j.instanciaId && !j.dueloId) p.servos = Array.isArray(j.servos) ? j.servos : [];
  return p;
}
function marcarMudanca(j) {
  // só bumpa a versão se a presença pública realmente mudou (economiza broadcast)
  const retrato = JSON.stringify(presencaPublica(j));
  if (retrato !== j.retrato) { j.retrato = retrato; j.versao++; }
}
/* Quem enxerga quem: no lobby, todo mundo que está no lobby; numa instância,
 * só os membros dela. O broadcast (tick de 100 ms) manda pra cada um apenas
 * quem mudou desde o último envio + quem saiu do campo de visão. */
function visiveisPara(j) {
  const lista = [];
  if (j.dueloId) {
    // arena de duelo: cada um só enxerga o oponente (espectador fora do escopo)
    const duelo = duelos.get(j.dueloId);
    if (duelo) {
      const outro = jogadores.get(duelo.a === j.token ? duelo.b : duelo.a);
      if (outro) lista.push(outro);
    }
  } else if (j.instanciaId) {
    const inst = instancias.get(j.instanciaId);
    if (inst) for (const token of inst.membros.keys()) {
      if (token === j.token) continue;
      const outro = jogadores.get(token);
      if (outro) lista.push(outro);
    }
  } else {
    for (const outro of jogadores.values())
      if (outro !== j && !outro.instanciaId && !outro.dueloId &&
          (outro.redeId || null) === (j.redeId || null)) lista.push(outro);
  }
  return lista;
}
function broadcastPresenca() {
  for (const j of jogadores.values()) {
    const visiveis = visiveisPara(j);
    const tokensVisiveis = new Set(visiveis.map(o => o.token));
    const mudaram = visiveis.filter(o => j.enviadas.get(o.token) !== o.versao);
    const removidos = [...j.enviadas.keys()].filter(t => !tokensVisiveis.has(t));
    if (!mudaram.length && !removidos.length) continue;
    enviar(j, { type: 'presenca', jogadores: mudaram.map(presencaPublica), removidos });
    for (const o of mudaram) j.enviadas.set(o.token, o.versao);
    for (const t of removidos) j.enviadas.delete(t);
  }
}

// ------------------------------------------------------------------- time
function timeDoJogador(j) { return j.timeId ? times.get(j.timeId) || null : null; }
function membrosDoTime(time) {
  return [...time.membros].map(t => jogadores.get(t)).filter(Boolean);
}
function enviarEstadoTime(j) {
  const time = timeDoJogador(j);
  if (!time) return enviar(j, { type: 'time', timeId: null, membros: [] });
  enviar(j, { type: 'time', timeId: time.id,
    membros: membrosDoTime(time).map(m => ({ token: m.token, nome: m.nome, nivel: m.nivel,
      skin: m.skin, sala: salaDoJogador(m), instanciaId: m.instanciaId, morto: m.morto })) });
}
function avisarTime(time) { for (const m of membrosDoTime(time)) enviarEstadoTime(m); }

function sairDoTime(j, motivo) {
  const time = timeDoJogador(j);
  j.timeId = null;
  marcarMudanca(j);
  if (!time) return false;
  time.membros.delete(j.token);
  const restantes = membrosDoTime(time);
  if (restantes.length <= 1) { // sobrou um (ou ninguém): o time se desfaz
    times.delete(time.id);
    for (const m of restantes) {
      m.timeId = null; marcarMudanca(m);
      aviso(m, motivo || `${j.nome} saiu e o time se desfez, recruta.`);
      enviarEstadoTime(m);
    }
  } else {
    for (const m of restantes) aviso(m, motivo || `${j.nome} saiu do time.`);
    avisarTime(time);
  }
  enviarEstadoTime(j);
  return true;
}

function convidar(de, alvoToken) {
  const alvo = jogadores.get(String(alvoToken || '').toLowerCase());
  if (!alvo || alvo === de) return aviso(de, 'Esse recruta não está online, ou é você mesmo.');
  if ((de.redeId || null) !== (alvo.redeId || null))
    return aviso(de, `${alvo.nome} tá em outro servidor, recruta. Time só com quem tá no mesmo lobby que você.`);
  if (de.instanciaId || alvo.instanciaId || de.dueloId || alvo.dueloId)
    return aviso(de, 'Convite de time é no lobby, recruta. Chega lá e clica no personagem dele.');
  if (de.timeId && de.timeId === alvo.timeId)
    return aviso(de, `${alvo.nome} já é do teu time.`);
  const timeDe = timeDoJogador(de), timeAlvo = timeDoJogador(alvo);
  if (timeDe && timeAlvo)
    return aviso(de, `${alvo.nome} já tem time e você também. Um de vocês sai do time primeiro.`);
  const time = timeDe || timeAlvo;
  if (time && time.membros.size >= MAX_TIME)
    return aviso(de, timeDe ? `Teu time já tá cheio (${MAX_TIME} recrutas).`
                            : `O time de ${alvo.nome} já tá cheio (${MAX_TIME} recrutas).`);
  const chaveCd = de.token + '>' + alvo.token;
  if (Date.now() < (conviteCooldown.get(chaveCd) || 0))
    return aviso(de, `Espera um pouco pra convidar ${alvo.nome} de novo, recruta. Sem spam.`);
  const pendente = convites.get(alvo.token);
  if (pendente && pendente.expiraEm > Date.now())
    return aviso(de, `${alvo.nome} já tem um convite pendente. Espera ele responder.`);
  conviteCooldown.set(chaveCd, Date.now() + CONVITE_COOLDOWN_MS);
  convites.set(alvo.token, { de: de.token, deNome: de.nome, expiraEm: Date.now() + CONVITE_TTL_MS });
  enviar(alvo, { type: 'convite', de: de.token, deNome: de.nome, deNivel: de.nivel,
    expiraEmSegundos: Math.round(CONVITE_TTL_MS / 1000) });
  aviso(de, `Convite mandado pra ${alvo.nome}. Se ele aceitar, vira time.`);
}

function responderConvite(j, aceito) {
  const convite = convites.get(j.token);
  if (!convite) return; // aceitar convite inexistente/expirado não forja time
  convites.delete(j.token);
  const de = jogadores.get(convite.de);
  if (convite.expiraEm <= Date.now()) {
    enviar(j, { type: 'conviteFim', motivo: 'expirado' });
    if (de) aviso(de, `${j.nome} demorou e o convite expirou.`);
    return aviso(j, 'Esse convite já expirou, recruta.');
  }
  if (!aceito) {
    enviar(j, { type: 'conviteFim', motivo: 'recusado' });
    if (de) aviso(de, `${j.nome} recusou o convite. Sem mágoa, recruta.`);
    return;
  }
  if (!de) {
    enviar(j, { type: 'conviteFim', motivo: 'cancelado' });
    return aviso(j, 'Quem te convidou desconectou, recruta.');
  }
  // revalida tudo no aceite: estado pode ter mudado enquanto o convite esperava
  if (de.instanciaId || j.instanciaId || de.dueloId || j.dueloId) {
    enviar(j, { type: 'conviteFim', motivo: 'cancelado' });
    return aviso(j, 'Convite de time só vale com os dois no lobby, recruta.');
  }
  const timeDe = timeDoJogador(de), timeJ = timeDoJogador(j);
  if ((timeDe && timeJ && timeDe !== timeJ) || (timeDe && timeDe === timeJ)) {
    enviar(j, { type: 'conviteFim', motivo: 'cancelado' });
    return aviso(j, 'Esse convite não vale mais, recruta.');
  }
  const time = timeDe || timeJ || { id: novoId('time'), membros: new Set(), instanciaId: null };
  if (time.membros.size >= MAX_TIME) {
    enviar(j, { type: 'conviteFim', motivo: 'cancelado' });
    return aviso(j, `O time já tá cheio (${MAX_TIME} recrutas).`);
  }
  times.set(time.id, time);
  for (const m of [de, j]) { time.membros.add(m.token); m.timeId = time.id; marcarMudanca(m); }
  enviar(j, { type: 'conviteFim', motivo: 'aceito' });
  avisarTime(time);
  aviso(de, `${j.nome} aceitou. Agora é time, recruta.`);
  aviso(j, `Você entrou pro time de ${de.nome}. Portal puxa todo mundo junto.`);
}

function expirarConvites() {
  const t = Date.now();
  for (const [alvoToken, convite] of convites) {
    if (convite.expiraEm > t) continue;
    convites.delete(alvoToken);
    const alvo = jogadores.get(alvoToken), de = jogadores.get(convite.de);
    if (alvo) { enviar(alvo, { type: 'conviteFim', motivo: 'expirado' }); aviso(alvo, 'O convite expirou, recruta.'); }
    if (de) aviso(de, `${alvo ? alvo.nome : 'O recruta'} demorou e o convite expirou.`);
  }
}

// ------------------------------------------------------------------ duelo
/* Duelo 1x1: convite pelo cartão do jogador no lobby (aceitar/recusar,
 * expira ~30 s, cooldown anti-spam igual ao de time). Aceito, os dois vão
 * pra uma ARENA separada: presença só um do outro, relay de dano/ação só
 * entre os dois. O servidor não simula a luta — valida convite/aceite/
 * pertencimento e DECIDE o fim: quem declara morte/desiste/desconecta
 * perde; o outro é anunciado vencedor e os dois voltam ao lobby. Nada de
 * loot/progresso em jogo: é duelo, não masmorra. */
function cancelarConvitesDueloDe(j, motivoTexto) {
  if (convitesDuelo.delete(j.token))
    enviar(j, { type: 'conviteDueloFim', motivo: 'cancelado' });
  for (const [alvoToken, convite] of [...convitesDuelo.entries()]) {
    if (convite.de !== j.token) continue;
    convitesDuelo.delete(alvoToken);
    const alvo = jogadores.get(alvoToken);
    if (alvo) {
      enviar(alvo, { type: 'conviteDueloFim', motivo: 'cancelado' });
      if (motivoTexto) aviso(alvo, motivoTexto);
    }
  }
}
function convidarDuelo(de, alvoToken) {
  const alvo = jogadores.get(String(alvoToken || '').toLowerCase());
  if (!alvo || alvo === de) return aviso(de, 'Esse recruta não está online, ou é você mesmo.');
  if ((de.redeId || null) !== (alvo.redeId || null))
    return aviso(de, `${alvo.nome} tá em outro servidor, recruta. Duelo só com quem tá no mesmo lobby que você.`);
  if (de.instanciaId || alvo.instanciaId || de.dueloId || alvo.dueloId)
    return aviso(de, 'Duelo se chama no lobby, recruta, com os dois fora de masmorra e de outra arena.');
  const chaveCd = de.token + '>' + alvo.token;
  if (Date.now() < (dueloCooldown.get(chaveCd) || 0))
    return aviso(de, `Espera um pouco pra chamar ${alvo.nome} pra duelo de novo, recruta. Sem spam.`);
  const pendente = convitesDuelo.get(alvo.token);
  if (pendente && pendente.expiraEm > Date.now())
    return aviso(de, `${alvo.nome} já tem um chamado de duelo pendente. Espera ele responder.`);
  dueloCooldown.set(chaveCd, Date.now() + DUELO_COOLDOWN_MS);
  convitesDuelo.set(alvo.token, { de: de.token, deNome: de.nome, expiraEm: Date.now() + DUELO_TTL_MS });
  enviar(alvo, { type: 'conviteDuelo', de: de.token, deNome: de.nome, deNivel: de.nivel,
    expiraEmSegundos: Math.round(DUELO_TTL_MS / 1000) });
  aviso(de, `Chamado de duelo mandado pra ${alvo.nome}. Se ele aceitar, é arena, recruta.`);
}
function responderConviteDuelo(j, aceito) {
  const convite = convitesDuelo.get(j.token);
  if (!convite) return; // aceitar convite inexistente/expirado não forja duelo
  convitesDuelo.delete(j.token);
  const de = jogadores.get(convite.de);
  if (convite.expiraEm <= Date.now()) {
    enviar(j, { type: 'conviteDueloFim', motivo: 'expirado' });
    if (de) aviso(de, `${j.nome} demorou e o chamado de duelo expirou.`);
    return aviso(j, 'Esse chamado de duelo já expirou, recruta.');
  }
  if (!aceito) {
    enviar(j, { type: 'conviteDueloFim', motivo: 'recusado' });
    if (de) aviso(de, `${j.nome} recusou o duelo. Sem mágoa, recruta.`);
    return;
  }
  if (!de) {
    enviar(j, { type: 'conviteDueloFim', motivo: 'cancelado' });
    return aviso(j, 'Quem te chamou pro duelo desconectou, recruta.');
  }
  // revalida tudo no aceite: ninguém pode ter entrado em masmorra/duelo
  if (de.instanciaId || j.instanciaId || de.dueloId || j.dueloId) {
    enviar(j, { type: 'conviteDueloFim', motivo: 'cancelado' });
    return aviso(j, 'Duelo só vale com os dois no lobby, recruta.');
  }
  const duelo = { id: novoId('duelo'), a: de.token, b: j.token,
    aNome: de.nome, bNome: j.nome, criadoEm: Date.now() };
  duelos.set(duelo.id, duelo);
  // convites pendentes dos dois (time e duelo) caem: arena não espera lobby
  for (const m of [de, j]) {
    m.dueloId = duelo.id; m.servos = []; // tropa do lobby não vaza pra arena
    m.morto = false;
    convites.delete(m.token);
    cancelarConvitesDueloDe(m, null);
    marcarMudanca(m);
  }
  enviar(j, { type: 'conviteDueloFim', motivo: 'aceito' });
  /* contagem regressiva sincronizada: o servidor marca quando vale lutar;
   * até lá os clientes posicionam os dois e travam movimento/ataque/invocação */
  const servidorEm = Date.now();
  duelo.comecaEm = servidorEm + DUELO_CONTAGEM_MS;
  for (const [m, outro, lado] of [[de, j, 0], [j, de, 1]]) {
    enviar(m, { type: 'dueloInicio', dueloId: duelo.id, lado,
      servidorEm, comecaEm: duelo.comecaEm, contagemMs: DUELO_CONTAGEM_MS,
      oponente: { token: outro.token, nome: outro.nome, nivel: outro.nivel,
                  skin: outro.skin },
      seed: crypto.randomBytes(4).readUInt32LE(0) });
    aviso(m, `Duelo contra ${outro.nome}, recruta. Vida e mana cheias, sem perder loot — que vença o melhor.`);
  }
}
/* Fim do duelo decidido pelo servidor: vencedor/perdedor anunciados pros
 * dois, os dois de volta ao lobby (presença). motivo: morte|desistiu|
 * desconectou|tempo. Idempotente: duelo já encerrado não anuncia de novo. */
function encerrarDuelo(duelo, vencedorToken, motivo) {
  if (!duelo || !duelos.has(duelo.id)) return false;
  duelos.delete(duelo.id);
  const perdedorToken = duelo.a === vencedorToken ? duelo.b : duelo.a;
  const vencedor = jogadores.get(vencedorToken);
  const perdedor = jogadores.get(perdedorToken);
  for (const m of [vencedor, perdedor]) {
    if (!m) continue;
    if (m.dueloId === duelo.id) m.dueloId = null;
    m.morto = false;
    marcarMudanca(m);
    enviar(m, { type: 'dueloFim', dueloId: duelo.id, motivo,
      vencedor: vencedorToken,
      vencedorNome: vencedor ? vencedor.nome
        : (duelo.a === vencedorToken ? duelo.aNome : duelo.bNome),
      perdedor: perdedorToken,
      perdedorNome: perdedor ? perdedor.nome
        : (duelo.a === perdedorToken ? duelo.aNome : duelo.bNome),
      voceVenceu: m.token === vencedorToken });
  }
  return true;
}
function expirarConvitesDuelo() {
  const t = Date.now();
  for (const [alvoToken, convite] of convitesDuelo) {
    if (convite.expiraEm > t) continue;
    convitesDuelo.delete(alvoToken);
    const alvo = jogadores.get(alvoToken), de = jogadores.get(convite.de);
    if (alvo) { enviar(alvo, { type: 'conviteDueloFim', motivo: 'expirado' }); aviso(alvo, 'O chamado de duelo expirou, recruta.'); }
    if (de) aviso(de, `${alvo ? alvo.nome : 'O recruta'} demorou e o chamado de duelo expirou.`);
  }
  // teto de segurança: arena esquecida encerra (quem chamou vence por tempo)
  for (const duelo of [...duelos.values()])
    if (t - duelo.criadoEm > DUELO_MAX_MS) encerrarDuelo(duelo, duelo.a, 'tempo');
}

// ------------------------------------------------------- portal/instância
function entrarNaInstancia(j, inst, puxadoPor) {
  cancelarConvitesDueloDe(j, `${j.nome} entrou no portal e o chamado de duelo caiu.`);
  if (inst.destino === 'demonio') {
    // cada pessoa que entra no salão dele conta passinho(s) de evolução
    // (mais rápido se ela já for mais forte que o nível atual do Rei)
    const rei = evoluirReiDemonio(j.nivel);
    inst.reiNivel = rei.nivel;
    inst.reiSubiu = rei.subiu;
  }
  j.instanciaId = inst.id; j.servos = []; // tropa do lobby não vaza pra masmorra
  j.morto = false;
  inst.membros.set(j.token, ++seqGlobal);
  marcarMudanca(j);
  enviar(j, { type: 'entrouInstancia', instanciaId: inst.id, destino: inst.destino,
    seed: inst.seed, hostToken: inst.hostToken, voceHost: inst.hostToken === j.token,
    reiNivel: inst.reiNivel || null, reiSubiu: !!inst.reiSubiu,
    puxadoPor: puxadoPor || null, membros: [...inst.membros.keys()] });
  for (const token of inst.membros.keys()) {
    if (token === j.token) continue;
    const outro = jogadores.get(token);
    if (outro) enviar(outro, { type: 'membroEntrou', token: j.token, nome: j.nome,
      instanciaId: inst.id, reiNivel: inst.reiNivel || null,
      reiSubiu: !!inst.reiSubiu });
  }
  const time = timeDoJogador(j);
  if (time) avisarTime(time);
}

/* Bastão do host: vai pro membro VIVO mais antigo da instância (espectador
 * não simula masmorra). Sem ninguém vivo, fica com quem já era (morto ou
 * saindo) até alguém renascer/sair — snapshot simplesmente para. */
function passarBastaoHost(inst, motivoTexto) {
  const membros = [...inst.membros.entries()].sort((a, b) => a[1] - b[1])
    .map(([token]) => jogadores.get(token)).filter(Boolean);
  const novo = membros.find(m => !m.morto);
  if (!novo || novo.token === inst.hostToken) return false;
  inst.hostToken = novo.token;
  for (const m of membros) {
    marcarMudanca(m);
    enviar(m, { type: 'host', instanciaId: inst.id, hostToken: inst.hostToken,
      voceHost: m.token === inst.hostToken });
    aviso(m, m.token === inst.hostToken
      ? `Você assumiu a masmorra, recruta. ${motivoTexto}`
      : `${novo.nome} assumiu a masmorra. ${motivoTexto}`);
  }
  return true;
}

function sairDaInstancia(j, motivo) {
  const inst = j.instanciaId ? instancias.get(j.instanciaId) : null;
  j.instanciaId = null;
  j.morto = false;
  marcarMudanca(j);
  if (!inst) return null;
  inst.membros.delete(j.token);
  const restantes = [...inst.membros.keys()].map(t => jogadores.get(t)).filter(Boolean);
  for (const m of restantes)
    enviar(m, { type: 'membroSaiu', token: j.token, nome: j.nome, instanciaId: inst.id, motivo });
  if (!restantes.length) {
    instancias.delete(inst.id);
    const time = inst.timeId ? times.get(inst.timeId) : null;
    if (time && time.instanciaId === inst.id) time.instanciaId = null;
  } else if (inst.hostToken === j.token) {
    // host saiu: o membro vivo mais antigo assume a simulação da masmorra
    passarBastaoHost(inst, 'O host anterior saiu da ida.');
  }
  const time = timeDoJogador(j);
  if (time) avisarTime(time);
  return inst;
}

function usarPortal(j, destino) {
  if (!DESTINOS.includes(destino))
    return erro(j, 'destino_invalido', 'Esse portal não existe, recruta.');
  if (j.dueloId)
    return erro(j, 'em_duelo', 'Você tá na arena de duelo, recruta. Termina ou desiste primeiro.');
  if (j.instanciaId)
    return erro(j, 'ja_em_instancia', 'Você já tá numa masmorra/biblioteca. Volta pro lobby primeiro.');
  const time = timeDoJogador(j);
  // Rejoin: se o time já tem uma ida ativa pra esse destino (ex.: morreu,
  // renasceu no lobby e voltou pelo portal), cai na MESMA instância/seed.
  if (time && time.instanciaId) {
    const ativa = instancias.get(time.instanciaId);
    if (ativa && ativa.destino === destino) {
      entrarNaInstancia(j, ativa, null);
      aviso(j, 'Você voltou pra mesma ida do time, recruta.');
      return;
    }
  }
  const inst = { id: novoId('inst'), destino, seed: crypto.randomBytes(4).readUInt32LE(0),
    hostToken: j.token, membros: new Map(), timeId: time ? time.id : null };
  instancias.set(inst.id, inst);
  if (time) time.instanciaId = inst.id;
  entrarNaInstancia(j, inst, null);
  // O portal puxa o time que está no lobby pra mesma instância.
  // Quem já está em outra instância não é puxado.
  if (time) {
    for (const m of membrosDoTime(time)) {
      if (m === j || m.instanciaId || m.dueloId) continue; // em duelo não é puxado
      entrarNaInstancia(m, inst, j.token);
      aviso(m, `${j.nome} entrou no portal — o time foi junto, recruta.`);
    }
  }
}

// ------------------------------------------------------------------ relay
/* Relay da masmorra: o servidor não simula nada, só carimba quem mandou
 * (de/nome/instanciaId) e entrega pra quem tem direito:
 *   snapshot/drop/inimigoMorto -> só o HOST manda, pros outros membros;
 *   dano                       -> membro manda pro host; host manda pros membros;
 *   acao/morte/respawn         -> pros outros membros;
 *   evento                     -> para:'host' ou para:'todos' (padrão todos).
 * Quem não está na instância não manda nem recebe nada dela. */
function instanciaDoJogador(j) {
  return j.instanciaId ? instancias.get(j.instanciaId) || null : null;
}
function outrosMembros(inst, j) {
  return [...inst.membros.keys()].filter(t => t !== j.token)
    .map(t => jogadores.get(t)).filter(Boolean);
}
function carimbo(j, inst) {
  return { de: j.token, nome: j.nome, instanciaId: inst.id, servidorEm: Date.now() };
}
function dadosValidos(j, msg, limite) {
  if (msg.dados !== undefined && (!msg.dados || typeof msg.dados !== 'object' || Array.isArray(msg.dados))) {
    erro(j, 'mensagem_invalida', 'O campo dados precisa ser um objeto.');
    return false;
  }
  if (tamanhoJson(msg) > limite) {
    erro(j, 'tamanho', 'Mensagem grande demais pra essa ação, recruta.');
    return false;
  }
  return true;
}

/* Relay da arena: só dano/acao/evento/morte entre os dois duelistas,
 * carimbado pelo servidor. morte aqui é declaração de derrota: o servidor
 * encerra e anuncia o vencedor. Snapshot/drop de masmorra não valem. */
function tratarRelayDuelo(j, msg) {
  const duelo = duelos.get(j.dueloId);
  if (!duelo) { j.dueloId = null; return erro(j, 'sem_duelo', 'Você não tá em duelo nenhum, recruta.'); }
  const oponente = jogadores.get(duelo.a === j.token ? duelo.b : duelo.a);
  if (!['dano', 'acao', 'evento', 'morte'].includes(msg.type))
    return erro(j, 'mensagem_invalida', 'Na arena só vale dano, ação, evento e morte, recruta.');
  if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
  if (msg.type !== 'morte' && duelo.comecaEm && Date.now() < duelo.comecaEm - 150)
    return erro(j, 'contagem', 'Calma, recruta: espera o LUTEM da contagem.');
  if (msg.type === 'morte') {
    if (oponente) encerrarDuelo(duelo, oponente.token, 'morte');
    else encerrarDuelo(duelo, j.token, 'desconectou');
    return;
  }
  if (!oponente) return;
  const carimboDuelo = { de: j.token, nome: j.nome, dueloId: duelo.id, servidorEm: Date.now() };
  if (msg.type === 'dano') {
    const quantidade = numeroFinito(msg.quantidade);
    enviar(oponente, { type: 'dano', ...carimboDuelo,
      alvoId: (typeof msg.alvoId === 'string' || typeof msg.alvoId === 'number') ? msg.alvoId : null,
      quantidade: quantidade === null ? null : clamp(quantidade, 0, 100000),
      dados: msg.dados || {} });
  } else if (msg.type === 'acao') {
    enviar(oponente, { type: 'acao', ...carimboDuelo,
      acao: textoCurto(msg.acao, 'acao'), dados: msg.dados || {} });
  } else {
    enviar(oponente, { type: 'evento', ...carimboDuelo,
      evento: textoCurto(msg.evento, 'evento'), dados: msg.dados || {} });
  }
}

/* ------------------------------------------------------------------ voz
 * A call é de áudio DIRETO entre os jogadores (WebRTC). O servidor não
 * ouve, não grava e não repassa áudio nenhum — ele só apresenta um par ao
 * outro (oferta/resposta/candidato ICE) e, principalmente, é quem decide
 * PRA QUEM a apresentação pode ir: só quem está no mesmo time ou é o
 * oponente do mesmo duelo. É aqui que mora o "falar só com o time": o
 * cliente pede, o servidor confere, e o `de` é carimbado (ninguém se passa
 * por outro recruta na call).
 *
 * Decisão de infra (2026-12-20): só STUN, sem TURN. Rede que bloqueia P2P
 * (CGNAT de operadora) não conecta, e o cliente avisa em vez de ficar mudo
 * sem explicação. Dá pra acrescentar TURN depois sem mexer neste relay. */
function podeFalarCom(j, alvo) {
  if (!alvo || alvo === j) return false;
  if (j.dueloId && alvo.dueloId === j.dueloId) return true;
  return !!(j.timeId && alvo.timeId === j.timeId);
}
function tratarVoz(j, msg) {
  const alvo = jogadores.get(textoCurto(msg.para, ''));
  if (!podeFalarCom(j, alvo))
    return erro(j, 'voz_sem_canal',
      'A call é só com teu time ou com teu oponente de duelo, recruta.');
  if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
  enviar(alvo, { type: 'voz', de: j.token, nome: j.nome,
    sinal: textoCurto(msg.sinal, 'sinal'), dados: msg.dados || {} });
}

/* ------------------------------------------------- servidor desta rede
 * Sala criada no navegador do anfitrião. O servidor global guarda só
 * a lista de quem está nela (presença escopada: sala não vê o lobby
 * global e vice-versa) e carimba a sinalização WebRTC entre membros.
 * Anfitrião sai/cai: a sala fecha e todo mundo volta pro mundo lá
 * fora na hora, progresso intacto (ele sempre esteve na conta). */
function salasRedeAtivas(ipPublico) {
  const lista = [];
  for (const sala of salasRede.values()) {
    if (sala.ipPublico !== ipPublico) continue;
    lista.push({ id: sala.id, anfitriao: sala.hostNome,
      anfitriaoToken: sala.hostToken, jogadores: sala.membros.size });
  }
  return lista;
}
function estadoRedePara(j) {
  const sala = j.redeId ? salasRede.get(j.redeId) : null;
  if (!sala) return null;
  return { id: sala.id, anfitriaoToken: sala.hostToken,
    anfitriaoNome: sala.hostNome, voceAnfitriao: sala.hostToken === j.token,
    membros: [...sala.membros].map(t => jogadores.get(t)).filter(Boolean)
      .map(m => ({ token: m.token, nome: m.nome })) };
}
function avisarSalaRede(sala) {
  for (const t of sala.membros) {
    const m = jogadores.get(t);
    if (m) enviar(m, { type: 'redeEstado', rede: estadoRedePara(m) });
  }
}
function fecharSalaRede(sala, motivo) {
  salasRede.delete(sala.id);
  for (const t of sala.membros) {
    const m = jogadores.get(t);
    if (!m) continue;
    m.redeId = null; marcarMudanca(m);
    if (t !== sala.hostToken)
      enviar(m, { type: 'redeFim', motivo, anfitriaoNome: sala.hostNome });
    enviar(m, { type: 'redeEstado', rede: null });
  }
  sala.membros.clear();
}
function sairDaRede(j, motivo) {
  const sala = j.redeId ? salasRede.get(j.redeId) : null;
  j.redeId = null;
  if (!sala) return false;
  if (sala.hostToken === j.token) {
    fecharSalaRede(sala, motivo === 'desconectou' ? 'anfitriaoCaiu' : 'anfitriaoSaiu');
    return true;
  }
  sala.membros.delete(j.token);
  marcarMudanca(j);
  enviar(j, { type: 'redeEstado', rede: null });
  avisarSalaRede(sala);
  return true;
}
function criarSalaRede(j) {
  if (j.redeId) return aviso(j, 'Você já tá num servidor desta rede, recruta.');
  if (j.instanciaId || j.dueloId)
    return aviso(j, 'Criar servidor desta rede é no lobby, recruta. Volta pra base primeiro.');
  const sala = { id: novoId('rede'), hostToken: j.token, hostNome: j.nome,
    ipPublico: j.ipPublico || 'desconhecido', membros: new Set([j.token]),
    criadoEm: Date.now() };
  salasRede.set(sala.id, sala);
  j.redeId = sala.id; marcarMudanca(j);
  avisarSalaRede(sala);
  aviso(j, 'Servidor desta rede criado, recruta. Quem abrir o jogo nesta Wi-Fi recebe o convite e entra já logado — quem preferir fica no mundo lá fora.');
}
function entrarSalaRede(j, id) {
  const sala = salasRede.get(String(id || ''));
  if (!sala)
    return aviso(j, 'Esse servidor desta rede já fechou, recruta. Você segue no mundo lá fora.');
  if (j.redeId === sala.id) return aviso(j, 'Você já tá nesse servidor, recruta.');
  if (j.instanciaId || j.dueloId)
    return aviso(j, 'Entrar no servidor desta rede é no lobby, recruta. Volta pra base primeiro.');
  if ((j.ipPublico || 'desconhecido') !== sala.ipPublico)
    return aviso(j, 'Esse servidor é de outra rede, recruta. Só entra quem tá na mesma Wi-Fi do anfitrião.');
  if (sala.membros.size >= REDE_MAX_JOGADORES)
    return aviso(j, `O servidor desta rede tá cheio (${REDE_MAX_JOGADORES} recrutas).`);
  if (j.redeId) sairDaRede(j, 'trocou');
  sala.membros.add(j.token);
  j.redeId = sala.id; marcarMudanca(j);
  avisarSalaRede(sala);
  aviso(j, `Você entrou no servidor de ${sala.hostNome} nesta rede, recruta — já logado, progresso junto.`);
}
function tratarRedeSinal(j, msg) {
  const alvo = jogadores.get(textoCurto(msg.para, ''));
  if (!j.redeId || !alvo || alvo === j || alvo.redeId !== j.redeId)
    return erro(j, 'rede_sem_canal',
      'A ligação direta é só entre quem tá no mesmo servidor desta rede, recruta.');
  if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
  enviar(alvo, { type: 'redeSinal', de: j.token, nome: j.nome,
    sinal: textoCurto(msg.sinal, 'sinal'), dados: msg.dados || {} });
}

function tratarRelay(j, msg) {
  if (j.dueloId) return tratarRelayDuelo(j, msg);
  const inst = instanciaDoJogador(j);
  if (!inst) {
    /* Lobby: magia/golpe lançado lá aparece pra quem tá no lobby
     * (Caio, 2026-12-20) — só o VISUAL atravessa (acao visual/magia
     * com cena lobby), sem dano nem colisão do outro lado. Qualquer
     * outra coisa continua sendo só de masmorra/biblioteca. Entrega
     * pra quem está no lobby de verdade (sem instância/duelo e com
     * presença no lobby), carimbado como o resto do relay. */
    const dados = (msg.dados && typeof msg.dados === 'object') ? msg.dados : {};
    if (msg.type === 'acao' && (msg.acao === 'visual' || msg.acao === 'magia' ||
        msg.acao === 'tropa') &&
        dados.cena === 'lobby') {
      if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
      const saida = { type: 'acao', de: j.token, nome: j.nome,
        servidorEm: Date.now(),
        acao: textoCurto(msg.acao, 'acao'), dados };
      for (const outro of jogadores.values())
        if (outro !== j && !outro.instanciaId && !outro.dueloId &&
            (outro.redeId || null) === (j.redeId || null) &&
            outro.ambiente === 'lobby') enviar(outro, saida);
      return;
    }
    return erro(j, 'sem_instancia', 'Isso só funciona dentro da masmorra/biblioteca, recruta.');
  }
  /* Espectador (morto em time) só assiste: nada de snapshot/dano/ação/
   * evento/drop de quem já caiu. morte/respawn continuam valendo. */
  if (j.morto && msg.type !== 'morte' && msg.type !== 'respawn')
    return erro(j, 'morto', 'Você caiu e tá espectando o time, recruta. Sem lutar da arquibancada.');
  const ehHost = inst.hostToken === j.token;
  const host = jogadores.get(inst.hostToken);

  switch (msg.type) {
    case 'snapshot': {
      if (!ehHost) return erro(j, 'nao_host', 'Só o host transmite o estado da masmorra, recruta.');
      if (msg.inimigos !== undefined && (!Array.isArray(msg.inimigos) || msg.inimigos.length > 200))
        return erro(j, 'mensagem_invalida', 'Snapshot inválido: inimigos precisa ser uma lista de até 200.');
      if (msg.boss !== undefined && msg.boss !== null && (typeof msg.boss !== 'object' || Array.isArray(msg.boss)))
        return erro(j, 'mensagem_invalida', 'Snapshot inválido: boss precisa ser um objeto ou null.');
      if (!dadosValidos(j, msg, SNAPSHOT_MAX_BYTES)) return;
      const saida = { type: 'snapshot', ...carimbo(j, inst),
        tick: numeroFinito(msg.tick), inimigos: msg.inimigos || [], boss: msg.boss || null,
        dados: msg.dados || {} };
      for (const m of outrosMembros(inst, j)) enviar(m, saida);
      return;
    }
    case 'drop':
    case 'inimigoMorto': {
      if (!ehHost) return erro(j, 'nao_host', 'Só o host anuncia drop e morte de inimigo, recruta.');
      if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
      const saida = { type: msg.type, ...carimbo(j, inst), dados: msg.dados || {} };
      if (msg.type === 'drop') saida.drop = (msg.drop && typeof msg.drop === 'object') ? msg.drop : (msg.dados || {});
      else saida.inimigoId = (typeof msg.inimigoId === 'string' || typeof msg.inimigoId === 'number') ? msg.inimigoId : null;
      if (tamanhoJson(saida) > RELAY_MAX_BYTES) return erro(j, 'tamanho', 'Mensagem grande demais pra essa ação, recruta.');
      for (const m of outrosMembros(inst, j)) enviar(m, saida);
      return;
    }
    case 'dano': {
      if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
      const quantidade = numeroFinito(msg.quantidade);
      const saida = { type: 'dano', ...carimbo(j, inst),
        alvoId: (typeof msg.alvoId === 'string' || typeof msg.alvoId === 'number') ? msg.alvoId : null,
        quantidade: quantidade === null ? null : clamp(quantidade, -100000, 100000),
        dados: msg.dados || {} };
      if (ehHost) { for (const m of outrosMembros(inst, j)) enviar(m, saida); }
      else if (host) enviar(host, saida);
      return;
    }
    case 'acao': {
      if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
      const saida = { type: 'acao', ...carimbo(j, inst),
        acao: textoCurto(msg.acao, 'acao'), dados: msg.dados || {} };
      for (const m of outrosMembros(inst, j)) enviar(m, saida);
      return;
    }
    case 'evento': {
      if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
      const saida = { type: 'evento', ...carimbo(j, inst),
        evento: textoCurto(msg.evento, 'evento'), dados: msg.dados || {} };
      if (msg.para === 'host' && !ehHost) { if (host) enviar(host, saida); }
      else for (const m of outrosMembros(inst, j)) enviar(m, saida);
      return;
    }
    case 'morte':
    case 'respawn': {
      if (!dadosValidos(j, msg, RELAY_MAX_BYTES)) return;
      j.morto = msg.type === 'morte';
      const x = numeroFinito(msg.x), y = numeroFinito(msg.y);
      if (x !== null) j.x = clamp(x, -100000, 100000);
      if (y !== null) j.y = clamp(y, -100000, 100000);
      marcarMudanca(j);
      const saida = { type: msg.type, ...carimbo(j, inst), x: j.x, y: j.y, dados: msg.dados || {} };
      for (const m of outrosMembros(inst, j)) enviar(m, saida);
      /* Host caiu em time: bastão passa na hora pra um vivo, pro
       * espectador continuar vendo a masmorra pelo snapshot do novo host.
       * Solo ou time inteiro morto: ninguém vivo pra assumir, nada muda. */
      if (msg.type === 'morte' && inst.hostToken === j.token)
        passarBastaoHost(inst, 'O host caiu e tá espectando o time.');
      const time = timeDoJogador(j);
      if (time) avisarTime(time);
      return;
    }
  }
}

function aplicarPresenca(j, msg) {
  const x = numeroFinito(msg.x), y = numeroFinito(msg.y);
  if (x !== null) j.x = clamp(x, -100000, 100000);
  if (y !== null) j.y = clamp(y, -100000, 100000);
  const vx = numeroFinito(msg.vx), vy = numeroFinito(msg.vy);
  if (vx !== null) j.vx = clamp(vx, -10000, 10000);
  if (vy !== null) j.vy = clamp(vy, -10000, 10000);
  const em = numeroFinito(msg.em);
  if (em !== null && em > 0) j.em = Math.round(em);
  if (msg.nivel !== undefined) {
    const n = numeroFinito(msg.nivel);
    if (n !== null) j.nivel = clamp(Math.floor(n), 1, 999);
  }
  if (msg.skin !== undefined) j.skin = textoCurto(msg.skin, j.skin);
  if (msg.ambiente !== undefined) j.ambiente = textoCurto(msg.ambiente, j.ambiente);
  if (msg.anim !== undefined) j.anim = textoCurto(msg.anim, j.anim);
  if (msg.direcao !== undefined) {
    const d = numeroFinito(msg.direcao);
    j.direcao = d !== null ? d : textoCurto(msg.direcao, j.direcao);
  }
  if (msg.servos !== undefined) {
    // só no lobby (sem instância/duelo) e teto 8: presença não vira
    // canal pra despejar exército inteiro no broadcast de todo mundo
    if (!j.instanciaId && !j.dueloId && Array.isArray(msg.servos)) {
      j.servos = msg.servos.slice(0, 8).map(sv => {
        if (!sv || typeof sv !== 'object') return null;
        const x = numeroFinito(sv.x), y = numeroFinito(sv.y);
        if (x === null || y === null) return null;
        return { id: textoCurto(sv.id, ''), t: textoCurto(sv.t, 'recruta'),
          x: clamp(x, -100000, 100000), y: clamp(y, -100000, 100000),
          vx: clamp(numeroFinito(sv.vx) ?? 0, -1000, 1000),
          vy: clamp(numeroFinito(sv.vy) ?? 0, -1000, 1000),
          f: clamp(numeroFinito(sv.f) ?? 0, -10, 10),
          w: clamp(numeroFinito(sv.w) ?? 0, 0, 1000),
          b: sv.b ? 1 : 0, r: clamp(numeroFinito(sv.r) ?? 20, 4, 90),
          swing: clamp(numeroFinito(sv.swing) ?? 0, 0, 2),
          hp: clamp(Math.round(numeroFinito(sv.hp) ?? 1), 0, 999999),
          maxHp: clamp(Math.round(numeroFinito(sv.maxHp) ?? 1), 1, 999999) };
      }).filter(Boolean);
    } else {
      j.servos = [];
    }
  }
  // sala é do servidor (lobby/instância): cliente não se teleporta por presença
  marcarMudanca(j);
}

// -------------------------------------------------------------- conexão WS
const wss = new WebSocketServer({ server, maxPayload: WS_MAX_PAYLOAD });
let conexoesAbertas = 0;

function desconectar(j, motivo) {
  if (jogadores.get(j.token) !== j) return;
  jogadores.delete(j.token);
  convites.delete(j.token);
  cancelarConvitesDueloDe(j, `${j.nome} desconectou e o chamado de duelo caiu.`);
  if (j.dueloId) {
    // desconectar na arena é derrota: o oponente vence e volta ao lobby
    const duelo = duelos.get(j.dueloId);
    if (duelo) encerrarDuelo(duelo, duelo.a === j.token ? duelo.b : duelo.a, 'desconectou');
    j.dueloId = null;
  }
  for (const [alvoToken, convite] of [...convites.entries()]) {
    if (convite.de !== j.token) continue;
    convites.delete(alvoToken);
    const alvo = jogadores.get(alvoToken);
    if (alvo) { enviar(alvo, { type: 'conviteFim', motivo: 'cancelado' }); aviso(alvo, `${j.nome} desconectou e o convite caiu.`); }
  }
  sairDaRede(j, 'desconectou');
  sairDaInstancia(j, 'desconectou');
  sairDoTime(j, `${j.nome} desconectou e saiu do time.`);
}

wss.on('connection', (ws, req) => {
  conexoesAbertas++;
  if (conexoesAbertas > WS_MAX_CONEXOES) {
    try { ws.close(1013, 'servidor cheio'); } catch {}
    conexoesAbertas--;
    return;
  }
  let jogador = null;
  let janelaInicio = Date.now(), janelaContagem = 0, ultimoAvisoLimite = 0;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  const prazoJoin = setTimeout(() => {
    if (!jogador) { try { ws.close(4001, 'login não feito'); } catch {} }
  }, 10_000);
  prazoJoin.unref();

  function autenticar(sessionToken, presencaInicial) {
    const s = sessaoValida(sessionToken);
    if (!s) {
      try {
        ws.send(JSON.stringify({ type: 'erro', codigo: 'sessao',
          mensagem: 'Faça login pra jogar. Sua sessão pode ter expirado.' }));
        ws.close(4001, 'sessão inválida');
      } catch {}
      return;
    }
    const antiga = jogadores.get(s.key);
    if (antiga && antiga.ws !== ws) {
      // mesma conta em outro lugar: a conexão nova assume, a velha cai
      erro(antiga, 'outra_conexao', 'Sua conta entrou em outro lugar, recruta. Esta conexão foi encerrada.');
      desconectar(antiga, 'outra_conexao');
      try { antiga.ws.close(4002, 'outra conexão'); } catch {}
    }
    jogador = { token: s.key, nome: s.username, ws, x: 480, y: 430, vx: null, vy: null,
      ambiente: 'lobby', nivel: 1, skin: 'padrao', direcao: null, anim: 'parado',
      morto: false, timeId: null, instanciaId: null, dueloId: null, redeId: null,
      ipPublico: ipDoPedido(req), servos: [], versao: 0, retrato: '',
      enviadas: new Map() };
    jogadores.set(jogador.token, jogador);
    if (presencaInicial && typeof presencaInicial === 'object') aplicarPresenca(jogador, presencaInicial);
    marcarMudanca(jogador);
    clearTimeout(prazoJoin);
    enviar(jogador, { type: 'bemVindo', protocolo: PROTOCOLO_VERSAO, token: jogador.token,
      nome: jogador.nome, voce: presencaPublica(jogador),
      jogadores: visiveisPara(jogador).map(presencaPublica),
      time: null, instancia: null, rede: null, servidorEm: Date.now() });
    for (const o of visiveisPara(jogador)) jogador.enviadas.set(o.token, o.versao);
  }

  // autenticação por token na conexão: ?session=<token> ou 1ª mensagem join
  try {
    const url = new URL(req.url, 'http://localhost');
    const sessionQuery = url.searchParams.get('session') || url.searchParams.get('token');
    if (sessionQuery) autenticar(sessionQuery, null);
  } catch { /* sem query válida: espera a mensagem join */ }

  ws.on('message', raw => {
    // rate limit por conexão: janela de 1 s
    const agora = Date.now();
    if (agora - janelaInicio >= 1000) { janelaInicio = agora; janelaContagem = 0; }
    if (++janelaContagem > WS_LIMITE_POR_SEGUNDO) {
      if (jogador && agora - ultimoAvisoLimite > 1000) {
        ultimoAvisoLimite = agora;
        erro(jogador, 'limite', 'Calma, recruta: mensagens demais por segundo. As extras foram descartadas.');
      }
      return;
    }
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch {
      if (jogador) erro(jogador, 'mensagem_invalida', 'Mensagem inválida: envie JSON.');
      return;
    }
    if (!msg || typeof msg.type !== 'string') {
      if (jogador) erro(jogador, 'mensagem_invalida', 'Mensagem inválida: falta o campo type.');
      return;
    }
    if (!jogador) {
      if (msg.type === 'join' || msg.type === 'entrar')
        autenticar(msg.session || msg.token, msg.presenca);
      return; // qualquer outra coisa antes do login é ignorada
    }
    switch (msg.type) {
      case 'join': case 'entrar': return; // já autenticado
      case 'ping': return enviar(jogador, { type: 'pong', t: msg.t != null ? msg.t : null, servidorEm: Date.now() });
      case 'presenca': return aplicarPresenca(jogador, msg);
      case 'convite': return convidar(jogador, msg.alvo);
      case 'conviteResposta': return responderConvite(jogador, msg.aceito === true);
      case 'conviteDuelo': return convidarDuelo(jogador, msg.alvo);
      case 'conviteDueloResposta': return responderConviteDuelo(jogador, msg.aceito === true);
      case 'sairDuelo': {
        // desistir/sair da arena = derrota (o servidor anuncia o vencedor)
        const duelo = jogador.dueloId ? duelos.get(jogador.dueloId) : null;
        if (!duelo) return aviso(jogador, 'Você não tá em duelo nenhum, recruta.');
        encerrarDuelo(duelo, duelo.a === jogador.token ? duelo.b : duelo.a, 'desistiu');
        return;
      }
      case 'sairTime': {
        if (!jogador.timeId) return aviso(jogador, 'Você não tá em time nenhum, recruta.');
        sairDoTime(jogador);
        return aviso(jogador, 'Você saiu do time. Solo de novo, recruta.');
      }
      case 'voz': return tratarVoz(jogador, msg);
      case 'redeCriar': return criarSalaRede(jogador);
      case 'redeEntrar': return entrarSalaRede(jogador, msg.id);
      case 'redeSair': {
        if (!jogador.redeId) return aviso(jogador, 'Você já tá no mundo lá fora, recruta.');
        const eraAnfitriao = salasRede.get(jogador.redeId)?.hostToken === jogador.token;
        sairDaRede(jogador, 'saiu');
        return aviso(jogador, eraAnfitriao
          ? 'Servidor desta rede fechado, recruta. Todo mundo voltou pro mundo lá fora, progresso salvo.'
          : 'Você voltou pro mundo lá fora, recruta. Progresso salvo.');
      }
      case 'redeSinal': return tratarRedeSinal(jogador, msg);
      case 'portal': return usarPortal(jogador, String(msg.destino || ''));
      case 'sairInstancia': {
        const inst = sairDaInstancia(jogador, 'saiu');
        if (inst) enviar(jogador, { type: 'saiuInstancia', instanciaId: inst.id });
        else aviso(jogador, 'Você já tá no lobby, recruta.');
        return;
      }
      case 'snapshot': case 'dano': case 'acao': case 'drop':
      case 'inimigoMorto': case 'evento': case 'morte': case 'respawn':
        return tratarRelay(jogador, msg);
      default:
        return erro(jogador, 'mensagem_invalida', `Mensagem desconhecida: ${msg.type.slice(0, 40)}`);
    }
  });

  ws.on('close', () => {
    conexoesAbertas--;
    clearTimeout(prazoJoin);
    if (jogador) desconectar(jogador, 'desconectou');
  });
  ws.on('error', () => { /* o close cuida da limpeza */ });
});

// presença a ~10 Hz (só quem mudou) + expiração de convites no mesmo tick
setInterval(() => { broadcastPresenca(); expirarConvites(); expirarConvitesDuelo(); }, PRESENCA_TICK_MS).unref();
// heartbeat: conexão que não responde pong em ~60 s é derrubada
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 30_000).unref();

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`RPG de Masmorras online ouvindo em http://${HOST}:${PORT} (saúde: /saude, banco: ${DB_FILE})`);
    for (const endereco of enderecosRedeLocal())
      console.log(`[rede local] Amigos na mesma Wi-Fi entram por: ${endereco}`);
    if (ipsRedeLocal().length)
      console.log(`[rede local] Nome fixo nesta rede: http://${nomeLocal()}:${PORT}/`);
    iniciarMdns();
    iniciarBroadcast();
    iniciarAnuncioRede();
  });
  let encerrando = false;
  for (const sinal of ['SIGTERM', 'SIGINT']) {
    process.on(sinal, () => {
      if (encerrando) return;
      encerrando = true;
      for (const ws of wss.clients) { try { ws.close(1001, 'servidor encerrando'); } catch {} }
      server.close(() => {
        try { db.close(); } catch (e) { console.error('Erro ao fechar o banco:', e.message); }
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 2000).unref();
    });
  }
}
module.exports = { server, wss, db, DB_FILE, LEGACY_JSON, jogadores, times, instancias, duelos, salasRede, salasRedeAtivas, enderecosRedeLocal, ehIpPrivadoOuLocal, nomeLocal, vizinhosAtivos, mdnsResposta, mdnsLerNome, presencasRedeAtivas, ehIpRedeCasa, reiDemonioEstado, evoluirReiDemonio, reiAvancoPorEntrada };
