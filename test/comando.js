'use strict';
/* Sistema de comando do exército: equipar magia/arma no servo (validado),
 * servo conjurando com energia própria, ordem de defender dono com vida
 * baixa mudando o alvo, bloqueio de projétil com o corpo e morte
 * PERMANENTE removendo do exército e persistindo no mural. */
process.env.DATA_FILE = require('path').join(require('os').tmpdir(), `rpg-comando-${process.pid}.json`);
const srv = require('../server.js');
function assert(c, m) { if (!c) throw new Error('FALHOU: ' + m); console.log('✓', m); }

const profile = srv.ensureProfile({
  name: 'Capitão', gold: 0, materials: {},
  weapons: ['espada_treino', 'machado'], equippedWeapon: 'espada_treino',
  weaponLevels: { espada_treino: 1, machado: 2 },
  magics: { bola_fogo: 2, levantar_servo: 3 }, equippedMagics: ['bola_fogo'],
  skins: ['padrao'], equippedSkin: 'padrao', chests: {}, xp: 0, level: 5, potions: 0, introVista: true,
}, 'Capitão');
const room = srv.makeRoom('CMD01');
const player = { token: 'capitao', name: 'Capitão', x: 480, y: 270, aim: 0, hp: 300, maxHp: 300,
  mana: 100, maxMana: 100, shieldHp: 0, loc: { type: 'dungeon', dungeon: 'gladiador', room: 0 },
  profile, runBag: { gold: 0, materials: {}, potions: 0 }, move: { x: 0, y: 0 },
  attackHeld: false, selectedMagic: 0, invulnUntil: 0, flashUntil: 0, ws: null };
room.players.set(player.token, player);
const inst = srv.getInstance(room, 'gladiador', 0);
function limpar() {
  inst.enemies = []; inst.projectiles = []; inst.zones = []; inst.drops = [];
  inst.props = []; inst.hazards = []; inst.corpses = []; room.events = [];
}
limpar();
function novoServo(extra = {}) {
  const s = { id: 9000 + room.servants.length, uid: 'sv-teste-' + room.servants.length,
    owner: player.token, ownerName: player.name, type: 'recruta', name: 'Recruta da Arena',
    baseName: 'Recruta da Arena', x: 420, y: 270, hp: 400, maxHp: 400, dmg: 10, speed: 110,
    range: 48, ranged: false, boss: false, lastAttack: 0, loc: inst.key, facing: 0,
    flashUntil: 0, magicLevel: 3, bornAt: 0, magias: [], arma: null,
    energia: 100, energiaMax: 100, nextCastAt: 0, castAnimUntil: 0, ordemAtual: null, ...extra };
  room.servants.push(s);
  return s;
}
const servo = novoServo();

// ---- equipar magia: só aprendida, slots pelo nível, sem duplicar
assert(srv.servoMagicSlots(profile) === 2, 'Levantar Servo Nv 3 abre 2 slots de magia');
srv.doMenuAction(room, player, { kind: 'equipServoMagic', servoUid: servo.uid, slot: 0, magicId: 'bola_fogo' });
assert(servo.magias[0] === 'bola_fogo', 'servo equipou Bola de Fogo que o jogador aprendeu');
srv.doMenuAction(room, player, { kind: 'equipServoMagic', servoUid: servo.uid, slot: 1, magicId: 'cura' });
assert(!servo.magias.includes('cura'), 'magia não aprendida pelo jogador é recusada no servo');
profile.magics.cura = 1;
srv.doMenuAction(room, player, { kind: 'equipServoMagic', servoUid: servo.uid, slot: 1, magicId: 'cura' });
assert(servo.magias[1] === 'cura', 'depois de aprender, Cura entra no segundo slot');
srv.doMenuAction(room, player, { kind: 'equipServoMagic', servoUid: servo.uid, slot: 1, magicId: 'bola_fogo' });
assert(servo.magias[1] === 'cura', 'mesma magia nos dois slots é recusada');
srv.doMenuAction(room, player, { kind: 'equipServoMagic', servoUid: servo.uid, slot: 0, magicId: 'levantar_servo' });
assert(servo.magias[0] === 'bola_fogo', 'servo não levanta servo');

// ---- arma reserva: só da mochila, não a da mão do dono, só melee
srv.doMenuAction(room, player, { kind: 'equipServoWeapon', servoUid: servo.uid, weaponId: 'espada_treino' });
assert(!servo.arma, 'arma na mão do dono não vai pro servo');
srv.doMenuAction(room, player, { kind: 'equipServoWeapon', servoUid: servo.uid, weaponId: 'machado' });
assert(servo.arma === 'machado', 'servo melee empunhou o machado reserva +2');
const arqueiro = novoServo({ type: 'arqueiro', name: 'Arqueiro da Arena', ranged: true, x: 380 });
srv.doMenuAction(room, player, { kind: 'equipServoWeapon', servoUid: arqueiro.uid, weaponId: 'machado' });
assert(!arqueiro.arma && servo.arma === 'machado', 'arqueiro não pega arma reserva e não rouba a do outro');
room.servants = room.servants.filter(s => s !== arqueiro);

