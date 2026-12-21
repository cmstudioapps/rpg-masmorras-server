# Protocolo do RPG de Masmorras Online (v1)

Contrato entre o cliente do jogo e o servidor (`server.js`). O cliente simula
o jogo localmente (sensação local); o servidor cuida de conta, progresso,
presença, time, portal/instância e relay dentro da instância. **O servidor
não simula a masmorra**: quem simula inimigos/boss é o **host** da instância.

Convenções:

- HTTP e WebSocket na mesma porta (`8090` em produção). JSON em tudo, UTF-8.
- Erro HTTP: `{ "ok": false, "erro": "mensagem em PT-BR pronta pra mostrar" }`.
- No WebSocket, toda mensagem tem `type`. Mensagem do servidor sobre outro
  jogador sempre traz `de` (token) e `nome` carimbados pelo servidor —
  o cliente não consegue forjar quem mandou.
- `token` de jogador = nome de usuário em minúsculas (ex.: `"caio"`).
  É o identificador usado em presença, convite (`alvo`) e relay (`de`).
- Limites: frame WS até 512 KB; `snapshot` até 128 KB; demais relays até
  16 KB; até 120 mensagens/s por conexão (excesso é descartado com
  `erro` código `limite`). Presença e snapshot a 10–20 Hz cabem folgado.

## HTTP

### `GET /saude`
```json
{ "ok": true, "servico": "rpg-masmorras-online", "jogadores": 3, "times": 1, "instancias": 1, "uptime": 1234 }
```

### Contas

Usuário: 3–18 caracteres `[A-Za-z0-9_]`, único sem diferenciar caixa
(`Caio` = `caio`). Senha: 6–64 caracteres (guardada só como hash scrypt).
Sessão: token opaco devolvido no cadastro/login, válido por 30 dias ou até
o servidor reiniciar (aí é login de novo; o progresso fica salvo).

| Rota | Corpo / cabeçalho | Resposta ok | Erros |
|---|---|---|---|
| `POST /api/cadastro` | `{ "username", "password" }` | `201 { ok, username, session }` | `400` validação, `409` usuário já existe, `429` muitas tentativas |
| `POST /api/login` | `{ "username", "password" }` | `200 { ok, username, session }` | `400`, `401` usuário/senha incorretos, `429` |
| `POST /api/logout` | `Authorization: Bearer <session>` e/ou corpo `{ "session" }` | `200 { ok }` | — |
| `GET /api/eu` | `Authorization: Bearer <session>` | `200 { ok, username }` | `401` sessão expirada |
| `GET /api/rei-demonio` | — (público) | `200 { ok, rei: { nivel, entradas, nivelMax } }` | — |

Rate limit: 30 tentativas de cadastro/login por IP a cada 5 minutos.

### Perfil / progresso salvo

O progresso é o conjunto de chaves que o jogo offline guarda no
`localStorage`: um objeto `{ "chave": "valor em string", ... }`.
Limites: até 200 chaves, chave até 128 caracteres, total até 512 KB,
valores **só string** (serializa objetos com `JSON.stringify` antes).

| Rota | Cabeçalho | Resposta ok |
|---|---|---|
| `GET /api/perfil` | Bearer | `200 { ok, perfil: { ... } }` ou `{ ok, perfil: null }` se nada foi salvo |
| `PUT /api/perfil` | Bearer, corpo `{ "perfil": { ... } }` | `200 { ok, atualizadoEm }` |

- `PUT` com `{ "perfil": null }` apaga o progresso salvo.
- Erros: `400` forma inválida, `401` sem sessão, `413` acima de 512 KB,
  `429` salvando rápido demais (teto 120/min por conta — salva com debounce).
- Conta vinda do servidor antigo: enquanto o cliente novo não salvar nada,
  o `GET` devolve `{ ok, perfil: null, legado: { ...perfil antigo... } }`.
  No primeiro `PUT`, o progresso antigo é arquivado no banco (tabela
  `legados`) antes de ser substituído — nada se perde.
