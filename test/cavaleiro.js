/* Cavaleiro das Trevas: portal/puzzle/escala/aprendizado/ilusão/
 * cavalo/rolagem/levantar-aprendido/prisão/memória + replicação. Estático + simulação da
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
assert(html.includes('online.js?v=20261222a'), "cache-bust 20261222a");
assert(!html.includes("online.js?v=20261221b"), "cache-bust subiu do 20261221b");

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

/* aprendizado + memória persistente por conta (sem brecha: removida —
 * Caio achou a janela de +30% de dano uma fraqueza chata) */
assert(html.includes("cavaleiroRegistrarGolpe"));
assert(!html.includes("brechaT") && !html.includes("BRECHA ABERTA"),
       "brecha de aprendizado removida de vez");
assert(html.includes("rpg-masmorras-cavaleiro-memoria-v1"));
assert(online.includes('"rpg-masmorras-cavaleiro-memoria-v1"'),
       "memória sincroniza na conta");
assert(html.includes("cavaleiroSalvarMemoria"));

/* ilusão, cavalo, rolagem invencível, Levantar aprendido */
assert(html.includes("cavaleiroIniciarIlusao") && html.includes("ILUSÃO"));
assert(html.includes("cavaleiroChamarCavalo") &&
       html.includes("cavaleiroDerrubar"));
assert(!html.includes("indomavel:true"), "não é mais indomável");
assert(html.includes("CAVALEIRO_ROLAGEM_DUR = 0.55") &&
       html.includes("CAVALEIRO_ROLAGEM_CD = 7") &&
       html.includes("cavaleiroRolar") &&
       html.includes('e.state === "cavRolando"') &&
       html.includes("ROLANDO — ninguém acerta golpe nele"));
assert(online.includes("rolando:e.state") &&
       online.includes("invencível rolando"),
       "rolagem replicada, convidado nem manda dano");
assert(html.includes("cavaleiroAprenderLevantar") &&
       html.includes("levantarAprendido") &&
       html.includes("cavaleiroLevantarBloqueado") &&
       html.includes("Eu te vi levantar os teus") &&
       html.includes("descobrir o B não compromete o A") ||
       html.includes("Companheiro não é comprometido"));
assert(online.includes('acao:"levantouServo"') &&
       online.includes("__onlLevantarNaLuta") &&
       online.includes("levantarBloqueados"),
       "levantar aprendido replicado por jogador");
assert(html.includes("c.cavaleiro = true") &&
       html.includes("c.mana += 40; c.alma += 4; c.gold += 1500"),
       "recrutar o Cavaleiro cobra peso próprio");
assert(html.includes("2000 * stats.servantScale") &&
       html.includes('type === "cavaleiro" ? Math.round(64'),
       "servo Cavaleiro com teto próprio");

/* magia Prisão: 201+, 20s, chefe resiste, imunidade anti-corrente */
assert(html.includes('prisao: { name:"Prisão", mana:60') &&
       html.includes("reqLevel:201"),
       "Prisão exige nível maior que 200 (201+)");
assert(html.includes("s.prisaoTempo = 20") &&
       html.includes("s.prisaoTempoBoss = 4 + steps"),
       "20s cheios, chefe 4-8s");
assert(html.includes("function spellReqOk") &&
       html.includes("Trancada: nível 201+") &&
       html.includes("Exige nível 201+"),
       "mesa tranca e explica abaixo de 201");
assert(html.includes("function aplicarPrisao") &&
       html.includes("function aplicarPrisaoEmMim") &&
       html.includes("function drawPrisao") &&
       html.includes("PRESO por"));
assert(html.includes("prisaoImuneT = alvo.boss") &&
       html.includes("corrente infinita"),
       "imunidade ao abrir, sem prisão eterna");
assert(online.includes("alvoDuelProxy") &&
       online.includes("alvoServoId") &&
       online.includes("prisaoT:onlR1"),
       "prisão replicada time/duelo/sala");
assert(html.includes("Grimório das Dez Magias") &&
       html.includes("Prisão, a magia de lenda"),
       "livro ensina a Prisão");
for (const lvl of [1, 2, 3, 4, 5]) {
  const tempoBoss = 4 + (lvl - 1);
  assert(tempoBoss >= 4 && tempoBoss <= 8,
         "chefe preso no máximo 8s, luta não trava");
}

/* puzzle coop + solo possível */
assert(html.includes("puzzleSetup") && html.includes("puzzlePuxarAlavanca"));
assert(html.includes("pl.pressT = 6"), "placa segura 6s pro solo");
assert(html.includes("al.pressT = 10"), "alavanca dá 10s pro solo");
assert(html.includes("puzzleSala && !puzzleSala.resolvido"));

/* regeneração: 0,35%/s, pausa de 3s, dano sustentado vence */
assert(html.includes("CAVALEIRO_REGEN_PCT_SEG = 0.0035"));
assert(html.includes("CAVALEIRO_REGEN_PAUSA_SEG = 3"));
assert(html.includes("CAVALEIRO_GOLPE_FORTE_PCT = 0.025"));
assert(html.includes("cavaleiroAtualizarRegen") &&
       html.includes("cavaleiroPausarRegen"));
