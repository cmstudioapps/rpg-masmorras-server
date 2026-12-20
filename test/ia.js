'use strict';
/* IA dos NPCs + exército sem limite:
 * - servo arqueiro levantado em cima de espinho SAI e sobrevive (bug do Caio)
 * - dono parado em cima de espinho não arrasta o servo pro espinho
 * - ranged inimigo mantém distância (kite) e não para em perigo
 * - melee cerca sem empilhar; NPC sai de zona telegrafada antes de explodir
 * - rota contorna o perigo em vez de atravessar
 * - Levantar Servo SEM LIMITE: 6 levantados com a magia no Nv 1, todos
 *   seguem em formação, persistem na conta e voltam sem duplicar */
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_FILE = path.join(os.tmpdir(), `rpg-ia-${process.pid}.json`);
const srv = require('../server.js');

function assert(cond, msg) { if (!cond) throw new Error('FALHOU: ' + msg); console.log('✓', msg); }
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function fakeOwner(room, x, y) {
  const owner = {
    token: 'dono', name: 'Dono', x, y, aim: 0, move: { x: 0, y: 0 },
    hp: 500, maxHp: 500, mana: 2000, maxMana: 2000, shieldHp: 0, shieldLevel: 0,
    invulnUntil: 0, flashUntil: 0, cutsceneUntil: 0, selectedMagic: 0,
    loc: { type: 'dungeon', dungeon: 'gladiador', room: 0 },
    runBag: { gold: 0, materials: {}, potions: 0 },
    profile: srv.ensureProfile({
      name: 'Dono', gold: 0, materials: {}, weapons: ['espada_treino'],
      equippedWeapon: 'espada_treino', magics: { levantar_servo: 1 },
      equippedMagics: ['levantar_servo'], skins: ['padrao'], equippedSkin: 'padrao',
      chests: {}, xp: 0, level: 5, potions: 0, introVista: true, servos: [],
    }, 'Dono'),
  };
  room.players.set(owner.token, owner);
  return owner;
}
function tick(room, inst, seconds) {
  const steps = Math.round(seconds / 0.05);
  for (let i = 0; i < steps; i++) srv.tickInstance(room, inst, 0.05);
}

// ---------- 1. servo arqueiro em cima de espinho: sai e sobrevive
{
  const room = srv.makeRoom('IA0001');
  const inst = srv.getInstance(room, 'gladiador', 0);
  inst.enemies = [];
  const hz = inst.hazards[0];
  const owner = fakeOwner(room, hz.x, hz.y); // dono parado EM CIMA do espinho
  const servo = {
    id: 9001, owner: 'dono', ownerName: 'Dono', type: 'arqueiro', name: 'Arqueiro da Arena',
    baseName: 'Arqueiro da Arena', x: hz.x, y: hz.y, hp: 40, maxHp: 40, dmg: 10,
    speed: 84, range: 48, ranged: true, boss: false, lastAttack: 0,
    loc: inst.key, facing: 0, flashUntil: 0, magicLevel: 1, bornAt: 0,
  };
  room.servants.push(servo);
  tick(room, inst, 6);
  assert(servo.hp > 28, `servo arqueiro saiu do espinho e sobreviveu (hp ${servo.hp.toFixed(0)}/40)`);
  assert(!srv.pointDanger(inst, servo.x, servo.y, 'servant', 4),
    'servo não está parado em cima de perigo');
  assert(dist(servo, owner) < 260, `servo continua perto do dono (${Math.round(dist(servo, owner))}px)`);
  const hpDepois = servo.hp;
  tick(room, inst, 4);
  assert(servo.hp >= hpDepois - 0.5, 'servo não continua tomando dano de espinho parado');
}

// ---------- 2. rota contorna o perigo
{
  const room = srv.makeRoom('IA0002');
  const inst = srv.getInstance(room, 'gladiador', 0);
  const hz = inst.hazards[0];
  const path = srv.findPath(inst, { x: hz.x - 260, y: hz.y }, { x: hz.x + 260, y: hz.y }, 'enemy');
  const through = path.filter(p => srv.pointDanger(inst, p.x, p.y, 'enemy', 4));
  assert(through.length === 0, `rota contorna o espinho (${path.length} pontos, nenhum em perigo)`);
}

// ---------- 3. ranged inimigo kite: jogador correndo atrás, ele mantém distância
{
  const room = srv.makeRoom('IA0003');
  const inst = srv.getInstance(room, 'gladiador', 0);
  inst.enemies = [];
  const owner = fakeOwner(room, 300, 270);
  const archer = srv.spawnEnemy(room, inst, 'arqueiro', 520, 270, 1);
  let minDist = Infinity, shots = 0, colado = 0, somaDist = 0, amostras = 0;
  for (let i = 0; i < 160; i++) { // 8s simulados perseguindo
    const d = dist(owner, archer);
    owner.x += ((archer.x - owner.x) / d) * 185 * 0.05;
    owner.y += ((archer.y - owner.y) / d) * 185 * 0.05;
    srv.tickInstance(room, inst, 0.05);
    if (i > 30) {
      const dd = dist(owner, archer);
      minDist = Math.min(minDist, dd); somaDist += dd; amostras++;
      if (dd < 60) colado++;
    }
    shots = Math.max(shots, inst.projectiles.length);
    archer.lastAttack = 0; // relógio real x tempo simulado: libera o tiro
  }
  assert(colado / amostras < 0.25 && somaDist / amostras > 90,
    `arqueiro fez kite: distância média ${Math.round(somaDist / amostras)}px, colado só ${Math.round(colado / amostras * 100)}% do tempo (mínima ${Math.round(minDist)}px)`);
  assert(!srv.pointDanger(inst, archer.x, archer.y, 'enemy', 4), 'arqueiro não parou em perigo fugindo');
  assert(shots > 0, 'arqueiro atirou mantendo distância e linha de visão');
}

