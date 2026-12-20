'use strict';
/* Progressão + controles + servo:
 * - arma upa +1..+5 e magia 1..5 e coração de mana, custo conferido e persistido
 * - magia SEM cooldown: conjura duas vezes seguidas, limitada só pela mana
 * - controles remapeados/layout salvos na conta, servidor valida lixo
 * - Levantar Servo: cutscene, segue pro lobby e biblioteca, persiste no
 *   relogin, morre defendendo o dono, vira cadáver e pode ser re-levantado */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const PORT = 18092;
const DATA = path.join(os.tmpdir(), `rpg-progressao-${process.pid}.json`);
const root = path.join(__dirname, '..');
execSync('node --check test/progressao.js', { cwd: root });

const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.scryptSync('senha-do-teste', Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1 }).toString('hex');
fs.writeFileSync(DATA, JSON.stringify({ version: 2, accounts: { recruta: {
  username: 'Recruta', salt, hash, createdAt: new Date().toISOString(),
  // conta "antiga": sem controles/weaponLevels/manaNivel/servos -> migra com padrão
  profile: {
    name: 'Recruta', gold: 5000,
    materials: { ferro: 40, madeira: 40, couro: 20, cristal: 40, osso: 20, erva: 40 },
    weapons: ['espada_treino'], equippedWeapon: 'espada_treino',
    magics: { bola_fogo: 1, levantar_servo: 2 },
    equippedMagics: ['bola_fogo', 'levantar_servo'],
    skins: ['padrao'], equippedSkin: 'padrao', chests: {}, xp: 0, level: 10, potions: 3,
    introVista: true,
  },
} }, legacyProfiles: {} }));

const server = spawn('node', ['server.js'], {
  cwd: root, env: { ...process.env, PORT: String(PORT), DATA_FILE: DATA }, stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', d => process.stderr.write('[servidor] ' + d));
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error('FALHOU: ' + msg); console.log('✓', msg); }

async function login() {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'Recruta', password: 'senha-do-teste' }),
  });
  const data = await r.json();
  if (!r.ok || !data.session) throw new Error('login falhou');
  return data.session;
}

class Client {
  constructor(session) { this.session = session; this.token = 'recruta'; this.state = null; this.events = []; }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
      this.ws.on('open', () => this.send({ type: 'join', session: this.session }));
      this.ws.on('message', raw => {
        const msg = JSON.parse(raw);
        if (msg.type === 'welcome') { this.welcome = msg; resolve(msg); }
        else if (msg.type === 'state') { this.state = msg; this.events.push(...(msg.events || [])); }
        else if (msg.type === 'error') reject(new Error(msg.text));
      });
      this.ws.on('error', reject);
    });
  }
  send(obj) { this.ws.send(JSON.stringify(obj)); }
  me() { return this.state.players.find(p => p.token === this.token); }
  async waitFor(fn, desc, timeout = 12000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (this.state && fn(this.state)) return this.state;
      await sleep(60);
    }
    const p = this.state && this.me();
    throw new Error('Timeout esperando: ' + desc +
      (p ? ` [loc=${JSON.stringify(p.loc)} hp=${p.hp} pos=${p.x},${p.y} servos=${this.state.servants.length} inimigos=${this.state.enemies.length}]` : ''));
  }
  async walkTo(x, y, timeout = 12000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const p = this.me();
      const dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy);
      if (d < 24) { this.send({ type: 'input', mx: 0, my: 0, aim: 0 }); return; }
      this.send({ type: 'input', mx: dx / d, my: dy / d, aim: Math.atan2(dy, dx) });
      await sleep(70);
    }
    throw new Error(`Timeout andando até ${x},${y} (estou em ${this.me().x},${this.me().y})`);
  }
}

