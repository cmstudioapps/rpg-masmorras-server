'use strict';
/* Rei Demônio (Caio, 2026-12-20): quarto portal, duas salas antes do
 * boss, vida longa calibrada por simulação (difícil <100, não tão fácil
 * >100, muito fácil no 150, impossível pra ninguém), recrutamento caro
 * caindo com o nível e servo com teto próprio. Também cobre a correção
 * do botão guardar/chamar tropa sempre visível com tropa em campo. */
const fs = require('fs');
const path = require('path');
const { assert } = require('./ajuda');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const online = fs.readFileSync(path.join(__dirname, '..', 'public', 'online.js'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

/* estrutura: portal no lobby, masmorra com 2 salas + trono */
assert(/dungeon:"demonio",x:1160/.test(html), 'portal do Rei Demônio no lobby');
const dung = html.match(/demonio: \{\s+name:"Salão do Rei Demônio"[\s\S]*?\n  \}\n\};/);
assert(!!dung, 'masmorra demonio definida');
assert((dung[0].match(/\{ name:/g) || []).length === 3,
  'exatamente 2 salas antes do boss (3 no total)');
assert(dung[0].includes('foes:["demonio"]'), 'última sala é só o Rei');
assert(!/level|nivel/i.test(dung[0].split('rooms:')[0].replace('bossName', '')),
  'sem trava de nível na masmorra nova');

/* boss: vida longa e dano da calibração */
const boss = html.match(/demonio:\{ name:"Rei Demônio",\s+hp:(\d+),speed:\d+,dmg:(\d+)/);
assert(!!boss, 'monstro demonio definido');
const HP = Number(boss[1]), DMG = Number(boss[2]);
assert(HP === 52000 && DMG === 92, `vida/dano calibrados (veio ${HP}/${DMG})`);

/* simulação com as fórmulas reais do cliente:
 * maxHp=120+8*(nv-1); magicDmg=34+2*(nv-1); Bola de Fogo Nv5 power 1,72
 * custo ~26,4; mana regen 19,5/s; arma +5 dano 108 cd 0,378 crit ~22%;
 * magia sustentada pela regen +15% burst, melee 50% de uptime. */
function sim(nv, servos) {
  const magicDmg = 34 + 2 * (nv - 1);
  const fogo = magicDmg * 1.72;
  const dpsMagia = fogo * (19.5 / 26.4) * 1.15;
  const dpsMelee = 108 / 0.378 * 1.11 * 0.5;
  const dps = dpsMagia + dpsMelee + (servos ? 140 : 0);
  return { tempo: HP / dps, dps, maxHp: 120 + 8 * (nv - 1) };
}
const niveis = [50, 80, 100, 120, 150];
const tempos = niveis.map(nv => sim(nv, false).tempo);
console.log('simulação solo sem servos: ' +
  niveis.map((nv, i) => `Nv${nv} ${tempos[i].toFixed(0)}s`).join(' · '));
assert(tempos[0] > 120 && tempos[0] < 185, 'Nv50: luta longa e difícil');
assert(tempos[2] > 82 && tempos[2] < 130, 'Nv100: não tão fácil');
assert(tempos[4] > 58 && tempos[4] < 102, 'Nv150: muito fácil');
for (let i = 1; i < tempos.length; i++)
  assert(tempos[i] < tempos[i - 1], 'tempo cai conforme o nível sobe');
/* sem one-shot: maior golpe (salto 105) não mata nem Nv50 cheio */
assert(105 < sim(50, false).maxHp * 0.35, 'nenhum golpe é one-shot no Nv50');

/* custo de recrutamento: pesado, caindo com o nível do JOGADOR e
 * subindo pouquinho com o nível EVOLUÍDO do Rei que caiu */
function custoRei(nv, reiNv) {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const passos = Math.max(0, (reiNv || 1) - 1);
  return {
    mana: clamp(Math.round(110 - nv * 0.5), 45, 110) +
          Math.min(10, Math.floor(passos / 2)),
    alma: 6 + Math.floor(passos / 10),
    gold: Math.round(clamp(Math.round(6000 - nv * 35), 1500, 6000) *
          (1 + passos * 0.02)),
  };
}
assert(html.includes('c.mana += clamp(Math.round(110 - lvl * 0.5), 45, 110)'),
  'fórmula de mana do recrutamento no cliente');
assert(html.includes('c.gold = Math.round(clamp(Math.round(6000 - lvl * 35), 1500, 6000)'),
  'fórmula de ouro do recrutamento no cliente');
const c50 = custoRei(50, 1), c100 = custoRei(100, 1), c150 = custoRei(150, 1);
assert(c50.mana === 85 && c50.gold === 4250 && c50.alma === 6, 'Nv50 x Rei Nv1: +85 mana, 6 alma, 4250 ouro');
assert(c100.mana === 60 && c100.gold === 2500, 'Nv100 x Rei Nv1: +60 mana, 2500 ouro');
assert(c150.mana === 45 && c150.gold === 1500, 'Nv150 x Rei Nv1: +45 mana, 1500 ouro (piso)');
assert(c50.mana + 40 <= 170, 'custo total de mana cabe no pool máximo (170)');
assert(c50.gold > c100.gold && c100.gold > c150.gold, 'ouro cai com o nível do jogador');
const c50max = custoRei(50, 30);
assert(c50max.mana === 95 && c50max.alma === 8 && c50max.gold === 6715,
  `Rei evoluído no teto custa mais, sem saltos (veio ${JSON.stringify(c50max)})`);
assert(c50max.mana + 40 <= 170, 'mesmo no teto o custo cabe no pool de mana');

/* servo Rei com teto próprio (não quebra esquadrão/duelo) */
assert(html.includes('maxHp = Math.round((2400 * stats.servantScale + player.level * 7)'),
  'servo Rei Demônio com vida teto próprio');

/* materiais/loot/forja/livro/QTE/agarrão/trono */
for (const trecho of ['chifre:', 'sangue:', 'machadorei:', 'herdeiro:',
                      'id:"demonio", title:"O Rei no Trono de Ferro"',
                      'demonio:{ kind:"machado"', 'e.seated = 1',
                      'function drawThrone', 'CHUVA INFERNAL']) {
  assert(html.includes(trecho), 'presente no cliente: ' + trecho);
}

/* online: destino nos dois lados + efeitos do chefe pro convidado */
assert(server.includes("'demonio'"), 'servidor aceita destino demonio');
assert(online.includes('demonio:"demonio"'), 'mapas de destino do online');
assert(online.includes('scene==="demonio"'), 'onlEhMasmorra inclui demonio');
assert(online.includes('efeitos:'), 'snapshot leva telegrafes do chefe');
assert(online.includes('seated'), 'snapshot leva o Rei sentado');

/* botão guardar/chamar sempre visível com tropa; LEVANTAR no cadáver */
const btn = html.match(/function updateServoButton\(\)\{[\s\S]*?\n\}\nvar xpFillEl/);
assert(!!btn, 'updateServoButton presente');
assert(btn[0].includes('cadaverPerto') && btn[0].includes('"LEVANTAR"'),
  'LEVANTAR aparece no contexto do cadáver');
assert(btn[0].includes('areaSegura() && armySize() > 0') &&
       btn[0].includes('scene !== "duelo" && servants.length'),
  'guardar/chamar visível no lobby e na masmorra com tropa');
assert(btn[0].includes('"GUARDAR"') && btn[0].includes('"CHAMAR"'),
  'rótulos GUARDAR/CHAMAR no botão');

/* evolução: incremento pequeno por pessoa que entra, SEM teto (Caio,
 * 2026-12-20: "remover limite de level do rei demonio"), e mais rápido
 * quando o jogador que entra já é mais forte que o nível atual dele */
function escalaRei(nivel) {
  const passos = Math.max(0, nivel - 1);
  return { vida: 1 + passos * 0.0035, dano: 1 + passos * 0.002 };
}
assert(html.includes('hp:1 + extra * 0.0035'), 'escala de vida pequena no cliente');
assert(!html.includes('REI_DEMONIO_NIVEL_MAX'), 'sem teto no cliente');
assert(!server.includes('REI_DEMONIO_NIVEL_MAX'), 'sem teto no servidor');
assert(server.includes("inst.destino === 'demonio'") &&
       server.includes('evoluirReiDemonio(j.nivel)'),
  'servidor evolui o Rei por pessoa que entra, considerando o nível dela');
assert(server.includes('function reiAvancoPorEntrada'),
  'avanço por entrada é função própria (não sempre +1)');
assert(server.includes("'/api/rei-demonio'"), 'endpoint público do nível do Rei');
const nivelAlto = escalaRei(300);
console.log(`Rei no nível 300 (sem teto): vida ${Math.round(HP * nivelAlto.vida)} dano ${Math.round(DMG * nivelAlto.dano)}`);
/* sem teto, mas a curva continua a mesma — sanidade de equilíbrio num
 * marco realista (nível 30, o antigo teto) continua valendo */
const nivel30 = escalaRei(30);
assert(Math.round(HP * nivel30.vida) < HP * 1.11, 'vida no nível 30 sobe ~10%, sem salto');
assert(Math.round(DMG * nivel30.dano) <= 98, 'dano no nível 30 continua sem one-shot');
assert(105 * nivel30.dano < sim(50, false).maxHp * 0.36, 'maior golpe no nível 30 não vira one-shot');
assert(html.includes('" · Rei Nv " + reiDemonioNivel'), 'portal mostra o nível do Rei');
assert(html.includes('d.bossName.toUpperCase()') && html.includes('" · NV " + (bossRef.reiNivel'), 'barra do chefe mostra o nível');
assert(html.includes('{{reiNivel}}'), 'livro da biblioteca mostra o nível atual');
assert(html.includes('reiNivel:reiDemonioNivel'), 'livro recebe o nível dinâmico');
assert(html.includes('corpse.reiNivel'), 'cadáver guarda o nível que o Rei tinha');
assert(html.includes('var reiForca = 1 + Math.max(0, reiNvServo - 1) * 0.005'), 'servo Rei evoluído levanta mais forte');

/* rajada de vento: telegrafe, empurrão com física, replicada */
for (const trecho of ['function reiRajada', 'RAJADA DO TRONO',
                      'ventoT', 'ventoForca', 'kind:"vento"',
                      'collideWorld(player)']) {
  assert(html.includes(trecho), 'rajada presente: ' + trecho);
}
assert(online.includes('rajadaRei'), 'rajada atravessa pro convidado');
assert(online.includes('fx.kind === "vento"'), 'efeito de vento no snapshot');

/* Avaliar (redesenho Caio, 2026-12-20): sem medir — lê a ficha do alvo
 * NA HORA e os ganhos são PERMANENTES (30% vida, 15% dano, 50%
 * velocidade, somados ao que o Rei já tem). A aura de 60s é só aviso
 * visual; nada reverte quando ela apaga. */
for (const trecho of ['function reiIniciarAvaliacao',
                      'function reiAtualizarAvaliacao',
                      'REI_AVALIAR_FRACAO = { vida:0.30, dano:0.15, velocidade:0.50 }',
                      'REI_AVALIAR_AURA_T = 60',
                      'e.maxHp += ganhoHp; e.hp += ganhoHp',
                      'e.dmg += ganhoDmg; e.dmgBase = e.dmg',
                      'e.speed = (e.speedBase || e.speed) + ganhoVel',
                      'e.avaliacaoCd = (e.avaliacaoUsos || 0) < (e.avaliacaoLiberados || 1) ? 6 : 45',
                      'bossStatus']) {
  assert(html.includes(trecho), 'avaliar presente: ' + trecho);
}
assert(html.includes('if (e.avaliacao){') && html.includes('aura poderosa'),
  'aura poderosa enquanto o avaliacao existir (fase única, sem medir)');
assert(!html.includes('av.fase = "bonus"') && !html.includes('fase:"avaliando"'),
  'mecânica antiga de medir 30s não sobrou');
assert(online.includes('ganhoHp:e.avaliacao.ganhoHp'), 'ganho permanente no snapshot');
assert(online.includes('__onlJogadoresNaLuta'), 'host sabe quem tá na luta');
assert(online.includes('deServo'), 'dano de servo não conta na avaliação');
assert(Math.round(912 * 0.30) === 274, '30% de 912 de vida = +274 permanente');
assert(Math.round(66 * 0.15) === 10, '15% de 66 de dano = +10 permanente');
assert(Math.round(242 * 0.50) === 121, '50% de 242 de velocidade = +121 permanente');

/* gatilho instantâneo: primeiro golpe mais forte que o dano atual do
 * Rei já dispara, sem esperar o timer nem o patternCd */
for (const trecho of ['dmgCheio > e.dmg', 'alvoInstantaneo',
                      'reiCandidatosAvaliacao()', 'criterio = "golpe"']) {
  assert(html.includes(trecho), 'gatilho do primeiro golpe presente: ' + trecho);
}
assert(html.includes('dano:(player && typeof weapon === "function")') ||
       html.includes('dano:player ? Math.round(weapon().dmg'),
  'candidato local leva dano de verdade (arma equipada)');
assert(html.includes('velocidade:player ? Math.round(player.speed'),
  'candidato local leva velocidade de verdade');
assert(online.includes('dano:(player && typeof weapon === "function")'),
  'candidato local do host leva dano de verdade');
assert(online.includes('velocidade:242'), 'candidato remoto tem velocidade estimada (protocolo não transmite upgrade)');
assert(online.includes('vidaMax:r.vidaMax'), 'vida máxima do convidado chega ao host');

/* Avaliar sob pressão: até 3 usos, 2º sempre no mais forte */
for (const trecho of ['e.avaliacaoUsos = 0', 'e.avaliacaoLiberados = 1',
                      'function reiLiberarPressao', 'function reiVerificarPressao',
                      'function reiRegistrarDanoPressao',
                      'var limiares = [0.70, 0.40]',
                      'soma >= e.maxHp * 0.10',
                      'criterio = uso === 2 ? "forte" : "dano"',
                      'O REI SE SENTE PRESSIONADO!',
                      'o mais forte do time',
                      '"Avaliar " + (e.avaliacao.uso || "?") + "/3 em "',
                      'até 3 usos por luta',
                      'recarga curta de 6 segundos']) {
  assert(html.includes(trecho), 'avaliar sob pressão presente: ' + trecho);
}
assert(online.includes('avaliacaoUsos:e.avaliacaoUsos'), 'usos do Avaliar no snapshot');
assert(online.includes('pressaoNivel:e.pressaoNivel'), 'pressão do Rei no snapshot');
assert(online.includes('criterio:e.avaliacao.criterio'), 'critério do Avaliar no snapshot');
assert(online.includes('nivel:r.nivel || 1'), 'nível do convidado chega ao host (mais forte)');

/* tela de derrota com cinema + espectador em time */
for (const trecho of ['function dieInDungeon', 'morte-cinema',
                      'Quem te derrubou:', 'Ficou no baú onde você caiu',
                      'Servos caídos nesta ida', 'VOLTAR PRA BASE',
                      'death-panel', 'servosCaidosNaIda',
                      'ultimoAtacanteNome']) {
  assert(html.includes(trecho), 'tela de derrota presente: ' + trecho);
}
for (const trecho of ['ESPECTAR O TIME', 'onlEspBase',
                      'function onlMostrarDerrotaTimeTodo',
                      'O time inteiro caiu, recruta.',
                      'causa:(typeof ultimaMorte']) {
  assert(online.includes(trecho), 'derrota em time presente: ' + trecho);
}

console.log('\nREI DEMÔNIO OK');
