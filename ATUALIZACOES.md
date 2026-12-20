# Atualizações

Registro do que mudou, quando e **por quê**. Entrada nova vai no topo.
Quem lê isso daqui a seis meses precisa entender a decisão sem ter que
reconstruir o contexto — então cada item guarda o número que motivou a
mudança, não só o que foi feito.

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