// ---- servo conjura sozinho com energia própria
limpar();
const alvo = srv.spawnEnemy(room, inst, 'recruta', 640, 270, 1);
alvo.hp = alvo.maxHp = 5000; alvo.speed = 0; alvo.dmg = 0; alvo.nextGrabAt = Date.now() / 1000 + 999;
servo.x = 460; servo.y = 270; servo.energia = 100; servo.nextCastAt = 0;
const energiaAntes = servo.energia;
srv.tickInstance(room, inst, 0.05);
assert(room.events.some(ev => ev.t === 'servoMagic' && ev.magicId === 'bola_fogo'),
  'servo conjurou Bola de Fogo sozinho (evento sincronizado)');
assert(inst.projectiles.some(pr => pr.friendly && pr.sourceId === servo.id),
  'projétil do servo saiu com dono e fonte certos');
assert(servo.energia < energiaAntes, `energia própria gastou (${energiaAntes} -> ${Math.round(servo.energia)})`);

// ---- cura no dono com vida baixa
limpar();
player.hp = 90; servo.magias = ['cura']; servo.energia = 100; servo.nextCastAt = 0;
srv.tickInstance(room, inst, 0.05);
assert(player.hp > 90, `servo curou o dono machucado (90 -> ${Math.round(player.hp)})`);
player.hp = 300;

// ---- ordem defender vida baixa muda o alvo na emergência
limpar();
srv.doMenuAction(room, player, { kind: 'setPreset', preset: 'equilibrado' });
servo.magias = []; servo.arma = null; servo.x = 300; servo.y = 270; servo.hp = servo.maxHp;
const longe = srv.spawnEnemy(room, inst, 'recruta', 250, 270, 1);   // perto do servo, longe do dono
const ameaca = srv.spawnEnemy(room, inst, 'escudeiro', 540, 270, 1); // colado no dono
for (const e of [longe, ameaca]) { e.speed = 0; e.dmg = 0; e.hp = e.maxHp = 5000; e.nextGrabAt = Date.now() / 1000 + 999; }
player.hp = 60; // 20%: emergência
player.lastAttackerId = ameaca.id; player.lastAttackerAt = Date.now() / 1000;
servo.targetId = longe.id;
srv.tickInstance(room, inst, 0.05);
assert(servo.targetId === ameaca.id, 'dono com vida baixa: servo largou o alvo e foi defender o dono');
assert(servo.ordemAtual === 'defendendo o dono!', 'reação visível da emergência registrada');
player.hp = 300; player.lastAttackerId = null;

// ---- bloqueio de projétil com o corpo (dono com vida baixa)
limpar();
player.x = 480; player.y = 270; player.hp = 60;
servo.x = 432; servo.y = 270; servo.hp = servo.maxHp; servo.targetId = null;
const hpServoAntes = servo.hp;
inst.projectiles.push({ id: 777, x: 352, y: 270, vx: 300, vy: 0, dmg: 30,
  friendly: false, sourceId: 1, kind: 'flecha', radius: 7, life: 2 });
for (let i = 0; i < 16; i++) srv.tickInstance(room, inst, 0.05);
assert(player.hp === 60, 'projétil não chegou no dono com vida baixa');
assert(servo.hp < hpServoAntes, `servo se jogou na frente e tomou a flecha (${hpServoAntes} -> ${Math.round(servo.hp)})`);
const blockEv = room.events.find(ev => ev.t === 'servoBlock');
assert(blockEv && blockEv.who === player.token && blockEv.strong && !blockEv.died,
  'evento de sacrifício sincronizado: dono com vida baixa = slow-mo forte, servo sobreviveu');
player.hp = 300;

// ---- preset + exceção persistem na conta
srv.doMenuAction(room, player, { kind: 'setPreset', preset: 'guardiao' });
assert(srv.ordemAtiva(profile, servo, 'bloquear_projeteis_sempre'), 'preset Guardião marca bloqueio sempre');
srv.doMenuAction(room, player, { kind: 'setOrdem', ordem: 'nunca_recuar', servoUid: servo.uid, valor: true });
assert(srv.ordemAtiva(profile, servo, 'nunca_recuar') && !srv.ordemAtiva(profile, { uid: 'outro' }, 'nunca_recuar'),
  'exceção vale só pra aquele servo');
const restaurado = srv.ensureProfile(JSON.parse(JSON.stringify(profile)), 'Capitão');
assert(restaurado.ordensExercito.preset === 'guardiao' &&
  restaurado.ordensExercito.excecoes[servo.uid].nunca_recuar === true,
  'ordens e exceção sobrevivem ao relogin (sanitize da conta)');

// ---- morte permanente: sai do exército, sem cadáver, nome no mural
limpar();
srv.persistServants(room, player);
assert(profile.servos.length === 1 && profile.servos[0].uid === servo.uid,
  'servo persistido na conta com uid/magia/arma');
servo.hp = 0;
srv.cleanupDeadServants(room);
assert(room.servants.length === 0, 'servo morto saiu do exército');
assert(inst.corpses.length === 0, 'morte permanente: nenhum cadáver levantável do servo');
assert(profile.servos.length === 0, 'persistência sem o servo morto (não volta no login)');
assert(profile.muralCaidos.length === 1 && profile.muralCaidos[0].name === 'Recruta da Arena',
  'nome do caído foi pro mural');
const restaurado2 = srv.ensureProfile(JSON.parse(JSON.stringify(profile)), 'Capitão');
assert(restaurado2.servos.length === 0 && restaurado2.muralCaidos.length === 1,
  'morte permanente e mural persistem no relogin');

console.log('\nTODOS OS TESTES DE COMANDO DO EXÉRCITO PASSARAM');
process.exit(0);
