# RPG de Masmorras Online — servidor

Servidor do RPG de Masmorras online: contas com progresso salvo, lobby
compartilhado, time por clique (até 4, o portal puxa o time) e masmorras em
grupo. O cliente do jogo (em `public/`) simula tudo localmente — sensação
local, sem esperar o servidor pra andar ou bater. O contrato completo
cliente ↔ servidor está em [PROTOCOLO.md](PROTOCOLO.md).

## Como rodar

Pré-requisito: Node.js 18+ (produção usa o notebook do Caio, 4 GB de RAM —
o servidor é leve de propósito: um processo só, sem framework).

```bash
npm install
node server.js            # http://localhost:8090  (saúde: /saude)
```

Variáveis de ambiente: `PORT` (padrão `8090`), `HOST` (padrão `0.0.0.0`),
`DB_FILE` (padrão `data/rpg.db`), `DATA_FILE` (caminho do `contas.json`
antigo pra migração; o `.db` nasce ao lado dele).

### Produção (notebook, domínio rpg.caiomultiversando.com.br)

O start é exatamente o que já roda hoje — servidor em background + túnel
existente:

```bash
npm start                 # node server.js & cm-tunnel --yes
```

Alternativa `npm run start:online` (`scripts/start.js`): sobe o servidor,
**espera o `/saude` responder** e só então sobe o `cm-tunnel` com a página
de manutenção de `fallback/` (lição da sensive18: túnel que testa a porta
antes do servidor ouvir derruba a subida). Se o túnel falhar, o servidor
continua no ar.

No deploy, **preserve** da pasta atual: `.env`, `.cm-tunnel.json` e
`data/` (principalmente `data/rpg.db`). O banco é o mesmo do servidor
antigo — as contas atuais entram com a mesma senha, sem reset.

## Banco de dados e backup

- `data/rpg.db` — SQLite (better-sqlite3, WAL). Tabela `contas`
  (`username_key`, `username`, `salt`, `hash`, `criado_em`, `progresso`,
  `atualizado_em`), idêntica à do servidor antigo. Cada save escreve **só a
  linha da conta** que mudou.
- `progresso` guarda o JSON do cliente (chaves do `localStorage` do jogo
  offline). Progresso do servidor antigo não é apagado: volta como
  `legado` no `GET /api/perfil` e é arquivado na tabela `legados` antes do
  primeiro save do cliente novo.
- Se existir `data/contas.json` e o banco estiver vazio, a primeira subida
  migra as contas automaticamente e renomeia o JSON pra `contas.json.bak`
  (nunca apaga).
- **Backup:** pare o servidor e copie `data/rpg.db` (com o servidor
  parado, os arquivos `-wal`/`-shm` já foram incorporados). Pra restaurar,
  volte o arquivo pra `data/rpg.db` com o servidor parado.

## Decisões de arquitetura

- **Cliente simula, host relaya.** Movimento e combate são locais. Numa
  masmorra em grupo, o host (quem usou o portal, ou o membro mais antigo se
  ele sair) simula inimigos/boss e transmite `snapshot` pros membros;
  membros mandam `dano`/`acao` pro host. O servidor **não simula** a
  masmorra — ele valida conta, progresso, pertencimento à instância,
  tamanho de payload e ritmo de mensagens, e carimba quem mandou cada
  relay (cliente não forja `de`/`nome`).
- **Presença eficiente:** cliente manda posição quando muda; o servidor
  distribui a ~10 Hz **só quem mudou** pra cada um, com lista de
  `removidos` de quem saiu do campo de visão (lobby vê lobby; instância vê
  só os membros).
- **Time por clique, sem código de sala:** todo mundo cai no mesmo lobby,
  clica no personagem, convida. Convite expira em 30 s, cooldown anti-spam
  de 12 s, máx. 4. Portal puxa o time do lobby pra mesma instância
  (destino + seed igual pra todos); quem morreu e voltou ao lobby reentra
  na mesma ida pelo portal.
- **Sessões em memória:** reiniciar o servidor pede login de novo (o
  progresso continua no banco). Token de sessão válido por 30 dias.
- **Sem segredo em código:** credenciais do túnel ficam no `.env` /
  `.cm-tunnel.json` da máquina, fora do repositório (ver `.gitignore`).

## Limitações conhecidas

