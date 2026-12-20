'use strict';
/*
 * Start único da etapa online (mesmo esquema da sensive18):
 *   1. sobe o servidor do jogo;
 *   2. ESPERA a rota /saude responder (lição da sensive18: túnel que testa a
 *      porta antes do servidor ouvir derruba a subida);
 *   3. só então sobe o cm-tunnel apontando pro domínio, com a página de
 *      fallback de manutenção (fallback/) publicada pelo próprio cm-tunnel.
 *
 * Uso (na próxima etapa, no notebook):
 *   npm run start:online              -> servidor + túnel sem perguntas
 *   npm run start:online -- --configurar
 *                                     -> primeira vez: cm-tunnel interativo
 *                                        (pede tokens e salva no .env)
 *   node scripts/start.js --check     -> só mostra o plano, não sobe nada
 *
 * Variáveis: PORT (padrão 8090), RPG_DOMAIN (padrão rpg.caiomultiversando.com.br).
 * Tokens ficam no .env do projeto (CLOUDFLARE_TOKEN, CLOUDFLARE_API_TOKEN,
 * CLOUDFLARE_ACCOUNT_ID) — nunca neste arquivo.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 8090);
const DOMAIN = process.env.RPG_DOMAIN || 'rpg.caiomultiversando.com.br';
const FALLBACK_DIR = path.join(ROOT, 'fallback');
const args = process.argv.slice(2);
const interactive = args.includes('--configurar');

const tunnelArgs = [
  'cm-tunnel',
  ...(interactive ? [] : ['--yes']),
  '--target', String(PORT),
  '--domain', DOMAIN,
  '--fallback', './fallback',
];

if (args.includes('--check')) {
  console.log('Plano de subida online (nada foi executado):');
  console.log(`  1. node server.js  (PORT=${PORT})`);
  console.log(`  2. esperar GET http://127.0.0.1:${PORT}/saude responder ok`);
  console.log(`  3. npx ${tunnelArgs.join(' ')}`);
  console.log(`  fallback: ${FALLBACK_DIR} (${fs.existsSync(path.join(FALLBACK_DIR, 'index.html')) ? 'index.html presente' : 'FALTANDO index.html!'})`);
  console.log(`  domínio público: https://${DOMAIN}`);
  process.exit(fs.existsSync(path.join(FALLBACK_DIR, 'index.html')) ? 0 : 1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let server = null, tunnel = null, shuttingDown = false;

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (tunnel && !tunnel.killed) tunnel.kill('SIGTERM');
  if (server && !server.killed) server.kill('SIGTERM');
  setTimeout(() => process.exit(code), 600);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function waitHealth(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (server.exitCode !== null) throw new Error(`servidor encerrou antes de ficar pronto (código ${server.exitCode})`);
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/saude`);
      if (r.ok) {
        const data = await r.json().catch(() => null);
        if (data && data.ok) return data;
      }
    } catch { /* ainda subindo */ }
    await sleep(400);
  }
  throw new Error(`servidor não respondeu em /saude dentro de ${timeoutMs / 1000}s — túnel NÃO foi iniciado`);
}

(async () => {
  console.log(`[start] subindo o servidor do jogo na porta ${PORT}...`);
  server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'inherit',
  });
  server.on('exit', code => {
    if (!shuttingDown) { console.error(`[start] servidor caiu (código ${code}); encerrando o túnel junto.`); shutdown(code || 1); }
  });

  const health = await waitHealth();
  console.log(`[start] servidor saudável (${JSON.stringify(health)}). Agora sim, subindo o cm-tunnel pra https://${DOMAIN} ...`);

  tunnel = spawn('npx', tunnelArgs, { cwd: ROOT, env: process.env, stdio: 'inherit' });
  // O túnel é coadjuvante: se ele falhar (ex.: faltam credenciais da
  // Cloudflare no .env pro --fallback), o SERVIDOR continua no ar — o
  // domínio já pode estar apontando pra esta máquina pelo túnel existente.
  // Derrubar o jogo por causa do túnel foi o bug que tirou o RPG do ar.
  tunnel.on('error', err => { console.error('[start] cm-tunnel não rodou:', err.message, '— o servidor continua no ar.'); });
  tunnel.on('exit', code => {
    if (!shuttingDown) console.error(`[start] cm-tunnel encerrou (código ${code}), mas o servidor continua no ar em http://localhost:${PORT} (domínio https://${DOMAIN} pelo túnel já configurado). Ctrl+C encerra o servidor.`);
  });
})().catch(err => { console.error('[start]', err.message); shutdown(1); });
