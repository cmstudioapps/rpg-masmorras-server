'use strict';
/* Time por clique no lobby (pedido do Caio, 2026-12-19): sem código de sala.
 * Lobby compartilhado, convite -> aceite/recusa, cooldown anti-spam,
 * expiração, time cheio, portal puxando o time pra mesma instância,
 * morte individual + rejoin na mesma ida, sair do time e solo funcionando. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

process.env.DATA_FILE = path.join(os.tmpdir(), `rpg-time-unit-${process.pid}.json`);
const srv = require('../server.js');

const PORT = 18097;
const DATA = path.join(os.tmpdir(), `rpg-time-${process.pid}.json`);
const root = path.join(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error('FALHOU: ' + msg); console.log('✓', msg); }

/* ---------- unitário: expiração, time cheio, cliente não forja time ---------- */
function fakePlayer(room, token, name) {
  const msgs = [];
  const p = { token, name, x: 480, y: 430, hp: 120, maxHp: 120, mana: 80, maxMana: 80,
    loc: { type: 'lobby' }, partyId: null, move: { x: 0, y: 0 }, msgs,
    profile: srv.ensureProfile({ name, introVista: true }, name),
    ws: { readyState: 1, send: raw => msgs.push(JSON.parse(raw)) } };
  room.players.set(token, p);
  return p;
}
{
  const room = srv.makeRoom('TIME-UNIT');
  const a = fakePlayer(room, 'ana', 'Ana'), b = fakePlayer(room, 'bia', 'Bia');
  srv.inviteToParty(room, a, 'bia');
  assert(b.msgs.some(m => m.type === 'partyInvite' && m.fromName === 'Ana'), 'convite chega pra quem foi clicado');
  room.invites.get('bia').expiresAt = Date.now() / 1000 - 1; // força expirar
  srv.expireInvites(room);
  assert(!room.invites.has('bia') && b.msgs.some(m => m.type === 'partyInviteEnd'),
    'convite expirado some da tela de quem recebeu');
  assert(a.msgs.some(m => m.type === 'toast' && /expirou/.test(m.text)), 'quem convidou é avisado da expiração');
  srv.respondPartyInvite(room, b, true); // aceitar convite que não existe mais
  assert(!a.partyId && !b.partyId, 'aceitar convite expirado/inexistente não forja time');

  // time cheio (4): o quinto não entra nem convidando nem sendo convidado
  const c = fakePlayer(room, 'caio', 'Caio'), d = fakePlayer(room, 'duda', 'Duda'),
        e = fakePlayer(room, 'enzo', 'Enzo');
  room.parties.set('tfull', { id: 'tfull', members: ['ana', 'bia', 'caio', 'duda'] });
  for (const p of [a, b, c, d]) p.partyId = 'tfull';
  srv.inviteToParty(room, a, 'enzo');
  assert(!room.invites.has('enzo') && a.msgs.some(m => /cheio/.test(m.text || '')),
    'time cheio (4/4) não convida o quinto');
  srv.inviteToParty(room, e, 'ana');
  assert(!room.invites.has('ana'), 'quem tá solo não entra em time cheio convidando membro dele');
  srv.leaveParty(room, d);
  assert(d.partyId === null && room.parties.get('tfull').members.length === 3, 'sair do time libera a vaga');
  srv.leaveParty(room, c); srv.leaveParty(room, b);
  assert(a.partyId === null && !room.parties.has('tfull'), 'sobrou um só: o time se desfaz');
}

/* ---------- integração: dois clientes de verdade no mesmo lobby ---------- */
class Client {
  constructor(name, session) {
    this.name = name; this.token = name.toLowerCase(); this.session = session;
    this.state = null; this.toasts = []; this.invites = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
      this.ws.on('open', () => this.send({ type: 'join', session: this.session }));
      this.ws.on('message', raw => {
        const msg = JSON.parse(raw);
        if (msg.type === 'welcome') { this.welcome = msg; resolve(msg); }
        else if (msg.type === 'state') this.state = msg;
        else if (msg.type === 'toast') this.toasts.push(msg.text);
        else if (msg.type === 'partyInvite') this.invites.push(msg);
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
    throw new Error('Timeout esperando: ' + desc);
  }
  async waitToast(re, desc, timeout = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (this.toasts.some(t => re.test(t))) return;
      await sleep(60);
    }
    throw new Error('Timeout esperando toast: ' + desc + ' (recebidos: ' + this.toasts.join(' | ') + ')');
  }
  async walkTo(x, y, timeout = 12000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const p = this.me();
      const dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy);
      if (d < 26) { this.send({ type: 'input', mx: 0, my: 0, aim: 0 }); return; }
      this.send({ type: 'input', mx: dx / d, my: dy / d, aim: Math.atan2(dy, dx) });
      await sleep(70);
    }
    throw new Error(`Timeout andando até ${x},${y} (${this.name})`);
  }
}

