/* Cavaleiro das Trevas: portal/puzzle/escala/aprendizado/ilusão/
 * cavalo/indomável/memória + replicação. Estático + simulação da
 * escala (ficha, não nível): sempre difícil, nunca impossível. */
const fs = require("fs");
const assert = require("assert");
const html = fs.readFileSync("public/index.html", "utf8");
const online = fs.readFileSync("public/online.js", "utf8");
const server = fs.readFileSync("server.js", "utf8");

/* portal + masmorra sem monstros, nunca direto no boss */
assert(html.includes('name:"Fortaleza do Cavaleiro"'));
assert(html.includes('bossName:"Cavaleiro das Trevas"'));
assert(html.includes('puzzle:"placas"') && html.includes('puzzle:"alavanca"') &&
       html.includes('puzzle:"desarmar"'));
assert(html.includes('{ name:"Pátio do Cavaleiro", foes:["cavaleiro"] }'));
assert(/dungeon:"cavaleiro",x:1290/.test(html), "portal no lobby");
assert(!html.includes('online.js?v=20261220aa'), "cache-bust subiu");

/* escala pela ficha: 46 pancadas boas, derruba em ~6,5 */
const escala = (somaDano, maiorVida) => ({
  hp: Math.round(somaDano * 46),
  dmg: Math.max(9, Math.round(maiorVida / 6.5)),
});
for (const [dano, vida] of [[30, 120], [80, 400], [180, 900], [320, 1600]]) {
  const e = escala(dano, vida);
  assert(Math.abs(e.hp / dano - 46) < 1, "46 pancadas em qualquer ficha");
  assert(Math.abs(vida / e.dmg - 6.5) < 0.6, "derruba em ~6,5 golpes");
}
const time = escala(80 + 120 + 60, 900);
assert(time.hp > escala(80, 400).hp, "time soma a ficha");
assert(html.includes("somaDano * 46") && html.includes("maiorVida / 6.5"));
assert(html.includes("NÃO desescala") || html.includes("não desescala"));

/* aprendizado + brecha + memória persistente por conta */
assert(html.includes("cavaleiroRegistrarGolpe"));
assert(html.includes("cav.brechaT = 8") && html.includes("dmg * 1.3"));
assert(html.includes("rpg-masmorras-cavaleiro-memoria-v1"));
assert(online.includes('"rpg-masmorras-cavaleiro-memoria-v1"'),
       "memória sincroniza na conta");
assert(html.includes("cavaleiroSalvarMemoria"));

/* ilusão, cavalo, indomável */
assert(html.includes("cavaleiroIniciarIlusao") && html.includes("ILUSÃO"));
assert(html.includes("cavaleiroChamarCavalo") &&
       html.includes("cavaleiroDerrubar"));
assert(html.includes("indomavel:true"));
assert(html.includes("Eu não sirvo a ninguém"));
assert(html.includes("nada foi ") || html.includes("sem custo"));

/* puzzle coop + solo possível */
assert(html.includes("puzzleSetup") && html.includes("puzzlePuxarAlavanca"));
assert(html.includes("pl.pressT = 6"), "placa segura 6s pro solo");
assert(html.includes("al.pressT = 10"), "alavanca dá 10s pro solo");
assert(html.includes("puzzleSala && !puzzleSala.resolvido"));

/* livro + online + servidor */
assert(html.includes('id:"cavaleiro", title:"O Cavaleiro que Aprende"'));
assert(online.includes('cavaleiro:"cavaleiro"'));
assert(online.includes("dados.puzzle") && online.includes("s.cav"));
assert(online.includes("__onlPuzzleAlavanca"));
assert(server.includes("'cavaleiro'"), "destino no servidor");
console.log("cavaleiro: portal/puzzle/escala/aprendizado/ilusão/cavalo/" +
            "indomável/memória/replicação OK");
