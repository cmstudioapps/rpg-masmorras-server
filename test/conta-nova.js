'use strict';
/* Conta nova nasce nível 1 (leva ae): não herda o progresso que
 * ficou no aparelho. O bug: perfil null no servidor + save local
 * sem dono conhecido (logout apagava a marca do dono, save offline
 * antigo nunca teve marca) caía no "vale o local" e a conta nova
 * nascia com o nível de quem jogou antes no aparelho — e salvava
 * a herança na conta nova. */
const fs = require('fs');
const assert = require('assert');
const html = fs.readFileSync('public/index.html', 'utf8');
const online = fs.readFileSync('public/online.js', 'utf8');

assert(html.includes('online.js?v=20261221b'), 'cache-bust 20261221b');

/* perfil confirmado pelo servidor separa conta nova de falha de rede */
assert(online.includes('onlPrepararProgresso(perfil, true)'),
  'login passa perfil confirmado');
assert(online.includes('onlPrepararProgresso(null, false)'),
  'falha de rede não confirma perfil');
assert(online.includes('function onlPrepararProgresso(perfil, perfilConfirmado)'),
  'preparar progresso recebe a confirmação');

/* sem perfil salvo e save local que não é desta conta: limpa,
 * inclusive quando ninguém assinou o save (dono null) */
assert(online.includes('donoLocal !== onlToken') &&
       online.includes('(donoLocal || perfilConfirmado)'),
  'limpa herança sem dono com perfil confirmado');

/* logout mantém a marca do dono do aparelho */
const sair = online.slice(online.indexOf('onlSairBtn'));
const blocoSair = sair.slice(0, sair.indexOf('onlSnapshotDoHeroi'));
assert(!blocoSair.includes('removeItem(ONL_DONO_KEY)'),
  'logout não apaga a marca do dono');
assert(blocoSair.includes('removeItem(ONL_SESSAO_KEY)'),
  'logout continua encerrando a sessão');

/* simulação da decisão (mesma tabela do onlPrepararProgresso) */
function decide(perfil, donoLocal, token, confirmado) {
  if (perfil) return 'semeia-da-conta';
  if (donoLocal !== token && (donoLocal || confirmado)) return 'limpa';
  return 'vale-o-local';
}
assert.strictEqual(decide(null, null, 'novato', true), 'limpa',
  'conta nova + save sem dono = nasce do zero');
assert.strictEqual(decide(null, 'veterano', 'novato', true), 'limpa',
  'conta nova após logout de outro = nasce do zero');
assert.strictEqual(decide(null, 'novato', 'novato', true), 'vale-o-local',
  'mesmo dono sem perfil salvo = vale o local dele');
assert.strictEqual(decide(null, null, 'veterano', false), 'vale-o-local',
  'falha de rede sem dono conhecido = não apaga progresso');
assert.strictEqual(decide({ x: '1' }, 'outro', 'veterano', true), 'semeia-da-conta',
  'conta com perfil salvo = perfil manda, aparelho não interfere');

console.log('✓ conta nova nasce nível 1 (sem herança do aparelho)');