- **Confiança no host e no cliente:** como o servidor não simula, um host
  modificado pode mandar snapshot falso e um cliente modificado pode salvar
  progresso inflado no próprio perfil. Aceitável pro jogo entre amigos;
  anti-cheat de verdade exigiria simulação no servidor.
- **Um processo só:** presença/times/instâncias vivem na memória deste
  processo. Não escala pra vários servidores sem redesenho — e não precisa:
  é o notebook do Caio.
- **Presença é O(n²) por tick** no pior caso (cada um recebe quem mudou).
  Com dezenas de jogadores é tranquilo; centenas no mesmo lobby pesaria.
- **Sem chat** (decisão do escopo atual) e sem reconexão automática de
  instância: caiu a conexão, sai de time e instância; volta pelo login +
  portal (rejoin na mesma ida se o time ainda estiver lá).

## Cliente (`public/`)

O cliente é o jogo offline (`index.html`, arquivo único) com **uma**
edição — `<script src="online.js">` antes do `</body>` — mais os áudios
da abertura em `public/assets/intro-1..6.mp3`. Toda a camada online vive
em `public/online.js` (IIFE com prefixo `onl`, embrulhando funções do
jogo por monkey-patch; o jogo simula local, com resposta instantânea).

O que a camada faz:

- **Conta antes do menu**: placa de madeira Entrar/Criar conta
  (`/api/login`, `/api/cadastro`), sessão salva no aparelho (relogin
  direto, validando `/api/eu`), logout discreto no chip do HUD. Nome do
  personagem = nome da conta. Falha de rede tenta de novo antes de
  mostrar erro; sessão expirada no meio do jogo pede login sem perder
  o herói na tela.
- **Perfil**: após o login, `GET /api/perfil` semeia as chaves do jogo
  no `localStorage` antes do "ENTRAR NO LOBBY" e o snapshot do herói
  (ouro, materiais, armas/magias/skins e níveis, nível/xp, poções,
  chefes caídos, baús da morte, abertura vista) é aplicado sobre o
  herói recém-criado. Salva com debounce (diff leve a cada 500 ms +
  eventos de morte/loot/saída da masmorra + `visibilitychange`/
  `beforeunload` com `keepalive`). Conta antiga com `legado`: o formato
  velho é ignorado e vale o snapshot local do mesmo dono, se houver;
  outro dono no mesmo aparelho não herda progresso alheio. Preferências
  de aparelho (controles de toque, teclas, mouse) salvam na conta, mas
  só semeiam um aparelho que ainda não tem as suas.
- **Presença**: ~10 Hz quando muda; os outros recrutas aparecem no
  mesmo ambiente (lobby, biblioteca ou mesma instância+sala) com
  figura, placa de nome/nível, barra de vida e interpolação suave.
  Como o protocolo só carrega `x/y/vx/vy/nivel/skin/ambiente/anim/
  direcao`, arma+nível, vida %, golpe, movimento, rolamento e
  conjuração viajam codificados no campo `anim`.
- **Time por clique**: clicar/tocar no personagem no lobby abre um
  cartão-placa (nome, nível, Convidar pro time / Sair do time / time
  cheio); convite recebido tem Aceitar/Recusar e barrinha de 30 s sem
  travar o jogo; lista do time no HUD (chip recolhível no celular),
  anel e placa laranja nos membros. Portal puxa o time; solo também
  cria instância (host de si); voltar ao lobby sai da instância;
  morrer e voltar pelo portal reentra na mesma ida, direto na sala
  atual do host.
- **Masmorra em grupo (host-relay)**: o host simula inimigos/boss e
  transmite `snapshot` a ~10 Hz (inimigos, boss, projéteis, cadáveres,
  barris, baú, porta e os servos dele como fantasmas). O convidado
  desliga a IA local, renderiza pelo snapshot e manda **intenção de
  dano** (`dano` com índice do inimigo, direção, crítico e arma) pro
  host aplicar de verdade; o dano no convidado é decidido pelo host
  (monstro encostado nele ou golpe em área) e volta por relay pra ele
  chamar o `hurtPlayer` local — projétil de monstro do snapshot também
  colide localmente. Morte/drop/porta só valem pela palavra do host;
  **loot é de cada um** (o host anuncia a morte e cada cliente rola o
  seu drop, baú e barril inclusive; boss garante o especial pra
  todos). Troca de sala é liderada pelo host: a porta abre pra todos,
  mas quem atravessa é o host e o time vai junto — nunca direto no
  boss, as salas continuam sequenciais. Servos dos outros são
  fantasmas só de desenho (teto de 12 por jogador, os mais perto),
  via snapshot do host e `acao` dos demais, inclusive na biblioteca.
  Se o host sai, o servidor passa o bastão e o novo host retoma o
  snapshot do estado que já tem na tela.