- Fluxo sugerido do cliente: login → `GET /api/perfil` → se `perfil` não é
  null, escreve as chaves no `localStorage` e carrega o jogo; ao salvar no
  jogo, manda `PUT` com todas as chaves (debounce de alguns segundos).

### Arquivos estáticos
`GET /` e demais caminhos servem `public/` (o cliente do jogo).
Arquivo inexistente: `404`.

O cliente é um arquivo só e pesado, então a resposta vem:

- **comprimida** (`Content-Encoding: gzip` + `Vary: Accept-Encoding`) se o
  pedido aceitar gzip e o tipo for texto/JS/CSS/SVG. Áudio e imagem não
  comprimem — já são formato comprimido.
- com **`ETag`**: mandando `If-None-Match` com o mesmo valor, a resposta é
  `304` sem corpo. O `Cache-Control` continua `no-cache` (sempre revalida,
  mas a revalidação é de graça).

O gzip é feito uma vez e guardado em memória, com invalidação por data de
modificação do arquivo — editar o `public/` não pede restart.

## WebSocket

Conectar em `ws://<host>/ws` (em produção, `wss://rpg.caiomultiversando.com.br/ws`).
Autenticação por token, de um dos dois jeitos:

1. na URL: `/ws?session=<session>`; ou
2. primeira mensagem (em até 10 s): `{ "type": "join", "session": "<session>", "presenca": { ... } }`
   (`presenca` inicial é opcional, mesmos campos da mensagem `presenca`).

Token inválido → `{ "type": "erro", "codigo": "sessao", ... }` e a conexão
fecha (código 4001). Mesma conta conectando de novo derruba a conexão
anterior (`erro` código `outra_conexao`, fecha 4002) e ela sai de time e
instância. Desconectar também sai de time e instância.

### Servidor → cliente, ao entrar

```json
{ "type": "bemVindo", "protocolo": 1, "token": "caio", "nome": "Caio",
  "voce": { ...presença própria... },
  "jogadores": [ ...presenças de quem está visível no lobby... ],
  "time": null, "instancia": null, "rede": null, "servidorEm": 1730000000000 }
```

### Presença

Cliente → servidor (manda quando andar/mudar; 10–20 Hz está ótimo, o
servidor junta e distribui a ~10 Hz só quem mudou):

```json
{ "type": "presenca", "x": 512, "y": 300, "vx": 120, "vy": 0,
  "nivel": 7, "skin": "capitao", "ambiente": "lobby",
  "anim": "andando", "direcao": 1.57 }
```

Campos: `x`, `y` (números); `vx`, `vy` opcionais (pra interpolação);
`nivel` 1–999; `skin` e `ambiente` e `anim`: texto curto `[A-Za-z0-9_:-]`
(`ambiente` é a sala interna que o cliente quer anunciar, ex. `"sala-3"`);
`direcao`: número (radianos) ou texto curto. A `sala` pública é do
servidor (`lobby`, `biblioteca`, `masmorra:gladiador` etc.) — presença não
teleporta ninguém entre lobby e instância.

Servidor → cliente, a cada ~100 ms, **só com quem mudou** desde o último
envio pra você, e quem saiu do seu campo de visão:

```json
{ "type": "presenca",
  "jogadores": [ { "token": "bia", "nome": "Bia", "x": 340, "y": 260,
                   "sala": "lobby", "ambiente": "lobby", "nivel": 3,
                   "skin": "cometa", "timeId": null, "instanciaId": null,
                   "host": false, "morto": false, "anim": "andando", "direcao": 0.5 } ],
  "removidos": [ "enzo" ] }
```

Quem enxerga quem: no lobby, todos que estão no mesmo lobby (global ou
sala desta rede — ver abaixo); numa instância, só os membros dela. `jogadores` nunca inclui você mesmo. Cliente: mantém um
mapa por `token`, atualiza com `jogadores`, apaga os `removidos`, interpola
posição entre atualizações.

