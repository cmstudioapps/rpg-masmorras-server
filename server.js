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
const PRESENCA_TICK_MS = 50;              // broadcast de presença a ~20 Hz (só quem mudou)
const PERFIL_MAX_BYTES = 512 * 1024;      // teto do JSON de progresso salvo
const PERFIL_MAX_CHAVES = 200;
const WS_MAX_PAYLOAD = 512 * 1024;        // frame maior que isso derruba a conexão
const SNAPSHOT_MAX_BYTES = 128 * 1024;    // snapshot do host (inimigos/boss)
const RELAY_MAX_BYTES = 16 * 1024;        // dano/ação/evento/drop/morte...
const WS_LIMITE_POR_SEGUNDO = 120;        // mensagens/s por conexão (presença+snapshot cabem folgado)
const WS_MAX_CONEXOES = 200;
const DESTINOS = ['gladiador', 'dragao', 'furia', 'biblioteca'];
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
  arquivarLegado: db.prepare(`
    INSERT OR IGNORE INTO legados (token, perfil) VALUES (@token, @perfil)`),
  upsertLegadoMigracao: db.prepare(`
    INSERT INTO legados (token, perfil) VALUES (@token, @perfil)
    ON CONFLICT(token) DO UPDATE SET perfil = excluded.perfil`),
};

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

// Sessões em memória (reiniciar o servidor pede login de novo; o progresso
// fica salvo no banco). Token opaco de 32 bytes, validade de 30 dias.
const sessoes = new Map(); // token -> { key, username, expira }
const SESSAO_MS = 30 * 24 * 60 * 60 * 1000;
function criarSessao(key, username) {
  const token = crypto.randomBytes(32).toString('hex');
  sessoes.set(token, { key, username, expira: Date.now() + SESSAO_MS });
  return token;
}
function sessaoValida(token) {
  if (typeof token !== 'string' || !token) return null;
  const s = sessoes.get(token);
  if (!s) return null;
  if (s.expira < Date.now()) { sessoes.delete(token); return null; }
  return s;
}
setInterval(() => { // faxina ocasional de sessões vencidas
  const t = Date.now();
  for (const [token, s] of sessoes) if (s.expira < t) sessoes.delete(token);
}, 60 * 60 * 1000).unref();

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

async function tratarApi(req, res, url) {
  const rota = url.pathname;
  try {
    if (rota === '/api/eu') {
      if (req.method !== 'GET') return enviarJson(res, 405, { ok: false, erro: 'Método não permitido.' });
      const s = sessaoValida(tokenBearer(req));
      if (!s) return enviarJson(res, 401, { ok: false, erro: 'Sessão expirada. Entre de novo.' });
      return enviarJson(res, 200, { ok: true, username: s.username });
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
        return enviarJson(res, 200, { ok: true, atualizadoEm: agora });
      }
      return enviarJson(res, 405, { ok: false, erro: 'Método não permitido.' });
    }

    if (rota === '/api/logout') {
      if (req.method !== 'POST') return enviarJson(res, 405, { ok: false, erro: 'Método não permitido.' });
      const bearer = tokenBearer(req);
      if (bearer) sessoes.delete(bearer);
      try {
        const dados = await lerJson(req, 4096);
        if (dados && typeof dados.session === 'string') sessoes.delete(dados.session);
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
        return enviarJson(res, 201, { ok: true, username, session: criarSessao(key, username) });
      }

      // login: roda o scrypt mesmo se o usuário não existe, pra não vazar quem tem conta
      const conta = stmt.buscarConta.get(key);
      const hash = await hashSenha(password, conta ? conta.salt : DUMMY_SALT);
      const esperado = Buffer.from(conta ? conta.hash : DUMMY_HASH, 'hex');
      const obtido = Buffer.from(hash, 'hex');
      const ok = !!conta && esperado.length === obtido.length && crypto.timingSafeEqual(esperado, obtido);
      if (!ok) return enviarJson(res, 401, { ok: false, erro: 'Usuário ou senha incorretos.' });
      return enviarJson(res, 200, { ok: true, username: conta.username, session: criarSessao(key, conta.username) });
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
function enderecosRedeLocal() {
  const lista = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces || []) {
      if (iface.family === 'IPv4' && !iface.internal &&
          ehIpPrivadoOuLocal(iface.address))
        lista.push(`http://${iface.address}:${PORT}/`);
    }
  }
  return [...new Set(lista)];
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
      enderecos: enderecosRedeLocal() });
  }
  if (url.pathname.startsWith('/api/')) { tratarApi(req, res, url); return; }
  if (url.pathname === '/saude') {
    return enviarJson(res, 200, { ok: true, servico: 'rpg-masmorras-online',
      jogadores: jogadores.size, times: times.size, instancias: instancias.size,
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
    instanciaId: j.instanciaId, dueloId: j.dueloId || null,
    host: !!inst && inst.hostToken === j.token, morto: j.morto };
  if (j.direcao !== null) p.direcao = j.direcao;
  if (j.anim) p.anim = j.anim;
  if (j.vx !== null) p.vx = j.vx;
  if (j.vy !== null) p.vy = j.vy;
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
      if (outro !== j && !outro.instanciaId && !outro.dueloId) lista.push(outro);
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
  j.instanciaId = inst.id; j.servos = []; // tropa do lobby não vaza pra masmorra
  j.morto = false;
  inst.membros.set(j.token, ++seqGlobal);
  marcarMudanca(j);
  enviar(j, { type: 'entrouInstancia', instanciaId: inst.id, destino: inst.destino,
    seed: inst.seed, hostToken: inst.hostToken, voceHost: inst.hostToken === j.token,
    puxadoPor: puxadoPor || null, membros: [...inst.membros.keys()] });
  for (const token of inst.membros.keys()) {
    if (token === j.token) continue;
    const outro = jogadores.get(token);
    if (outro) enviar(outro, { type: 'membroEntrou', token: j.token, nome: j.nome, instanciaId: inst.id });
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

function tratarRelay(j, msg) {
  if (j.dueloId) return tratarRelayDuelo(j, msg);
  const inst = instanciaDoJogador(j);
  if (!inst) return erro(j, 'sem_instancia', 'Isso só funciona dentro da masmorra/biblioteca, recruta.');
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
      morto: false, timeId: null, instanciaId: null, dueloId: null, servos: [], versao: 0, retrato: '',
      enviadas: new Map() };
    jogadores.set(jogador.token, jogador);
    if (presencaInicial && typeof presencaInicial === 'object') aplicarPresenca(jogador, presencaInicial);
    marcarMudanca(jogador);
    clearTimeout(prazoJoin);
    enviar(jogador, { type: 'bemVindo', protocolo: PROTOCOLO_VERSAO, token: jogador.token,
      nome: jogador.nome, voce: presencaPublica(jogador),
      jogadores: visiveisPara(jogador).map(presencaPublica),
      time: null, instancia: null, servidorEm: Date.now() });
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
module.exports = { server, wss, db, DB_FILE, LEGACY_JSON, jogadores, times, instancias, duelos, enderecosRedeLocal, ehIpPrivadoOuLocal };
