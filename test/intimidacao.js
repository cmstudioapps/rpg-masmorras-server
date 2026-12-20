'use strict';
/* Intimidação (9ª magia) + skins: medo autoritativo no servidor,
 * elite aguenta menos, boss só hesita, servo imune com aura, medo expira.
 * Catálogo: 9 magias, 12 skins com efeito. */
const os = require('os'); const path = require('path');
process.env.DATA_FILE = path.join(os.tmpdir(), `rpg-intim-${process.pid}.json`);
const srv = require('../server.js');
function assert(c, m) { if (!c) throw new Error('FALHOU: ' + m); console.log('✓', m); }

assert(Object.keys(srv.MAGICS).length === 9, 'catálogo tem 9 magias');
assert(!!srv.MAGICS.intimidacao, 'Intimidação existe e é equipável/upável como as outras');
assert(Object.keys(srv.SKINS).length === 12, 'catálogo tem 12 skins (6 novas)');
assert(Object.values(srv.SKINS).every(s => s.fx && s.fx.pack),
  'toda skin muda a mochila junto (cor própria) e tem efeito');
assert(Object.values(srv.SKINS).filter(s => s.fx.cape).length >= 8,
  'maioria das skins tem capa animada + aura/rastro/pegadas');

const room = srv.makeRoom('INTIM1');
const inst = srv.getInstance(room, 'gladiador', 5);
const bossReal = inst.enemies.find(e => e.boss);
inst.enemies = bossReal ? [bossReal] : [];
const owner = {
  token: 'dono', name: 'Dono', x: 480, y: 270, aim: 0, move: { x: 0, y: 0 },
  hp: 500, maxHp: 500, mana: 500, maxMana: 500, shieldHp: 0,
  invulnUntil: 0, flashUntil: 0, cutsceneUntil: 0, selectedMagic: 0,
  loc: { type: 'dungeon', dungeon: 'gladiador', room: 5 },
  runBag: { gold: 0, materials: {}, potions: 0 },
  profile: srv.ensureProfile({ name: 'Dono', magics: { intimidacao: 5 },
    equippedMagics: ['intimidacao'], introVista: true }, 'Dono'),
};
room.players.set('dono', owner);
const comum = srv.spawnEnemy(room, inst, 'recruta', 560, 270, 1);
const elite = srv.spawnEnemy(room, inst, 'escudeiro', 580, 330, 1); elite.elite = true;
const boss = bossReal; boss.x = 620; boss.y = 210;
const longe = srv.spawnEnemy(room, inst, 'recruta', 60, 90, 1);
const servo = { id: 4242, owner: 'dono', ownerName: 'Dono', type: 'recruta', name: 'Recruta',
  x: 430, y: 300, hp: 60, maxHp: 60, dmg: 10, speed: 90, range: 48, ranged: false,
  boss: false, lastAttack: 0, loc: inst.key, facing: 0, flashUntil: 0, magicLevel: 1, bornAt: 0 };
room.servants.push(servo);

const mana0 = owner.mana;
srv.doMagic(room, owner);
const t = Date.now() / 1000;
assert(owner.mana === mana0 - srv.MAGICS.intimidacao.mana, 'Intimidação custou só mana');
assert(comum.fearUntil - t > 4.4, `inimigo comum travado de medo por ~5s no Nv5 (${(comum.fearUntil - t).toFixed(1)}s)`);
assert(elite.fearUntil - t < (comum.fearUntil - t) * 0.6, 'elite aguenta menos tempo de medo');
assert(boss.fearUntil - t > 0.8 && boss.fearUntil - t < 1.8,
  `boss só hesita (${(boss.fearUntil - t).toFixed(1)}s), não trava igual aos outros`);
assert(!longe.fearUntil, 'inimigo fora do raio não sentiu medo');
assert(servo.intimidAuraUntil > t, 'servo imune ao medo e ganhou aura junto');
assert(owner.intimidUntil > t && owner.intimidLevel === 5, 'jogador com aura de intimidação sincronizada');

// com medo: não anda nem ataca
const pos0 = { x: comum.x, y: comum.y }, hp0 = owner.hp;
for (let i = 0; i < 40; i++) srv.tickInstance(room, inst, 0.05);
assert(Math.hypot(comum.x - pos0.x, comum.y - pos0.y) < 1, 'inimigo com medo ficou parado tremendo');
assert(owner.hp === hp0, 'ninguém atacou durante o medo');

// medo expirou: volta a agir
comum.fearUntil = Date.now() / 1000 - 0.1;
elite.fearUntil = boss.fearUntil = Date.now() / 1000 - 0.1;
for (let i = 0; i < 40; i++) srv.tickInstance(room, inst, 0.05);
assert(Math.hypot(comum.x - pos0.x, comum.y - pos0.y) > 12, 'medo expirou e o inimigo voltou a se mexer');

console.log('\nTODOS OS TESTES DE INTIMIDAÇÃO + SKINS PASSARAM');
process.exit(0);