(async () => {
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(`http://127.0.0.1:${PORT}/saude`); if (r.ok) break; } catch {}
      await sleep(150);
    }
    const c = new Client(await login());
    const welcome = await c.connect();
    assert(!('cd' in welcome.catalog.magics.bola_fogo) && !('cd' in welcome.catalog.magics.meteoros),
      'catálogo de magias sem cooldown: magia só custa mana');
    await c.waitFor(s => s.profile, 'perfil carregado');
    const p0 = c.state.profile;
    assert(p0.controles && p0.controles.teclas.cima === 'w' && p0.weaponLevels.espada_treino === 1 &&
      p0.manaNivel === 1 && Array.isArray(p0.servos),
      'conta antiga migrou: controles padrão, arma +1, mana Nv 1, sem servos');

    // ---- controles: válido salva, lixo é corrigido pelo servidor
    c.send({ type: 'controles', controles: {
      teclas: { cima: 'i', ataque: 'k', dash: 'k', magia1: 'u' }, // dash duplicado com ataque
      celular: { analogico: { x: 5, y: -2, tamanho: 99, opacidade: 0 }, ataque: { x: 0.8, y: 0.7, tamanho: 1.3, opacidade: 0.6 } },
    } });
    await c.waitFor(s => s.profile.controles.teclas.ataque === 'k', 'controles salvos');
    const ct = c.state.profile.controles;
    assert(ct.teclas.cima === 'i' && ct.teclas.magia1 === 'u' && ct.teclas.dash !== 'k',
      `teclas remapeadas e duplicada resolvida (dash virou "${ct.teclas.dash}")`);
    assert(ct.celular.analogico.x === 0.97 && ct.celular.analogico.y === 0.05 &&
      ct.celular.analogico.tamanho === 1.6 && ct.celular.analogico.opacidade === 0.25 &&
      ct.celular.ataque.x === 0.8,
      'layout do celular validado/clampado pelo servidor');

    // ---- forja: upar arma consome custo, sem up grátis
    await c.walkTo(150, 210);
    const gold0 = c.state.profile.gold, ferro0 = c.state.profile.materials.ferro;
    c.send({ type: 'menu', kind: 'upgradeWeapon', id: 'cajado' }); // não tem: recusado
    await sleep(350);
    assert(c.state.profile.gold === gold0, 'up de arma que não tem é recusado (sem up grátis)');
    c.send({ type: 'menu', kind: 'upgradeWeapon', id: 'espada_treino' });
    await c.waitFor(s => s.profile.weaponLevels.espada_treino === 2, 'arma +2');
    assert(c.state.profile.gold === gold0 - 80 && c.state.profile.materials.ferro === ferro0 - 2,
      `up +2 consumiu 80 ouro + 2 ferro (ouro ${c.state.profile.gold})`);
    assert(c.me().weaponLevel === 2, 'nível da arma sincronizado no estado (outros veem a aura)');

    // ---- mesa: upar magia e coração de mana
    await c.walkTo(150, 340);
    const maxMana0 = c.me().maxMana;
    c.send({ type: 'menu', kind: 'learnMagic', id: 'bola_fogo' });
    await c.waitFor(s => s.profile.magics.bola_fogo === 2, 'Bola de Fogo Nv 2');
    c.send({ type: 'menu', kind: 'upgradeMana' });
    await c.waitFor(s => s.profile.manaNivel === 2, 'coração de mana Nv 2');
    await c.waitFor(() => c.me().maxMana === maxMana0 + 22, 'teto de mana maior');
    assert(c.me().maxMana === maxMana0 + 22, `mana upada aumentou o teto (${maxMana0} -> ${c.me().maxMana})`);

    // ---- masmorra: magia sem cooldown, só mana limita
    await c.walkTo(620, 170);
    c.send({ type: 'interact', target: 'gladiador' });
    await c.waitFor(s => c.me().loc.type === 'dungeon', 'entrou na masmorra');
    await sleep(600);
    const mana0 = c.me().mana;
    c.send({ type: 'selectMagic', index: 0 });
    c.send({ type: 'magic' }); c.send({ type: 'magic' }); // duas seguidas, sem esperar recarga
    await c.waitFor(() => c.me().mana <= mana0 - 20, 'duas Bolas de Fogo seguidas');
    assert(c.me().mana <= mana0 - 20, `sem cooldown: 2 conjurações seguidas custaram 24 de mana (${mana0} -> ${c.me().mana})`);

    // ---- matar, levantar servo (cutscene), seguir pro lobby/biblioteca
    const killStart = Date.now();
    while (c.state.corpses.length === 0 && Date.now() - killStart < 35000) {
      const e = [...c.state.enemies].sort((a, b) =>
        Math.hypot(a.x - c.me().x, a.y - c.me().y) - Math.hypot(b.x - c.me().x, b.y - c.me().y))[0];
      if (!e) break;
      const d = Math.hypot(e.x - c.me().x, e.y - c.me().y);
      if (d > 62) await c.walkTo(e.x - 46, e.y, 6000).catch(() => {});
      c.send({ type: 'input', mx: 0, my: 0, aim: Math.atan2(e.y - c.me().y, e.x - c.me().x), attack: false });
      c.send({ type: 'attack' });
      await sleep(220);
    }
    assert(c.state.corpses.length > 0, 'cadáver no chão pra levantar');
    const corpse = c.state.corpses[0];
    await c.walkTo(corpse.x - 40, corpse.y);
    c.events = [];
    c.send({ type: 'selectMagic', index: 1 });
    c.send({ type: 'magic' });
    await c.waitFor(s => s.servants.length >= 1, 'servo levantado');
    assert(c.events.some(ev => ev.t === 'raiseCutscene' && ev.who === 'recruta'),
      'cutscene de levantar disparou pro dono');
    const servo = c.state.servants[0];
    assert(servo.ownerName === 'Recruta' && servo.hp > 0,
      `placa do servo: Servo de ${servo.ownerName} (${servo.name}, ${servo.hp}/${servo.maxHp})`);
    await sleep(2800); // cutscene de 2,5s: dono protegido, depois libera

    await c.walkTo(52, 270);
    c.send({ type: 'interact', target: 'sair' });
    await c.waitFor(s => c.me().loc.type === 'lobby' && s.servants.length >= 1, 'servo no lobby');
    assert(c.state.servants.length >= 1, 'servo atravessou o portal de volta pro lobby junto');
    await c.walkTo(420, 170);
    c.send({ type: 'interact', target: 'biblioteca' });
    await c.waitFor(s => c.me().loc.type === 'biblioteca' && s.servants.length >= 1, 'servo na biblioteca');
    assert(c.state.servants.length >= 1, 'servo entrou na biblioteca junto (pacífico)');
    c.send({ type: 'interact', target: 'lobby' }); // longe do portal de volta: não sai
    await c.walkTo(480, 440);
    c.send({ type: 'interact', target: 'lobby' });
    await c.waitFor(s => c.me().loc.type === 'lobby', 'voltou ao lobby');

    // ---- relogin: tudo persiste, servo já ao lado sem duplicar
    c.ws.close();
    await sleep(700);
    const saved = JSON.parse(fs.readFileSync(DATA, 'utf8')).accounts.recruta.profile;
    assert(saved.weaponLevels.espada_treino === 2 && saved.magics.bola_fogo === 2 &&
      saved.manaNivel === 2 && saved.controles.teclas.ataque === 'k' && saved.servos.length === 1,
      'arquivo da conta: arma +2, magia Nv 2, mana Nv 2, controles e 1 servo salvos');
    const c2 = new Client(await login());
    await c2.connect();
    await c2.waitFor(s => s.servants.length >= 1, 'servo restaurado no relogin');
    assert(c2.state.servants.length === 1 && c2.me().loc.type === 'lobby',
      'relogin: servo ao lado no lobby, sem duplicar');
    assert(c2.state.profile.controles.celular.ataque.x === 0.8, 'layout do celular persistiu no relogin');

    // ---- servo morre defendendo o dono: MORTE PERMANENTE (ordem do Caio)
    await c2.walkTo(620, 170);
    c2.send({ type: 'interact', target: 'gladiador' });
    await c2.waitFor(s => c2.me().loc.type === 'dungeon' && s.servants.length >= 1, 'servo na masmorra de novo');
    const deathStart = Date.now();
    while (Date.now() - deathStart < 60000 && c2.state.servants.length > 0) {
      const e = [...c2.state.enemies].sort((a, b) =>
        Math.hypot(a.x - c2.me().x, a.y - c2.me().y) - Math.hypot(b.x - c2.me().x, b.y - c2.me().y))[0];
      if (e) await c2.walkTo(e.x - 30, e.y, 4000).catch(() => {}); // colado no monstro, servo defende
      await sleep(500);
      if (c2.me().hp < 60) c2.send({ type: 'menu', kind: 'usePotion' });
    }
    assert(c2.state.servants.length === 0, 'servo morreu defendendo o dono');
    assert((c2.state.profile.muralCaidos || []).length >= 1,
      'nome do servo foi pro mural dos caídos: ' + JSON.stringify(c2.state.profile.muralCaidos));
    await sleep(600);
    const saved2 = JSON.parse(fs.readFileSync(DATA, 'utf8')).accounts.recruta.profile;
    assert(saved2.servos.length === 0 && saved2.muralCaidos.length >= 1,
      'morte permanente persistiu: exército sem ele, mural com o nome');

    console.log('\nTODOS OS TESTES DE PROGRESSÃO/CONTROLES/SERVO PASSARAM');
    c2.ws.close();
    server.kill();
    process.exit(0);
  } catch (err) {
    console.error(err);
    server.kill();
    process.exit(1);
  }
})();
