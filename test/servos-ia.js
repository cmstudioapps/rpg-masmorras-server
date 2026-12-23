'use strict';
/* IA dos servos: distância não trava ordem agressiva (Caio, 2026-12-22,
 * "se o jogador quer que eles ataquem não tem por que ter limite de
 * distância"). Dois pontos tinham freio de distância incondicional:
 * pickServantTarget recusava alvo novo longe (mesmo com Avançar/Nunca
 * recuar ligada) e updateServants puxava o servo de volta pro dono só
 * por estar longe, mesmo perseguindo um alvo de verdade.
 *
 * Depois ganhou duas ordens novas que abandonam o dono de propósito:
 * Proteger um aliado do time (escolta quem o jogador escolher, com
 * seleção automática se só tem 1 aliado) e Evitar inimigos a todo
 * custo (foge de tudo, até na arena de duelo). */
const fs = require('fs');
const assert = require('assert');
const html = fs.readFileSync('public/index.html', 'utf8');

assert(html.includes('servantOrderOn(s, "advance") || servantOrderOn(s, "neverRetreat") ||\n    protegendoAliado;'),
  'Avançar/Nunca recuar/Proteger aliado tornam o alvo "urgente" (ignora o freio de distância na escolha)');
assert(html.includes('var leashSuspensa = evitandoInimigos || servoPerseguindoDeVerdade;') &&
  html.includes('!leashSuspensa && dist(s, guardAlvoLeash) > 560'),
  'servo com alvo de verdade e não travado (ou protegendo/evitando) não é puxado de volta só por estar longe');
/* travar continua puxando de volta mesmo com alvo (travado é travado) */
assert(html.includes('(s.stuckT || 0) > 2.2 && dist(s, guardAlvoLeash) > 240'),
  'travado de verdade ainda é resgatado, com alvo ou sem');

/* Proteger um aliado do time */
assert(html.includes('id:"protectAlly"') &&
  html.includes('conflicts:["close","spread","advance"]'),
  'ordem nova existe e conflita com as formações em volta do dono');
assert(html.includes('function aliadosDoTime') &&
  html.includes('window.__onlJogadoresNaLuta') &&
  html.includes('.filter(function(c){ return c.token !== "local"; })'),
  'lista de aliados vem da mesma ponte online já usada pela ficha do Cavaleiro');
assert(html.includes('function alternarOrdemProtegerAliado') &&
  html.includes('Sem aliado do time por perto agora') &&
  html.includes('aliados.length === 1') &&
  html.includes('abrirEscolhaDeAliado(aliados)'),
  '0 aliados avisa e desliga, 1 aliado seleciona sozinho, 2+ abre escolha');
assert(html.includes('function abrirEscolhaDeAliado'),
  'painel de escolha existe (tap/clique/teclado/controle via botão, igual resto do jogo)');
assert(html.includes('var protegendoAliado = servantOrderOn(s, "protectAlly") && !!protegidoAtual();') &&
  html.includes('var guardAlvo = protegendoAliado ? protegidoAtual() : player;'),
  'alvo de proteção vira a referência de distância em vez do dono');

/* Evitar inimigos a todo custo */
assert(html.includes('id:"avoidEnemies"') &&
  html.includes('conflicts:["retreatLow","neverRetreat"]'),
  'ordem nova existe e é incompatível com recuar/nunca recuar');
assert(html.includes('if (servantOrderOn(s, "avoidEnemies")){ s.alvoAtual = null; return null; }'),
  'pickServantTarget (masmorra) nunca escolhe alvo evitando');
assert(html.includes('/* Evitar inimigos a todo custo também vale na arena de duelo') &&
  html.includes('function pickDuelServantTarget(s, alive){\n  /* Evitar inimigos'),
  'pickDuelServantTarget (arena) também nunca escolhe alvo evitando — pedido explícito: ' +
  '"toda essa inteligencia de ordens tem q funcionar n só nas masmoraas mas na arena de duelo tbm"');
assert(html.includes('} else if (evitandoInimigos){') &&
  html.includes('var fugaA = angTo(inimigoPerto, s);'),
  'movimento de fuga foge de quem estiver mais perto, sem lutar');

/* Roda de ordens no toque (parte 45): fica na tela, toque fora cancela
 * sem vazar pro jogo */
assert(html.includes('if (arrastou) confirmOrdersWheel();'),
  'soltar só confirma se arrastou — toque simples deixa a roda aberta');
assert(html.includes('orders-wheel-catcher') &&
  html.includes('catcherEl.addEventListener("pointerdown"') &&
  html.includes('cancelOrdersWheel();\n  });'),
  'toque fora da roda é capturado e cancela, sem vazar pros botões/canvas');

console.log('servos-ia: distância não barra ordem agressiva, proteger aliado e evitar inimigos OK');
