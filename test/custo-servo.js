'use strict';
/* Custo do Levantar Servo escalando com o exército: extrai a fórmula pura
 * (raiseCostForArmy) do cliente servido e confere a tabela documentada —
 * primeiros baratos, exército grande pesa (mana com teto + alma), perdeu
 * todos volta ao mínimo. */
const fs = require('fs');
const path = require('path');
const { assert } = require('./ajuda');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const m = html.match(/function raiseCostForArmy\(n, baseMana\)\{[\s\S]*?\n\}/);
assert(!!m, 'fórmula raiseCostForArmy presente no cliente');
const raiseCostForArmy = eval('(' + m[0].replace('function raiseCostForArmy', 'function') + ')');

/* base Nv 1 = 30 mana (tabela do README) */
const tabela = [
  [0, 30, 0], [1, 32, 0], [5, 42, 0], [8, 50, 0], [10, 56, 1],
  [15, 74, 2], [20, 95, 3], [25, 119, 4], [30, 130, 5], [50, 130, 9],
];
for (const [n, mana, alma] of tabela) {
  const c = raiseCostForArmy(n, 30);
  assert(c.mana === mana && c.alma === alma && c.army === n,
    `exército ${n}: ${mana} mana + ${alma} alma (veio ${c.mana}/${c.alma})`);
}
/* monotônico: nunca fica mais barato com exército maior */
let anterior = raiseCostForArmy(0, 30);
for (let n = 1; n <= 80; n++) {
  const c = raiseCostForArmy(n, 30);
  assert(c.mana >= anterior.mana && c.alma >= anterior.alma,
    `custo não cai de ${n - 1} pra ${n} servos`);
  anterior = c;
}
/* perdeu todos: volta ao mínimo, sem taxa de memória */
assert(raiseCostForArmy(0, 30).mana === 30 && raiseCostForArmy(0, 30).alma === 0,
  'exército zerado = preço mínimo de novo');
/* nível da magia entra na base (Nv 5: 30 * 1.32 ≈ 40) */
assert(raiseCostForArmy(0, 40).mana === 40, 'base maior (magia upada) respeitada');
assert(raiseCostForArmy(10, 40).mana === 66, 'escala soma sobre a base do nível');
/* teto de mana: exército absurdo pesa em alma, não trava em mana infinita */
const gigante = raiseCostForArmy(200, 30);
assert(gigante.mana === 130 && gigante.alma === 39,
  'teto de mana 130, alma continua escalando');

console.log('\nCUSTO SERVO OK');