### Time por clique (máx. 4, só no lobby)

| Cliente → servidor | Efeito |
|---|---|
| `{ "type": "convite", "alvo": "<token>" }` | convida o jogador clicado |
| `{ "type": "conviteResposta", "aceito": true|false }` | responde o convite pendente |
| `{ "type": "sairTime" }` | sai do time (sobrando 1, o time se desfaz) |

Servidor → cliente:

```json
{ "type": "convite", "de": "ana", "deNome": "Ana", "deNivel": 5, "expiraEmSegundos": 30 }
{ "type": "conviteFim", "motivo": "aceito|recusado|expirado|cancelado" }
{ "type": "time", "timeId": "time_ab12cd", "membros": [
    { "token": "ana", "nome": "Ana", "nivel": 5, "skin": "capitao",
      "sala": "lobby", "instanciaId": null } ] }
{ "type": "time", "timeId": null, "membros": [] }   // sem time
{ "type": "aviso", "mensagem": "texto PT-BR pronto pra mostrar (toast)" }
```

Regras: convite só com os dois no lobby; quem já tem time convida pra
dentro do próprio time; dois times diferentes não se fundem; time cheio
(4) recusa dos dois lados; alvo com convite pendente não recebe outro;
convite expira em 30 s; cooldown de 12 s pra convidar a mesma pessoa de
novo (anti-spam). Recusa/expiração/cheio chegam como `aviso` pra quem
convidou. `time` é reenviado a cada mudança (entrada, saída, desconexão,
membro entrando/saindo de instância).

### Portal e instância

```json
{ "type": "portal", "destino": "gladiador" }   // gladiador | dragao | furia | demonio | cavaleiro | biblioteca
{ "type": "sairInstancia" }                    // volta pro lobby
```

Ao usar o portal: cria uma instância nova (você é o **host**) e **puxa
todo o time que está no lobby** pra mesma instância. Solo = instância
própria. Se o time já tem uma ida ativa pra esse destino (ex.: você morreu,
renasceu no lobby e voltou pelo portal), você **reentra na mesma
instância** em vez de abrir outra. Quem está em outra instância não é
puxado. Instância vazia é encerrada.

Servidor → cliente:

```json
{ "type": "entrouInstancia", "instanciaId": "inst_ab12cd", "destino": "gladiador",
  "seed": 3054198966, "hostToken": "ana", "voceHost": false,
  "puxadoPor": "ana", "membros": ["ana", "bia"] }
{ "type": "saiuInstancia", "instanciaId": "inst_ab12cd" }
{ "type": "membroEntrou", "token": "bia", "nome": "Bia", "instanciaId": "inst_ab12cd" }

Rei Demônio (evolução por entrada): `entrouInstancia` de destino
`demonio` carrega `reiNivel`/`reiSubiu` — cada pessoa que entra conta
um passinho (teto 30, guardado no banco do servidor). `membroEntrou`
na mesma ida carrega o `reiNivel` atualizado, pra quem entrou primeiro
ficar sabendo do nível final quando o time termina de entrar. No
snapshot, o Cavaleiro das Trevas leva `cav` (jogadores da escala,
aprendido, brechaT, regeneração — `regenPausaT`, `regenAtiva`,
`regenPorSegundo`, `regenUltimo`, `regenPulso` pro número verde do
convidado — vínculo da ilusão (`vinculoUltimo`, `vinculoPulso`,
`vinculoAlvoNome`, `vinculoAlvoToken`; ilusao leva `token`/`vidaMax`
do clonado) e o eco em si vai como `acao:"vinculoIlusao"` do host pro
clonado aplicar com piso de 1; invocação de chefe controlado leva
`invocacoes`, `invocandoTipo`, `controladoTipo`, `controladoT`,
`controladoAlvoNome`, e o inimigo fantoche leva `controlado`/
`controladoNome` — barra do chefe continua sendo a do Cavaleiro,
morte/drop do fantoche vão com `boss:false` — cavalo, ilusao
nome/skin/arma/nivel/t) e o
snapshot leva `dados.puzzle` (tipo/resolvido/placas/alavancas/runas);
convidado puxando alavanca manda `acao:"puzzle"` pro host aplicar;
intenção de dano leva `dados.magia` pro aprendizado por jogador.
Rolagem do Cavaleiro: estado `cavRolando` + `cav.rolando` no snapshot
(invencível rolando — convidado nem manda intenção de dano; host
descarta golpe, gelo, medo e Prisão nele). Levantar aprendido por
jogador: `cav.levantarAprendido` (token→nome) no snapshot, cadáver
dele leva `levantarBloqueados` (tokens), e convidado que levanta um
cadáver na luta manda `acao:"levantouServo"` pro host registrar —
o Levantar daquele jogador não funciona mais no Cavaleiro; o do
companheiro continua valendo. Magia Prisão (nível 201+): ação
`magia` leva `dados.tempo`/`alvoIdx`/`alvoServoId`/`alvoDuelProxy`;
host aplica a jaula no inimigo (chefe resiste, tempo curto),
oponente de duelo aplica em si/no servo; snapshot do inimigo leva
`prisaoT`/`prisaoImuneT` pra jaula e contador aparecerem pro time.
snapshot, o inimigo Rei leva `reiNivel`, `dmg`, `avaliacaoUsos`,
`avaliacaoLiberados`, `pressaoNivel` e `avaliacao`
(`{ fase: "avaliando"|"bonus", t, alvoNome, alvoNivel, uso, criterio:
"dano"|"forte", bonus, escudo, escudoMax }`
ou `null` — escudo é o temporário do Avaliar: 15% da vida máxima do
avaliado, absorve antes da vida e some na expiração; Avaliar tem até
3 usos por luta: o 1º cedo, o 2º e o 3º liberados sob pressão — vida
cruzando 70%/40% ou perdendo 10% da vida em 12s — e o 2º uso sempre
escolhe o jogador mais forte do time, maior nível) e os
cadáveres levam `reiNivel`/`indomavel`; a rajada de vento do Rei vai como
`acao:"rajadaRei"` com `dados { cena, sala, x, y, r }` (cada convidado
empurra o próprio corpo) e o efeito `vento` entra nos efeitos do
snapshot. Intenção de dano (`dano`) marca `dados.deServo` quando o
golpe foi de servo — dano de servo não conta na avaliação do Rei. A
vida máxima de cada jogador viaja no fim do campo `anim` da presença
(`a-<arma>-<nivelArma>-<vidaPct>-<golpe>-<andando>-<rolando>-<conjurando>-<vidaMax>-<prisaoT>`;
cliente antigo ignora o sufixo) — é ela que o host usa pra calcular o
escudo de quem o Rei escolheu avaliar. `prisaoT` (Caio, 2026-12-21) é
os segundos restantes da Prisão em quem manda a presença — sem isso
a gaiola da magia Prisão só aparecia pra quem estava preso, nunca pra
quem olhava de fora (time ou oponente de duelo).
{ "type": "membroSaiu", "token": "bia", "nome": "Bia", "instanciaId": "inst_ab12cd",
  "motivo": "saiu|desconectou" }
{ "type": "host", "instanciaId": "inst_ab12cd", "hostToken": "bia", "voceHost": true }
```

`seed` (uint32) é a mesma pra todos da instância: o cliente gera a
masmorra deterministicamente a partir dela. `puxadoPor` é o token de quem
usou o portal (`null` pra quem usou/reentrou). Se o host sai ou
desconecta, o membro **vivo** mais antigo assume (`host` pra todos; o
novo host passa a simular e transmitir o snapshot). O mesmo vale se o
host **morrer** em time: ele vira espectador e o bastão passa na hora
pra um vivo (ver relay abaixo).