assert(html.includes("REGENERANDO +") &&
       html.includes("regeneração pausada"));
assert(html.includes('"+ " + mostrado') || html.includes('"+" + mostrado') ||
       html.includes('"+" + mostrado'), "número verde subindo");
assert(html.includes("regenfill"), "faixa verde na barra");
assert(html.includes("Ele se regenera") &&
       html.includes("0,35% da vida máxima por segundo"), "livro atualizado");
assert(online.includes("regenPulso") && online.includes("regenAtiva") &&
       online.includes("regenPorSegundo"), "snapshot leva a regeneração");
for (const [dano, vida] of [[30, 120], [80, 400], [180, 900], [320, 1600]]) {
  const hp = Math.round(dano * 46);
  const regenSeg = hp * 0.0035;
  assert(regenSeg / dano < 0.17,
         "regeneração é fração de pancada boa por segundo");
  /* 1 pancada boa a cada 2s ainda mata em tempo finito, com folga */
  const dpsSustentado = dano / 2;
  assert(dpsSustentado > regenSeg * 3,
         "dano sustentado vence a regeneração com folga");
  const segundos = hp / (dpsSustentado - regenSeg);
  assert(segundos > 46 && segundos < 180,
         "luta sustentada termina, sem infinito");
}

/* vínculo da ilusão: 25% ecoa, teto 5%, piso 1, nunca mata */
assert(html.includes("CAVALEIRO_VINCULO_FRACAO = 0.25"));
assert(html.includes("CAVALEIRO_VINCULO_TETO_PCT_VIDA = 0.05"));
assert(html.includes("cavaleiroEcoVinculo") &&
       html.includes("cavaleiroAplicarVinculoLocal"));
assert(html.includes("Math.floor(player.hp - 1)"),
       "piso de 1 de vida");
assert(html.includes("o vínculo da ilusão machuca") ||
       html.includes("O vínculo da ilusão machuca"));
assert(html.includes("vínculo ecoa 25%"));
assert(online.includes("__onlVinculoIlusao") &&
       online.includes('acao:"vinculoIlusao"') &&
       online.includes("vinculoPulso"), "vínculo replicado");
for (const [dano, vidaClonado] of [[40, 120], [134, 400], [268, 400], [1000, 1600]]) {
  const eco = Math.min(Math.max(1, Math.round(vidaClonado * 0.05)),
                       Math.floor(dano * 0.25));
  assert(eco <= Math.ceil(vidaClonado * 0.05),
         "eco respeita o teto de 5% da vida do clonado");
  assert(eco >= 1, "eco visível em golpe de verdade");
}

/* chefes controlados: fases, um por vez, ficha, sem loot/recrutar */
assert(html.includes('tipo:"gladiador", limiar:0.72'));
assert(html.includes('tipo:"dragao", limiar:0.48'));
assert(html.includes('tipo:"demonio", limiar:0.24'));
assert(html.includes("CAVALEIRO_CONTROLADO_PANCADAS = 10"));
assert(html.includes("CAVALEIRO_CONTROLADO_DERRUBA_EM = 12"));
assert(html.includes("CAVALEIRO_CONTROLE_DURACAO = 50"));
assert(html.includes("cavaleiroIniciarInvocacao") &&
       html.includes("cavaleiroConcluirInvocacao") &&
       html.includes("cavaleiroControladoVivo"));
assert(html.includes("CONTROLADO PELO CAVALEIRO"));
assert(html.includes("regeneração pausada enquanto ele comanda"));
assert(html.includes("Ele comanda os outros chefes"));
assert(html.includes("Fantoche sem fios"));
assert(online.includes("controladoNome") &&
       online.includes("invocandoTipo") &&
       online.includes("controladoTipo"), "snapshot leva o fantoche");
for (const [dano, vida] of [[30, 120], [80, 400], [180, 900], [320, 1600]]) {
  const hpFantoche = dano * 10;
  const dmgFantoche = Math.max(6, Math.round(vida / 12));
  assert(Math.abs(hpFantoche / dano - 10) < 0.01,
         "fantoche aguenta 10 pancadas boas em qualquer ficha");
  assert(vida / dmgFantoche > 9 && vida / dmgFantoche < 16,
         "fantoche derruba em ~12 golpes, sem one-shot");
  assert(hpFantoche < dano * 46 / 4,
         "fantoche é fração do Cavaleiro, não segundo boss cheio");
}

/* livro + online + servidor */
assert(html.includes('id:"cavaleiro", title:"O Cavaleiro que Aprende"'));
assert(online.includes('cavaleiro:"cavaleiro"'));
assert(online.includes("dados.puzzle") && online.includes("s.cav"));
assert(online.includes("__onlPuzzleAlavanca"));
assert(server.includes("'cavaleiro'"), "destino no servidor");
console.log("cavaleiro: portal/puzzle/escala/aprendizado/ilusão/cavalo/" +
            "rolagem/levantar-aprendido/prisão/memória/replicação/regeneração/vínculo/invocação OK");