- **Call de voz no time e no duelo**: formou time ou entrou na arena, o
  áudio liga sozinho — não existe botão de entrar na call. O som vai
  **direto entre os jogadores** (WebRTC); o servidor só apresenta um ao
  outro e só deixa a apresentação chegar em quem é do mesmo time/duelo.
  Microfone aberto por padrão, com chip de mudo que é o próprio aviso de
  estado, e **indicador acima da cabeça** de quem está falando (inclusive
  a sua). Sem microfone você continua ouvindo. Só STUN: rede que bloqueia
  voz direta (CGNAT de operadora) não conecta e o jogo avisa. Diagnóstico
  no console: `__callDiag()`.
- **Exército guardado no lobby**: em área segura a tropa não aparece até
  o jogador chamar (chip do HUD, tecla do Levantar Servo ou, no celular,
  o botão LEVANTAR). Dispensar não mata ninguém. Masmorra não muda.
- **Ping na tela**: média móvel no chip da conta, verde/amarelo/vermelho
  em 150 e 180 ms, medido a cada 3 s (e não com a aba escondida, que
  mediria o atraso do navegador em vez do da rede).
- **Modo espectador (morreu em time)**: quem morre na masmorra estando
  em time não volta direto pro lobby — entra de espectador de um aliado
  vivo (câmera nele com zoom leve; troca de aliado com botões
  Anterior/Próximo, clique no personagem ou Tab), com placa "Você caiu
  — espectando Fulano" e sem controles de combate. O baú da morte é
  criado na hora, onde o jogador caiu, e espectando não pega loot
  novo. Se o time sobreviver e sair da masmorra, o espectador volta
  junto pro lobby (não renasce no meio da ida); se o último vivo cair,
  todo mundo volta pro lobby na hora, cada um com seu baú lá dentro.
  Host morto passa o bastão pra um vivo na hora (servidor) e o
  espectador vira convidado comum recebendo snapshot; morto não manda
  relay de combate (erro `morto`). Servos do espectador somem
  visualmente sem morrer (morte permanente só em combate real) e
  voltam com o dono no lobby. Desconectar espectando = sair: volta
  pro lobby e o baú fica. Solo não muda: painel de morte e botão de
  renascer, como no offline.
- **Reconexão**: backoff até 15 s, indicador discreto no chip da
  conta; se cair, o jogo local continua (convidado volta a simular os
  monstros sozinho) e, ao reconectar no meio de uma ida, o portal
  recria a instância sem sair da sala.

Limitações honestas do cliente:

- **Host confiável** (como já dito nas decisões do servidor): quem
  hospeda pode forjar snapshot/dano; o progresso salvo também é do
  cliente. Jogo entre amigos, sem anti-cheat.
- **IA só enxerga o host**: monstro mira no host e nos servos dele;
  convidado apanha por proximidade/área/projétil, não é perseguido.
  Agarrão e QTE de boss só acontecem com o host; servos do convidado
  batem (intenção de dano), mas não são alvo da IA.
- **Cutscene/pause dessincroniza**: abertura, cutscene de masmorra/
  boss/servo e pause congelam só quem está neles; a presença continua
  e o snapshot do host segue valendo pros outros.
- **Servos no lobby não aparecem pros outros** (o protocolo não tem
  relay fora de instância); na biblioteca e na masmorra eles aparecem
  como fantasmas. Exército acima de 12 mostra só os 12 mais perto.
- **Loot duplicado de propósito**: cada um rola o seu; o mesmo
  cadáver pode ser levantado por mais de um recruta.
- Quem entra atrasado numa ida cai na sala atual do host (não revive
  salas anteriores), e convidado não atravessa a porta sozinho.

## Duelo 1x1, esquadrão, custo do servo e performance

### Duelo 1x1

- No lobby, clicar num jogador abre o cartão com **Convidar pro time**
  e **Chamar pra duelo**. Convite expira em ~30s, cooldown anti-spam de
  12s (igual ao de time); servidor só aceita com os dois no lobby, fora
  de masmorra/instância/duelo.