Erros: `destino_invalido`, `ja_em_instancia` (volta ao lobby antes de
usar outro portal).

### Relay dentro da instância

Só membros da instância mandam/recebem. Toda mensagem entregue ganha
`de`, `nome`, `instanciaId` e `servidorEm` carimbados pelo servidor.
`dados` é um objeto livre do cliente (o servidor não interpreta).

| Cliente → servidor | Quem pode | Quem recebe |
|---|---|---|
| `{ "type": "snapshot", "tick": 123, "inimigos": [ ...até 200 ], "boss": { ... }|null, "dados": {} }` | só o host | outros membros |
| `{ "type": "drop", "drop": { ... }, "dados": {} }` | só o host | outros membros |
| `{ "type": "inimigoMorto", "inimigoId": "e1", "dados": {} }` | só o host | outros membros |
| `{ "type": "dano", "alvoId": "e1", "quantidade": 25, "dados": {} }` | qualquer membro | membro → **host**; host → outros membros |
| `{ "type": "acao", "acao": "magia", "dados": {} }` | qualquer membro | outros membros |
| `{ "type": "evento", "evento": "pegarDrop", "para": "host", "dados": {} }` | qualquer membro | `para:"host"` → host (se você é o host, vai pros membros); sem `para` ou `"todos"` → outros membros |
| `{ "type": "morte", "dados": { "cena": "demonio", "sala": 2, "espectando": true, "causa": "Rei Demônio" } }` | qualquer membro | outros membros; presença marca `morto: true` |
| `{ "type": "respawn", "x": 50, "y": 60, "dados": {} }` | qualquer membro | outros membros; presença marca `morto: false` e atualiza posição |

Modelo de jogo sugerido: host simula inimigos/boss e manda `snapshot` a
10–20 Hz; membros renderizam inimigos pelo snapshot, mandam `dano` pro
host quando acertam, `acao` pros outros verem o golpe/magia; host anuncia
`drop`/`inimigoMorto` e o próximo snapshot confirma o estado.

**Morte e modo espectador:** `morte` marca `morto: true` na presença e
no estado do time, e carrega `dados.causa` (nome do que matou, pra
placa de derrota e pro aviso aos companheiros, que veem o corpo
tombado onde caiu). Quem morre vê primeiro a **placa de derrota**
(causa, loot no baú onde caiu, servos caídos na ida); em time com
aliado vivo, escolhe **espectar o time** (câmera num companheiro,
trocar de aliado, voltar pra base quando quiser pelo botão) ou
voltar pra base direto. Solo, placa e volta pra base. **Time inteiro
caído = derrota pra todos**: quem já espectava também vê a placa, com
botão pra base — ninguém é jogado pro lobby sem ver o relato. Morto **não manda**
relay de combate (`snapshot`/`drop`/`inimigoMorto`/`dano`/`acao`/
`evento` são recusados com erro `morto`) — só `morte`/`respawn`. Se o
host morre e há membro vivo, o servidor passa o bastão na hora pro
vivo mais antigo (`host` pra todos, inclusive o espectador). Sem
ninguém vivo, o bastão não muda. Renascer no lobby = `respawn` +
`sairInstancia` (depois o portal reentra na mesma ida, se ela ainda
existir).

**Exceção do lobby:** fora de instância/duelo, `acao` com
`acao:"visual"`, `acao:"magia"` ou `acao:"tropa"` e
`dados.cena:"lobby"` é entregue
(carimbada com `de`/`nome`/`servidorEm`, sem `instanciaId`) a quem
está no lobby — é o visual de magia/golpe lançado no lobby e o
momento cinema de guardar/chamar a tropa (`dados:{cena,sala,x,y,
chamando}`), sem dano nem colisão do outro lado. Na instância, a
mesma `acao:"tropa"` anda pelo relay normal. Qualquer outro relay
fora de instância continua recusado.

