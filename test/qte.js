'use strict';
/* QTE de boss em slow motion: especial telegrafado dispara a disputa,
 * sucesso martelando atordoa e deixa vulnerável, falha aplica dano grande,
 * servo ajudando enche medidor com teto, anti-macro no servidor. */
process.env.DATA_FILE = require('path').join(require('os').tmpdir(), `rpg-qte-${process.pid}.json`);
const srv = require('../server.js');
function assert(c, m) { if (!c) throw new Error('FALHOU: ' + m); console.log('✓', m); }
const nowS = () => Date.now() / 1000;

const profile = srv.ensureProfile({
  name: 'Recruta', gold: 0, materials: {}, weapons: ['espada_treino'], equippedWeapon: 'espada_treino',
  magics: { bola_fogo: 1, levantar_servo: 1 }, equippedMagics: ['bola_fogo'],
  skins: ['padrao'], equippedSkin: 'padrao', chests: {}, xp: 0, level: 8, potions: 0, introVista: true,
}, 'Recruta');
const room = srv.makeRoom('QTE01');
const player = { token: 'recruta', name: 'Recruta', x: 480, y: 270, aim: 0, hp: 900, maxHp: 900,
  mana: 100, maxMana: 100, shieldHp: 0, loc: { type: 'dungeon', dungeon: 'gladiador', room: 5 },
  profile, runBag: { gold: 0, materials: {}, potions: 0 }, move: { x: 0, y: 0 },
  attackHeld: false, selectedMagic: 0, invulnUntil: 0, flashUntil: 0, ws: null,
  grabbedById: null, grabInfo: null, qteInfo: null, qtePressTimes: [], qteHoldUntil: 0, nextAttack: 0 };
room.players.set(player.token, player);
const inst = srv.getInstance(room, 'gladiador', 5);
inst.enemies = []; inst.projectiles = []; inst.zones = []; inst.drops = []; inst.props = []; inst.hazards = [];
const boss = srv.spawnEnemy(room, inst, 'boss_gladiador', 620, 270, 1, true);
boss.nextGrabAt = nowS() + 999; boss.nextQteAt = 0;
function tick(n, dt = 0.05) { for (let i = 0; i < n; i++) srv.tickInstance(room, inst, dt); }
function resetFight() {
  boss.hp = boss.maxHp; boss.qte = null; boss.grab = null; boss.stunUntil = 0;
  boss.vulnerableUntil = 0; boss.fearUntil = 0; boss.freezeUntil = 0;
  boss.x = 620; boss.y = 270; boss.nextQteAt = 0; boss.nextGrabAt = nowS() + 999;
  boss.nextSpecial = nowS() + 999;
  player.hp = player.maxHp = 900; player.x = 480; player.y = 270;
  player.qteInfo = null; player.invulnUntil = 0; player.cutsceneUntil = 0;
  room.events = []; room.servants = [];
}
function startQte() {
  resetFight();
  assert(srv.tryStartQte(room, inst, boss, player), 'especial do boss iniciou QTE telegrafado');
  assert(room.events.some(ev => ev.t === 'qteTelegraph' && ev.kind === 'espada'),
    'telegrafia da espada gigante sincronizada');
  boss.qte.until = nowS() - 0.01;
  tick(1);
  assert(boss.qte && boss.qte.phase === 'active' && player.qteInfo,
    'slow motion ativo: jogador preso na disputa empurrando o golpe');
  assert(room.events.some(ev => ev.t === 'qteStart'), 'evento CLICA! CLICA! sincronizado');
}

// ---- sucesso martelando: contra-ataque + atordoado + vulnerável
startQte();
const bossHpAntes = boss.hp;
for (let i = 0; i < 30; i++) srv.qtePress(room, player); // macro: teto 12/s
assert(boss.qte && boss.qte.progress <= 12 / boss.qte.needed + 0.001,
  `teto anti-macro: 30 apertos instantâneos contam no máximo 12 (progresso ${boss.qte.progress.toFixed(2)})`);
player.qtePressTimes = []; // passou 1s de martelada honesta
for (let i = 0; i < 20 && boss.qte; i++) srv.qtePress(room, player);
assert(!boss.qte && !player.qteInfo, 'medidor encheu: QTE resolvido');
assert(room.events.some(ev => ev.t === 'qteSuccess'), 'contra-ataque cinematográfico sincronizado');
assert(boss.hp < bossHpAntes, `contra-ataque machucou o boss (${bossHpAntes} -> ${Math.round(boss.hp)})`);
assert(boss.stunUntil > nowS() && boss.vulnerableUntil > nowS(),
  'boss atordoado e vulnerável depois do sucesso');
const hpVuln = boss.hp;
srv.damageEnemy(room, inst, boss, 100, player, { magic: true });
assert(hpVuln - boss.hp >= 150, `janela vulnerável: dano extra (${Math.round(hpVuln - boss.hp)} de 100)`);
assert(player.invulnUntil > nowS(), 'invencibilidade breve depois de repelir');

// ---- falha: golpe cheio com dano grande e arremesso
startQte();
boss.qte.endsAt = nowS() - 0.01;
const xAntes = player.x;
tick(1);
assert(!boss.qte && !player.qteInfo, 'tempo esgotado: QTE falhou e soltou');
assert(player.hp < 900 - 40, `golpe cheio deu dano grande (900 -> ${Math.round(player.hp)})`);
assert(Math.abs(player.x - xAntes) > 60, 'jogador arremessado pelo golpe');
assert(room.events.some(ev => ev.t === 'qteFail'), 'evento de falha sincronizado');

// ---- servo ajudando batendo no boss (com teto) + segurar
startQte();
const servo = { id: 4242, uid: 'sv-qte', owner: player.token, ownerName: player.name,
  type: 'recruta', name: 'Recruta da Arena', baseName: 'Recruta da Arena',
  x: 560, y: 320, hp: 400, maxHp: 400, dmg: 8, speed: 110, range: 48, ranged: false,
  boss: false, lastAttack: 0, loc: inst.key, facing: 0, flashUntil: 0, magicLevel: 1,
  magias: [], arma: null, energia: 0, energiaMax: 100, ordemAtual: null };
room.servants.push(servo);
boss.hp = boss.maxHp = 100000;
for (let i = 0; i < 40; i++) srv.damageEnemy(room, inst, boss, 1, player, { sourceId: servo.id });
assert(boss.qte && boss.qte.helpProgress <= 0.35 + 0.001 && boss.qte.progress > 0.2,
  `servo lutando durante o QTE ajuda no medidor com teto (ajuda ${boss.qte.helpProgress.toFixed(2)})`);
srv.qteHold(room, player, true);
const progAntes = boss.qte.progress;
tick(10);
assert(!boss.qte || boss.qte.progress > progAntes, 'opção segurar também enche o medidor');
if (boss.qte) { player.qtePressTimes = []; for (let i = 0; i < 20 && boss.qte; i++) srv.qtePress(room, player); }
assert(!boss.qte, 'ajuda do servo + segurar/martelar fecharam a disputa');

// ---- sem spam: recarga do QTE
resetFight();
boss.nextQteAt = nowS() + 16;
assert(!srv.tryStartQte(room, inst, boss, player), 'recarga impede QTE em spam');

console.log('\nTODOS OS TESTES DE QTE DE BOSS PASSARAM');
process.exit(0);