- Aceito: arena separada e grande (1920×1200, com câmera), vida/mana
  cheias, armas e magias de verdade (dano por relay validado pelo
  servidor). Os dois entram posicionados e a luta só libera depois da
  **contagem 3-2-1-LUTEM** sincronizada pelo servidor — ninguém anda,
  ataca ou invoca durante a contagem (relay de dano/ação antes do
  início é recusado).
- **Luta dura (só na arena):** HP do jogador **×6** (base 120 → 720)
  e dano entre duelistas/servos **×0,5** (golpe de 20 vira 10) =
  piscina efetiva 12×. Espada de Treino leva ~72 golpes pra derrubar,
  Katana Lunar (42) ~34 — com rolamento/esquiva/invocação, duelo entre
  jogadores parecidos dura **1–3 minutos**. Masmorra/lobby não mudam;
  o HP base volta ao sair da arena e nunca é salvo no perfil.
- Sem perder loot/progresso, sem baú da morte. **Fim com ritmo:**
  golpe final em slow-mo breve (1,5s), pausa vendo o caído/vencedor na
  arena, e aí a tela **VITÓRIA!/DERROTA** entra com calma — quem
  venceu, vida restante, servos invocados, duração da luta — e fica
  até o jogador clicar **VOLTAR AO LOBBY** (não some sozinha).
  Desistir/sair ou desconectar = derrota.
- **Servos no duelo:** não entram de cara. Durante a luta, o botão
  INVOCAR SERVO abre os cartões do exército e o jogador escolhe quem
  invocar — **máx. 5 simultâneos por jogador na arena** (servo caído
  libera a vaga). A invocação (2,6s) toca pros dois sincronizada por
  relay **em slow motion de verdade**: o tempo do jogo inteiro cai pra
  **0,16×** nos dois clientes, câmera foca no portal com zoom, vinheta
  roxa + barras de cinema, música abaixa, servo emerge em câmera lenta
  com aura e nome, e o tempo volta de uma vez no impacto (hitstop +
  tremor). O invocador fica **vulnerável**
  durante a animação (não anda/ataca, sem invulnerabilidade) —
  risco/recompensa. Servo que cai na arena **não** é morte permanente:
  volta ao exército com a vida de antes do duelo (permanente só na
  masmorra).
- **IA dos servos na arena** (correção 2026-12-19, playtest do Caio:
  "na arena eles são bem burros"): a IA da masmorra não servia na
  arena de 1920 — a coleira dela (alvo a >470px do dono + servo a
  >210px do dono = desiste) travava o servo a ~210px do dono, o
  teleporte anti-perdido (560px) trazia ele de volta, o arqueiro não
  passava de 380px do dono e a posição do oponente fora da câmera
  congelava. Agora, só na arena: **sem coleira** (servo atravessa a
  arena atrás do alvo, com fôlego de perseguição pra encostar em quem
  anda a 242), alvo por prioridade — quem bateu nele/no dono (aggro
  pelo relay), servo inimigo colado no dono (proteção), ordens da
  Mesa valendo (caçar ranged/caster, finalizar pouca vida com HP real
  do proxy, focar "boss" = o duelista, defender dono com vida baixa,
  formação colada = escudo vivo, recuar com vida baixa = guarda o
  dono) — e por padrão o **duelista oponente**, sem ignorar servo
  inimigo perto. Arqueiro/caster avança até o alcance, kite sem
  empurrar parede e mira adiantada; magia do servo (inclusive
  gelo/intimidação por relay) não fica guardada "pro boss" pra sempre.
- Espectador de duelo: fora do escopo (não implementado).

### Esquadrão da masmorra (máx. 10)