// ---------- 4. melee cerca sem empilhar
{
  const room = srv.makeRoom('IA0004');
  const inst = srv.getInstance(room, 'gladiador', 0);
  inst.enemies = [];
  const owner = fakeOwner(room, 480, 270);
  owner.hp = owner.maxHp = 100000;
  const pack = [];
  for (let i = 0; i < 5; i++) pack.push(srv.spawnEnemy(room, inst, 'recruta', 700 + i * 8, 270 + i * 6, 1));
  tick(room, inst, 7);
  let minPair = Infinity;
  for (let i = 0; i < pack.length; i++)
    for (let j = i + 1; j < pack.length; j++)
      minPair = Math.min(minPair, dist(pack[i], pack[j]));
  assert(minPair > 24, `melee cercou em leque sem empilhar (menor distância entre eles ${Math.round(minPair)}px)`);
  assert(pack.every(e => dist(e, owner) < 130), 'todos chegaram no alvo');
  assert(pack.every(e => !srv.pointDanger(inst, e.x, e.y, 'enemy', 4)), 'nenhum melee parado em perigo');
}

// ---------- 5. NPC sai da zona telegrafada antes de explodir
{
  const room = srv.makeRoom('IA0005');
  const inst = srv.getInstance(room, 'gladiador', 0);
  inst.enemies = [];
  const owner = fakeOwner(room, 200, 270);
  const e = srv.spawnEnemy(room, inst, 'recruta', 600, 270, 1);
  inst.zones.push({ id: 9100, x: e.x, y: e.y, r: 70, dmg: 50, friendly: true,
    owner: 'dono', at: Date.now() / 1000 + 30, kind: 'meteoro' }); // telegrafado
  tick(room, inst, 3);
  assert(Math.hypot(e.x - 600, e.y - 270) > 78,
    `NPC saiu da zona do meteoro antes da explosão (${Math.round(Math.hypot(e.x - 600, e.y - 270))}px do centro)`);
}

// ---------- 6. SEM LIMITE: 6 servos com a magia no Nv 1
{
  const room = srv.makeRoom('IA0006');
  const inst = srv.getInstance(room, 'gladiador', 0);
  inst.enemies = [];
  const owner = fakeOwner(room, 480, 300);
  for (let i = 0; i < 6; i++)
    inst.corpses.push({ id: 9200 + i, type: i % 2 ? 'arqueiro' : 'recruta',
      name: i % 2 ? 'Arqueiro da Arena' : 'Recruta da Arena',
      x: 430 + i * 22, y: 300 + (i % 3) * 18, boss: false, expires: Date.now() / 1000 + 300 });
  const mana0 = owner.mana;
  for (let i = 0; i < 6; i++) srv.doMagic(room, owner);
  assert(room.servants.length === 6,
    `levantou 6 servos com Levantar Servo Nv 1 — sem limite (custo: ${mana0 - owner.mana} de mana, só mana)`);
  // exército inteiro segue em formação, sem empilhar e sem parar em perigo
  owner.x = 200; owner.y = 270; owner.aim = Math.PI;
  tick(room, inst, 8);
  let minPair = Infinity;
  const army = room.servants;
  for (let i = 0; i < army.length; i++)
    for (let j = i + 1; j < army.length; j++)
      minPair = Math.min(minPair, dist(army[i], army[j]));
  assert(army.every(s => dist(s, owner) < 340), 'exército inteiro acompanhou o dono');
  assert(minPair > 20, `formação sem empilhar (menor distância ${Math.round(minPair)}px)`);
  assert(army.every(s => !srv.pointDanger(inst, s.x, s.y, 'servant', 4)), 'nenhum servo parado em perigo');
  // persiste a lista inteira e volta sem duplicar
  srv.persistServants(room, owner);
  assert(owner.profile.servos.length === 6, 'conta salvou os 6 servos');
  const migrated = srv.ensureProfile(owner.profile, 'Dono');
  assert(migrated.servos.length === 6, 'migração de conta não corta o exército (magia Nv 1)');
  room.servants = [];
  owner.loc = { type: 'lobby' }; owner.x = 480; owner.y = 430;
  srv.spawnPersistedServants(room, owner);
  assert(room.servants.length === 6, 'relogin: os 6 voltaram ao lado do dono, sem duplicar');
  srv.spawnPersistedServants(room, owner);
  assert(room.servants.length === 6, 'spawn repetido não duplica o exército');
}

console.log('\nTODOS OS TESTES DE IA + EXÉRCITO SEM LIMITE PASSARAM');
process.exit(0);