Erros de relay: `sem_instancia` (fora de instância), `nao_host`
(snapshot/drop/inimigoMorto de quem não é host), `morto` (relay de
combate de quem já caiu), `tamanho` (payload acima do limite),
`mensagem_invalida` (forma errada).

### Duelo 1x1 (só no lobby)

Estado próprio no servidor, separado de instância: `duelos`, convites
com TTL de 30s (`RPG_DUELO_TTL_MS`) e cooldown anti-spam de 12s
(`RPG_DUELO_COOLDOWN_MS`), iguais aos de time. Presença de quem está na
arena: `sala:"duelo"` + `dueloId`; duelista só vê o oponente e o lobby
não vê duelistas. `/saude` inclui `duelos`.

Cliente → servidor:

```json
{"type":"conviteDuelo","para":"<token>"}
{"type":"conviteDueloResposta","de":"<token>","aceitar":true}
{"type":"sairDuelo"}
```

Servidor valida: online, não si mesmo, os dois fora de
instância/duelo, alvo sem convite pendente, cooldown — e revalida tudo
no aceite. Entrar num portal cancela convite de duelo pendente;
convite de time e portal são barrados pra quem está em duelo (erro
`em_duelo`).

Servidor → cliente:

```json
{"type":"conviteDuelo","de":"<token>","nome":"Ana","expiraEm":123}
{"type":"conviteDueloFim","motivo":"recusado|expirado|cancelado"}
{"type":"dueloInicio","dueloId":"d1","lado":"a","seed":123,
 "oponente":{"token":"bia","nome":"Bia","nivel":3,"skin":"classico"},
 "servidorEm":123,"comecaEm":456,"contagemMs":3000}
{"type":"dueloFim","dueloId":"d1","vencedor":"ana","vencedorNome":"Ana",
 "perdedor":"bia","perdedorNome":"Bia","voceVenceu":true,
 "motivo":"morte|desistiu|desconectou|tempo"}
```

`comecaEm` é o início sincronizado da luta (contagem 3-2-1-LUTEM,
`RPG_DUELO_CONTAGEM_MS`, padrão 3000ms): relay de `dano`/`acao`/`evento`
antes de `comecaEm - 150ms` é recusado com erro `contagem`.

Relay na arena: só `dano`, `acao`, `evento` e `morte` (snapshot/drop
recusados), payload máx. 16KB, dano clampado em 0..100000, servidor
carimba `de`/`nome`/`dueloId`/`servidorEm` e entrega só ao oponente.
Invocação de servo vai como `acao` com `acao:"invocarServo"` (apresentação
sincronizada) e os servos invocados como `acao` com `acao:"servos"`
(itens com `id` estável); dano em servo leva `alvoServo`. Fim decidido
pelo servidor e idempotente: `morte` declarada, `sairDuelo`
(desistiu), desconexão, ou teto de segurança de 30min
(`RPG_DUELO_MAX_MS`, motivo `tempo`). Erros do duelo: `em_duelo`,
`contagem`, `sem_duelo`, `voz_sem_canal`, `rede_sem_canal`.

### Call de voz (`voz`)

Áudio **não passa pelo servidor**. Ele só repassa a apresentação do
WebRTC entre dois jogadores, e **só** se forem do mesmo time ou os dois
duelistas do mesmo duelo:

```json
// cliente -> servidor
{ "type": "voz", "para": "<token>", "sinal": "oferta|resposta|ice",
  "dados": { "sdp": "..." } }
// servidor -> o outro jogador (de/nome carimbados: cliente não forja)
{ "type": "voz", "de": "<token>", "nome": "Fulano",
  "sinal": "oferta", "dados": { "sdp": "..." } }
```

Fora de time/duelo, alvo inexistente ou alvo = você mesmo:
`{ "type": "erro", "codigo": "voz_sem_canal" }`. Limite de tamanho igual
ao do relay (`RELAY_MAX_BYTES`).