- Cada jogador leva no máximo **10 servos por ida**, escolhidos a dedo
  na **tela de seleção que abre ao entrar no portal** (só quando o
  exército passa de 10; quem tem menos leva todos). A seleção fica
  salva na conta e pode ser editada na **Mesa de Guerra** ("Esquadrão
  da masmorra"). Pré-seleção: última seleção válida completada com os
  mais fortes. Quem é puxado pelo time entra direto com a seleção
  salva, sem travar a ida dos outros.
- Quem fica de fora espera **guardado na base** (não morre, não some do
  save) e volta ao exército no lobby/biblioteca. Servo levantado dentro
  da masmorra pode passar de 10 durante a ida — o teto é de entrada.
- Servo que morre na masmorra: morte permanente — sai do
  exército/inventário/save e entra no Mural dos Caídos.

### Custo do Levantar Servo (escala com o exército atual)

```text
N     = servos vivos no exército atual (esquadrão + guardados)
base  = mana da magia pelo nível (30 no Nv1, +8% por nível)
mana  = min(130, round(base + 2*N + N²/16))
alma  = floor(max(0, N-4)/5)  Fragmentos de Alma
```

| N | 0 | 1 | 5 | 8 | 10 | 12 | 15 | 20 | 25 | 30 | 50 |
|---|---|---|---|---|---|----|----|----|----|----|----|
| mana (Nv1) | 30 | 32 | 42 | 50 | 56 | 63 | 74 | 95 | 119 | 130 | 130 |
| alma | 0 | 0 | 0 | 0 | 1 | 1 | 2 | 3 | 4 | 5 | 9 |

Perdeu todos, o preço volta ao mínimo (sem taxa de memória). O custo
atual aparece antes de levantar: botão mobile, prompt do cadáver (PC e
mobile) e mensagens de erro claras com o custo e o tamanho do exército.

### Performance no lobby (tetos)

- Servos dos **outros** jogadores não aparecem no lobby e nem são
  transmitidos lá (só biblioteca/masmorra/duelo, máx. 12 fantasmas mais
  perto do dono; na biblioteca efetivamente 8 pela fonte visível).
- Próprios servos no lobby/biblioteca: **teto visual de 8** em formação
  perto do dono; o resto fica guardado com contador no HUD
  ("30 · 8 à vista, 22 guardado(s)"). O exército continua inteiro na
  conta/save.
- Culling de câmera em cenário, placas, corpos e partículas; placa de
  nome de outro jogador só de perto (≤560px; ≤380px em qualidade
  baixa), exceto time e oponente do duelo; remoto/fantasma fora da tela
  não interpola nem anima; presença ~10Hz só de quem mudou.
- Partículas com teto global por qualidade adaptativa: **650 (alta) /
  380 (média) / 200 (baixa)**, com redução automática se o FPS cair e
  volta gradual quando sobra fôlego. A qualidade também baixa a
  **resolução do canvas** (0,78x média / 0,55x baixa) e o fundo
  estático da arena de duelo é pré-desenhado uma vez.
- **Relay rápido em combate** (lag da arena): presença a cada 50 ms e
  servos a cada ~66 ms em duelo/instância (servidor repassa a 20 Hz,
  só quem mudou), interpolação com dead reckoning pela velocidade —
  antes tudo ia no timer de 500 ms (2 Hz) e o oponente andava aos
  pulos. Lobby continua leve (presença 5 Hz, dedup se parado).
- **Ordem de desenho:** cenário/chão primeiro, depois nomes/placas
  (legíveis sobre o chão, nunca tampando ninguém), depois os corpos —
  jogador sempre por cima dos próprios servos, e servo que entra na
  frente do dono se afasta um pouco pro lado (steering). Vale lobby,
  biblioteca, masmorra, arena e espectador.

## Testes

Node puro, sem framework — cada arquivo sobe o servidor de verdade numa
porta própria com banco temporário:

```bash
npm test
# test/contas-perfil.js   contas, login/logout, perfil, restart
# test/migracao-sqlite.js contas.json -> SQLite, rpg.db existente, legado
# test/presenca-time.js   presença 2+ clientes, convite/time cheio/expiração
# test/portal-relay.js    portal puxando time, relay só na instância, limites
# test/duelo.js           duelo: convite/recusa/expiração/cooldown/contagem/relay/fim
# test/custo-servo.js     fórmula do custo do Levantar Servo (tabela + monotonicidade)
# test/cliente-smoke.js    cliente servido, online.js compila, áudios presentes
# test/voz.js            call de voz: sinalização só alcança time e duelo
# test/estatico-gzip.js   gzip + ETag/304 do estático (o que faz a página abrir rápido)
```

## Estrutura

```
server.js          HTTP (estático com gzip+ETag, /saude, API) + WebSocket (presença/time/portal/relay)
PROTOCOLO.md       contrato cliente <-> servidor
ATUALIZACOES.md    o que mudou, quando e por quê
public/            cliente do jogo (index.html + online.js + assets/)
fallback/          página de manutenção publicada pelo cm-tunnel
scripts/start.js   start:online (espera /saude, depois túnel)
data/rpg.db        banco SQLite (não vai pro git)
test/              testes de integração
```
