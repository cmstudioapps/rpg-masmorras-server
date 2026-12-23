# Atualizações

Registro do que mudou, quando e **por quê**. Entrada nova vai no topo.
Quem lê isso daqui a seis meses precisa entender a decisão sem ter que
reconstruir o contexto — então cada item guarda o número que motivou a
mudança, não só o que foi feito.

---

## 2026-12-22 (parte 45) — Roda de ordens no toque: para de fechar sozinha, fica na tela pro jogador clicar

Caio, testando no celular: "no mobile a roleta de ordens n segura na
tela pro usuario clicar". Causa: o botão da roda (toque/clique do HUD)
confirmava e fechava no MESMO toque que abria — um toque rápido sem
arrastar abria e fechava a roda instantaneamente, sem dar tempo
nenhum de mirar ou ver os gomos.

Agora toque/clique funcionam em duas camadas, as duas válidas:
1. **Toque simples no botão**: abre a roda e ela **fica na tela**
   (nada fecha sozinho). Tocar depois em qualquer gomo confirma aquela
   ordem na hora; tocar o centro cancela (ou confirma o gomo mirado,
   se já tiver um mirado — mesma promessa do texto que aparece ali).
2. **Apertar e arrastar até um gomo, soltando em cima** continua
   funcionando (gesto clássico de roda de arma) — só conta como
   "arrastou" quando o dedo se move mais de 14px do ponto onde tocou;
   abaixo disso é toque simples e cai no caso 1.

Teclado (segura a tecla, solta confirma) e controle (gira abre e mira,
clique confirma — parte 42) não mudaram, só o caminho de toque/mouse
precisava da correção. Na revisão do PR entrou um ajuste: tocar fora
da roda cancela, e esse toque morre numa camada de captura em vez de
vazar pros botões de toque/canvas por baixo com a roda ainda aberta.

## 2026-12-22 (parte 44) — Fecha buraco de arquivamento do PUT /api/sync/perfil (formato antigo)

Revisão posterior ao PR #5 (parte 38) achou um buraco que sobrou na
mesma rede de segurança: a checagem de arquivamento usava `perfilAtual`
(`perfilDaConta(conta)`, que só devolve objeto pro formato NOVO do
cliente — toda chave vira string). Se a conta ainda guardava progresso
no formato ANTIGO do servidor em `contas.progresso`, `perfilDaConta`
normalizava pra `null`, a condição `if (perfilAtual && typeof
perfilAtual === 'object')` pulava o arquivamento, e a sobrescrita
seguinte apagava esse save antigo sem nenhuma cópia em `legados` — a
mesma categoria de perda que a parte 38 tinha fechado, só que por uma
porta que ficou aberta.

**Correção:** o `PUT /api/sync/perfil` agora reanalisa o valor BRUTO
de `conta.progresso` (igual `resolverConflitoSync` já fazia, e igual o
`PUT /api/perfil` já fazia pro caminho de migração) em vez do perfil
normalizado, e arquiva sempre que for um objeto de verdade — formato
novo ou antigo, não importa. `resolverConflitoSync` foi conferido e já
seguia o padrão certo (arquiva `conta.progresso` bruto, sem gate nenhum
de formato) — nada a mudar lá.

Não mexe na trava de regressão catastrófica (<40% → 409) nem no resto
do que a parte 38 já tinha corrigido. `test/sincronizacao.js` ganhou um
teste de regressão: grava formato antigo direto no banco, confirma que
`GET` não normaliza (`perfil: null`), faz o `PUT` por cima, e confere
que `legados` guardou a cópia antes da sobrescrita com o conteúdo
antigo intacto.

PR aberto sem deploy — sobe pro ar quando o Caio decidir.

## 2026-12-22 (parte 43) — Duas ordens novas: Proteger um aliado do time e Evitar inimigos a todo custo