O cliente abre a call sozinho ao entrar em time/duelo e fecha ao sair;
quem oferece é o token menor (senão os dois oferecem e a negociação se
atropela). Só STUN, sem TURN — rede que bloqueia P2P não conecta e o
cliente avisa.


### Servidor desta rede criado no navegador (`rede*`)

Chegou numa casa sem servidor instalado: um toque cria a **sala desta
rede** no navegador do anfitrião. Rede local é **opcional** — quem não
entra segue no lobby global e não enxerga a sala (nem é enxergado por
ela). O global só apresenta: guarda a lista de membros, escopa
presença/time/duelo/magia-de-lobby à sala e carimba a sinalização
WebRTC. Conta, progresso, time, portal e fim de duelo seguem no
global; presença de luta, snapshot, dano e ação andam **direto entre
os aparelhos** por data channel, com o relay do servidor como reserva
quando a rede bloqueia ligação direta (isolamento de clientes).

Descoberta: `GET /api/rede/procurar` (logado) devolve também
`salas: [{ id, anfitriao, anfitriaoToken, jogadores }]` — só salas
criadas da mesma saída pública (mesma Wi-Fi) de quem pergunta.

| Cliente → servidor | Efeito |
|---|---|
| `{ "type": "redeCriar" }` | cria a sala (só no lobby, fora de instância/duelo); você é o anfitrião |
| `{ "type": "redeEntrar", "id": "<redeId>" }` | entra na sala (mesma saída pública do anfitrião, teto 12) |
| `{ "type": "redeSair" }` | convidado volta ao global; anfitrião fecha a sala pra todos |
| `{ "type": "redeSinal", "para": "<token>", "sinal": "oferta\|resposta\|ice\|chama", "dados": { ... } }` | sinalização WebRTC, só entre membros da mesma sala |

Servidor → cliente:

```json
{ "type": "redeEstado",
  "rede": { "id": "rede_ab12cd", "anfitriaoToken": "caio",
            "anfitriaoNome": "Caio", "voceAnfitriao": false,
            "membros": [ { "token": "caio", "nome": "Caio" } ] } }
{ "type": "redeEstado", "rede": null }
{ "type": "redeFim", "motivo": "anfitriaoSaiu|anfitriaoCaiu",
  "anfitriaoNome": "Caio" }
{ "type": "redeSinal", "de": "<token>", "nome": "Fulano",
  "sinal": "oferta", "dados": { "sdp": "..." } }
```

Anfitrião desconecta: a sala fecha, convidados recebem `redeFim` +
`redeEstado` nulo e voltam ao lobby global — progresso sempre esteve
na conta, nada se perde. Sinalização fora da sala:
`{ "type": "erro", "codigo": "rede_sem_canal" }`.

Data channel (cliente ↔ cliente, sem servidor): malha entre membros,
token menor oferece. Canal `rapido` (sem ordem/retransmissão):
`presencaRede` (mesmo retrato da presença pública), `snapshot`,
`redePing`/`redePong`. Canal `seguro` (ordenado): `dano`, `acao`,
`evento`, `drop`, `inimigoMorto` — mesmo formato do relay, com
`de`/`nome`/`instanciaId`/`dueloId` do emissor e `dados._mid` único:
se a reserva pelo servidor entregar a mesma mensagem, o `_mid`
impede valer duas vezes. Só STUN, sem TURN (igual à call).

### Outros

```json
{ "type": "ping", "t": 123 }        // cliente -> servidor
{ "type": "pong", "t": 123, "servidorEm": 1730000000000 }
{ "type": "erro", "codigo": "limite", "mensagem": "texto PT-BR" }
{ "type": "aviso", "mensagem": "texto PT-BR (toast)" }
```

Códigos de `erro`: `sessao`, `outra_conexao`, `limite`, `tamanho`,
`mensagem_invalida`, `destino_invalido`, `ja_em_instancia`,
`sem_instancia`, `nao_host`, `morto`, `em_duelo`, `contagem`,
`sem_duelo`.
