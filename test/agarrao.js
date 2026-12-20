'use strict';
/* Mecânica de agarrão (padrão PS): telegrafia pra rolar pra fora, escape
 * martelando com teto anti-macro, modo segurar, falha com arremesso,
 * servo/aliado ajudando no medidor (com teto), Intimidação quebrando,
 * imunidade pós-escape e boss exigindo mais apertos. Servidor autoritativo. */
const os = require('os'); const path = require('path');
process.env.DATA_FILE = path.join(os.tmpdir(), `rpg-agarrao-${process.pid}.json`);
const srv = require('../server.js');
function assert(c, m) { if (!c) throw new Error('FALHOU: ' + m); console.log('✓', m); }
const nowS = () => Date.now() / 1000;

const room = srv.makeRoom('AGR001');
const inst = srv.getInstance(room, 'gladiador', 0);
inst.enemies = []; inst.hazards = []; inst.zones = []; inst.projectiles = [];
const player = {
  token: 'dono', name: 'Dono', x: 480, y: 270, aim: 0, move: { x: 0, y: 0 },
  hp: 900, maxHp: 900, mana: 500, maxMana: 500, shieldHp: 0,
  invulnUntil: 0, flashUntil: 0, cutsceneUntil: 0, selectedMagic: 0,
  grabbedById: null, grabInfo: null, grabImmuneUntil: 0, grabPressTimes: [], grabHoldUntil: 0,
  loc: { type: 'dungeon', dungeon: 'gladiador', room: 0 },
  runBag: { gold: 0, materials: {}, potions: 0 },
  profile: srv.ensureProfile({ name: 'Dono', magics: { intimidacao: 2 },
    equippedMagics: ['intimidacao'], introVista: true }, 'Dono'),
};
room.players.set('dono', player);
const fera = srv.spawnEnemy(room, inst, 'fera_arena', 540, 270, 1);

function resetFight() {
  inst.enemies = [fera]; room.servants = []; room.events = [];
  fera.hp = fera.maxHp; fera.grab = null; fera.stunUntil = 0; fera.fearUntil = 0;
  fera.freezeUntil = 0; fera.x = 540; fera.y = 270; fera.nextGrabAt = 0;
  player.x = 480; player.y = 270; player.hp = 900; player.mana = 500;
  player.grabbedById = null; player.grabInfo = null;
  player.grabImmuneUntil = 0; player.invulnUntil = 0; player.grabPressTimes = [];
}
function telegraph() { srv.tickInstance(room, inst, 0.05); }
function grabNow() {
  resetFight(); telegraph();
  assert(fera.grab && fera.grab.phase === 'telegraph', 'telegrafia do agarrão disparou');
  fera.grab.until = nowS() - 0.01;
  srv.tickInstance(room, inst, 0.05);
  assert(fera.grab && fera.grab.phase === 'grabbing' && player.grabbedById === fera.id,
    'agarrão pegou: vítima presa no servidor');
}

// estilos por NPC + boss exige mais apertos
assert(srv.grabStyleFor(fera) === 'pescoco', 'fera/bruto agarra pelo pescoço');
const elite = srv.spawnEnemy(room, inst, 'escudeiro', 700, 200, 1); elite.elite = true;
assert(srv.grabStyleFor(elite) === 'bracos', 'elite agarra com os dois braços');
assert(srv.grabStyleFor({ boss: true, type: 'boss_gladiador' }) === 'rede', 'Gladiador agarra com rede');
assert(srv.grabStyleFor({ boss: true, type: 'boss_dragao' }) === 'garra', 'Rei Dragão agarra na garra');
assert(srv.grabStyleFor({ boss: true, type: 'boss_furia' }) === 'chao', 'Fúria imobiliza no chão');
assert(srv.grabParams({ boss: true, type: 'boss_furia', elite: false }).needed >
       srv.grabParams(fera).needed, 'boss exige mais apertos que monstro comum');
assert(srv.grabStyleFor({ type: 'arqueiro', ranged: true, elite: true }) === null,
  'ranged não agarra (nem elite)');

// telegrafia dá pra escapar rolando pra longe
resetFight(); telegraph();
assert(room.events.some(ev => ev.t === 'grabTelegraph'), 'evento de telegrafia sincronizado');
player.x = 120; player.invulnUntil = nowS() + 0.4; // rolou pra fora
fera.grab.until = nowS() - 0.01;
srv.tickInstance(room, inst, 0.05);
assert(!fera.grab && !player.grabbedById, 'rolar pra fora da telegrafia escapa do agarrão');
assert(room.events.some(ev => ev.t === 'grabMiss'), 'evento de agarrão errado sincronizado');

// agarrado toma dano aos poucos e não ataca
grabNow();
const hp0 = player.hp;
for (let i = 0; i < 40; i++) srv.tickInstance(room, inst, 0.05);
assert(player.hp < hp0, `dano aos poucos enquanto agarrado (${hp0} -> ${player.hp})`);
const foeHp = fera.hp;
srv.doAttack(room, player);
assert(fera.hp === foeHp, 'agarrado não ataca: só se debate');

