'use strict';
/* Ajudante dos testes: sobe o servidor de verdade numa porta própria com
 * banco temporário, e um cliente WebSocket que espera mensagens por tipo. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const RAIZ = path.join(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error('FALHOU: ' + msg); console.log('✓', msg); }

function subirServidor(porta, envExtra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-online-'));
  const env = { ...process.env, PORT: String(porta),
    DB_FILE: path.join(dir, 'rpg.db'), DATA_FILE: path.join(dir, 'contas.json'), ANUNCIAR_REDE: '0', ...envExtra };
  // se o teste passou DATA_FILE próprio, o DB deriva dele (igual produção/testes antigos)
  if (envExtra.DATA_FILE && !envExtra.DB_FILE) delete env.DB_FILE;
  let proc = null;
  const api = {
    dir, porta, env,
    get proc() { return proc; },
    iniciar() {
      proc = spawn('node', ['server.js'], { cwd: RAIZ, env, stdio: ['ignore', 'pipe', 'pipe'] });
      proc.stderr.on('data', d => process.stderr.write('[servidor] ' + d));
      return api.esperarSaude();
    },
    async esperarSaude() {
      for (let i = 0; i < 60; i++) {
        try { const r = await fetch(`http://127.0.0.1:${porta}/saude`); if (r.ok) return r.json(); } catch {}
        await sleep(150);
      }
      throw new Error('servidor não respondeu /saude na porta ' + porta);
    },
    async parar(sinal = 'SIGTERM') {
      if (!proc || proc.exitCode !== null) return;
      const saiu = new Promise(r => proc.on('exit', (code, signal) => r({ code, signal })));
      proc.kill(sinal);
      const r = await Promise.race([saiu, sleep(5000).then(() => { throw new Error('servidor não encerrou'); })]);
      proc = null;
      return r;
    },
    limpar() { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} },
  };
  return api;
}

async function pedir(porta, metodo, rota, { corpo, session } = {}) {
  const headers = {};
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers.Authorization = 'Bearer ' + session;
  const r = await fetch(`http://127.0.0.1:${porta}${rota}`,
    { method: metodo, headers, body: corpo !== undefined ? JSON.stringify(corpo) : undefined });
  const texto = await r.text();
  let dados = null;
  try { dados = JSON.parse(texto); } catch {}
  return { status: r.status, dados, texto };
}

async function cadastrar(porta, username, password) {
  const r = await pedir(porta, 'POST', '/api/cadastro',
    { corpo: { username, password: password || ('senha-' + username.toLowerCase()) } });
  assert(r.status === 201 && r.dados.session, `conta ${username} criada`);
  return r.dados.session;
}

class Cliente {
  constructor(porta, nome, session) {
    this.porta = porta; this.nome = nome; this.session = session;
    this.buffer = []; this.esperas = []; this.fechou = null;
  }
  conectar(presenca) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${this.porta}/ws`);
      this.ws.on('open', () => this.enviar({ type: 'join', session: this.session, presenca }));
      this.ws.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        const i = this.esperas.findIndex(e => e.pred(msg));
        if (i >= 0) { const [e] = this.esperas.splice(i, 1); e.resolve(msg); }
        else this.buffer.push(msg);
        if (msg.type === 'bemVindo') { this.bemVindo = msg; resolve(msg); }
      });
      this.ws.on('close', (code) => { this.fechou = code; });
      this.ws.on('error', reject);
      setTimeout(() => reject(new Error(this.nome + ': timeout no join')), 5000).unref();
    });
  }
  enviar(obj) { this.ws.send(JSON.stringify(obj)); }
  esperar(tipo, pred, timeout = 6000) {
    const teste = m => m.type === tipo && (!pred || pred(m));
    const i = this.buffer.findIndex(teste);
    if (i >= 0) return Promise.resolve(this.buffer.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const espera = { pred: teste, resolve };
      this.esperas.push(espera);
      setTimeout(() => {
        const k = this.esperas.indexOf(espera);
        if (k >= 0) { this.esperas.splice(k, 1); reject(new Error(
          `${this.nome}: timeout esperando "${tipo}" (buffer: ${this.buffer.map(m => m.type).join(',') || 'vazio'})`)); }
      }, timeout).unref();
    });
  }
  async naoRecebe(tipo, ms = 450, pred) {
    await sleep(ms);
    const achou = this.buffer.find(m => m.type === tipo && (!pred || pred(m)));
    assert(!achou, `${this.nome} não recebeu "${tipo}" (isolamento ok)`);
  }
  limparBuffer() { this.buffer.length = 0; }
  fechar() { try { this.ws.close(); } catch {} }
}

module.exports = { RAIZ, sleep, assert, subirServidor, pedir, cadastrar, Cliente };