/* PR #2 partes 30-32: bloqueio total, domínio, teto, aviso, pets */
assert(html.includes("cavaleiroMagiasLembradas"), "lembra várias magias");
assert(html.includes("nivelUltimaVisita"));
/* parte 40: esquecimento adaptativo ao ritmo de progressão de cada
 * jogador (níveis/hora), não mais um número fixo de níveis */
assert(html.includes("function cavaleiroLimiarEsquecimento") &&
       html.includes("function cavaleiroAtualizarRitmo") &&
       html.includes("nivelPorHoraMedia") &&
       html.includes("CAVALEIRO_ESQUECE_HORAS_ALVO"),
       "limiar de esquecimento vira do ritmo do jogador, não fixo");
/* mesma conta reimplementada aqui: jogador rápido ganha limiar maior
 * (mesmo recorte de ~3h reais vira mais níveis pra ele), devagar ganha
 * menor, e os dois têm piso/teto pra nunca virar "de brincadeira" nem
 * "nunca mais" */
{
  const HORAS_ALVO = 3, MIN = 20, MAX = 150, PADRAO = 70;
  const limiar = (nivelPorHoraMedia) =>
    Math.min(MAX, Math.max(MIN, nivelPorHoraMedia > 0
      ? Math.round(nivelPorHoraMedia * HORAS_ALVO) : PADRAO));
  assert.strictEqual(limiar(0), PADRAO, "sem amostra ainda: usa o padrão");
  const rapido = limiar(80), devagar = limiar(4);
  assert(rapido > devagar, "jogador rápido tem limiar maior que o devagar");
  assert.strictEqual(rapido, MAX, "ritmo extremo trava no teto");
  assert.strictEqual(devagar, MIN, "ritmo baixo trava no piso");
  assert.strictEqual(limiar(20), 60, "ritmo médio vira ~3h dele em níveis");
}
assert(html.includes("cavaleiroAtacarControlado") &&
       html.includes("CAVALEIRO_DOMINIO_GOLPE_FRACAO_VIDA = 0.05") &&
       html.includes("CAVALEIRO_DOMINIO_GOLPE_INTERVALO = 1.1") &&
       html.includes("cavaleiroAplicarDominioGolpeLocal"));
assert(online.includes('acao:"cavaleiroDominioGolpe"') &&
       online.includes("cavDominadoT"), "domínio replicado");
assert(html.includes("semEfeito"), "solo: ilusão sem vínculo/domínio");
/* dominado: 5% da vida máxima a cada 1,1s, piso 1, defesa é afastar */
for (const vida of [120, 400, 1600]) {
  const golpe = Math.max(1, Math.round(vida * 0.05));
  assert(golpe / vida <= 0.051, "golpe dominado é fração da vida");
  assert(vida / golpe >= 19, "não derruba rápido: dá tempo de afastar");
}
assert(html.includes("PLAYER_NIVEL_MAX = 1200") &&
       html.includes("PLAYER_DMG_MULT_MAX = 800") &&
       html.includes("PLAYER_SPEED_MAX = 2700") &&
       html.includes("PLAYER_CRIT_BONUS_MAX = 3"));
/* tetos acima do recorde real citado (speyci: dmg 677,6, vel 2334,4,
 * crit 2,8, nível 446 na parte 32) — ninguém legado é rebaixado */
assert(800 > 677.6 && 2700 > 2334.4 && 3 > 2.8 && 1200 > 446);
assert(online.includes("nivelMax") && online.includes("dmgMultMax"),
       "clamp de login usa os tetos novos");
assert(server.includes("const textoAviso") &&
       server.includes("aviso(jogador, textoAviso)") &&
       !server.includes("const aviso ="),
       "aviso não sombreia a função aviso()");
assert(html.includes("drawPrisao") && online.includes("prisaoT"),
       "gaiola visível pra quem olha");
assert(html.includes("PETS") && html.includes("player.pet"),
       "bichinhos de estimação");
assert(html.includes("Bestiário"), "livro bestiário");
console.log("pr2: bloqueio total/domínio/teto/aviso/gaiola/pets OK");
/* commit 428b2c7 do PR #2: Forja sem reqOk fantasma e imunidade da
 * Prisão só contando depois que a jaula abre */
const trechoForja = html.slice(html.indexOf("function openForge()"),
                               html.indexOf("function openGrimorio") > 0
                                 ? html.indexOf("function openGrimorio")
                                 : html.indexOf("function openForge()") + 8000);
assert(!trechoForja.includes("reqOk"),
       "openForge não referencia reqOk sem declarar");
const iJaula = html.indexOf('if ((e.prisaoT || 0) > 0){');
const iImune = html.indexOf("e.prisaoImuneT = Math.max(0, (e.prisaoImuneT || 0) - dt);");
assert(iJaula > 0 && iImune > iJaula,
       "imunidade da Prisão só conta depois da jaula");
console.log("pr2-428b: forja sem reqOk / imunidade pós-jaula OK");
