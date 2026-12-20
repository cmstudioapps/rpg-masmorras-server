# Atualizações

Registro do que mudou, quando e **por quê**. Entrada nova vai no topo.
Quem lê isso daqui a seis meses precisa entender a decisão sem ter que
reconstruir o contexto — então cada item guarda o número que motivou a
mudança, não só o que foi feito.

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