// martelar com teto anti-macro, depois escape de verdade
for (let i = 0; i < 30; i++) srv.grabEscapePress(room, player);
assert(fera.grab && fera.grab.progress <= 12 / fera.grab.par.needed + 0.001,
  `teto anti-macro: 30 apertos instantâneos contaram no máximo 12 (progresso ${fera.grab.progress.toFixed(2)})`);
player.grabPressTimes = []; // passou 1 segundo martelando de verdade
for (let i = 0; i < 4 && fera.grab; i++) srv.grabEscapePress(room, player);
assert(!fera.grab && !player.grabbedById, 'medidor encheu: escape!');
assert(player.grabImmuneUntil > nowS() + 3, 'imunidade pós-escape ativa');
assert(player.invulnUntil > nowS(), 'invencibilidade breve pós-escape');
assert(fera.stunUntil > nowS(), 'agarrador empurrado e atordoado no escape');
assert(room.events.some(ev => ev.t === 'grabEscape'), 'evento de escape sincronizado');

// imunidade pós-escape bloqueia novo agarrão (sem spam)
fera.stunUntil = 0; fera.nextGrabAt = 0; fera.x = 540; fera.y = 270;
player.x = 480; player.y = 270; player.invulnUntil = 0;
telegraph();
assert(!fera.grab, 'imune pós-escape: NPC não agarra de novo na hora');

// modo segurar enche o medidor sem martelar
grabNow();
srv.grabHold(room, player, true);
for (let i = 0; i < 140 && fera.grab; i++) {
  if (i % 10 === 0) srv.grabHold(room, player, true); // heartbeat do cliente
  srv.tickInstance(room, inst, 0.05);
}
assert(!player.grabbedById, 'segurar (acessibilidade) também liberta');
const controles = srv.sanitizeControles({ segurarAgarrao: true, teclas: { libertar: 'g', mochila: 'n' } });
assert(controles.segurarAgarrao === true && controles.teclas.libertar === 'g' && controles.teclas.mochila === 'n',
  'opção segurar + tecla de libertar/mochila salvas e validadas na conta');

// demorou: arremesso com dano grande e solta
grabNow();
const hpAntes = player.hp, xAntes = player.x;
fera.grab.until = nowS() - 0.01;
srv.tickInstance(room, inst, 0.05);
assert(!player.grabbedById && !fera.grab, 'tempo esgotado: soltou no arremesso');
assert(player.hp <= hpAntes - 20, `arremesso deu dano grande (${hpAntes} -> ${player.hp})`);
assert(Math.abs(player.x - xAntes) > 60, 'vítima arremessada pra longe');
assert(room.events.some(ev => ev.t === 'grabThrow'), 'evento de arremesso sincronizado');

// servo ataca o agarrador e ajuda no medidor (com teto)
grabNow();
fera.hp = fera.maxHp = 100000; // aguentar os golpes do teste sem morrer
const servo = { id: 777001, owner: 'dono', ownerName: 'Dono', type: 'recruta', name: 'Recruta',
  x: 500, y: 320, hp: 200, maxHp: 200, dmg: 12, speed: 120, range: 48, ranged: false,
  boss: false, lastAttack: 0, loc: inst.key, facing: 0, flashUntil: 0, magicLevel: 1, bornAt: 0 };
room.servants.push(servo);
const grabberHp0 = fera.hp;
for (let i = 0; i < 10; i++) { servo.lastAttack = 0; srv.tickInstance(room, inst, 0.05); }
assert(fera.hp < grabberHp0, 'servo atacou o agarrador do dono');
assert(fera.grab && fera.grab.progress > 0.05,
  `golpes do servo encheram o medidor (progresso ${fera.grab.progress.toFixed(2)})`);
// aliado de sala batendo também ajuda
const ally = { token: 'aliado', name: 'Aliado', x: 430, y: 270, hp: 300, maxHp: 300,
  loc: player.loc, profile: player.profile };
const progAntes = fera.grab.progress;
srv.damageEnemy(room, inst, fera, 5, ally, {});
assert(fera.grab.progress > progAntes, 'outro jogador batendo no agarrador ajuda no medidor');

for (let i = 0; i < 40; i++) srv.damageEnemy(room, inst, fera, 1, player, { sourceId: servo.id });
assert(fera.grab && fera.grab.helpProgress <= 0.45 + 0.001,
  'ajuda tem teto: servo acelera, quem liberta é o jogador martelando');

// Intimidação quebra o agarrão
grabNow();
srv.doMagic(room, player);
assert(!player.grabbedById && !fera.grab, 'Intimidação quebrou o agarrão');
assert(fera.fearUntil > nowS(), 'agarrador ficou com medo depois da Intimidação');

console.log('\nTODOS OS TESTES DE AGARRÃO PASSARAM');
process.exit(0);