**Proteger um aliado do time** (Caio: "adiciona nova ordem, proteger
time, ao selecionar a ordem os servos esperam o jogador clicar no
amigo q quer proteger... os servos abandonam ele até a próxima ordem e
ficam de guarda ao redor do amigo escolhido. se só tem 1 amigo no time
nem precisa selecionar. e os servos atacam qualquer inimigo por
perto"). Liga a ordem e:
- **0 aliados no time agora**: avisa e desliga a ordem sozinha (não
  tem quem proteger).
- **1 aliado**: seleciona ele sozinho, sem perguntar.
- **2+ aliados**: abre um painel pra escolher (botão grande por nome)
  — funciona igual a toque, clique de mouse, Tab+Enter de teclado e
  D-pad+confirmar de controle, porque é o MESMO sistema de botão/painel
  que toda outra escolha do jogo já usa (Mesa de Guerra, Esquadrão
  etc.), em vez de detectar clique/toque em cima do personagem no
  mundo — essa segunda forma pediria um caminho de seleção TOTALMENTE
  separado só pra quem joga sem mouse/toque (teclado/controle sem
  cursor), então ficou de fora por ora; dá pra revisitar se o Caio
  quiser a seleção em cima do personagem de verdade.

Uma vez escolhido, os servos abandonam o dono de verdade: formação vira
um anel em volta do aliado (não do dono), a escolha de alvo usa a
distância até o ALIADO em vez do dono (sem freio de distância — "ataca
qualquer inimigo por perto"), a coleira anti-perdido passa a rondar o
aliado, e nenhuma emergência de resgate/defesa do DONO (agarrão, vida
baixa, bloquear magia) se aplica mais enquanto a ordem estiver ligada.
Usa a mesma ponte online (`window.__onlJogadoresNaLuta`) que já
alimenta a ficha de avaliação do Cavaleiro das Trevas — zero protocolo
novo.

**Evitar inimigos a todo custo** (Caio: "colca uma ordem de evitar
inimigos a todo custo. eles ate abandonam o jogador e ficam só
evitando se encontrar com inimigos tentando ficar o mais distante
possivel até a proxima ordem"). Nenhum alvo é escolhido (nem magia é
conjurada), a coleira de distância não vale, e o movimento vira fuga
pura: foge de quem estiver mais perto tentando ficar o mais longe
possível; sem ninguém por perto, fica parado. Pedido explícito pra
cobrir também a arena de duelo ("toda essa inteligencia de ordens tem
q funcionar n só nas masmoraas mas na arena de duelo tbm") —
`pickDuelServantTarget` (a IA separada da arena) recebeu o mesmo
bloqueio.

Ambas as ordens entram no grupo "Formação"/"Sobrevivência" e conflitam
com o que não faz mais sentido junto (Proteger aliado desliga Ficar
colado/Espalhar/Avançar; Evitar desliga Recuar com vida baixa/Nunca
recuar). `test/servos-ia.js` cobre as duas.

## 2026-12-22 (parte 42) — Roda de ordens no controle: só girar abre e mira, clique confirma e fecha

Refinamento sobre o gesto de controle da parte 40/41 (que já tinha
virado "dois toques" pra não forçar o eixo de clique do analógico).
Caio pediu mais um passo: "quando o user girar o analógico ela já
aperece sem ter q apertar", "fica sempre na última posição do giro...
mesmo q ele solte fica no último selecionado", "ativa só quando o
jogador confirma apertando o analógico e a roleta some tbm". Agora:

- **Girar sozinho abre** o disco — sem clicar em nada primeiro.
- **A mira só atualiza enquanto o stick estiver inclinado de
  verdade**; voltando ao centro, o último gomo mirado continua
  marcado (não reseta pra "nenhum").
- **Só o clique (R3) confirma e fecha** o disco, aplicando o gomo que
  estava mirado por último.

Continua sem jamais precisar segurar o clique enquanto gira (o motivo
original de trocar de "segurar e girar" pra isso).

## 2026-12-22 (parte 41) — Servo com ordem agressiva não recusa mais alvo longe

Caio: "vi que os subordinados tem limite de distancia q pode ficar do
jogador, olha se o jogador quer que eles ataquem n tem pq ter limite
de distancia, melhora isso ai". Dois freios de distância incondicionais
em `updateServants`:

1. **`pickServantTarget` recusava alvo novo** (devolvia `null`, servo
   fica parado) sempre que o candidato estava a mais de 470px do
   jogador E o servo a mais de 210px dele, A MENOS que já fosse
   "urgente" (resgate de agarrão, Defender com vida baixa, ou Focar o
   forte contra um chefe) — nenhuma ordem de agressividade normal
   (Avançar, Nunca recuar) furava esse freio, então um servo "Nunca
   recuar" ainda recusava ir atrás de um arqueiro longe.
2. **A coleira anti-perdido** (`dist(s, player) > 560` → teleporta de
   volta pro dono) não checava se o servo tinha alvo de verdade — um
   servo no meio de uma perseguição legítima (não travado, com alvo
   vivo) podia ser puxado de volta no meio do trabalho.

Os dois agora respeitam a intenção do jogador: `advance`/
`neverRetreat` ligadas tornam o alvo "urgente" (sem freio de distância
na escolha), e a coleira só puxa de volta quem não tem alvo nenhum —
quem está perseguindo de verdade (com alvo vivo e sem estar travado)
não é mais interrompido. Travar continua resgatando mesmo com alvo
(travado é travado, a sala tem parede própria que já limita até onde
dá pra perseguir). `test/servos-ia.js` cobre os dois pontos.

## 2026-12-22 (parte 40) — Roda de ordens em combate, esquecimento do Cavaleiro vira adaptativo, HUD mostra alma e contagem do lobby

**Roda de ordens** (atalho tático, Caio: "poderia usar isso pra o jogador dar
ordens durante a batalha não só antes de entrar em uma"): inspirado numa
roda de arma de FPS que o Caio mandou de referência. Segura um botão
— tecla **T**, ícone no HUD (clique/toque), botão de toque arrastável
ou **R3** no controle — e um disco abre **sempre centralizado na tela**
(não onde o dedo tocou: "não deveria aparecer centralizado... como nos
jogos de FPS?"), com o fundo borrando e escurecendo atrás (obrigatório,
não é opção). Mirar um gomo com mouse/dedo/analógico direito (relativo
ao centro da tela) e soltar confirma; soltar perto do centro cancela
sem mudar nada. 8 ordens situacionais, reaproveitando 100% o sistema
que já existia (`ARMY_ORDER_DEFS`/`setArmyOrder`/`armyOrders` da Mesa
de Guerra — aqui só é outra porta de entrada mais rápida, sem abrir o
painel inteiro): Ficar perto / Espalhar / Avançar (formação, conflitam
entre si), Focar o forte, Recuar / Não recuar (conflitam), Guardar
magia / Magia já (conflitam). Gomos coloridos por grupo pra leitura
sem precisar ler o texto.

A primeira versão (cartõezinhos retangulares espalhados) saiu feia
("essa roda de ordens tá feia que dói") — refeita como disco de
verdade: nós circulares, anel pontilhado, ponteiro apontando pro gomo
mirado, centro mostrando o nome por extenso. Dois bugs reais pegos no
caminho: (1) o botão de HUD/toque abria a roda ANCORADA no ponto do
toque, não no centro — corrigido pra sempre centralizar, inclusive
recomputando a toda abertura (tela pode ter sido redimensionada desde
a última vez); (2) a mira do controle (analógico direito, -1..1) e a
mira de toque/mouse (distância em pixels até o centro) iam pro MESMO
cálculo de zona-morta/ângulo, que comparava a magnitude do controle
(no máximo ~1) contra um limiar calibrado em pixels (~21) — ou seja, o
controle NUNCA mirava gomo nenhum, por mais que inclinasse o
analógico. Corrigido escalando o vetor do analógico pelo raio do disco
antes de calcular, caindo na mesma conta que toque/mouse já usavam.

**Esquecimento do Cavaleiro das Trevas vira adaptativo ao ritmo de cada
jogador** (Caio: "depende da velocidade atual de progressão de cada
jogador, vc poderia criar um algoritimo q vê isso e decide" — depois
de eu sugerir baixar o número fixo de 100 pra 60 níveis). Em vez de um
número fixo de níveis, o jogo mede quantos **níveis por hora real** o
jogador ganha (com média móvel, 35% amostra nova / 65% histórico, pra
uma sessão fora da curva não bagunçar a conta — e ignora revisitas a
menos de 5 minutos de distância, que é ruído, não ritmo), e converte
uma meta fixa de **~3 horas de jogo** nesse ritmo em número de níveis.
Quem evolui rápido (passaria de 100 níveis numa tarde) ganha um limiar
maior; quem evolui devagar (levaria meses pra isso) ganha um limiar
menor — nos dois casos o Cavaleiro esquece depois de mais ou menos a
mesma fatia real de tempo jogado, não a mesma contagem de níveis. Piso
de 20 e teto de 150 níveis pra nunca virar "esquecimento de
brincadeira" nem "nunca mais". `test/cavaleiro.js` reimplementa a
conta e testa ritmo rápido/devagar/sem-amostra e os dois limites.

**HUD**: pill de **Fragmento de Alma** do lado do ouro (Caio: "mostra
na ui quantos fragmentos da alma o jogador tem ali do lado das
moedas") — só aparece quando o jogador tem pelo menos 1 (senão é
poluição visual pra quem nunca tocou em necromancia). E no lobby, um
chip novo mostra **quantos jogadores estão visíveis ali agora** (Caio:
"no lobby mostra ali na ui quantos jogadores estão no server") —
reaproveita `onlRemotos`, a lista que o servidor já mantém de quem
está visível pra você (exclui quem já entrou numa masmorra/duelo, += 1
de você mesmo).

**Dois bugs reais achados testando com controle de verdade no PC**
(Caio: "a ui la embaixo oh, ta com controle mas ela ainda ta no
formato de teclado"): a dica de controles do rodapé (e HUD de
arma/magia/título de botão) só trocava de teclado pra controle dentro
do editor de teclas — nunca durante o jogo em si, então o rodapé
ficava preso mostrando "W A S D" mesmo com o jogador jogando de
controle o tempo todo. `refreshControlLabels()` agora roda na hora que
`controleEhInputAtivo()` muda de valor (checado a cada leitura de
controle/tecla real, só dispara de verdade na TRANSIÇÃO, não a cada
quadro). E a roda de ordens não dizia qual botão soltar pra confirmar
— o centro do disco agora mostra "solta R3"/"solta T"/"solta o botão"
conforme a fonte que abriu ela.

### Mais dois bugs achados testando ao vivo (print do jogador)

**Chip de contagem virou uma caixa gigante cobrindo a tela.** Reusei
sem querer o nome de classe `onl-contagem`, que já existia pra outra
coisa inteiramente (overlay de contagem regressiva em tela cheia, com
`position:absolute;inset:0;display:grid`) — meu chip novo herdou essa
regra e esticou por cima de tudo. Renomeado pra `onl-lobby-count`,
nome que não colide com nada.

**Controle: abrir a roda segurando o clique do analógico direito
(R3) enquanto gira o PRÓPRIO analógico é ruim pro hardware** (Caio:
"isso pode fazer o jogador quebrar o analógico, faça com que ele só
precise girar") — segurar o botão de clique e torcer o mesmo eixo ao
mesmo tempo força o mecanismo de clique de um jeito que não é pra
onde ele foi desenhado. Trocado pra **dois toques**: aperta R3 uma vez
pra abrir, gira o analógico à vontade sem segurar nada (o giro sozinho
já mira o gomo), aperta R3 de novo pra confirmar o que tiver mirado
(ou cancela, se ainda tiver no centro). Teclado/mouse/toque continuam
segura-solta como antes — ali não existe risco de hardware.
## 2026-12-22 (parte 39) — Polimento mobile: esquadrão em grade de ícones e Mesa de Guerra menos apertada

Caio: "passe por cada mesa no lobby e veja a ui no mobile e deixe
melhor, mas responsivo mais intuitivo". Revisão de forja, Mesa de
Magias, Loja, Mochila, Mesa de Guerra, Esquadrão, pausa e editor de
controles em landscape de celular (testado em 812×375, 568×320 e
480×300).

**Esquadrão da masmorra:** o Caio mandou um print da tela de seleção
de campeão do League of Legends como referência. Trocado o card
horizontal (retrato + duas linhas de texto, só ~2 cabiam por linha)
por uma grade de ícones quadrados compacta — nome embaixo, check
verde no canto quando escolhido, tag "CHEFE" nos servos-chefe. Cabe
o dobro de servo na tela sem rolar.

**Mesa de Guerra apertada demais em tela baixa:** em landscape de
≤320-360px de altura, a lista de time/ordens (17 ordens ao todo)
ficava espremida numa caixa de ~104px de altura, exigindo rolagem
constante por um fio de conteúdo. Causa dupla: (1) o botão
"Esquadrão da masmorra: X/Y..." quebrava em 2 linhas por ser comprido
demais, e (2) `.command-layout` usava `flex:1 1 auto` — com
flex-basis `auto`, o item sempre tenta ser do tamanho do seu conteúdo
inteiro (potencialmente milhares de pixels), então o flexbox sempre
encolhia ele até o mínimo travado em CSS, nunca "sobrando" espaço de
verdade pra ele por mais que as fileiras de botão em cima encolhessem.
Trocado pra `flex:1 1 0` (o padrão certo pra "preenche o que sobrar"),
texto do botão de esquadrão encurtado em touch, e as duas fileiras de
botão (estilo + esquadrão) viraram uma fileira só.
Pegou uma regressão própria no caminho: a primeira tentativa de
fileira única deixou "Guardião/Equilibrado/Agressivo" espremidos e
ilegíveis (flex-basis `0` competindo com `auto` no mesmo container
faz o item de basis `auto` roubar o espaço todo) — corrigido dando
`min-width` e `flex-basis` explícitos pros dois grupos.

**Editor de controles:** os botões "Restaurar padrão" e "CONCLUIR"
tinham `min-height:36px` em touch — abaixo do mínimo de 44px
recomendado pra alvo de toque, justo nos dois botões onde errar o
toque custa caro (reseta o layout customizado ou fecha o editor sem
querer). Subido pra 44px.

## 2026-12-22 (parte 38) — Segunda perda de progresso da mesma conta: causa diferente, proteção de verdade desta vez

Caio: "Aconteceu de novo, Claude. O mesmo jogador perdeu tudo." A conta
`speyci` (restaurada na parte 32 pro nível 448) caiu de novo pra
nível 1 — dessa vez por um bug **diferente** do da parte 32.

**Causa:** `PUT /api/sync/perfil` (usado quando outro servidor/conta
sincroniza o perfil) sobrescrevia `contas.progresso` direto, **sem
arquivar o estado anterior em `legados`** — ao contrário do
`PUT /api/perfil`, que já tinha essa rede de segurança desde sempre.
Alguém empurrou um perfil quase vazio com um `baseHash` que bateu no
CAS (então não era um bug de concorrência: o CAS fez o que promete,
só que "hash bate" não quer dizer "conteúdo faz sentido"), e como
não tinha arquivo, a queda não deixou nenhum rastro — diferente da
primeira vez, onde o `legados` salvou tudo e a restauração foi
trivial. Essa vez tive que reconstruir o estado bom a partir do
último `sync-conflito` arquivado antes da queda (nível 448, intacto).

**Duas correções, não uma:**
1. `PUT /api/sync/perfil` agora arquiva o progresso atual em
   `legados` antes de qualquer sobrescrita — mesmo padrão do
   `/api/perfil`. Se isso acontecer de novo, não se perde nada.
2. `pareceRegressaoCatastrofica(atual, novo)`: perfil grande de
   verdade (>1000 caracteres — tem progresso real) encolhendo pra
   menos de 40% do tamanho não é sincronização normal. Aplicada em
   **dois** lugares: `PUT /api/sync/perfil` recusa com
   `409 regressao-suspeita` em vez de aceitar; `resolverConflitoSync`
   (o caminho da falha original da parte 32) mantém o lado local em
   vez de aceitar um remoto catastroficamente mais fraco. Limiar
   frouxo de propósito — nunca trava perda normal de ouro/item
   gastando, só a queda de "virou conta nova" que não devia acontecer
   sozinha. Testado em `test/sincronizacao.js`: perfil de 500 ouro
   "recheado" pra passar de 1000 caracteres recusa uma troca por
   `{ouro:1}` mesmo com CAS batendo, e o perfil grande continua
   intacto depois.

Conta restaurada pro nível 448 completo (ouro, armas, tudo) a partir
do backup em `legados`, com confirmação do Caio antes da escrita e
backup do `data/rpg.db` inteiro antes de qualquer coisa.

## 2026-12-21 (parte 36) — Remove a "brecha" do Cavaleiro das Trevas

Caio, olhando a página dele na biblioteca: "n gosteu dessa fraqueza
de 8s". Toda vez que o Cavaleiro aprendia a bloquear algo (arma,
distância, servos ou magia), ele abria uma janela de 8s tomando
+30% de dano do resto — pensada como recompensa por "ensinar" ele.
Removida de vez, sem substituto: `cav.brechaT`, o bônus `dmg * 1.3`
em `cavaleiroRegistrarGolpe`, a pausa extra de regeneração durante a
brecha, o floater "BRECHA ABERTA", os toasts (host e convidado) que
citavam a janela e o campo `brechaT` do snapshot (`online.js`) saíram
todos. Aprender continua valendo — só não tem mais contrapartida de
dano pro resto do time. Texto da biblioteca ("Ele aprende teu
estilo") e teste (`test/cavaleiro.js`) atualizados pra confirmar a
ausência.

## 2026-12-21 (parte 35) — Controle de videogame e TV, com detecção automática

Pedido do Caio: "faz compatibilidade com controles de videogame e TV?
com detecção automática tbm."

Gamepad API nativa (`navigator.getGamepads`), sem lib nova. Detecção
é automática de verdade: `gamepadconnected`/`gamepaddisconnected`
avisam na hora (toast), sem nenhuma opção pra ligar nos ajustes.
Mapeamento fixo, padrão W3C "standard": analógico esquerdo e D-pad
andam, analógico direito mira; A ataca, B rola/dash, X interage, Y
bebe poção, L1/R1/L2 conjuram magia 1/2/3, R2 levanta servo, Select
abre mochila, Start pausa.

Decisão de implementação: em vez de um sistema de input paralelo,
botão discreto (dash/poção/interagir/mochila/pausa) dispara um
`KeyboardEvent` sintético com o **código que o jogador tem configurado**
pra aquela ação (`keyBindings[acao].code`) — reaproveita 100% da
lógica de teclado que já existia (pausa, livro, painel, editor de
controles, tudo) sem duplicar nada, e já respeita rebind de tecla.
Ação contínua (atacar/magias/servo) e movimento entram pelo mesmo
canal que teclado/joystick de toque já usavam (`isActionHeld`,
`moveVector`) — zero branches novos nos sistemas de jogo em si.

Menu por controle: fora de "playing", D-pad/analógico esquerdo vira
navegação entre os botões focáveis do painel aberto (loja, forja,
grimório, mochila, pausa, livro — todos no mesmo `#overlayPanel`) e
o botão A clica o item focado. Cobre loja/forja/grimório sem mouse
nem toque.

TV (Fire TV, Android TV, Tizen, webOS): o controle remoto dessas
plataformas já aparece pro navegador como um gamepad simples
(D-pad + OK), então o mesmo sistema cobre sem código extra —
`telaEhTV()` só identifica a plataforma pela `userAgent` e mostra um
aviso.

Testado com gamepad simulado (mock de `navigator.getGamepads`):
movimento pelo analógico, ação contínua (A/atacar) via `isActionHeld`,
ação discreta (B/dash) disparando o `KeyboardEvent` sintético certo e
navegação+confirmação num painel de teste com 3 botões.

## 2026-12-21 (parte 34) — Commit 428b2c7 do PR #2 incorporado

O Claude empurrou um quarto commit no PR #2 às 18:51, depois da
integração da parte 33, corrigindo 2 bugs apontados pela revisão
automática do PR. Incorporado na integração: (1) `openForge`
referenciava `reqOk` sem declarar — ReferenceError ao abrir a Forja
com qualquer arma não forjada; era cópia indevida do padrão da Mesa
de Magias e nenhuma arma tem `reqLevel`, então o ramo "Trancada"
nunca deveria existir ali, removido. (2) Em `aplicarPrisao`/
`updateEnemy`, `prisaoImuneT` contava junto com `prisaoT` (a jaula),
então a imunidade pós-liberação já tinha zerado quando a jaula abria
— recast quase imediato em monstro comum e menos que os 20s
prometidos pro chefe; a imunidade agora só conta depois que a jaula
abre de verdade. Garantias novas em `test/cavaleiro.js`. Cache-bust
segue `20261221a`. Sem deploy: só o repositório foi arrumado, a
produção continua na leva ae até o Caio mandar subir.

## 2026-12-21 (parte 33) — Integração do PR #2 sobre a leva ae

As partes 30–32 abaixo vieram do PR #2 (branch
`cavaleiro-dominio-natal-pets`, base `5b5bddb`). A branch tinha sido
montada sobre os arquivos do notebook já com as levas ab–ae, então o
diff dela reentregava Cavaleiro/Prisão/rolagem/conta-nova que a main
(`cf9848e`) já tinha. Integração feita pelo diff líquido
`cf9848e → PR #2`, descartando: a reentrega das levas ab–ae (já na
main, duplicaria/conflitaria), a remoção de `test/cavaleiro.js` e
`test/conta-nova.js` e da linha deles no `package.json` (a branch não
tinha esses testes; aceitá-la apagaria a cobertura das levas ab–ae) e
o cache-bust preso em `20261220ae` (subiu pra `20261221a`, senão
jogador com cache ficava até 4h sem `online.js` novo). Conferido na
integração: golpe do aliado dominado é 5% da vida máxima da vítima a
cada 1,1s, alcance 110, piso de 1 de vida (não mata; defesa é
afastar); tetos de progressão (nível 1200, dano 800, velocidade 2700,
crítico 3) ficam acima do recorde real citado nas partes 30/32
(speyci: dano 677,6, velocidade 2334,4, crítico 2,8, nível 446), então
ninguém legado é rebaixado no login. Testes novos em
`test/cavaleiro.js` cobrem bloqueio total, domínio, teto, `aviso`
renomeado, gaiola e pets.

## 2026-12-21 (parte 32) — Bug real de perda de progresso (speyci) + gaiola multiplayer + bichinhos + grimório completo

**Achado grave: conta inteira perdida num bug de sincronização.**
Caio relatou que a conta `speyci` (a mais forte da base, nível 446,
4,7M de ouro) "perdeu tudo" sozinha, bem na hora de um restart meu.
Causa raiz em `resolverConflitoSync` (server.js): `const aviso = '...'`
(o texto do recado) **sombreava** a função global `function aviso(jogador,
mensagem)` no mesmo escopo — `aviso(jogador, aviso)` virava "aviso is
not a function" (o erro que já vinha aparecendo nos logs há tempo).
O crash era silenciado por um `.catch` em `agendarSync`, então nunca
derrubava o servidor — mas acontecia **depois** da transação que já
tinha sobrescrito o progresso local com o do servidor global (que
estava bem mais fraco), e o jogador nunca via o aviso "teu progresso
mudou nos dois lados" porque o crash matava a notificação. Corrigido:
variável renomeada pra `textoAviso`, sem sombrear a função. **Dados
recuperados**: toda sobrescrita de conflito arquiva o progresso velho
em `legados` antes de trocar — o nível 446 da speyci (timestamp mais
recente antes da queda) estava intacto lá. Restaurado na conta ao
vivo (o estado pós-bug também foi arquivado antes, nada se perdeu dos
dois lados); `data/rpg.db` só foi escrito nessa única operação,
cirúrgica, com backup prévio do arquivo inteiro.

**Bug real: gaiola da Prisão só aparecia pra quem tava preso.** O
protocolo de presença (`anim` em `onlCodAnim`/`onlDecAnim`) nunca
carregava `prisaoT` — só vida%, arma, golpe, movimento. Quem prendia
alguém (time ou duelo) nunca via a gaiola na tela do adversário/aliado
preso, só o próprio preso via nela mesmo. Adicionado `prisaoT` como
último campo do `anim` (cliente antigo ignora) e `drawPrisao` entrou
em `onlDesenharRemoto`, igual já tinha pra `drawDominado`.

**Bichinhos de estimação:** slot novo e separado da skin —
`player.pets`/`player.pet`, catálogo `PETS` com 4 opções (Gatinho,
Coelho, Dragãozinho, Fantasminha), compra e equipa na Loja de Skins,
puramente decorativo (sem bônus, sem combate). Código de 1 letra
entra no `anim` da presença pra outros jogadores também verem o
bichinho equipado. Mesmo molde de salvar/carregar que as skins, em
campo próprio pra não forçar "sempre ter um" como skin força.

**Grimório mais completo:** página nova "Como aprender cada magia"
lista o custo exato de material de cada uma das 10 magias (o que a
Mesa de Magias já cobra, só que agora documentado), fechando o pedido
de "biblioteca realmente completa".

**Skins de Natal:** Papai Noel da Masmorra e Duende do Natal, só
aparecem pra comprar na loja em dezembro (`XMAS_SKINS` + `temaDeNatal()`
em `openShop`) — quem já comprou veste o ano todo.

Servidor de produção ficou no ar a sessão toda; único restart foi
logo após a correção do `aviso` (necessária — `server.js` não tem
hot-reload), já confirmado sem o erro reaparecendo no log.

## 2026-12-21 (parte 31) — Magia aprendida vira bloqueio total + ilusão domina o time + Natal no lobby

Três pedidos do Caio na sequência, todos só cliente.

**Magia aprendida não funciona mais nele:** "Magia que ele aprende não
deve funcionar mais nele, a menos que o jogador esteja a mais de 100
do nível que ele esteve da última vez que enfrentou." Antes, magia
aprendida (parte 30) ainda causava dano reduzido (22-70% a menos,
escalando com o nível aprendido). Agora `cavaleiroRegistrarGolpe`
zera o dano de qualquer magia já aprendida — "o jogador pode acertar
e tudo, mas não tem mais efeito" — e isso é **permanente entre idas**
via `cavaleiroMemoria.magias`. Única saída: `nivelUltimaVisita` grava
o nível do jogador na última visita; se a visita seguinte chega com
nível **100 a mais**, `cavaleiroPreparar` zera a memória de magias
(`CAVALEIRO_ESQUECE_A_CADA_NIVEIS`) e avisa ("ele esqueceu tuas
magias"). Arma/longe/servos continuam com o bloqueio gradual de
sempre — o pedido era só sobre magia.

**Ilusão vira domínio em time:** "o amigo clonado começa a atacar os
próprios amigos... se não for time, só transforma, sem efeito a
mais... se o time acertar ele não afeta o boss, mas se acertar o
boss afeta o amigo clonado... tem que ser intuitivo, muito visual."
`cavaleiroIniciarIlusao` agora distingue solo de time
(`cavaleiroCandidatos().length > 1`):
- **Solo**: só troca a aparência (`cav.ilusao.semEfeito = true`) — o
  Cavaleiro se disfarça e continua lutando igual, zero efeito extra
  (antes o vínculo ecoava nele mesmo mesmo sozinho; removido).
- **Time**: o aliado sorteado fica **dominado** pela duração da
  ilusão (`player.cavDominadoT`, mesmo gate de `prisaoT`: não anda,
  não ataca, não conjura, mas pode ser acertado) e golpeia sozinho
  quem chegar perto (`cavaleiroAtacarControlado`, host calcula por
  proximidade usando `cavaleiroCandidatos()`, entrega dano pelo mesmo
  canal um-pra-um que já existia pro vínculo — `__onlCavaleiroDominioGolpe`,
  espelhando `__onlVinculoIlusao`). Bater no dominado não tem nenhum
  acoplamento com o boss (comportamento default, nada de especial
  escrito ali). Bater no Cavaleiro de verdade ecoa nele
  (`cavaleiroEcoVinculo`, reaproveitado sem mudança de lógica). Acaba
  a ilusão, acaba o domínio — volta ao normal e para de atacar.
  Visual pensado pra não confundir ninguém: aura roxa pulsante +
  partículas + contador "DOMINADO Ns" (`drawDominado`, propositalmente
  diferente da jaula dourada da Prisão), toast na hora que começa e
  quando acaba, tanto pra quem foi dominado (tela/flash + aviso
  específico) quanto pro resto do time (quem é, quanto tempo).
  Funciona com o dominado sendo o host OU um convidado remoto: o
  estado viaja pela snapshot do boss já existente
  (`cav.ilusao.controle`/`token`/`t` em `onlSerializarInimigo`), sem
  protocolo novo além do golpe em si.

**Tema de Natal no lobby:** árvore de Natal com 3 camadas, enfeites e
estrela brilhando (`drawArvoreNatal`) + Papai Noel parado do lado
(`drawPapaiNoel`), num canto vazio do lobby (`XMAS_TREE`/`XMAS_SANTA`,
perto da Mesa de Magias, sem colidir com nada — decoração pura, sem
`obs`). Neve leve caindo só na cena do lobby, reaproveitando
`ambientParticles` (cor branca, cai devagar, não compete visualmente
com o resto).

Servidor de produção ficou no ar o tempo todo (`node server.js`
PID 5900 não foi tocado); reinício agendado só depois de fechar
estas três tarefas, por pedido direto do Caio.

## 2026-12-21 (parte 30) — Cavaleiro aprende várias magias + teto de progressão do jogador

Pedido do Caio: "o cavaleiro parece que só aprende uma magia só do
usuário" em quem enfrenta ele várias vezes; e separado, colocar teto
de nível (1200) e definir teto de dano/velocidade com base no jogador
mais forte da base, sem rebaixar ele.

**Cavaleiro — memória de uma magia só:** `cavaleiroMagiaFavorita()`
olhava `cavaleiroMemoria.magias` (contagem por magia, acumulada entre
idas) e devolvia só a **mais usada**, que o Cavaleiro já entrava
sabendo (nível 2) na próxima visita — todo o resto do histórico era
descartado. Virou `cavaleiroMagiasLembradas()`: devolve **toda** magia
com uso suficiente (≥4), cada uma no nível que o uso acumulado já
renderia em combate (`Math.floor(n/4)`, teto 4 — mesma conta de
`cavaleiroRegistrarGolpe`). `cavaleiroPreparar` aplica o nível de
cada uma em `e.cav.aprendido`; o aviso de "ele lembra de ti" lista
todas (`cav.lembraMagias`), não só uma. Puramente cliente, não toca
no banco.

**Teto de progressão — por que agora:** inspecionei `data/rpg.db`
(só leitura) pra achar o jogador mais forte real. É a conta `speyci`:
nível 360, `dmgMult` 677,6, velocidade 2334,4, `critBonus` 2,8. O
clamp de login já existente em `onlAplicarSnapshotConta` (desde a
importação do projeto) tinha teto de `dmgMult` em **50** e velocidade
em **900** — os DOIS abaixo do que `speyci` já tem salvo. Sem mexer
em nada, o próximo login dela já ia rebaixar o progresso dela
("cuidado para não afetar ele" era literalmente sobre isso).

**O que foi feito:** `PLAYER_NIVEL_MAX = 1200` (pedido direto),
`PLAYER_DMG_MULT_MAX = 800`, `PLAYER_SPEED_MAX = 2700`,
`PLAYER_CRIT_BONUS_MAX = 3` — folga de ~15-20% acima do recorde real
de `speyci`, teto novo mas ninguém com progresso legado é rebaixado.
Constantes nascem em `index.html` (perto de `UPGRADES`) e
`onlAplicarSnapshotConta` em `online.js` usa as mesmas (com fallback
numérico se rodar sem o globals, o que hoje não acontece — ordem de
`<script>` garante isso). `gainXP` para de subir nível e zera XP
sobrando ao bater o teto; os upgrades que compõem `dmgMult` (Braço
Forte), velocidade (Botas Leves) e `critBonus` (Olho de Águia) agora
travam no respectivo teto em vez de multiplicar/somar pra sempre.
Nada no `data/rpg.db` foi escrito — só leitura pra descobrir o
recorde.

## 2026-12-20 (parte 29) — Conta nova nasce nível 1 (fim da herança do aparelho)

Bug reportado pelo Caio: "contas novas por algum motivo estão
chegando já no nível maior que 100". Cache-bust
`online.js?v=20261220ae`.

**Causa, reproduzida em E2E antes da correção:** o servidor sempre
criou conta limpa (progresso `null`); quem herdava era o cliente.
Ao entrar, `onlPrepararProgresso` só limpava o progresso guardado
no aparelho quando a marca do dono (`rpg-masmorras-dono-local-v1`)
existia e era de outro jogador. Dois caminhos furavam isso:
(1) o **logout apagava a marca do dono** mas deixava o progresso
no aparelho — a conta nova seguinte encontrava save sem dono e
caía no "vale o local"; (2) **save offline antigo** no aparelho
nunca teve marca. Resultado medido: veterano nível 150 saiu da
conta, conta nova no mesmo aparelho nasceu **nível 150 com o ouro
dele**; save offline nível 130 fez a conta nova nascer **130**. E
pior: o salvamento automático gravava a herança na conta nova,
cimentando o nível alheio nela.

**Correção, só cliente:** o login agora diz se o servidor
**confirmou** o perfil. Sem perfil salvo no servidor e save local
que não é desta conta (dono diferente OU ninguém assinou o save),
o aparelho é limpo e a conta nasce do zero, nível 1. O logout
**mantém a marca do dono**. Conta existente com perfil salvo não
muda nada (perfil manda, aparelho é semeado dele); mesmo dono sem
perfil salvo continua valendo o local dele; falha de rede ao
buscar o perfil, sem dono conhecido, continua valendo o local —
não apaga progresso de quem só caiu da rede.

**Verificação:** E2E dois contextos (`e2e-conta-nova-nivel.js`):
veterano 150 sai → conta nova nível 1 sem o ouro; conta nova salva
e recarrega → continua 1; veterano volta → 150 e ouro intactos;
save offline 130 sem dono → conta nova nível 1; aparelho limpo →
nível 1. Garantias estáticas em `test/conta-nova.js` (entra no
`npm test`). Contas que já nasceram herdando nível não são
mexidas — progresso de ninguém é apagado retroativamente.

## 2026-12-20 (parte 28) — Cavaleiro rola, aprende o Levantar e magia Prisão

Três pedidos do Caio na mesma leva. Cache-bust
`online.js?v=20261220ad`.

### Rolagem invencível

"Ele pode rolar tbm, e durante isso ninguém consegue acertar
golpes." O Cavaleiro agora **rola pra longe/lado** de quem ameaça:
**0,55s de rolagem a 640px/s, recarga de 7s**, corpo girando de
verdade com poeira e rótulo "ROLANDO". Durante a rolagem ele é
**invencível**: golpe de arma/magia/servo não entra (floater
"rolou!"), gelo e intimidação de área não pegam, a jaula da Prisão
não fecha, dano contínuo não ticka — e golpe nenhum alimenta
aprendizado, vínculo ou pausa de regeneração. Não rola montado,
comandando fantoche nem disfarçado de ilusão (não empilha truque).
Snapshot leva estado `cavRolando` + `cav.rolando`; convidado nem
manda intenção de dano enquanto ele rola, e a barra anuncia
"ROLANDO — ninguém acerta golpe nele agora".

### Levantar aprendido por jogador (fim do indomável)

Correção do Caio: "ele não deve ser imune aquela magia lá, o
jogador pode sim levantá-lo. Porém se ele aprender durante a luta
q vc usa essa magia, a partir daí não funciona mais nele" — e "isso
é por jogador, descobrir q jogador b usa não compromete jogador A
mesmo em time".

Critério claro e anunciado: **levantar um cadáver na frente dele
durante a luta** (sala do Cavaleiro, ele vivo). Na hora ele aprende
**aquele jogador** (floater + toast nomeando, status da barra lista
quem ele já descobriu, snapshot `cav.levantarAprendido` avisa o
time). A partir daí, o Levantar **daquele jogador** não funciona
mais no Cavaleiro: o corpo dissolve em névoa ("Eu te vi levantar
os teus."), sem custo. O companheiro que ele não viu levantando
**continua podendo recrutar** — o cadáver dele carrega
`levantarBloqueados` (tokens) e cada um confere o seu. Vale só
nesta luta: visita nova, ele precisa ver de novo (a memória entre
visitas ignora Levantar Servo de propósito).

Recrutar ele cobra peso próprio, menor que o do Rei: **+40 de
mana, +4 Fragmentos de Alma e 1.500 de ouro** além do custo do
exército, preço inteiro no botão/prompt. Como servo, teto próprio
igual ao Rei (2.000 de vida × escala da magia, dano 64 × escala,
velocidade 152) e os tetos de sempre: **10 na masmorra, 5 no
duelo**, morte permanente na masmorra. Convidado que levanta na
luta manda `acao:"levantouServo"` e o host registra o aprendizado
no token dele — sala desta rede, mesmo caminho.

### Magia nova: Prisão (nível maior que 200)

"Cria também magia nova pra jogador chamada 'prisão' que aprisiona
o adversário por 20s, seja em masmorras ou em duelos em arena.
Contra player e contra npc como qualquer outra magia. Mas tem q
ter um visual bonito a prisão. E o requisito é nível maior q 200"
(correção do Caio: 201+, não 100).

- **Requisito 201+** pra aprender **e** equipar: abaixo disso o
  cartão na Mesa aparece trancado explicando ("Trancada: nível
  201+ (tu é N)"), botão desabilitado, pergaminho não ensina.
  Aprende por **4 Fragmentos de Alma + 6 de Ferro**; custa **60 de
  mana** no Nv 1, só mana e sem cooldown como as outras.
- **Efeito**: jaula fecha no adversário mais perto (alcance
  460 + 28/nível) por **20 segundos** — monstro comum e jogador
  (duelo) ficam os 20 cheios. Preso **não anda, não ataca e não
  conjura** (nem rola pra fora), mas **pode ser acertado
  normalmente** e dano não quebra as correntes — decisão justa:
  a magia compra tempo e posição, não invencibilidade do alvo.
- **Chefe resiste**: preso só **4s no Nv 1, até 8s no Nv 5** —
  20s cheios num boss quebraria qualquer luta. Ao abrir, todo
  mundo ganha **imunidade** (chefe 20s, jogador/monstro 10s) pra
  ninguém viver em corrente infinita só com mana. Regra anunciada
  na descrição da Mesa, no resumo de efeito e no livro (Grimório
  virou "das Dez Magias", página nova "Prisão, a magia de lenda";
  livro do Cavaleiro trocou "Indomável" por rolagem + Levantar).
- **Visual**: jaula dourada desenhada — barras com ponta de lança,
  arco no topo, travessas, correntes cruzadas se mexendo, cadeado
  no centro, círculo rúnico girando no chão e contador "PRESO Ns"
  — em monstro, jogador e servo; ícone próprio na Mesa e
  demonstração no palco (jaula fecha no boneco com contador).
- **Replicação**: ação `magia` leva alvo (`alvoIdx`/`alvoServoId`/
  `alvoDuelProxy`) e tempo; host aplica no inimigo de verdade,
  oponente de duelo aplica em si ou no servo dele, snapshot leva
  `prisaoT`/`prisaoImuneT` pro time inteiro ver jaula e contador.
  Servo também conjura Prisão se equipada nele. Cavaleiro rolando
  escapa da jaula ("Ele rolou pra fora da jaula!", sem cobrar mana
  — o alvo é conferido antes do custo).

Testes: `npm test` inteiro verde (garantias novas em
`test/cavaleiro.js`). E2E dois jogadores + duelo
(`~/workspace/.tmp-pw/e2e-rolagem-levantar-prisao.js`): rolagem
invencível medida (golpe, gelo e jaula não entram; recarga 7s),
convidada levantando cadáver na luta ensina o Cavaleiro só contra
ela (host ainda recruta o corpo dele; ela dissolve sem custo),
Prisão trancada no nível 200 e aberta no 201, NPC preso 20s sem
andar mas apanhando, chefe preso só o tempo reduzido, duelo com
jaula de 20s no oponente travando movimento/conjuração.

---

## 2026-12-20 (parte 27) — Cavaleiro: regeneração, vínculo e chefes controlados

Pedido do Caio logo depois da parte 26: "Pode dar a esse boss poder
de regeneração". Número escolhido pra ser visível sem virar parede:
**0,35% da vida máxima por segundo**, com **pausa de 3s** após golpe
forte (dano final ≥ **2,5% da vida máxima dele** de uma vez) e pausa
enquanto a **brecha de aprendizado** estiver aberta (a pausa do golpe
forte só conta depois que a brecha fecha). Cache-bust
`online.js?v=20261220ac`.

Por que não vira impossível: a vida dele é **46 pancadas boas** da
ficha de quem entrou, então 0,35%/s equivale a **~0,16 pancada boa
por segundo**. Quem acerta uma pancada boa a cada 2s ainda tem DPS
sustentado mais de 3× a regeneração e mata em tempo finito (simulado
em 4 fichas no `test/cavaleiro.js`); a regeneração pune recuar e
esperar, não pune lutar. A escala pela ficha não muda.

Visível dos dois lados: **número verde `+N` subindo** uma vez por
segundo, **faixa verde na ponta da barra** do chefe enquanto regenera,
status da barra sempre dizendo o estado ("REGENERANDO +X vida/s
(0,35%/s) — golpe forte pausa 3s", "regeneração pausada Ns — mantém
a pressão", "pausada pela brecha" ou "pronta"). O tick roda em
qualquer estado da luta (congelado/atordoado/medo inclusos), nunca
acima da vida máxima e nunca depois de morto. Livro "O Cavaleiro que
Aprende" ganhou a página "Ele se regenera" (6 páginas), e o aviso de
abertura da luta anuncia a regeneração e a pausa.

Replicação: snapshot leva `regenPausaT`/`regenAtiva`/
`regenPorSegundo`/`regenUltimo`/`regenPulso` dentro de `cav`; o
convidado (e a sala desta rede, mesmo caminho) vê barra, status e o
mesmo número verde por pulso, sem simular cura por conta própria.

### Vínculo da ilusão: bater no disfarçado machuca o clonado

Pedido extra do Caio na mesma leva: clonando um jogador do time, quem
ataca o Cavaleiro disfarçado faz o amigo clonado perder vida também.
Fração definida: **25% do dano final ecoa** no clonado, com **teto
de 5% da vida máxima dele por golpe** e **piso de 1 de vida** — o
vínculo machuca, avisa e nunca mata o amigo de forma injusta ou
invisível. Solo, ecoa no próprio jogador. Vale pra qualquer autor do
golpe (jogador ou servo) e também no golpe que derruba o Cavaleiro.

Visível em toda parte: floater "vínculo −N em NOME" no disfarçado e
"−N vínculo" no clonado, toast "o vínculo da ilusão machuca NOME"
(com respiro de 4s pra não empilhar), status da barra anunciando
"vínculo ecoa 25% em NOME (teto 5%/golpe, piso 1)", aviso já na
entrada da ilusão e página da ilusão no livro atualizada. O eco é
calculado no host sobre o dano final (depois do aprendizado); clonado
convidado recebe `acao:"vinculoIlusao"` e aplica local com o piso —
sala desta rede usa o mesmo caminho — e o snapshot leva
`vinculoUltimo`/`vinculoPulso`/alvo pro time inteiro ver o eco.

### Ele invoca e controla os outros chefes

Pedido extra do Caio na mesma leva. Desenho pra não virar impossível
junto com regeneração + ilusão + vínculo + cavalo:

- **Fases telegrafadas, um por vez**: **Gladiador Dourado aos 72%**,
  **Rei Dragão aos 48%**, **Rei Demônio aos 24%** de vida do
  Cavaleiro. A Fúria da Noite ficou fora de propósito (o Caio citou
  os três; um quarto fantoche com stalk invisível empilharia demais).
  Telegrafe de **1,6s** com círculo no ponto de chegada, nome e alvo
  anunciados; se ilusão ou cavalo estiverem ativos, a invocação
  espera a janela limpar — nunca empilha tudo ao mesmo tempo.
- **Fantoche escalado pela ficha, não o chefe cheio**: vida =
  soma do dano de quem entrou × **10** (~10 pancadas boas, contra as
  46 do Cavaleiro), dano = maior vida máxima ÷ **12** (derruba em
  ~12 golpes), velocidade um pouco menor, habilidades de dano fixo
  (sopro, voo, chuva, erupção, salto, lanças) escaladas na mesma
  proporção. Sem Avaliar, sem Rajada, sem chamar minion, sem QTE,
  sem agarrão, sem escudo do Gladiador.
- **Ele comanda e paga por isso**: aponta o alvo (último que bateu
  nele; senão o mais forte da ficha), fios visíveis ligando os dois
  e rótulo "CONTROLADO PELO CAVALEIRO" com mini-barra. Enquanto
  comanda, o Cavaleiro **anda a 55% da velocidade, ataca mais
  devagar, não regenera, não usa ilusão nem chama o cavalo** — a
  janela de bater nele ou derrubar o fantoche é real.
- **Sem loot de chefe, sem recrutar**: morto, o fantoche dissolve
  em névoa com loot pequeno escalado; Levantar Servo não recruta
  (sem custo). Se ninguém derrubar, o **controle quebra em 50s** e
  ele dissolve; próxima invocação só depois de **12s** de recarga.
  A barra do chefe continua sendo a do Cavaleiro o tempo todo.

Replicação: snapshot leva `invocandoTipo`/`controladoTipo`/
`controladoT`/alvo no `cav` e `controlado`/`controladoNome` no
inimigo; convidada e sala desta rede veem telegrafe, fios, rótulo e
morte do fantoche sem splash de chefe (morte/drop vão `boss:false`).
Livro ganhou a página "Ele comanda os outros chefes" (7 páginas).

Testes: `npm test` inteiro verde (garantias novas em
`test/cavaleiro.js`: constantes da regeneração, do vínculo e da
invocação, número verde, faixa da barra, livro, snapshot, dano
sustentado e teto do eco em 4 fichas, fantoche em 10 pancadas/12
golpes em 4 fichas). E2E dois jogadores medindo regeneração (taxa,
número verde no host e na convidada, pausa por golpe forte, pausa na
brecha e retomada), o eco do vínculo (host bate no disfarçado
clonando a convidada e a vida dela cai o eco medido, teto e piso
provados; solo ecoa no próprio jogador) e a invocação (telegrafe,
Gladiador controlado escalado, barra segue do Cavaleiro,
regeneração pausada comandando, matar o fantoche sem cadáver/loot de
chefe, convidada vendo tudo) — ver relatório da leva.
Balanceamento fino segue sendo playtest do Caio: 0,35%/s, 25% e as
10 pancadas do fantoche são constantes nomeadas.

---

## 2026-12-20 (parte 26) — Cavaleiro das Trevas: o boss que escala pela ficha e aprende

Pedido do Caio: um boss **sempre difícil, nunca impossível**, em qualquer
nível. A ideia aprovada: ele não escala pelo nível, escala pela **ficha de
quem entrou** — e aprende o estilo de luta. Implementado pelo Muse a
partir do HEAD `5b5bddb` (limite do Claude na noite de 20/12). Cache-bust
do `online.js` subiu pra `20261220ab` (estava preso no `aa` desde a parte
24, com jogador podendo ficar 4h com o arquivo velho).

### Fortaleza do Cavaleiro: puzzle coop, zero monstro de sala

Quinto portal no lobby (portais reespaçados pra caber seis: arena 170,
dragão 450, noite 730, demônio 1010, cavaleiro 1290, biblioteca 1570),
sem trava de nível, **nunca direto no boss**: três salas de armadilha +
puzzle coop antes do pátio dele.

- **Pátio das Duas Placas**: duas placas longe uma da outra precisam estar
  pressionadas juntas por 1,2s (espinhos no meio). Solo possível: placa
  segura **6s** depois de pisar, dá pra correr pra outra; servo em cima
  também pesa.
- **Corredor da Alavanca**: duas alavancas em pontas opostas, puxadas
  dentro de uma janela de **10s** (solo corre, time combina).
- **Sala das Lâminas**: três runas, ficar em cima 2,5s desarma cada uma,
  espinhos ativos até desarmar tudo (solo uma a uma, time em paralelo).

Porta só abre com o mecanismo resolvido; objetivo da sala mostra o puzzle
em PT-BR direto, com contagem. Estado do puzzle vai no snapshot pro
convidado, e convidado puxando alavanca manda `acao:"puzzle"` pro host
aplicar (ver PROTOCOLO.md).

### Escala pela ficha, não pelo nível

Na hora que ele nasce, lê a ficha de quem tá na luta
(`window.__onlJogadoresNaLuta`, a mesma fonte do Avaliar do Rei):
**vida = soma do dano de todos × 46** (aguenta ~46 pancadas boas) e
**dano = maior vida máxima ÷ 6,5** (derruba em ~6–7 golpes), mínimo 9.
Nível 20 ou 150, a luta dura o mesmo tanto de pancadas — quem decide é
execução. Em **time soma a ficha de todos**; se alguém cair no meio, ele
**não desescala**. A barra dele mostra por quantos jogadores escalou.
XP/ouro acompanham a soma do dano. Medido no E2E: solo (ficha dano 134,
vida 400) → vida 6.164, dano 62; time de 2 com a mesma ficha → vida
12.466.

### Ele aprende teu estilo — e aprender abre brecha

Contador de estilo por jogador durante a luta:

- mesma **magia** repetida (a cada 4 acertos): ele aprende a bloquear,
  cada repetição entra menos, teto de 70% de redução — nunca zera;
- **arma** repetida (14 acertos): bloqueia igual;
- bater de **longe** (5 acertos a >330px): aprende a encurtar, avançando
  em disparada quando o alvo tá a >430px;
- cercado de **servos** (6 acertos de servo): aprende a limpar área com
  varredura girando a espada (dano ×1,5 em servo).

Aprender uma coisa **abre brecha de 8s**: +30% de dano vindo do resto.
Trocar de estratégia é o caminho — repetir o mesmo golpe é o que ele quer.
Anúncio em floater/toast e status dentro da barra do chefe; convidado vê
aprendizado/ilusão/cavalo pelo snapshot (`cav` no inimigo), com toast
próprio. Dano do convidado agora leva `dados.magia` pra o host registrar
o aprendizado por jogador.

**Memória entre visitas**: contadores persistem por conta
(`rpg-masmorras-cavaleiro-memoria-v1`, sincroniza no perfil igual ao
restante do progresso, sem tocar em nada mais). Magia favorita (≥4 usos
acumulados) já entra aprendida no nível 2 na próxima ida; longe/servos
também pré-aprendem. Visitas e vitórias contam.

### Ilusão e o cavalo roxo alado

Depois de 8s de luta (recarga 26s), ele **some por 0,9s e volta vestido
de um dos jogadores** — mesmo nome, mesma skin, mesma arma, placa igual à
de um remoto — por 12s. Um dos dois é falso; descobre pelo comportamento.
Solo, vira cópia do próprio jogador. Em time, escolhe quem imitar entre
quem tá na luta (skin/arma dos remotos agora viajam na presença de luta).

Pressionado (vida <55%, de novo <25%), **chama o cavalo roxo alado** de
aura brilhante, que chega voando e ele monta: velocidade ×1,85 e
**investida telegrafada** a 860px/s atravessando o pátio (dano ×1,15).
Apanhar montado até somar 16% da vida máxima **derruba ele da sela**:
caído, toma dano extra enquanto levanta, depois volta ao mano a mano.
O roxo aqui é do cavalo (assinatura pedida pelo Caio), não cor de UI.

### Indomável

Único boss que o **Levantar Servo não recruta**: tentar levantar o corpo
dissolve ele em névoa com a frase "Eu não sirvo a ninguém", **sem cobrar
mana**. Cadáver leva `indomavel` também no snapshot, então vale pro
convidado igual. Drop: ferro + Fragmento de Alma, ouro/XP na medida da
ficha do time.

### Visual, livro e replicação

Armadura negra fosca gasta, elmo fechado com fenda estreita e olhos frios
brilhando, capa rasgada, espada longa (referência gerada e aprovada pelo
Caio). Fortaleza fria azul-acinzentada: janelas estreitas de luz fria,
estandartes rasgados sem brasão, marcas de espada na parede, tochas de
chama fria — cada masmorra é um lugar, não um filtro (DESIGN.md). Tema
musical próprio (74 bpm). Livro novo na biblioteca, **"O Cavaleiro que
Aprende"** (5 páginas: puzzle, escala, aprendizado/brecha, ilusão/cavalo,
indomável); contador de livros do portal virou `BOOKS.length`.
Servidor aceita destino `cavaleiro`; cena entra em
`ONL_DESTINO_POR_CENA`/`onlEhMasmorra`, então time e sala desta rede
replicam igual às outras masmorras.

### Testes

`test/cavaleiro.js` novo (portal/puzzle/escala simulada em 4 fichas/
aprendizado/ilusão/cavalo/indomável/memória/replicação) entrou no
`npm test` — **suíte inteira verde, exit 0**. `test/rei-demonio.js`
ajustado pro portal do Rei em x:1010 e pro bloco da masmorra que não é
mais o último do arquivo. E2E dois jogadores (Playwright, servidor local
descartável): solo resolve os 3 puzzles, escala solo/time medida,
aprendizado + brecha + memória, ilusão cópia, cavalo monta/derruba,
indomável sem custo, coop nas placas com snapshot pro convidado, host
aprendendo a magia da convidada, mobile 915×412 sem corte — tudo verde.
Ressalva honesta: balanceamento fino (46 pancadas, limiares de
aprendizado, investida) só playtest de verdade confirma.

---

## 2026-12-20 (parte 25) — Rei Demônio sem teto de nível + conserto no aviso do convidado

### Avaliar: aviso do convidado ficou mudo depois do redesenho (parte 24)

Achado ao investigar "pra mim aparecia +0 dano" (Caio): o convidado (quem
não simula o chefe, só recebe o snapshot do host) tinha um código
PRÓPRIO de anúncio do Avaliar que eu esqueci de atualizar na parte 24 —
ainda checava `e.avaliacao.fase === "avaliando"` / `"bonus"`, fases que
não existem mais (hoje só existe `"aura"`). Resultado: a condição nunca
batia, e o convidado simplesmente **não via nenhum aviso** quando o
chefe avaliava alguém — nem errado, nem certo, mudo. Corrigido pra usar
os campos novos (`ganhoHp/ganhoDmg/ganhoVel`) e a fase única.

Não encontrei um jeito de "+0 de dano" aparecer pra quem está
simulando o chefe (host) com arma de verdade equipada — testei as 60
combinações de arma×nível do jogo inteiro e nenhuma zera. Segue aberto
caso reapareça; próximo passo seria logar o objeto candidato completo
no momento do gatilho.

### Rei Demônio: nível sem teto, evolução mais rápida pra time forte

Pedido do Caio: "foca em remover limite de level do rei demonio, e o
progresso é mais rápido se o jogador tem nível mais alto q o boss."

Removido o teto de 30 (`REI_DEMONIO_NIVEL_MAX`) do servidor e do
cliente — ele sobe pra sempre, na mesma curva linear de sempre (vida
+0,35%/nível, dano +0,2%/nível: "difícil <100, não tão fácil >100,
muito fácil no 150" continua valendo, só que agora sem fingir que ele
para de evoluir aos 30). Novo: `reiAvancoPorEntrada(nivelJogador,
nivelReiAtual)` — cada 5 níveis que quem está entrando já tem ACIMA do
nível atual do Rei somam +1 passinho extra naquela entrada (em vez do
+1 de sempre), com teto de +5 por entrada pra nunca virar um salto
súbito mesmo com alguém violentamente overlevelado entrando sozinho.
Mantido: "cada pessoa que entra conta", nível persiste no banco,
`/api/rei-demonio` público (só perdeu o campo `nivelMax`, que não
existe mais).

A conversão de Rei evoluído em servo (que já tinha teto próprio —
"sem virar segundo jogador") mantém um limite de nível 100 PRÓPRIO
dela, independente do nível real (agora ilimitado) do chefe — ganho
máximo +49,5%, como já era a intenção original, só que agora
desacoplado do teto do chefe em si.

Verificado: `reiDemonioEscala`/`createServant` testados ao vivo em
nível 500 sem travar (vida 2,75x, dano ~2x, servo com stats sãos).
`test/evolucao-rei.js` reescrito: confirma passar de 35→36 (antigo
teto não trava mais), +2 passinhos pra 7 níveis acima do Rei, e trava
em +5 mesmo com 999 níveis de diferença. `test/rei-demonio.js`
atualizado (as checagens de equilíbrio "sem one-shot" continuam, só
usando nível 30 como marco de referência, não mais como teto).

**Produção reiniciada** (backup de `data/` antes): processo antigo
preso no teto 30 só trocado quando o Node reinicia (editar `server.js`
no disco não muda processo já rodando). Túnel preservado — só o
`node server.js` foi encerrado e religado, o `cm-tunnel` nem percebeu
(reconectou sozinho assim que a porta voltou). Os 2 jogadores online
na hora reconectaram sozinhos em segundos (backoff do cliente). Logo
depois do restart, alguém overlevelado entrou e o nível saltou de
30 pra 35 — confirmação ao vivo do teto de +5 por entrada funcionando.

20 dos 22 arquivos de teste verdes (os 2 de broadcast UDP —
`descoberta-rede`/`rede-global` — continuam falhando neste ambiente de
sandbox por limitação de rede, pré-existente, não relacionado).

---

## 2026-12-20 (parte 24) — call de voz: dois bugs reais; Avaliar vira ganho permanente

### Call de voz: "ainda não estamos nos ouvindo"

Dois defeitos achados relendo o módulo inteiro, os dois já corrigidos e
confirmados em produção:

1. **Botão "tentar de novo" morto.** Clicar depois de "Sem microfone"
   só mudava o estado pra `"off"` e ressincronizava — mas a trava
   `onlVozPediuMic` continuava `true`, então nenhum dos dois ramos de
   `onlVozSincronizar` chamava `onlVozPedirMic` de novo. O chip ficava
   em "Ligando…" pra sempre.
2. **Sem timeout de conexão.** O código só avisava em
   `connectionState === "failed"` — mas sem TURN, boa parte das redes
   fechadas (CGNAT de operadora, 4G) nunca chega a "failed": o ICE
   fica preso em "checking" pra sempre, call muda, zero aviso na tela.
   Adicionado timeout de 14s: não conectou nesse prazo, trata como
   falha (mesmo aviso laranja, mesma retentativa a cada 5s).

Também: contexto inseguro (http puro, fora de `localhost`) agora é
estado próprio (`"inseguro"`) com toast proativo na hora que a call
tentaria ligar — antes caía no mesmo "Sem microfone" de permissão
negada e mandava liberar nas configurações, o que nunca resolvia
(o problema é o endereço, não a permissão).

Descartada no caminho: uma hipótese de "quem entra primeiro não vê
quem entra depois" que se mostrou um artefato do MEU próprio teste
(duas abas da mesma origem share `localStorage`, então as duas
"contas" brigavam pela mesma sessão salva) — não acontece em
dispositivos reais separados. Retirada depois de reproduzir e
entender a causa, registrada aqui pra não reaparecer como suspeita.

### Rei Demônio: Avaliar deixa de medir e vira ganho permanente

Pedido do Caio: o Avaliar não deveria medir 30s de combate pra virar
dano+escudo temporário — ele devia **ler a ficha do alvo na hora** e
aplicar como ganho que fica pra sempre, somado ao que o Rei já tem.
Números fechados depois de perguntas: **30% da vida máxima, 15% do
dano e 50% da velocidade** do alvo, permanentes (não shield, não
expira). Mais um gatilho novo: **no primeiro golpe**, se o dano do
golpe já superar o dano atual do Rei, ele avalia na hora, sem esperar
o timer de 7s.

O que mudou: `reiIniciarAvaliacao` não mede mais — lê
`vidaMax/dano/velocidade` do alvo (real pro jogador local via
`weapon().dmg` e `player.speed`; estimado pelo nível pro time remoto,
mesmo espírito da estimativa de vida que já existia) e aplica direto
em `e.maxHp/e.dmg/e.speed`. A aura de 60s (pedido do Caio) é **só
aviso visual** — nada reverte quando ela apaga. Mantido sem mudança:
o algoritmo de escolha de alvo (quem mais bateu / 2º uso sempre o mais
forte do time), o teto de 3 usos por luta, "nunca empilha" e o sistema
de pressão (vida cruzando 70%/40%, perder 10% em 12s libera outro
uso).

Verificado no navegador, não só por leitura: boss de teste, jogador
com machado +5 (138 de dano) acerta o Rei (92 de dano) — dispara na
hora, ganha exatamente +36 vida / +21 dano / +121 velocidade (30/15/50%
de 120/138/242). Segundo golpe durante a aura não empilha. Aura
avançada até o fim: estado zera, mas dmg/maxHp/speed continuam
elevados. `test/rei-demonio.js` reescrito pra validar o mecanismo novo
(o antigo validava string literal da implementação anterior, que foi
removida de propósito). Texto da biblioteca (Diário de Sobrevivência)
também atualizado — descrevia o mecanismo de medir+escudo que não
existe mais.

`npm test` inteiro verde.

---

## 2026-12-20 (parte 23) — Tela de derrota com cinema e espectador em time

Pedido do Caio: morte nas masmorras com peso de cinema, e em time,
depois da tela de morte, **modo espectador** assistindo os
companheiros; solo, tela de derrota e volta pra base; time todo
caído, derrota pra todos.

A queda: o corpo **tomba** no chão (não some em fade), a câmera
**aproxima** no jogador, o **letterbox** fecha e a tela **escurece
devagar** por 1,9s — aí entra a placa de derrota, madeira pregada no
padrão do jogo, com relato em pergaminho: **quem te derrubou** (nome
do último atacante, incluindo Rajada do Trono e ambiente — lava,
vazio, espinhos), **loot que ficou no baú onde caiu** com a sala, e
**servos caídos nesta ida** com nome riscado e sala. O tom é
Capitão/recruta e deixa claro o que continua teu (arma, magias,
skins, nível, exército). `prefers-reduced-motion`: queda curta, sem
zoom nem letterbox. Sem travar nunca: botão claro **VOLTAR PRA BASE**
sempre alcançável, mobile sem corte (conferido em 915×412).

Em time, a placa vem **primeiro** e o jogador escolhe **ESPECTAR O
TIME** ou **VOLTAR PRA BASE**. Espectando (reaproveita o espectador
que já existia): câmera no companheiro vivo, **Anterior/Próximo** pra
trocar de aliado e agora também **Voltar pra base** quando quiser —
antes só saía quando a ida acabava. Os companheiros veem a queda:
corpo **tombado** onde caiu, placa "caiu" e aviso nomeando quem
matou (`dados.causa` na mensagem `morte`). **Time inteiro caído =
derrota pra todos**: quem já espectava também vê a placa de derrota
com o relato da própria queda, ninguém é jogado pro lobby sem ver o
que aconteceu. Solo: placa e volta pra base, sem botão de espectar.

---

## 2026-12-20 (parte 22) — Rei pressionado usa o Avaliar até 3 vezes

Ordem do Caio: "se o boss se sentir pressionado ele usa mais uma vez
a habilidade avaliar (3 vezes). Uma dessas 3 vezes ele sempre
escolhe o mais forte se for um time."

Desenho: **até 3 usos por luta**. O 1º é livre, cedo na luta (~7s,
como antes). O 2º e o 3º só **liberam sob pressão**, e pressão é
coisa visível e anunciada, não número escondido: vida do Rei
cruzando **70%** e depois **40%**, ou ele **perdendo 10% da vida
máxima em 12 segundos** (dano rápido; um susto por vez, com 25s de
calma entre sustos e a janela limpa ao disparar, pra um burst só não
liberar tudo de uma vez). Cada liberação grita **"O REI SE SENTE
PRESSIONADO!"** sobre a cabeça dele, avisa em toast o motivo e qual
uso foi liberado, e o status da barra do chefe mostra "O Rei está
pressionado · Avaliar X/3 usados · próximo Avaliar liberado". Com uso
liberado na fila, a recarga cai pra **6s** (era 45s); sem pressão,
continua 45s. Teto duro de 3: pressionar mais não cria 4º uso.

**O 2º uso sempre escolhe o jogador mais forte do time** (maior
nível; empate decide vida máxima, depois dano causado) — é o uso que
nasce da pressão, então é o que mira no mais forte, anunciado no
toast ("o mais forte do time, Nv X"), no floater "AVALIAR 2/3: NOME!"
e no status da barra. O 1º e o 3º seguem o critério de sempre, quem
mais bateu nele. Em solo, os 3 usos são no único jogador. Se o time
matar o Rei antes de ele se sentir pressionado, houve só o 1º uso —
a garantia do "mais forte" vale quando a luta chega ao 2º.

Sem empilhar além do desenho atual: um Avaliar por vez, bônus novo
**substitui** o anterior ao fechar (+15% do golpe médio do avaliado,
teto +45, e escudo de 15% da vida máxima dele, os dois por 30s com
aura; dano do Rei é sempre base + bônus atual, nunca soma de usos).
Replicado pra time e sala desta rede pelo snapshot (`avaliacaoUsos`,
`avaliacaoLiberados`, `pressaoNivel`, e `uso`/`criterio`/`alvoNivel`
dentro de `avaliacao`); o convidado vê pressão, uso e critério, com
toast próprio quando a pressão sobe. O nível de cada jogador na luta
agora chega ao host (`__onlJogadoresNaLuta`) pra ele saber quem é o
mais forte. Livro "Os poderes do Rei" na biblioteca anuncia limiares,
10% em 12s, teto de 3, recargas e o 2º uso no mais forte.

---

## 2026-12-20 (parte 21) — Avaliar também a vida: escudo temporário do Rei

Ajuste do Caio: o **Avaliar** do Rei Demônio avalia também a **vida**
do mesmo jogador escolhido (quem mais bateu nele — critério mantido,
ele achou mais justo que aleatório) e faz o mesmo: **15% da vida
máxima** do avaliado viram **escudo temporário visível** do Rei pelos
mesmos **30s** do bônus de dano, com a mesma **aura poderosa**
brilhando. **Não é cura**: o escudo absorve dano antes da vida,
quebrar na porrada funciona, e o que sobrar **some na expiração**
junto com o bônus. Dano e vida do avaliado não mudam.

Números: vida máxima 912 (Nv ~100) → escudo **137**; 1.312 (Nv ~150)
→ **197** — um ou dois golpes absorvidos, não uma segunda barra de
vida. O escudo aparece como **camada dourada listrada própria na
barra do chefe** (piso visual de 2,2% da largura, porque 300 em 52
mil de vida seria um fio invisível; o número exato vai no status da
barra e no rótulo sobre a cabeça dele), com floater "ESCUDO -X" a
cada absorção e "ESCUDO DO REI QUEBRADO!" quando zera. A avaliação
mede o golpe **cheio** mesmo com escudo absorvendo, pra escudo não
esconder dano da próxima avaliação. Sem golpe medido mas com vida
lida, o escudo ainda sai (a vida ele viu); sem os dois, sem bônus.

A vida máxima de cada jogador agora viaja no fim do campo `anim` da
presença (cliente antigo ignora o sufixo; sem ela, o host estima pela
fórmula de nível). Snapshot leva `escudo`/`escudoMax` na avaliação —
convidado, time e sala desta rede veem escudo subir, absorver e
expirar igual ao host, com avisos de abertura/fecho/expiração
carregando os números. Livro da biblioteca atualizado.

Verificação: `npm test` inteiro exit 0 (garantias novas em
`test/rei-demonio.js`). E2E dois jogadores
(`~/workspace/.tmp-pw/e2e-escudo-avaliar.js`, prints em
`shots-escudo-avaliar/`): avaliou quem mais bateu (vida máxima 2.000
lida da presença), fechou com +30 de dano e escudo 300 nos dois
lados, golpe de 120 absorvido com vida intacta (escudo 180 nos dois),
golpe de 250 quebrou o escudo e 70 passaram pra vida, expiração
apagou escudo restante e aura nos dois, camada da barra zerada.
Relógio de 30s acelerado no teste, como antes.

---

## 2026-12-20 (parte 20) — O Rei Demônio evolui sozinho + Rajada do Trono + Avaliar

Ordens do Caio: o Rei **sobe de nível sozinho a cada entrada** no
salão dele, incremento **pequeno, devagar, sem saltos**; **cada pessoa
que entra conta um passinho** (time de 4 entrando junto sobe 4). Habilidade
nova de **rajada forte de vento** empurrando o personagem pra longe.
Habilidade **Avaliar**: 30s avaliando o dano de **um** jogador, pega
**15%** desse valor e soma no poder dele **por 30s**, depois volta ao
dano normal — com **aura poderosa brilhando** durante todo o bônus,
visível pra todos, apagando na expiração. O jogador avaliado continua
com o mesmo dano.

**Evolução.** Nível guardado no banco do servidor (tabela `meta`,
chave `rei_demonio`, JSON `{nivel, entradas}`) — sobrevive a restart e
não toca em conta nenhuma. Começa nível 1; como a subida acontece na
entrada, a primeira ida já luta contra o nível 2. **Teto 30**: vida
**+0,35%/nível** e dano **+0,2%/nível** (52.000 → ~57.278 de vida e
92 → 97 de dano no teto), XP/ouro +1%/nível — a curva da parte 19
(difícil <100, não tão fácil >100, muito fácil no 150, sem one-shot)
continua valendo mesmo com o Rei no teto. Nível visível antes da luta:
subtítulo do portal ("Rei Nv X"), barra do chefe ("REI DEMÔNIO · NV
X"), livro da biblioteca atualizado com o nível atual e aviso na
entrada (time inteiro entrando gera **um** aviso com o nível final,
não um por pessoa). `GET /api/rei-demonio` público devolve
`{nivel, entradas, nivelMax}` pra portal/livro mostrarem o nível certo
já ao conectar. Servidor local instalado tem contagem própria (o Rei
daquela casa evolui com as entradas naquela casa); sem servidor
(offline), o nível mora no aparelho. Recrutado como servo, o nível que
ele tinha conta: força **+0,5%/nível** (teto +14,5%) e custo subindo
pouco (mana +1 a cada 2 níveis até +10 — continua cabendo no pool de
170; ouro +2%/nível; +1 alma a cada 10 níveis). Cadáver no snapshot
carrega o nível, então convidado que recruta paga o preço certo.

**Rajada do Trono.** Telegrafada (círculo claro de raio 360 + aviso),
vento radial exagerado (riscos de vento, anel, partículas, shake) que
**empurra jogador e servos pra longe** com campo de vento de 0,55s —
a física roda antes da colisão, então **parede segura e ninguém
atravessa cenário**; dano leve de 16 pra quem estiver na área.
Recarga de 11s (9s fervendo). Em time/sala desta rede o host avisa com
`acao:"rajadaRei"` e **cada convidado empurra o próprio corpo** no
próprio aparelho (sem dano duplicado: o host não relaya dano de área
da rajada); o efeito de vento também vai no snapshot.

**Avaliar.** Primeira avaliação ~7s de luta. Ele escolhe **um**
jogador — **quem mais bateu nele até ali** (critério anunciado na tela;
solo é você) — e por **30s** mede o **dano direto** desse jogador
(servo não conta; intenção de dano do convidado marca `deServo`).
Fecha a conta: bônus = **15% do golpe médio medido** (teto +45, pra
golpe médio absurdo não virar one-shot), somado no dano dele por
**outros 30s** com **aura poderosa** (halo dourado pulsante, línguas
de chama, brasas subindo) **o tempo todo**; expirou, a aura apaga e
ele volta ao dano normal. Recarga de 45s depois de expirar — não
empilha. Sem golpe medido, sem bônus (segurar o dano durante a
avaliação é estratégia válida e o livro ensina). Visual: olho aberto
sobre a cabeça com anel de tempo e contador ("AVALIANDO FULANO · 23s"
→ "BÔNUS +30 · 18s"), linha de status **dentro** da barra do chefe
(sem HUD flutuante novo, mobile sem sobreposição) e números nos
avisos (golpe médio, golpes contados, bônus, dano resultante).
Snapshot leva fase/relógio/alvo/bônus: convidado vê olho, contador e
aura iguais, e recebe os avisos de abertura/fecho/expiração.

**Testes.** `test/evolucao-rei.js` novo na cadeia: entrar duas vezes
sobe 2→3, outra masmorra não evolui, time de 3 sobe 3 passinhos com o
nível final chegando pro host, restart preserva nível e contas, teto
30 não passa. `test/rei-demonio.js` estendido: escala pequena no teto
sem one-shot, custo do servo evoluído, rajada/Avaliar/aura presentes e
replicados. E2E em Chromium com time de dois + mobile (prints em
`shots-evolucao-rei/`): nível subindo por entrada e por pessoa,
rajada empurrando host e convidada com parede segurando, Avaliar
escolhendo quem mais bateu, +30 de 15% do golpe médio 200, aura nos
dois lados, expiração voltando ao dano normal, status dentro da barra
no mobile. Limite honesto: o relógio de 30s foi acelerado no E2E; a
sensação dos 30s reais e do empurrão na Wi-Fi de verdade só o
playtest confirma.

---

## 2026-12-20 (parte 19) — Rei Demônio: quarto portal + botão guardar/chamar sempre visível

Ordem do Caio: novo portal com boss "Rei Demônio", duas salas antes,
sentado no trono levantando devagar com machado gigante, poderes
absurdos com efeito exagerado, vida longa — difícil abaixo do nível
100, não tão fácil acima de 100, muito fácil no 150, impossível pra
ninguém. Recrutável com Levantar Servo igual aos outros bosses; o
custo ele delegou ("vc decide aí").

**O portal e as salas.** Quinto portal no lobby (arena, dragão, noite,
**Rei Demônio**, biblioteca), sem trava de nível. Salão do Rei
Demônio: **Salão das Correntes** (3 legionários de ferro negro +
arauto que cospe fogo) → **Antecâmara do Trono** (guarda de escudo
torre, 2 carniceiros rápidos, arauto, faixas de lava) → **Trono do
Rei Demônio**. Paleta própria decidida: vermelho sangue + ferro
negro + ouro velho/osso (roxo continua só do vazio/servo/Fúria).
Vitrais vermelhos, correntes, estandartes, brasas subindo, trono de
ferro com chifres de osso e braseiros — o trono fica lá depois que
ele levanta. Tema musical próprio (82 bpm, grave).

**Animação do trono.** Cutscene de ~5,4s: ele nasce sentado (cabeça
baixa, olhos semicerrados, machado plantado ao lado), pergunta quem
ousa entrar, levanta devagar em ~2,6s, pega o machado, rugido com
anel de fogo e o título "O REI SENTADO NO TRONO DE FERRO".

**Poderes** (todos telegrafados, dá pra rolar pra fora): combo de
machado avançando com arco gigante; **Chuva Infernal** (10–13
círculos no chão explodindo em sequência, 78 de dano); **erupção**
em anel ao redor dele (raio 252, 88); **salto esmagador** telegrafado
no jogador (105); legionários chamados a 66% e 33% de vida; abaixo
de 32% ele ferve — mais rápido, padrão mais curto e aura de brasa que
queima quem encostar. QTE em slow motion segurando o machado gigante
(falhar = 110) e agarrão pela mão gigante no pescoço, como os outros
chefes. Em time/sala desta rede o snapshot agora leva os telegrafes
e arcos do chefe pro convidado (antes só o host via onde ia
explodir) e o estado "sentado" pra cutscene bater nos dois.

**Calibração (simulação com as fórmulas reais do cliente).** Vida
**52.000**, dano base **92**. Solo sem servos (magia sustentada pela
regen + melee com 50% de uptime): **Nv50 ~148s, Nv80 ~118s, Nv100
~105s, Nv120 ~94s, Nv150 ~81s**; com 4 servos fortes, ~106/90/82/
75/66s. Dano recebido estimado com esquiva razoável (apanha ~1 golpe
de ~95 a cada ~12s; Cura Vital Nv5 cura 52% da vida; poção cura 55):
Nv50 ~1.140 de dano contra 512 de vida (~3 curas + 2 poções —
difícil); Nv100 ~855 contra 912 (~1 cura — não tão fácil); Nv150
~665 contra 1.312 (nenhuma cura — muito fácil). Maior golpe (salto,
105) não é one-shot nem no Nv50: impossível pra ninguém. Os números
de dano/poções são estimativa de calibração, não medição em jogo —
quem confirma é o playtest.

**Recrutamento (decisão delegada).** Além do custo normal do
exército, o Rei cobra peso próprio, caindo com o nível: **Nv50 +85
mana, +6 Fragmento de Alma, 4.250 de ouro; Nv100 +60/+6/2.500;
Nv150 +45/+6/1.500** (piso). A mana extra cabe no pool máximo (170)
somada ao custo base — pesado de propósito, impossível nunca. O
preço inteiro aparece no botão e no prompt antes de levantar; se não
der pra pagar, nada é cobrado. Como servo ele tem teto próprio
(vida ~2.400×escala + 7/nível, dano 78×escala — no E2E, servo Nv5 de
jogador Nv102: 3.114 de vida, 78 de dano), forte sem quebrar
esquadrão (10) nem duelo (5 invocáveis); morte na masmorra continua
permanente.

**Loot/forja/loja/biblioteca.** Materiais novos **Chifre do Rei
Demônio** e **Sangue Real** caem da legião (o Rei garante os dois);
forja ganha o **Machado do Rei Demônio** (2 chifres, 4 sangues, 6
ferros; varre largo e sangra); loja ganha a skin **Herdeiro do
Trono** (2.200 de ouro). Biblioteca ganha o livro **"O Rei no Trono
de Ferro"** (salas, poderes, custo com números) e os contadores de
livros viraram dinâmicos. A abertura narrada continua falando de três
portais — os MP3 não foram mexidos.

**Correção do botão da tropa (Caio, junto da missão).** O botão de
guardar tropa sumia longe dos inimigos. Agora: **GUARDAR** visível
sempre que houver tropa em campo (lobby e masmorra, perto ou longe),
**CHAMAR** quando guardada, e **LEVANTAR** só no contexto do cadáver
perto — nenhum dos dois some. Rótulo grande do botão muda junto
(antes só o texto pequeno mudava).

**Testes.** `test/rei-demonio.js` novo na cadeia do `npm test`
(estrutura, calibração, custo, teto do servo, online, botão). E2E em
Chromium atravessando as duas salas, animação do trono
(sentado 0,94 → levantando 0,32 → de pé), poderes com telegrafes,
morte, recrutamento pagando ouro+alma, e botão guardar/chamar/
levantar no mobile 915×412 — screenshots em
`~/workspace/.tmp-pw/shots-rei-demonio/`. Limites honestos: host
confiável sem anti-cheat (como sempre), IA mira o host, e o balance
fino só o playtest do Caio confirma.

---

## 2026-12-20 (parte 18) — HUD mobile sem atropelo + tropa guardável na masmorra com cinema pra todo mundo

Print do Caio no celular: chip de time, botão de call e chip de
servidor empilhados à direita, **sobre os botões de magia/ação**,
tapando uns aos outros.

**Medido antes** (retângulos reais, pior caso: 3 magias, usar e
levantar visíveis, time aberto, call, servidor): em 915×412,
time×magia2, call×magia1/2 e servidor×magia1; em 740×360, até o
sozinho no global já tinha servidor×magia2, e com time+call eram
6 colisões, incluindo servidor×ATACAR. Conta também invadia
bossbar e HUD do duelo.

**O que foi feito (HUD):**

- Chips online saíram da direita e viraram **coluna compacta à
  esquerda**, abaixo do chip do exército (espaço que estava livre
  entre exército e analógico): conta (nome+ping+sair; "progresso
  salvo" recolhe no celular), time, call, servidor. Altura total
  ~145px — termina antes do analógico nos dois tamanhos.
- Lista do time aberta vira **painel ao lado do chip**, pra coluna
  nunca crescer até o analógico.
- HUD do duelo, espectador e convite (centro da tela) deslocados
  pra direita da coluna e compactos, sem invadir chips nem magias.
- Chip do exército com teto de largura (não invade a bossbar) e
  texto curto ("na base — chamar"); avisos (toasts) à direita do
  analógico, sem tapar ele nem o LEVANTAR.

**Medido depois:** zero sobreposições e nada fora da tela em
915×412 e 740×360 nos estados sozinho no global, time+call,
masmorra com bossbar, duelo e sala desta rede (fluxo real, dois
aparelhos) — `e2e-hud-mobile.js`, prints em `shots-hud-mobile/`.

**Tropa guardável dentro da masmorra (pedido extra do Caio):**

- Mesmo gesto do lobby, agora na ida: chip do exército, botão
  LEVANTAR sem cadáver por perto (rótulo vira guardar/chamar
  tropa) ou tecla do Levantar Servo sem cadáver guardam/chamam o
  esquadrão. Botão só em contexto: perto de cadáver ele volta a
  ser LEVANTAR.
- Guardada, a tropa sai de campo de verdade: não anda, não ataca,
  não é mirada e **não apanha** — morte permanente continua sendo
  só em combate real. Esquadrão e save intactos (`servants` não
  muda); chamar traz de volta em formação no portalzinho roxo.
  Ida nova e volta ao lobby sempre começam com a tropa a postos.
- Em time, os outros veem: fantasmas somem/voltam pela
  presença/relay de servos de sempre (serialização vazia quando
  guardada), host e convidado.

**Cinema pra todo mundo:** guardar/chamar (lobby e masmorra) foca
a câmera em quem fez o gesto — zoom ~1,34, letterbox, anel e luz
roxa por ~1,1 s, **sem travar o jogo** (input e combate seguem).
O momento atravessa como `acao:"tropa"` (lobby pela exceção do
relay, masmorra pelo relay da instância, sala desta rede pelo
canal direto) e cada aparelho toca a animação focando no autor,
com o nome dele no aviso. `prefers-reduced-motion` pula
zoom/letterbox e mantém só o aviso visual.

**Testes:** `npm test` inteiro verde, incluindo o novo
`test/tropa-guardada.js` (momento atravessa no lobby carimbado,
não vaza pra masmorra, cena disfarçada recusada). E2E dois
jogadores (`e2e-tropa-guardada.js`) verde: cinema nos dois no
lobby (chamar e dispensar), time entra na masmorra, convidada
guarda (fantasmas somem no host, cinema no host, servo guardado
não apanha, esquadrão intacto), chama de volta, host guarda e
chama com a convidada vendo tudo. Prints em
`shots-tropa-guardada/`.

## 2026-12-20 (parte 17) — ping de global na mesma Wi-Fi, sem aviso

Print do Caio dentro do servidor de rede do Speyci, mesma Wi-Fi:
**ping 142–155 ms** (ping de global), modal prometendo "ping de rede
local" e nenhum aviso. A ligação direta WebRTC não tinha fechado e o
tráfego caiu no relay em silêncio.

**Por que não fecha entre dois celulares na mesma Wi-Fi:** candidato
host no Android vem ofuscado (nome `.local`, resolvido por multicast —
roteador que bloqueia multicast ou isola clientes mata esse caminho) e
o candidato via STUN aponta pro IP público da casa, que exige o
roteador fazer hairpin de volta pra dentro — muito roteador doméstico
não faz. Sem TURN (decisão registrada), esses dois furos juntos =
reserva. E o código piorava: um STUN só, par preso em "connecting"
sem ninguém mexer até o navegador declarar "failed" (meio minuto ou
nunca), e o "chama" repetido do outro lado derrubando negociação
jovem que estava fechando.

**O que foi feito:**

- Negociação robusta: STUN de três operadores (Google, Cloudflare,
  Nextcloud), `iceCandidatePoolSize`, `bundlePolicy: max-bundle`,
  watchdog no ciclo de sincronização — 7 s sem fechar, quem oferece
  reinicia o ICE; 16 s (ou 6 s desconectado), derruba e renegocia do
  zero, teto de 4 tentativas por par. "Chama" não mata par com menos
  de 6 s.
- Estado REAL da ligação (`sozinho|ligando|direta|reserva`): direta
  só com canal seguro aberto. Modal, botão do HUD e título do ping
  leem daí — nada promete ping local antes de fechar (chegada e
  convite também pararam de prometer).
- Caiu na reserva: aviso em português simples ("A ligação direta não
  fechou nesta Wi-Fi, recruta — … o ping segue o do mundo lá fora"),
  modal mostra o mesmo com botão **TENTAR A LIGAÇÃO DIRETA DE NOVO**
  sem sair da sala, HUD diz "ping pelo mundo lá fora". Se fechar
  depois, avisa que fechou e o ping zera pra medir o canal direto.
- Diagnóstico sem endereço: tipos de candidato tentados
  (`cand_host/srflx/…`) e estado da ligação no `__onl.estado()`.

**Testes:** garantias novas em `test/rede-adaptativa.js`; E2E dois
aparelhos (`e2e-ligacao-direta.js`) verde no caminho que este
ambiente permite (UDP bloqueado na VM = reserva): aviso no modal e
HUD, tentar de novo renegocia sem sair, voltar pro global intacto.
Canal direto fechando com ping baixo só a Wi-Fi real confirma — se
ainda cair na reserva lá, o jogo agora diz isso na cara em vez de
fingir, e o diagnóstico mostra quais caminhos foram tentados.

## 2026-12-20 (parte 16) — criar a sala leva o jogador pra dentro (transição)

Correção do Caio logo depois da parte 15, com print do modal:
"não vejo opção de ir pra portal local. Antes até tinha o modal
'indo pra rede dos amigos'". Ele tinha razão: entrar na sala do
navegador **não muda de página** (é WebRTC, parte 15), então clicar
em criar só trocava o texto do modal pra "você é o anfitrião" com um
botão FECHAR — parecia que nada tinha acontecido e não havia botão
que levasse pra lá. E faltava o caminho de volta visível: voltar pro
global era só o FECHAR, sem dizer pra onde ia.

**Como ficou pro jogador:**

- **CRIAR E IR PRO SERVIDOR DESTA REDE** (e o convite aceito, e o
  botão de servidor achado nesta rede): a mesma placa da parte 8
  aparece — "Indo pra mesma rede que seus amigos… Entrando no
  servidor desta rede já logado, recruta — teu progresso, teus
  servos e teu ouro vão junto." O pedido anda em paralelo; quando o
  estado da sala confirma a chegada (~1,5s de placa, tempo de ler),
  a placa sai, **o modal fecha** e o jogador cai no lobby já dentro,
  com confirmação e o botão do HUD dizendo "Servidor desta rede".
- **VOLTAR PRO SERVIDOR DO JOGO (GLOBAL)**: botão visível no modal
  de quem tá na sala, um toque, já logado, com a placa "Voltando
  pro mundo lá fora…" e confirmação ao chegar. Pro anfitrião o
  modal avisa antes: voltar fecha a sala pra todo mundo, sem perder
  progresso. O FECHAR O SERVIDOR DESTA REDE saiu — era o mesmo
  caminho com nome que não dizia o destino.
- **Os dois caminhos visíveis nos dois estados**: no global, IR pra
  rede (criar ou entrar no achado) e **FICAR NO SERVIDOR DO JOGO
  (GLOBAL)**; na sala, VOLTAR pro global e **FICAR NESTE SERVIDOR**.
  Textos do modal encurtados pra os dois botões caberem na tela do
  celular deitado (915×412) sem rolar. Rede local segue opcional:
  quem fica no global não é puxado nem vê a sala.
- Servidor recusou (sala fechou, cheia, fora do lobby): a placa sai
  na hora e o motivo aparece em português simples — nunca placa
  presa, nunca erro mudo. Se a rede não responder em 6s, idem.

Só cliente (`public/online.js` + cache-bust): servidor e protocolo
intactos, progresso já estava na conta o tempo todo.

**Testes:** `npm test` inteiro exit 0, com as garantias novas em
`test/rede-adaptativa.js` (transição ida/volta, dois caminhos no
modal, chegada fecha o modal, recusa cancela a placa). E2E mobile
dois aparelhos (`e2e-transicao-rede.js`, screenshots em
`shots-transicao-rede/`): modal no global com os dois caminhos,
criar → transição → dentro com modal fechado, modal na sala com
voltar/fixar, convidado aceita → transição → dentro já logado,
convidado volta pelo botão com transição (anfitrião segue na sala),
anfitrião volta pelo botão com transição. Cache-bust
`online.js?v=20261220u`.

---

## 2026-12-20 (parte 15) — servidor desta rede criado no navegador

Ordem do Caio, depois de chegar numa outra casa: "se eu mudei pra
outra casa, jogar pela rede deles ué" — e o lembrete que fecha o
desenho: **"rede local é sempre opcional, os amigos ainda usam
global se quiser"**. O PC dele segue como servidor global. Numa casa
nova não há servidor instalado, e o modal só mostrava o botão inútil
do endereço velho da casa dele.

**O que o navegador permite, com evidência:** página nenhuma abre
porta nem escuta a rede — não existe servidor de verdade dentro do
navegador, e a página https oficial continua sem poder sondar a
Wi-Fi (parte 9). O caminho é o mesmo da call de voz: **WebRTC**. O
global só apresenta quem tá na mesma rede (mesma saída pública,
descoberta da parte 9) e carimba a sinalização; a partida anda
**direto entre os aparelhos na Wi-Fi** por data channel — presença,
snapshot, dano e ação com ping de rede local. Conta, progresso,
time, portal e fim de duelo seguem no global (controle raro; não é
ele que dá o ping da luta), então entrar/sair **não muda de página,
não pede senha** e o progresso já está salvo na conta o tempo todo.

**Como ficou pro jogador:**

- Modal de servidor, em qualquer rede: **CRIAR SERVIDOR NESTA REDE**
  num toque, sem instalar nada, sem IP, sem código de sala. O botão
  do endereço velho sumiu do caminho principal (endereço manual
  continua no "avançado").
- Amigo na mesma Wi-Fi recebe o **convite automático** nomeando o
  anfitrião ("fulano criou um servidor nesta Wi-Fi… se preferir,
  fica no mundo lá fora — é opcional"), entra já logado num toque;
  dispensou, não repete na sessão. Quem fica no global não vê a
  sala nem é puxado: presença, time, duelo e magia de lobby são
  escopados à sala.
- Ping da tela passa a medir a **ligação direta** com o anfitrião.
- Anfitrião sai/fecha/cai: a sala fecha e os convidados voltam pro
  mundo lá fora na hora, aviso em português simples, progresso
  intacto. Convidado sai quando quiser pelo modal.
- Sem ligação direta (Wi-Fi com isolamento de clientes, navegador
  sem WebRTC): o relay do global cobre a luta e o jogo **avisa** que
  o ping não vai cair, em vez de fingir. Mensagem que chega pelos
  dois caminhos vale uma vez só (`dados._mid`).

**Limites honestos:** anfitrião precisa deixar a aba aberta (e gasta
um pouco mais de bateria — o modal diz isso); teto de 12 na sala
(malha P2P em celular tem limite são); mesma saída pública
compartilhada (CGNAT/escola) pode mostrar o convite pra estranho da
mesma saída, igual à descoberta da parte 9 — ele só joga junto se
entrar, e o anfitrião fecha a sala quando quiser; só STUN, sem TURN.

**Testes:** novo `test/rede-navegador.js` na cadeia (criar, achar
pela descoberta, outra rede não vê, escopo de presença/time/magia,
sinalização só entre membros carimbada, convidado sai e volta,
anfitrião cai e convidado é resgatado enxergando o global de novo).
E2E dois aparelhos simulados (`e2e-rede-navegador.js`, screenshots
em `shots-rede-navegador/`): modal sem botão velho, criar num toque,
convite automático, entrar já logado, sinalização WebRTC completa,
anfitrião some e convidado volta logado. **Ressalva medida:** nesta
VM o UDP é bloqueado até no loopback (provado com socket UDP cru),
então o data channel não fecha aqui — o E2E provou sinalização +
reserva avisada; o canal direto com ping baixo só a Wi-Fi real do
Caio confirma, igual à call de voz. Cache-bust
`online.js?v=20261220t`.

---

## 2026-12-20 (parte 14) — o jogo se adapta à rede onde o jogador está

Ordem do Caio depois de sair da Wi-Fi de casa pra outra rede e o
endereço local velho virar página morta do navegador
(`ERR_ADDRESS_UNREACHABLE`): "o jogo prepara o server de acordo com
a rede q o user tá agr", automaticamente, sem nada técnico.

O que já existia (partes 6–9, 12): descoberta pelo global com
convite de um toque já logado, passe de login, sincronização de
progresso e sessão lembrada. Os buracos eram três:

1. **Convite errado**: sem servidor nesta rede, o jogo ainda
   convidava pro servidor local da última vez — o endereço velho de
   outra rede, exatamente o que virava página morta. Agora convite
   só pra servidor achado **nesta** rede; sem servidor aqui, segue
   no mundo lá fora normalmente, sem convite. No modal, o botão do
   endereço velho some quando a descoberta não acha nada e o texto
   explica em português simples; botão principal não mostra mais
   endereço técnico.
2. **Servidor local some no meio** (mudou de Wi-Fi, computador
   desligou): antes reconectava pra sempre em silêncio. Agora, se
   não voltar em ~12 s, aparece o resgate: "Perdi o servidor desta
   rede, recruta — parece que você mudou de rede…" com **VOLTAR PRO
   MUNDO LÁ FORA** (um toque, transição avisando, tenta levar o
   login com passe e, se o servidor já era, o login lembrado do
   oficial entra sozinho; progresso já sincronizado) ou **FICAR
   TENTANDO AQUI**. Se reconectar sozinho, o cartão some.
3. **Amigo liga o servidor depois**: a checagem de descoberta caiu
   de 20 s pra 10 s e recheca na hora ao voltar pra aba, focar a
   janela ou a rede voltar (`online` também reconecta o WebSocket
   sem esperar o backoff; `offline` avisa em português simples).

Limite honesto: abrir à mão um endereço local velho em outra rede
continua sendo página de erro do navegador — a página nem carrega,
não há código nosso rodando pra resgatar (e service worker não
registra em endereço local http). O caminho que o jogo controla é
não mandar ninguém pra lá: convite só com servidor presente nesta
rede, e saída num toque quando ele some.

Teste novo `test/rede-adaptativa.js` na cadeia. E2E mobile
simulando a troca de rede: endereço velho guardado + nenhum
servidor nesta rede = nenhum convite; servidor ligou depois =
convite sozinho e entrada já logado; servidor morto no meio =
resgate em português simples e volta ao global já logado pelo login
lembrado. `npm test` inteiro verde. Cache-bust
`online.js?v=20261220s`.

---

## 2026-12-20 (parte 13) — magia no lobby aparece pra quem tá lá

Ordem do Caio, logo depois da correção da magia invisível (parte 11):
a mesma correção no **lobby** — "mesmo q atirar magia no lobby n
tenha utiliade", quem está lá tem que ver.

O que a presença do lobby replicava: posição, animação (arma, golpe,
rolamento, conjuração), vida % e a tropa chamada. O projétil/efeito
não atravessava por dois motivos: o cliente só capturava/mandava o
visual dentro de instância ou duelo, e o servidor recusava qualquer
relay fora de instância (`sem_instancia`) — o lobby era o único lugar
sem relay. A biblioteca já atravessava, porque ela é instância (por
time: estranhos nem se veem lá dentro, então o visual é pros
companheiros de time, como na masmorra).

Agora o cliente captura e manda o visual também no lobby (magia do
jogador, arco do golpe de arma, magia/tiro de servo chamado), e o
servidor tem a exceção do lobby no relay: fora de instância/duelo,
só `acao` `visual`/`magia` com `dados.cena:"lobby"` atravessa,
carimbada e entregue só a quem está no lobby (sem instância/duelo,
presença no lobby). Dano e qualquer outro relay fora da masmorra
continuam recusados — visual não vira canal de dano. Do outro lado a
cópia já nascia sem dano nem colisão (`dmg:0`, `onlVisual`): no lobby
ela só desenha, igual à arena/masmorra. Registrado no `PROTOCOLO.md`.

Teste novo `test/magia-lobby.js` na cadeia: magia e arco chegam
carimbados pra quem tá no lobby, quem atirou não recebe a própria
cópia, quem está na masmorra não recebe, dano e cena disfarçada são
recusados. E2E dois jogadores no lobby: B vê fogo, gelo, escudo,
dash, intimidação, meteoro e arco de arma do A, com o HP intacto;
em time na biblioteca, B vê a Bola de Fogo do A. `npm test` inteiro
verde. Cache-bust `online.js?v=20261220r`.

---

## 2026-12-20 (parte 12) — login lembrado: entrou uma vez, já está dentro

Ordem do Caio: "faz a rota lembrar do login sempre se o usuario for
pra mesma rede com os amigos". O passe de uso único já cobria a troca
vinda do global, mas abrir direto o endereço local outro dia pedia
senha de novo — e o motivo era pior: a sessão vivia **só na memória**
do servidor, então qualquer restart (deploy, queda de luz na casa do
amigo) deslogava todo mundo nos dois servidores.

Agora a sessão mora no SQLite (tabela `sessoes`, só o **hash** do
token, igual `sync_tokens`) e sobrevive a restart. Validade de
**90 dias com janela deslizante**: usar renova, quem joga sempre
nunca vê tela de login; quem some por 90 dias entra de novo. Teto de
10 sessões por conta (aparelhos), as mais velhas caem. **Sair revoga
de verdade**: apaga a linha no banco e o token do aparelho — reabrir
depois pede login. Vale pro servidor local e pro global, que são o
mesmo código.

No cliente, voltar já logado avisa "Bem-vindo de volta — login
lembrado neste servidor" e a validade salva no aparelho é renovada a
cada entrada (`expiraEm` nas respostas de login/cadastro/passe e no
`/api/eu`). A mensagem de sessão vencida não culpa mais o restart.
Limite honesto: o token fica por origem no aparelho — se o endereço
da casa mudar de número, o caminho continua sendo o convite do
global (passe já logado), que grava a sessão nova naquele endereço.

Teste novo `test/sessao-lembrada.js` na cadeia: restart não desloga,
banco sem token puro, janela renova, token inventado 401, sair
revoga e a revogação sobrevive ao restart. E2E Chromium mobile:
criou conta no local, fechou, servidor reiniciou, reabriu direto já
logado sem digitar senha; saiu e reabrir pediu login. `npm test`
inteiro verde. Cache-bust `online.js?v=20261220q`.

---

## 2026-12-20 (parte 11) — personagem pulando com ping baixo + magia invisível pro outro

Dois bugs do Caio na mesma leva: "mesmo o ping baixo os personagem
pulam" (20–50 ms no servidor local) e "Bola de Fogo aparece pra quem
atira, não aparece pro oponente".

**Pulo: o ping era inocente.** A posição desenhada do outro jogador
perseguia o último pacote com suavização exponencial e o dead
reckoning nunca ligava: a idade do pacote era calculada com
`performance.now()` contra um `vistoEm` gravado com `Date.now()` —
relógios diferentes, idade sempre negativa, cortada pra 0. Alvo
parado entre pacotes + salto a cada pacote. Simulação com remoto a
242 px/s: deslocamento por frame variando ±23% em combate e ±85%
no lobby (o certo é constante).

Correção: buffer de interpolação por entidade (jogador remoto,
fantasma de servo e inimigo do snapshot do host) com carimbo do
EMISSOR (`em` na presença, nos servos e no snapshot). A tela desenha
um instante fixo no passado — atraso proporcional ao intervalo
entre pacotes (~90 ms em combate, ~230 ms no lobby) — interpolando
entre as amostras que cercam esse instante; como o espaçamento é o
do emissor e não o da chegada, jitter não vira velocidade errada.
Pacote atrasado além do buffer extrapola pela velocidade relatada
por no máximo 60 ms e para; correção de rota alcança com teto de
velocidade, sem teleporte (teleporte de portal continua snap).
Presença do lobby 200→100 ms, timer de relay 50→33 ms e tick de
broadcast do servidor 50→16 ms (a quantização de 50 ms também
embaralhava a chegada). O próprio personagem não passa pelo buffer:
zero atraso no input. E2E dois jogadores, remoto a 242 px/s no
lobby: velocidade desenhada média 246 px/s, CV 17% em janelas de
200 ms no headless de CPU estrangulada (antes, na simulação do
algoritmo velho no mesmo cenário, CV 85%).

**Magia invisível: só o aviso atravessava.** A ação `magia` levava
floater+anel na posição de quem conjurou; projétil, raio em cadeia,
anel de gelo, rastro de dash, meteoro e o arco do golpe de arma
nunca eram replicados — o dano chegava pelo relay, então o outro
apanhava de magia que não via. Agora quem conjura/ataca captura o
que nasceu na conjuração (diff de projéteis/efeitos/meteoros do
jogador, dos servos conjurando e do tiro/arco de servo) e manda a
cópia visual; quem recebe desenha sem colidir nem dar dano (dano
continua pelo caminho de sempre, sem duplicar). Vale arena e
masmorra em time, host e convidado; o snapshot do host parou de
mandar projétil amigável pra Bola de Fogo não desenhar duas vezes
no convidado. E2E duelo dois jogadores: B vê fogo, raio, gelo,
escudo, dash, intimidação, meteoro e arco de arma do A.

`npm test` inteiro verde. Cache-bust `online.js?v=20261220p`.

---

## 2026-12-20 (parte 10) — FECHAR A MESA não fazia nada (via pause)

Bug do Caio: "clico em fechar mesa na mesa de guerra e nada
acontece". Reproduzido em Chromium PC e mobile: pelo lobby a mesa
fechava; aberta pelo pause (**Comando do exército**), o
**FECHAR A MESA** clicava e nada acontecia, nos dois aparelhos.

Causa, na cadeia clique → handler → fechar: o handler chamava
`showPause()` pra voltar ao pause, mas a guarda de `showPause()` só
aceitava estado `playing`/`paused`/`controls` — e na mesa o estado
é `panel`. A guarda recusava em silêncio e o jogador ficava preso
na mesa (só Esc/botão de pause tiravam). Correção na raiz:
`showPause()` aceita voltar de `panel` (quem chama por tecla/botão
já filtra o estado antes, então Esc em painel continua fechando
pro jogo). E rede de segurança no próprio fechar da mesa: ligado
primeiro, antes de retrato/ordem/equipamento, com try/catch — se
voltar falhar por qualquer motivo, fecha pro jogo e avisa em toast,
nunca mudo, nunca preso.

De quebra, duas coisas que a reprodução mostrou: a mesa era o
único painel sem **X** no cabeçalho (agora tem, mesmo
`panelHead` dos irmãos) e no PC o FECHAR morava no fim da rolagem
— medido a 1847px numa janela de 768px. A barra do botão virou
fixa embaixo também no PC, como já era no mobile.

Varredura dos irmãos com clique real, PC 1366×768 e mobile
915×412: mochila, forja, mesa de magias e loja fecham no X;
esquadrão cancela; pause continua; config de teclas volta ao
pause (ela roda em estado `paused`, por isso nunca quebrou);
mesa pelo lobby, pelo pause e pelo X novo — **28/28 fechar OK**,
screenshots em `shots-fechar-paineis/`. `npm test` inteiro verde.
Cache-bust `online.js?v=20261220o`.

---

## 2026-12-20 (parte 9) — jogador só de celular acha o servidor da casa sozinho

O Caio mostrou no celular: `masmorras.local` continua
`DNS_PROBE_FINISHED_NXDOMAIN` no Android — e perguntou o óbvio: "e se
o jogador não tiver PC?". QR exige outra tela; nome `.local` o
Android não resolve; a página https oficial não pode sondar a rede
de casa (mixed content; a permissão nova de Local Network Access do
Chrome ainda não é caminho confiável no Android), PWA/service worker
não mudam isso e WebRTC só expõe candidatos `.local` ofuscados, sem
endereço utilizável. DNS público apontando pra IP privado esbarra em
proteção anti-rebinding de roteador e continua sendo sondagem
bloqueada. Sobrou a ponte certa: **o servidor global**.

**Como funciona, sem o jogador fazer nada.** Todo servidor com
endereço de rede de casa se anuncia no global a cada 15 s (só
endereço privado + nº de jogadores; nome genérico, nunca o nome da
máquina). O global guarda a presença por 45 s junto do IP público de
onde o anúncio chegou. Quem abre o jogo oficial **logado** e sai pelo
**mesmo IP público** — mesma Wi-Fi — recebe o convite sozinho no
lobby ("Achei um servidor nesta Wi-Fi, recruta…") e o botão
**ENTRAR NO SERVIDOR DESTA REDE** no modal. Um toque: transição,
troca de página já logado, progresso junto, ping de rede local.
Ninguém digita IP, ninguém aponta câmera, ninguém precisa de PC —
só o servidor rodando em algum aparelho da casa.

**Privacidade e segurança.** Endereço da casa só aparece pra conta
logada saindo pelo mesmo IP público, expira em 45 s sem anúncio e
só endereço privado de rede de casa pode ser anunciado. Cada anúncio
tem segredo próprio: ninguém sequestra nem apaga o dos outros.
Ressalva honesta: rede com IP público compartilhado (CGNAT de
operadora, escola, shopping) pode mostrar o servidor pra um estranho
da mesma saída — ele só entra se estiver de fato na mesma rede
local. Quem hospeda desliga com `ANUNCIAR_REDE=0`. QR e convite por
mensagem (botão virou **MANDAR CONVITE PRO AMIGO**, link pronto pra
WhatsApp) continuam como caminho reserva.

Provado: teste novo `test/rede-global.js` (mesma rede acha, outra
rede não vê, deslogado não vê, endereço público recusado, sequestro
403, expiração) e E2E Chromium mobile Android 915×412 — convite
automático no lobby, modal sem `.local` no caminho, um toque navega
pro servidor da casa com o passe de login. A entrada de verdade pelo
endereço da casa só a rede real do Caio confirma.
Cache-bust `online.js?v=20261220n`.

---

## 2026-12-20 (parte 8) — troca de servidor avisa antes de mudar de página

Ordem do Caio logo depois da parte 7: "avisa ao usuario q vai mudar
de pagina, n pega ele de surpresa, fala algo legal lá tipo indo pra
outro mundo ou indo pra mesma rede que seus amigos".

**Tela de transição.** Todo caminho de troca — modal do lobby,
convite proativo e botão de procurar — passa por
`onlNavegarComLogin`, então a transição mora ali e cobre todos de
uma vez. Ao tocar, aparece tela cheia no tom do jogo por ~1,5 s
(tempo de ler, sem travar): global → local mostra **"Indo pra mesma
rede que seus amigos…"**; local → global, **"Voltando pro mundo lá
fora…"** — os dois com o recado de que a troca é já logado e o
progresso vai junto. Só então navega. O passe de login é pedido em
paralelo com a tela, então a espera não soma com a rede; se o passe
falhar, a tela some e o aviso de sempre aparece (segundo toque vai
mesmo assim, com transição também). Clique repetido durante a troca
é ignorado. Animação leve (pontos pulando, entrada suave) e
desligada pra quem pede menos movimento no aparelho
(`prefers-reduced-motion`). O recarregar da volta ao oficial também
avisa antes.

Provado em E2E Chromium com dois servidores: a transição aparece com
o texto certo antes da troca nos dois sentidos, a navegação só
acontece depois dela e o jogador cai logado do outro lado.
Cache-bust `online.js?v=20261220m`.

---

## 2026-12-20 (parte 7) — login viaja junto, modal no lobby, convite e QR

Três ordens do Caio na mesma leva, todas pensando no jogador:

**Login viaja junto.** Trocar de servidor já entra logado, sem
digitar senha de novo, nos dois sentidos. O passe é de uso único,
vive 2 minutos e viaja no fragmento da URL (`#entrar=...`), que não
vai pra servidor nem pra log; o cliente apaga ele da barra de
endereço assim que lê. Quem guarda os passes é o global: no sentido
global → local, o servidor local resgata o passe server-to-server
(conta nasce importada e ligada, igual login com senha); no sentido
local → global, o local registra o passe no global usando o token
de sync da conta, porque o global não alcança a casa do amigo.
Conta local antiga sem ligação com o mesmo nome não é tomada à
força — entra uma vez com a senha, liga, e daí em diante o passe
funciona; a recusa não queima o passe. Passe reusado/vencido e
global fora do ar viram recado em português simples, com o login
manual sempre disponível. Conta que nasceu pelo passe aceita depois
a senha do global no login manual (confere lá e atualiza o hash).

**Modal no lobby.** Botão visível no HUD do lobby ("Servidor do jogo
· trocar" / "Servidor local · trocar"), sem enterrar em pause/config.
Abre modal claro: servidor atual, ir pro global, procurar servidor
nesta rede, servidores encontrados, entrar já logado. Alvos grandes,
nada cortado em 915×412/740×360 (modal `position:fixed` com teto em
`100dvh` — o palco do jogo é escalado e deslocava o absoluto).

**Convite proativo.** O jogo detecta e pergunta, sem o jogador
procurar: quem está num servidor local ouve os vizinhos da rede e
recebe "Achei outro servidor nesta rede… Quer se juntar aos amigos
na mesma Wi-Fi?" com ENTRAR JÁ LOGADO / AGORA NÃO. Limite honesto:
a página oficial (https) não pode sondar a rede de casa, então lá o
convite é pro servidor local da última vez, conhecido neste
aparelho. Dispensou, não pergunta de novo na sessão; no máximo 1
convite por servidor encontrado.

**Android e o QR.** Evidência do Caio: `masmorras.local:8090` abriu
no PC e no celular Android deu `DNS_PROBE_FINISHED_NXDOMAIN` —
Android/Chrome não resolve nome `.local`. Ajuste: no Android o
`.local` sai do caminho principal (nem botão é oferecido) e a tela
explica em português simples que o caminho de um toque é apontar a
câmera pro **QR code** da tela de quem hospeda. A tela do host
(login, pause e modal) mostra o QR do endereço com IP da rede —
encoder QR próprio no cliente, sem dependência nova — mais copiar e
compartilhar o endereço. O QR leva só o endereço, nunca login de
ninguém: quem escaneia entra com a própria conta.

Provado: `test/login-viajante.js` no `npm test` (dois servidores:
entrar no local sem senha, reuso 401, volta pro global já logado,
conta sem ligação recusada sem queimar o passe) e E2E Chromium com
dois servidores — troca pelo modal entrando logado no local, passe
apagado da URL, QR decodificado de verdade (jsQR) pro endereço
local, Android sem botão `.local`, convite aparecendo e não
repetindo, modal sem corte no mobile. Cache-bust
`online.js?v=20261220l`.

---

## 2026-12-20 (parte 6) — progresso sincroniza sozinho global <-> local

Ordem do Caio, mesma leva da descoberta: sincronização natural, o
jogo cuida sozinho. Como funciona pro jogador: **entra no servidor
local com a mesma conta do servidor do jogo** — se a conta não existe
lá, o servidor local confere a senha no global (server-to-server,
https), traz o progresso inteiro e avisa na tela. Salvou jogando no
local, volta pro global sozinho (debounce de 3 s); logou no local,
puxa o que mudou no global. Conta local antiga liga na primeira
entrada com a mesma senha.

- **Identidade sem digitar nada técnico:** a senha que ele já digitou
  no login local é a prova. O global emite um token de sincronização
  só daquela conta (`POST /api/sync/autorizar`); no global fica só o
  hash do token, no servidor local fica o token (confiança de jogar
  na casa do amigo — quem opera o local guarda esse token).
- **Conflito sem duplicar:** compare-and-swap pelo hash da última
  base combinada (`PUT /api/sync/perfil` com `baseHash`, 409 se a
  base envelheceu). Mudou nos dois lados desde a base: vale o
  global, a cópia local é arquivada em `legados`
  (`sync-conflito:<conta>:<ts>`) e o jogador é avisado no login e na
  hora se estiver online. Nunca mistura os dois perfis — misturar
  item é duplicar item. Gasto duplo (gastar nos dois lados) cai
  nesse mesmo conflito: a segunda escrita não passa.
- **Cheat, honesto:** o perfil já é montado pelo cliente e o dono da
  conta já podia salvar perfil editado no global com a própria
  sessão. O token de sync não abre poder novo: lê/escreve só o
  perfil da própria conta, mesma validação de forma/tamanho, CAS e
  rate limit. O que não dá pra garantir continua igual: sem
  anti-cheat de verdade (servidor autoritativo), perfil editado pelo
  próprio dono não é detectável — nem no global, nem via sync.
- Global fora do ar não trava o login local: sincroniza depois, no
  próximo save/login. `SERVIDOR_GLOBAL=0` desliga (é assim que o
  próprio global roda nos testes; em produção o header
  `x-masmorras-sync` impede recursão).

Provado: `test/sincronizacao.js` no `npm test`, com dois servidores
de verdade — importar conta/progresso, ganho local voltando pro
global, conflito 300 vs 999 valendo o global com aviso, CAS 409 e
token inventado 401. Cache-bust segue `online.js?v=20261220k`.

---

## 2026-12-20 (parte 5) — o jogo se anuncia na rede: masmorras.local

Ordem do Caio: "o jogo n deveria ja detectar quem ta mesma rede e
conectalos sozinho n?" Deveria — dentro do que o navegador permite.
Página `https` não sonda a rede de casa (o navegador bloqueia) e
JavaScript nenhum escuta anúncio de rede. Então a descoberta mora no
servidor, sem dependência nova:

- **Nome fixo na rede (mDNS puro, via `dgram`).** O servidor responde
  por **masmorras.local** (e anuncia o serviço `_masmorras._tcp`).
  Windows, macOS/iOS e Linux com Avahi resolvem `.local` sem instalar
  nada. Se outro servidor já usa o nome, este vira `masmorras-2.local`
  sozinho. Android/Chrome em geral **não** resolve `.local` — por
  isso o endereço com IP continua na tela de quem hospeda, e a UI diz
  isso em português simples.
- **Botão "PROCURAR SERVIDOR NESTA REDE"** na tela oficial: abre
  `masmorras.local:8090` direto (1º toque avisa o que vai abrir; se
  der página de erro, a explicação já estava na tela). Caindo no
  servidor local, a detecção automática assume, como antes.
- **Servidores se enxergam (broadcast UDP).** Cada servidor anuncia
  presença na rede a cada 5 s e escuta os outros; quem já está num
  servidor local vê "Outros servidores encontrados nesta rede" com
  botão de um toque pra entrar em cada um (nome do computador +
  quantos jogadores). `/api/rede-local` ganhou `nomeLocal`,
  `enderecoNome` e `vizinhos` — e segue 403 pro Host público: IP da
  casa não vaza pra internet. `DESCOBERTA=0` desliga os anúncios.
- Console ao subir imprime também o nome fixo da rede.

Provado: `test/descoberta-rede.js` no `npm test` (pacote mDNS montado
e lido de volta, `/api/rede-local` com nome/vizinhos) e E2E Chromium
PC + mobile 915×412 (botão procurar, aviso antes de navegar, vizinho
com botão de um toque, sem corte). **Ressalva honesta:** a VM de
teste bloqueia UDP (EPERM), então mDNS/broadcast ao vivo não foram
provados aqui — só o pacote e a tela. A prova de verdade é na rede
do Caio: subir o servidor e abrir `masmorras.local:8090` de outro
aparelho. Cache-bust `online.js?v=20261220k`.

---

## 2026-12-20 (parte 4) — servidor local sem pedir IP

Correção de UX do Caio logo depois da parte 3: "ao alternar pro server
local ele pergunta o ip ao usuario, o jogador vai ficar perdido".
Verdade — o campo de IP era o caminho principal. Agora ninguém precisa
saber IP:

- **Página aberta pelo endereço local já é o servidor local.** IP da
  rede, nome `.local` ou localhost são detectados sozinhos
  (`onlPaginaEhLocal`), sem perguntar nada; login e pause mostram
  "Você está no servidor local desta rede" e o endereço pra amigo da
  mesma Wi-Fi abrir, com botão de copiar. Host que abriu por localhost
  recebe o endereço de verdade da rede via `GET /api/rede-local` —
  rota que só responde pra quem já está na rede (Host local/privado);
  pedido pelo túnel, com Host público, toma 403: o IP da casa não é
  assunto da internet.
- **Na página oficial, caminho guiado.** Uma frase explica o que é
  servidor local, 2 passos dizem onde o endereço aparece (tela de
  login/pause do computador que roda o jogo) e, se já houve um servidor
  local neste aparelho, um botão abre ele direto. Trocar é navegar pro
  endereço do outro servidor — a conta é de cada um e a sessão é por
  origem, então nada vaza entre eles.
- **IP digitado virou avançado**, fechado por padrão, com ajuda de onde
  copiar o endereço. Endereço digitado pede um segundo toque depois de
  mostrar o que conferir (mesma Wi-Fi, jogo rodando lá, endereço da
  tela dele), porque navegar pra endereço morto não tem como avisar
  depois. Página oficial não sonda a rede de casa — o navegador
  bloqueia — então ela navega direto e a detecção assume do outro lado.
- **Servidor anuncia ao subir**: o console imprime
  `[rede local] Amigos na mesma Wi-Fi entram por: http://<ip>:8090/`
  pra cada endereço privado da máquina.
- Falha de login no servidor local agora diz o que conferir, em vez do
  "confere a conexão" genérico.

Provado: `test/servidor-local.js` no `npm test` (lista só pra rede
local, 403 pro Host público) e E2E Chromium PC + mobile 915×412
(oficial guiado sem IP à vista, botão da última vez navega, página
local detecta sozinha, login local conecta, avançado com endereço
morto explica antes de abrir). Cache-bust `online.js?v=20261220j`.

---

## 2026-12-20 (parte 3) — call pros dois lados, magia nos 3 slots, tropa visível e servidor local

As 4 ordens que ficaram sem resposta quando o limite de 5 h bateu.
Cada uma foi conferida no código antes de mexer (o md sozinho não
basta) e provada com dois jogadores em Chromium real.

### Call: só aparecia pra quem convidava

**Causa:** a call esperava o microfone pra existir. Quem aceitava o
convite ficava sem chip e sem par enquanto o prompt de permissão não
resolvia; e se a oferta do outro chegava nesse meio-tempo, o par
nascia `recvonly` — quando o mic era concedido, ninguém ligava a
track nele, então o convidado ouvia (quando ouvia) mas nunca falava.
Par que falhava (`failed`) também era fechado e nunca recriado.

**Correção:** chip e pares nascem já, sem esperar permissão (ouvir o
time não depende de mic); a m-line nasce sempre `sendrecv` e o
microfone entra depois via `replaceTrack`, sem renegociar; par que
falha é recriado em 5 s; e um re-sync a cada 2 s cura qualquer sync
perdido. Vale pro time e pro duelo.

**Honestidade:** no ambiente de teste o UDP é bloqueado e o ICE não
fecha nem num teste isolado de dois `RTCPeerConnection` — o E2E prova
chip visível, sinalização `stable`, descrição remota e track de mic
nos dois lados (convidou e convidada, time e arena). Áudio de verdade
só o playtest com microfone confirma, como já estava registrado.

### Mesa de Magias: só tinha opção no slot 1

**Causa:** clicar no slot 2/3 chamava `openGrimorio()`, que resetava
o slot mirado pro slot ativo — quase sempre o 1. E aprender ignorava
o alvo, caindo no primeiro slot vazio.

**Correção:** reabrir a mesa pelo clique no slot preserva o alvo; o
slot mirado ganha "· mirando"; aprender e equipar dizem e vão pro
slot mirado ("Aprender no slot 2", "APRENDER NO SLOT 3" no celular);
o texto da mesa ensina a tocar no slot primeiro. Provado no desktop
(aprender no 2, equipar no 3) e no celular deitado 915×412 (3 slots
visíveis, alvo ≥ 40 px, nada cortado).

### Tropa chamada aparece pra todo mundo no lobby

Antes servo dos outros era invisível no lobby, chamado ou não. Agora
quem chama a tropa transmite os servos visíveis na presença — **teto
de 8 por dono** (o mesmo teto visual do dono), posição inteira a
5 Hz, servidor sanitiza e corta em 8 mesmo se o cliente mandar 12.
Dispensar manda lista vazia e apaga os fantasmas na hora (omitir a
lista deixava a tropa fantasma na tela — pego no E2E). Guardada, nada
é transmitido: lobby limpo e leve como antes. Desenho reusa os
fantasmas da masmorra, com culling por câmera e contorno de aliado.
Entrar em masmorra/duelo limpa a lista no servidor pra não vazar.

### Configs: servidor do jogo x servidor local

Nas configs (pause) e na tela de login dá pra alternar entre o
**servidor do jogo (oficial)** e um **servidor local** na mesma rede
(ex.: `192.168.0.10:8090`, porta 8090 assumida se omitida), pra jogar
com amigos de casa sem depender do túnel. A escolha fica salva no
aparelho; trocar volta pro login do servidor novo (a conta é de cada
servidor). O servidor ganhou CORS na API (auth é por token no header,
sem cookie) pra página de outra origem conseguir falar com ele.

**Limite honesto:** página `https` não fala com servidor `http` local
— o navegador bloqueia mixed content. Nesse caso o caminho é abrir
direto o endereço local no navegador (aí é a mesma origem e funciona
inteiro); a UI avisa isso em português.

### Carregamento conferido

O gzip/ETag da parte 1 está no código e funcionando: `npm test`
inteiro verde, incluindo `estatico-gzip` (index 742.347 → 201.356
bytes, −73%, recarga 304 vazia, mp3 sem compressão). Cache-bust do
`online.js` subiu pra `v=20261220i` — jogador recarrega a página.

---

## 2026-12-20 (parte 2) — ping na tela, call de voz no time e lobby limpo

### Ping na tela

O ida-e-volta `ping`/`pong` **já existia** no protocolo — o cliente
recebia e jogava fora (`case "pong": break;`). Agora vira número na placa
da conta, do lado do ponto de conexão.

- **Média móvel**, não valor cru: medida isolada pula 30 ms e número
  piscando é ruído, não informação. O **pico** das últimas 5 medidas vai
  pra **cor**; o número mostrado é o estável.
- Verde até 150 ms, amarelo acima de 150, vermelho acima de 180
  (limiares do Caio).
- Intervalo 25 s → **3 s**. 25 s servia de keepalive, mas é uma medida
  por rodada de luta.
- **Aba escondida não mede**: o navegador segura o timer e a medida volta
  em segundos por culpa da aba, não da rede. Medida assim é mentira.

### Call de voz: entrou no time, está falando

Não existe "entrar na call" — formou time ou duelo, o áudio liga sozinho;
saiu, desliga.

**Como funciona:** áudio **direto entre os jogadores** (WebRTC). O
servidor não ouve, não grava e não repassa áudio: ele só apresenta um par
ao outro (oferta / resposta / candidato ICE) e, principalmente, **decide
pra quem a apresentação pode ir** — só quem está no mesmo time ou é o
oponente do mesmo duelo (`tratarVoz` no `server.js`). É aí que mora a
promessa "falo só com o meu time", e é por isso que ela é testada.

- **Microfone aberto por padrão**, com botão de mudo que é o próprio
  aviso de estado (verde pulsando quando você fala, vermelho quando está
  mudo, laranja quando não há microfone).
- **Indicador acima da cabeça** de quem está falando — microfone
  desenhado com ondas pulsando (desenhado, não emoji: DESIGN.md). Aparece
  também acima da sua própria cabeça: sem isso o jogador não tem como
  saber, olhando pra tela, que o microfone dele está aberto.
- **Sem microfone não quebra a call**: continua ouvindo o time, e o chip
  explica o que fazer. Tocar nele tenta pedir a permissão de novo.
- **Decisão de infra: só STUN, sem TURN.** Rede que bloqueia P2P (CGNAT
  de operadora, comum no 4G) não fecha conexão — nesse caso o jogo
  **avisa em português** em vez de ficar mudo. Dá pra acrescentar TURN
  depois sem mexer no relay.
- `window.__callDiag()` no console responde de onde vem o problema quando
  alguém disser "a call não funciona": sem microfone, sem par, par criado
  mas sem conectar, ou tudo certo.

**Verificado ao vivo** com duas contas em duas janelas: time formado →
conexão P2P `connected` **nos dois lados**; sair do time → derruba nos
dois; duelo → conecta nos dois. **O áudio em si não foi verificado** — o
navegador de teste não tem microfone. Falta um teste com microfone de
verdade.

Coberto por `test/voz.js` (12 asserções, no `npm test`): a sinalização só
alcança o time e o duelo, o servidor carimba quem falou, sair do time
fecha o canal, e nem alvo inexistente nem "falar consigo mesmo" passam.

### Exército guardado no lobby até o jogador chamar

Lobby e biblioteca são lugar de forjar, estudar e conversar — exército
inteiro na cola do jogador atrapalhava a leitura da tela, tampava placa e
estação e gastava quadro à toa.

Agora, em área segura, a tropa fica **guardada por padrão**. O jogador
chama pelo chip do HUD (que virou botão) ou pela tecla do Levantar Servo
— que no lobby não tinha o que levantar e agora serve pra isso. No
celular, o botão LEVANTAR vira "chamar tropa"/"dispensar". A escolha fica
salva no aparelho. Dispensar **não mata ninguém**: eles voltam pra base.
Masmorra e duelo não mudam.

### Dois atropelos de HUD a mais, achados no caminho

- O **rodapé** tinha o mesmo defeito do topo: arma/magia à esquerda e
  exército à direita eram dois `position:absolute` que se batiam quando
  um crescia. Viraram uma linha que divide o espaço.
- O nome longo da magia (`Bola de Fogo Nv 1 · 20 mana · slot 1`)
  **vazava** da caixa e passava por baixo do chip do exército. Agora a
  caixa encolhe e o texto corta com reticências.

---

## 2026-12-20 — carregamento, tela cheia no celular e HUD que não se atropela

Playtest completo (lobby, Arena sala 1 até o chefe, celular deitado em
844×390) antes de qualquer alteração. O que seguiu foi medido, não achado.

### Carregamento: 885K → 242K na primeira carga, 304 vazio na recarga

**Problema:** a página pública levava 5,9–6,8 s pelo túnel enquanto o
`/saude` respondia em 0,45 s — ou seja, não era a rede, era o peso. O
`server.js` mandava tudo sem compressão e com `Cache-Control: no-cache`
sem validador, então **toda** recarga baixava os 731K de novo.

**O que foi feito** (`server.js`):

- gzip em memória na primeira leitura de cada arquivo, com cache
  invalidado por `mtime` + tamanho (editou o arquivo, a próxima resposta
  já é a nova — sem reiniciar).
- `ETag` (sha1 do conteúdo) + resposta `304` vazia quando o navegador
  manda `If-None-Match`.
- `Vary: Accept-Encoding` pra não envenenar cache intermediário.
- Áudio e imagem **não** são comprimidos (já são formato comprimido:
  gzipar só gastaria CPU) e arquivo acima de 4 MB não entra em memória.

**Medido:** `index.html` 731.240 → 196.266 bytes (−73%), `online.js`
152K → 44.635 bytes. Recarga = `304` com corpo vazio.

Coberto por `test/estatico-gzip.js` (novo, no `npm test`): confere o
ganho de compressão, o 304, o ETag estável, que mp3 não comprime e que
gzip e sem-gzip entregam byte a byte o mesmo cliente. Se alguém mexer no
estático e derrubar isso, o teste quebra antes do jogador reclamar.

### 1,15 MB de peso morto fora do `public/`

Nada do jogo atual referenciava:

| Removido | Tamanho | Por quê |
|---|---|---|
| `public/client.js` | 388K | Cliente de uma arquitetura anterior; o jogo hoje é o `index.html` |
| `public/style.css` | 56K | Idem — o CSS vive no `<style>` do `index.html` |
| `public/audio/` | 712K | Cópia **byte a byte** de `public/assets/`; só `assets/` é usado |

Junto saíram os três testes que só existiam pra esses arquivos
(`smoke.js`, `habilidades.js`, `levantar-audio-25d.js`).

### Celular deitado: 26% da tela deixaram de ser barra preta

**Problema medido** em 844×390 (iPhone 14 deitado): o palco ficava
**624×390** — 110px de barra preta de cada lado — porque `.wrap` era
travado em `160dvh` e o canvas tinha proporção 16:10 fixa no código.
Pior que o desperdício: os botões de toque eram posicionados em fração
do **palco**, então o analógico nascia a 133px da borda da **tela** e o
ATACAR a 138px da direita — longe de onde o polegar descansa.

**O que foi feito:**

- `H` continua 600 (é o que manda em `projY`/`FLOOR_TOP` e na composição
  da abertura); **`W` passou a sair do formato real do palco**, limitado
  a 16:10 … 13:6 pra nunca esticar o desenho. No PC a conta dá 960
  exatos — nada mudou lá.
- O palco ocupa `100dvh` de altura e a largura que o aparelho tiver,
  respeitando `safe-area-inset` (entalhe/câmera).
- A altura do buffer do canvas agora **deriva da largura final**. O piso
  separado por eixo (`max(320,…)` e `max(200,…)`) desproporcionava o
  buffer e esticava o desenho — defeito introduzido e corrigido na mesma
  sessão, pego por medição (`escalaX 0.3251` vs `escalaY 0.3333`).
- **Alcance do polegar** (`touchFracToPx`/`touchPxToFrac`): a fração de
  `x` passou a valer sobre a largura de referência 16:10 ancorada na
  borda mais perto, com transição suave no miolo pra não dar salto ao
  arrastar no editor de controles. A largura sobrando vira espaço morto
  no **meio** da tela, onde ninguém alcança mesmo.

**Medido depois:** palco 844×390 (sem barra), analógico em x 22–109,
ATACAR em x 760–818. `W` = 1298 — o recruta enxerga a arena inteira em
vez de uma fresta.

### Topo do HUD: três blocos que se atropelavam

**Problema medido** em 755px de largura: nível/barras ocupavam x 23–310,
o objetivo 181–574 e ouro/ícones 411–732 — **duas sobreposições**, com o
texto do objetivo passando por baixo do chip de ouro. Acontecia em
qualquer janela abaixo de ~1050px, ou seja, em todo navegador não
maximizado.

**O que foi feito:** os três eram `position:absolute` soltos na mesma
faixa. Agora vivem num `.hud-topo` que divide o espaço:

- janela larga: uma linha, o objetivo encolhe com reticências em vez de
  invadir o vizinho;
- abaixo de 1000px: o objetivo ganha **linha própria** (numa fresta de
  ~100px ele virava "Lobby — esco…", o que não serve pra nada);
- celular deitado: volta pra uma linha só — ali altura é o recurso
  escasso, e o texto já é a versão curta.

O chip da conta (`online.js`) acompanha por `--onl-hud-top`, em vez de
ficar chumbado em `top:88px` e sumir atrás da linha nova.

**Medido depois:** zero colisões em 755px e em 844×390, objetivo sem
truncar nos dois.

### Estado dos testes

`npm test` passa inteiro (6 arquivos, incluindo o novo de compressão).

Fora do `npm test` sobraram **7 testes de uma API de servidor que não
existe mais** (`agarrao`, `comando`, `ia`, `intimidacao`, `qte`, `time`
chamam `srv.makeRoom`, que não existe em lugar nenhum; `progressao` usa
materiais e armas de outro jogo — `madeira`, `cristal`, `espada_treino`).
Já estavam quebrados antes desta sessão. Ficaram no repositório
aguardando decisão: reescrever ou remover.