(async () => {
  const server = spawn('node', ['server.js'], {
    cwd: root, env: { ...process.env, PORT: String(PORT), DATA_FILE: DATA },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', d => process.stderr.write('[servidor] ' + d));
  try {
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(`http://127.0.0.1:${PORT}/saude`); if (r.ok) break; } catch {}
      await sleep(200);
    }
    const saude = await (await fetch(`http://127.0.0.1:${PORT}/saude`)).json();
    assert(saude.ok === true && 'jogadores' in saude && 'times' in saude && !('salas' in saude),
      '/saude ok com jogadores/times (sem salas)');

    async function register(name) {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/cadastro`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: name, password: 'senha-' + name.toLowerCase() }),
      });
      const data = await r.json();
      assert(r.ok && data.session, `conta ${name} criada`);
      const c = new Client(name, data.session);
      const welcome = await c.connect();
      assert(!('code' in welcome), `${name} caiu direto no lobby (welcome sem código)`);
      c.send({ type: 'introVista' });
      return c;
    }
    const ana = await register('Ana');
    const bia = await register('Bia');
    const caio = await register('Caio');
    await ana.waitFor(s => s.players.length === 3 && s.lobbyCount === 3, 'os três se veem no lobby');
    assert(ana.state.party === null && ana.me().partyId === null, 'todo mundo começa solo, sem time');

    // convite -> recusa -> cooldown anti-spam
    ana.send({ type: 'partyInvite', target: 'bia' });
    await sleep(500);
    assert(bia.invites.length === 1 && bia.invites[0].fromName === 'Ana', 'Bia recebeu o convite da Ana');
    bia.send({ type: 'partyRespond', accept: false });
    await ana.waitToast(/recusou/, 'Ana saber da recusa');
    assert(ana.state.party === null && bia.state.party === null, 'recusou: ninguém virou time');
    ana.send({ type: 'partyInvite', target: 'bia' });
    await ana.waitToast(/Espera um pouco/, 'cooldown anti-spam');
    await sleep(400);
    assert(bia.invites.length === 1, 'cooldown: segundo convite seguido não chegou pra Bia');

    // convite -> aceite -> time (Caio convida a Bia)
    caio.send({ type: 'partyInvite', target: 'bia' });
    await sleep(500);
    assert(bia.invites.length === 2 && bia.invites[1].fromName === 'Caio', 'Bia recebeu o convite do Caio');
    bia.send({ type: 'partyRespond', accept: true });
    await bia.waitFor(s => s.party && s.party.members.length === 2, 'time formado pra Bia');
    await caio.waitFor(s => s.party && s.party.members.length === 2, 'time formado pro Caio');
    assert(bia.me().partyId && bia.me().partyId === caio.me().partyId, 'aceitou = mesmo time');
    assert(ana.me().partyId === null, 'Ana continua solo fora do time');
    assert(bia.state.party.members.every(m => m.hp > 0 && m.maxHp >= m.hp),
      'lista do time traz nome e vida dos membros');

    // portal puxa o time: Caio entra, Bia vai junto pra mesma instância
    await caio.walkTo(560, 160);
    caio.send({ type: 'interact', target: 'gladiador' });
    await caio.waitFor(s => caio.me().loc.type === 'dungeon', 'Caio entrar na masmorra');
    await bia.waitFor(s => bia.me().loc.type === 'dungeon', 'Bia ser puxada pelo portal');
    assert(bia.me().loc.grupo === caio.me().loc.grupo && bia.me().loc.grupo,
      'os dois caíram na MESMA instância');
    assert(ana.me().loc.type === 'lobby', 'Ana (solo) ficou no lobby');
    await bia.waitToast(/entrou no portal — o time foi junto/, 'Bia saber que foi puxada');
    const enemyIdsCaio = caio.state.enemies.map(e => e.id).sort().join(',');
    const enemyIdsBia = bia.state.enemies.map(e => e.id).sort().join(',');
    assert(enemyIdsCaio && enemyIdsCaio === enemyIdsBia, 'monstros compartilhados na mesma instância');
    const grupoTime = caio.me().loc.grupo;

    // voltar é individual: Bia sai, Caio fica; Bia reentra e cai na mesma ida
    await bia.walkTo(52, 270);
    bia.send({ type: 'interact', target: 'sair' });
    await bia.waitFor(s => bia.me().loc.type === 'lobby', 'Bia voltar sozinha ao lobby');
    assert(caio.me().loc.type === 'dungeon', 'Caio continuou na masmorra');
    await caio.waitToast(/saiu da masmorra/, 'Caio saber que a Bia saiu');
    await bia.walkTo(560, 160);
    bia.send({ type: 'interact', target: 'gladiador' });
    await bia.waitFor(s => bia.me().loc.type === 'dungeon', 'Bia reentrar pelo portal');
    assert(bia.me().loc.grupo === grupoTime, 'rejoin caiu na mesma instância do time');

    // morte individual: Bia morre, renasce no lobby, time continua, rejoin de novo
    const foe = bia.state.enemies[0];
    await bia.walkTo(foe.x, foe.y);
    await bia.waitFor(s => bia.me().loc.type === 'lobby', 'Bia morrer e renascer no lobby', 60000);
    assert(bia.state.party && bia.state.party.members.length === 2, 'morreu mas o time continua');
    assert(caio.me().loc.type === 'dungeon', 'Caio segue na masmorra após a morte da Bia');
    await caio.waitToast(/caiu na masmorra/, 'Caio saber da morte da Bia');
    await bia.walkTo(560, 160);
    bia.send({ type: 'interact', target: 'gladiador' });
    await bia.waitFor(s => bia.me().loc.type === 'dungeon', 'Bia voltar após morrer');
    assert(bia.me().loc.grupo === grupoTime, 'depois da morte, portal cai na mesma ida do time');

    // solo continua funcionando: Ana entra sozinha noutra instância
    await ana.walkTo(700, 160);
    ana.send({ type: 'interact', target: 'dragao' });
    await ana.waitFor(s => ana.me().loc.type === 'dungeon', 'Ana entrar solo');
    assert(ana.me().loc.grupo && ana.me().loc.grupo !== grupoTime, 'solo = instância própria');
    assert(ana.state.enemies.length > 0, 'solo tem os monstros dela');
    await ana.walkTo(52, 270);
    ana.send({ type: 'interact', target: 'sair' });
    await ana.waitFor(s => ana.me().loc.type === 'lobby', 'Ana voltar solo ao lobby');

    // sair do time (no lobby): Bia volta, sai, time se desfaz
    await bia.walkTo(52, 270);
    bia.send({ type: 'interact', target: 'sair' });
    await bia.waitFor(s => bia.me().loc.type === 'lobby', 'Bia voltar ao lobby pra sair do time');
    bia.send({ type: 'partyLeave' });
    await bia.waitFor(s => s.party === null && bia.me().partyId === null, 'Bia sair do time');
    await caio.waitFor(s => s.party === null, 'time se desfazer pro Caio também');

    // desconectar sai do time
    for (let i = 0; i < 12 && bia.invites.length < 3; i++) { // espera o cooldown passar
      ana.send({ type: 'partyInvite', target: 'bia' });
      await sleep(1500);
    }
    assert(bia.invites.length === 3, 'Ana conseguiu convidar de novo depois do cooldown');
    bia.send({ type: 'partyRespond', accept: true });
    await ana.waitFor(s => s.party && s.party.members.length === 2, 'Ana+Bia viram time');
    bia.ws.close();
    await ana.waitFor(s => s.party === null, 'desconectar desfaz o time de quem ficou');
    await ana.waitToast(/desconectou e saiu do time/, 'Ana saber da desconexão');

    ana.ws.close(); caio.ws.close();
    console.log('\nTODOS OS TESTES DE TIME PASSARAM');
  } finally {
    server.kill();
    try { fs.unlinkSync(DATA); } catch {}
  }
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
