'use strict';
/* IA dos servos: distância não trava ordem agressiva (Caio, 2026-12-22,
 * "se o jogador quer que eles ataquem não tem por que ter limite de
 * distância"). Dois pontos tinham freio de distância incondicional:
 * pickServantTarget recusava alvo novo longe (mesmo com Avançar/Nunca
 * recuar ligada) e updateServants puxava o servo de volta pro dono só
 * por estar longe, mesmo perseguindo um alvo de verdade. */
const fs = require('fs');
const assert = require('assert');
const html = fs.readFileSync('public/index.html', 'utf8');

assert(html.includes('servantOrderOn(s, "advance") || servantOrderOn(s, "neverRetreat")'),
  'Avançar/Nunca recuar tornam o alvo "urgente" (ignora o freio de distância na escolha)');
assert(html.includes('var servoPerseguindoDeVerdade = !!(s.aggro && !s.aggro.dead) && (s.stuckT || 0) <= 2.2;') &&
  html.includes('!servoPerseguindoDeVerdade && dist(s, player) > 560'),
  'servo com alvo de verdade e não travado não é puxado de volta só por estar longe');
/* travar continua puxando de volta mesmo com alvo (travado é travado) */
assert(html.includes('(s.stuckT || 0) > 2.2 && dist(s, player) > 240'),
  'travado de verdade ainda é resgatado, com alvo ou sem');

console.log('servos-ia: distância não barra ordem agressiva OK');
