/* ============================================================================
   RPG de Masmorras — camada ONLINE (cliente)
   ----------------------------------------------------------------------------
   O jogo offline (index.html) roda intacto: simulação local, resposta
   instantânea. Este arquivo, carregado depois dele, põe por cima:
     - tela de conta (entrar / criar conta) e sessão salva no aparelho;
     - perfil da conta: progresso (chaves do jogo + snapshot do herói)
       semeado antes do "ENTRAR NO LOBBY" e salvo com debounce;
     - presença no lobby/biblioteca/masmorra (ver os outros recrutas,
       placa com nome e nível, interpolação suave);
     - time por clique (convite com aceite/recusa, máx. 4) e portal que
       puxa o time pra mesma instância;
     - masmorra em grupo com HOST que simula: host transmite snapshot de
       inimigos/boss/projéteis/cadáveres/barris/baú/porta; convidado manda
       intenção de dano pro host e recebe o próprio dano por relay;
     - DUELO 1x1: cartão no lobby chama pra arena grande (1920x1200),
       contagem 3-2-1-LUTEM sincronizada pelo servidor (travado até o
       LUTEM), armas/magias de verdade via proxy do oponente + relay de
       dano, servos INVOCADOS na hora (máx. 5 na arena, escolha a dedo,
       animação sincronizada pros dois, invocador vulnerável conjurando;
       servo que cai na arena NÃO morre pra sempre), sem perder loot;
     - MODO ESPECTADOR: morreu em time na masmorra, assiste um aliado vivo
       (câmera nele, troca com clique/Tab/botões) até o último do time
       cair ou a ida acabar; baú da morte fica onde caiu; solo não muda;
     - reconexão com backoff sem travar o jogo local.
   Contrato com o servidor: PROTOCOLO.md (não inventa campo: presença só
   tem x/y/vx/vy/nivel/skin/ambiente/anim/direcao — arma, vida, golpe e
   rolamento viajam codificados no campo `anim`, ver onlCodAnim).
   Tudo dentro de uma IIFE com prefixo onl: variável de topo aqui dentro
   NÃO sobrescreve global do jogo. As funções do jogo são embrulhadas
   (monkey-patch) porque o script clássico resolve o nome na chamada.
   ============================================================================ */
(function(){
"use strict";

/* ---------------- estado da camada online ---------------- */
var onlSession = null;          /* token de sessão da conta */
var onlUsername = null;         /* nome da conta = nome do personagem */
var onlToken = null;            /* username em minúsculas (id no protocolo) */
var onlWs = null;
var onlConectado = false;
var onlJaConectou = false;      /* pra só avisar "voltou" depois de cair */
var onlFecharDeProposito = false;
var onlOutraConexao = false;    /* conta entrou em outro lugar: não reconecta */
var onlTentativa = 0;           /* backoff de reconexão */
var onlRelogin = false;         /* sessão expirou no meio do jogo */
var onlPerfilAplicado = false;  /* snapshot da conta já aplicado no herói */
var onlSnapshotConta = null;    /* snapshot do herói vindo do perfil */
var onlComecou = false;         /* jogador clicou ENTRAR NO LOBBY */
var onlMorto = false;
var onlEspectador = null;       /* {alvo:token} morto em time assistindo */
var onlMorteEmTime = false;     /* morte atual foi em time na mesma ida */
var onlCamEspectador = null;    /* {x,y,zoom} câmera suavizada do espectador */
var onlInstancia = null;        /* {id,destino,hostToken,voceHost,seed} */
var onlTime = { timeId:null, membros:[] };
var onlRemotos = {};            /* token -> presença remota interpolada */
var onlFantasmas = {};          /* token -> {nome, servos:[], vistoEm} */
var onlConvite = null;          /* convite recebido pendente */
var onlConviteDuelo = null;     /* chamado de duelo recebido pendente */
var onlDuelo = null;            /* {id,oponenteToken,oponenteNome,lado,
                                   comecaEmLocal,encerrado,morri,hpAntes,
                                   mortosNaArena,invocando} */
var onlInvocacoes = [];         /* animações de invocação em curso (minhas
                                   e do oponente, sincronizadas por relay) */
var onlUltimoNumeroContagem = null;
var onlCartaoToken = null;      /* jogador com o cartão-placa aberto */
var onlPendenteEntrar = null;   /* destino pra entrar quando sair do menu/intro */
var onlAplicandoRemoto = false; /* loadRoom vindo do host (não bloquear) */
var onlUltimoSnapshot = 0;
var onlTickSnapshot = 0;
var onlUltimaPresenca = "";
var onlUltimaPresencaEm = 0;
var onlUltimoServosEm = 0;
var onlUltimoServosN = -1;
var onlTickPerfil = 0;
var onlUltimaMagiaEm = 0;
var onlDanoCooldown = {};       /* host: "token:idx" -> quando pode bater de novo */
var onlMortesVistas = {};       /* convidado: "cena:sala:idx" já celebrado */
var onlBarrisMeus = {};        /* convidado: barril que eu quebrei não ressuscita */
var onlBauMeu = {};             /* convidado: baú que eu abri (loot de cada um) */
var onlCadaveresLevantados = {};/* convidado: cadáver que eu levantei não volta */
var onlUltimoAvisoPorta = 0;
var onlUltimoObjetivoEm = 0;
var onlSalvarTimer = null;
var onlUltimoSalvo = "";        /* JSON do último perfil salvo/conhecido */
var onlSalvando = false;
var onlSalvarPendente = false;
var onlUltimoDraw = 0;
/* servidor desta rede criado no navegador (Caio, 2026-12-20) */
var onlRede = null;            /* {id,anfitriaoToken,anfitriaoNome,voceAnfitriao,membros[]} */
var onlRedePares = {};         /* token -> {pc,rapido,seguro,pendentes,pronto,retryEm} */
var onlRedeVistos = {};        /* _mid -> quando (dedupe P2P x relay reserva) */
var onlRedePresencaEm = {};    /* token -> em da presença direta mais nova */
var onlRedeContador = 0;
var onlRedeEntrouEm = 0;
var onlRedeAvisouReserva = false;
var onlRedeLigacao = "sozinho"; /* sozinho|ligando|direta|reserva: estado REAL, nunca promessa */
var onlRedeTentativas = {};    /* token -> tentativas de fechar direto */
var onlRedeDiag = { enviados:{}, recebidos:{} }; /* diagnóstico sem segredo */

var ONL_SESSAO_KEY = "rpg-masmorras-sessao-v1";
/* Login lembrado (Caio, 2026-12-20): entrou uma vez neste servidor,
 * nas próximas já está dentro — inclusive abrindo direto o endereço
 * local outro dia, sem passar pelo global. O token fica neste
 * aparelho (por origem) e a sessão mora no banco do servidor com
 * validade longa que renova com o uso; "Sair" apaga os dois lados. */
function onlSalvarSessao(expiraEm){
  try{ localStorage.setItem(ONL_SESSAO_KEY, JSON.stringify({
    session:onlSession, username:onlUsername,
    expiraEm: expiraEm || null })); }catch(e){}
}
var ONL_DONO_KEY = "rpg-masmorras-dono-local-v1";
var ONL_CONTA_KEY = "rpg-masmorras-conta-v1"; /* snapshot do herói no perfil */
var ONL_SERVIDOR_KEY = "rpg-masmorras-servidor-v1";
/* Servidor do jogo x servidor LOCAL (Caio, 2026-12-20; UX refeita no
 * mesmo dia: "ao alternar pro server local ele pergunta o ip ao usuario,
 * o jogador vai ficar perdido"). Regra nova: ninguém precisa saber IP.
 *  - Página aberta pelo endereço local (IP da rede, nome .local ou
 *    localhost) JÁ É o servidor local: detectado sozinho, sem perguntar
 *    nada, e a tela mostra o endereço pros amigos da mesma Wi-Fi.
 *  - Na página oficial, o caminho principal é botão guiado (abrir o
 *    servidor local da última vez / seguir 2 passos). IP digitado só
 *    no "avançado", como último recurso, com ajuda de onde achar.
 *  - Trocar = navegar pro endereço do outro servidor (a conta é de
 *    cada um; sessão é por origem, então nada vaza entre eles). */
var ONL_URL_OFICIAL = "https://rpg.caiomultiversando.com.br";
function onlEhIpPrivado(host){
  var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host || "");
  if (!m) return false;
  var a = Number(m[1]), b = Number(m[2]);
  return a === 10 || a === 127 || (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127);
}
function onlPaginaEhLocal(){
  var h = String(location.hostname || "").toLowerCase();
  return h === "localhost" || h === "::1" || /\.local$/.test(h) ||
    onlEhIpPrivado(h);
}
var onlServidor = { modo:"oficial", endereco:"", detectado:false };
try{
  var cfgSalva = JSON.parse(localStorage.getItem(ONL_SERVIDOR_KEY) || "null");
  if (cfgSalva && cfgSalva.endereco)
    onlServidor.endereco = String(cfgSalva.endereco);
  if (cfgSalva && cfgSalva.modo === "local" && cfgSalva.endereco)
    onlServidor.modo = "local";
}catch(e){}
if (onlPaginaEhLocal()){
  /* abriu pelo endereço local: o servidor é este mesmo, sem pergunta */
  onlServidor = { modo:"local", endereco:location.host, detectado:true };
  try{ localStorage.setItem(ONL_SERVIDOR_KEY,
    JSON.stringify({ modo:"oficial", endereco:location.host })); }catch(e){}
}
function onlNormalizarEndereco(txt){
  var e = String(txt || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(e)) return null;
  if (e.indexOf(":") < 0) e += ":8090"; /* porta padrão do servidor */
  var porta = Number(e.split(":")[1]);
  if (!(porta > 0 && porta < 65536)) return null;
  return e;
}
function onlBaseHttp(){
  return (onlServidor.modo === "local" && !onlServidor.detectado)
    ? "http://" + onlServidor.endereco : "";
}
function onlBaseWs(){
  if (onlServidor.modo === "local" && !onlServidor.detectado)
    return "ws://" + onlServidor.endereco;
  var proto = location.protocol === "https:" ? "wss:" : "ws:";
  return proto + "//" + location.host;
}
window.__onlServidor = { modo:onlServidor.modo, endereco:onlServidor.endereco,
                         detectado:!!onlServidor.detectado, base:onlBaseHttp() };
var ONL_AJUDA_LOCAL = "Confere: 1) este aparelho está na mesma rede " +
  "Wi-Fi do computador que roda o jogo; 2) o jogo está aberto/rodando " +
  "lá; 3) o endereço é o que aparece na tela dele (login ou pause).";
/* Login que viaja junto (Caio, 2026-12-20): trocar de servidor já
 * entra logado, sem digitar senha de novo. O passe de uso único vem
 * no fragmento da URL (#entrar=...), que não vai pra servidor nem
 * pra log; lê, apaga da barra de endereço na hora e guarda só em
 * memória até o boot trocar ele por sessão. */
var onlTicketEntrada = null;
try{
  var mTicket = /[#&]entrar=([0-9a-f]{64})/.exec(location.hash || "");
  if (mTicket){
    var mNome = /[#&]u=([^&]+)/.exec(location.hash || "");
    onlTicketEntrada = { ticket:mTicket[1],
      username:mNome ? decodeURIComponent(mNome[1]) : "" };
    history.replaceState(null, "", location.pathname + location.search);
  }
}catch(e){}
/* Tela de transição da troca de servidor (Caio, 2026-12-20): avisar
 * o jogador que vai mudar de página, nunca pegar de surpresa. Mostra
 * pra onde ele está indo, fica tempo suficiente pra ler (~1,5 s) com
 * animação leve, e só então navega — já logado. Vale pra modal,
 * convite e botão de procurar: todos passam por onlNavegarComLogin.
 * O passe é pedido em paralelo, então a espera não soma com a rede. */
var ONL_TRANSICAO_MS = 1500;
var onlTransicionando = false;
function onlMostrarTransicao(destino, opcoes){
  opcoes = opcoes || {};
  var proGlobal = typeof opcoes.proGlobal === "boolean" ? opcoes.proGlobal
    : destino.indexOf(ONL_URL_OFICIAL) === 0;
  var el = document.getElementById("onlTransicao");
  if (!el) return Date.now();
  var titulo = document.getElementById("onlTransicaoTitulo");
  var sub = document.getElementById("onlTransicaoSub");
  if (titulo) titulo.textContent = opcoes.titulo || (proGlobal
    ? "Voltando pro mundo lá fora…"
    : "Indo pra mesma rede que seus amigos…");
  if (sub) sub.textContent = opcoes.sub || (proGlobal
    ? "Trocando de página já logado, recruta — o que você ganhou " +
      "aqui vai junto."
    : "Trocando de página já logado, recruta — teu progresso, teus " +
      "servos e teu ouro vão junto.");
  el.hidden = false;
  /* reinicia a animação de entrada mesmo se já estava visível */
  el.classList.remove("onl-transicao-entra");
  void el.offsetWidth;
  el.classList.add("onl-transicao-entra");
  window.__onlTransicao = { destino:destino, proGlobal:proGlobal,
                            mostradaEm:Date.now() };
  return Date.now();
}
function onlEsconderTransicao(){
  var el = document.getElementById("onlTransicao");
  if (el) el.hidden = true;
  onlTransicionando = false;
}
/* Transição da sala desta rede (Caio, 2026-12-20): criar/entrar na
 * sala do navegador NÃO muda de página — sem a placa, o jogador
 * clicava, o modal continuava aberto mostrando só FECHAR e parecia
 * que nada tinha acontecido ("cadê o botão que redireciona?"). A
 * mesma placa da troca de página agora leva o jogador pra dentro:
 * mostra pra onde vai, o pedido anda em paralelo, e quando o estado
 * da sala confirma a chegada a placa sai, o modal fecha e ele cai
 * no lobby já dentro. Voltar pro servidor do jogo (global) é o
 * caminho inverso, com a placa avisando igual. Se o servidor
 * recusar (aviso antes da chegada), a placa sai na hora e o motivo
 * aparece — nunca placa presa nem erro mudo. */
var onlRedeTransicao = null; /* {proRede,desde,chegou,msg,timer} */
function onlIniciarTransicaoSala(proRede){
  if (onlRedeTransicao || onlTransicionando) return false;
  var desde = onlMostrarTransicao(proRede ? "rede" : ONL_URL_OFICIAL + "/", {
    proGlobal:!proRede,
    titulo:proRede ? "Indo pra mesma rede que seus amigos…"
                   : "Voltando pro mundo lá fora…",
    sub:proRede
      ? "Entrando no servidor desta rede já logado, recruta — teu " +
        "progresso, teus servos e teu ouro vão junto."
      : "Voltando pro servidor do jogo (global) já logado, recruta " +
        "— o que você ganhou aqui vai junto." });
  onlRedeTransicao = { proRede:proRede, desde:desde, chegou:false,
    msg:null, timer:setTimeout(function(){
      /* rede não respondeu: sai da placa e avisa, sem beco */
      onlCancelarTransicaoSala("A troca demorou demais, recruta. " +
        "Você segue onde estava — toca de novo pra tentar.");
    }, 6000) };
  return true;
}
function onlChegouTransicaoSala(msg){
  var t = onlRedeTransicao;
  if (!t || t.chegou) return false;
  t.chegou = true;
  t.msg = msg || null;
  var espera = Math.max(0, ONL_TRANSICAO_MS - (Date.now() - t.desde));
  setTimeout(function(){
    if (onlRedeTransicao !== t) return;
    clearTimeout(t.timer);
    onlRedeTransicao = null;
    onlEsconderTransicao();
    if (typeof onlModalServEl !== "undefined" && onlModalServEl)
      onlModalServEl.hidden = true;
    /* chegou: cai no lobby, não de volta num modal/pause aberto */
    if ((state === "paused" || state === "panel") &&
        (scene === "lobby" || scene === "biblioteca") &&
        typeof closeToGame === "function") closeToGame();
    if (t.msg) onlToast(t.msg, "#7ee787");
  }, espera);
  return true;
}
function onlCancelarTransicaoSala(msg){
  var t = onlRedeTransicao;
  if (!t) return;
  clearTimeout(t.timer);
  onlRedeTransicao = null;
  onlEsconderTransicao();
  if (msg) onlToast(msg, "#ffb03a");
}
function onlNavegarAposTransicao(destino, desde){
  var espera = Math.max(0, ONL_TRANSICAO_MS - (Date.now() - desde));
  setTimeout(function(){ location.href = destino; }, espera);
}
function onlNavegarComLogin(destino, avisar){
  if (onlTransicionando) return; /* já trocando: clique repetido ignora */
  onlTransicionando = true;
  var desde = onlMostrarTransicao(destino);
  if (!onlSession){ onlNavegarAposTransicao(destino, desde); return; }
  if (window.__onlIrSemLogin === destino){
    window.__onlIrSemLogin = null;
    onlNavegarAposTransicao(destino, desde);
    return;
  }
  onlFetch("/api/ticket/emitir", { method:"POST", corpo:{} })
    .then(function(r){
      if (r.dados && r.dados.ok && r.dados.ticket){
        onlNavegarAposTransicao(destino + "#entrar=" + r.dados.ticket +
          "&u=" + encodeURIComponent(r.dados.username || onlUsername || ""),
          desde);
        return;
      }
      onlEsconderTransicao();
      window.__onlIrSemLogin = destino;
      if (avisar) avisar((r.dados && r.dados.erro) ||
        "Não consegui preparar teu login pra levar junto, recruta. " +
        "Toca de novo pra ir mesmo assim e entrar com tua senha lá.");
    })
    .catch(function(){
      onlEsconderTransicao();
      window.__onlIrSemLogin = destino;
      if (avisar) avisar("Não consegui preparar teu login pra levar " +
        "junto, recruta. Toca de novo pra ir mesmo assim e entrar " +
        "com tua senha lá.");
    });
}
function onlAbrirServidorLocal(endereco, avisar, confirmarAntes){
  var norm = onlNormalizarEndereco(endereco);
  if (!norm){
    if (avisar) avisar("Esse endereço não parece certo, recruta. Ele " +
      "aparece na tela do computador que está rodando o jogo — copia " +
      "de lá, ex.: 192.168.0.10:8090.");
    return false;
  }
  if (norm === location.host){
    if (avisar) avisar("Você já está nesse servidor local, recruta.");
    return true;
  }
  try{ localStorage.setItem(ONL_SERVIDOR_KEY,
    JSON.stringify({ modo:"oficial", endereco:norm })); }catch(e){}
  var destino = "http://" + norm + "/";
  if (confirmarAntes && window.__onlConfirmarLocal !== norm){
    /* endereço digitado à mão pode estar errado e a navegação pra um
       endereço morto não tem como avisar depois: primeiro mostra o
       que conferir, o segundo toque abre */
    window.__onlConfirmarLocal = norm;
    if (avisar) avisar("Vou abrir http://" + norm + "/ — se a página " +
      "não carregar, volta aqui. " + ONL_AJUDA_LOCAL +
      " Toca de novo pra abrir.");
    return true;
  }
  if (location.protocol === "https:" || !onlPaginaEhLocal()){
    /* página oficial (https ou domínio público) não pode nem testar
       servidor da rede de casa — o navegador bloqueia a sondagem.
       Navegar direto é o único caminho, e lá a detecção automática
       assume sem perguntar nada. */
    onlNavegarComLogin(destino, avisar);
    return true;
  }
  if (avisar) avisar("Procurando o servidor local em " + norm + "…");
  var ctrl = ("AbortController" in window) ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function(){ ctrl.abort(); }, 4000) : null;
  fetch(destino + "saude", ctrl ? { signal:ctrl.signal } : {})
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (timer) clearTimeout(timer);
      if (d && d.ok) onlNavegarComLogin(destino, avisar);
      else if (avisar) avisar("Achei algo em " + norm + ", mas não é " +
        "o servidor do jogo. " + ONL_AJUDA_LOCAL);
    })
    .catch(function(){
      if (timer) clearTimeout(timer);
      if (avisar) avisar("Não achei o servidor local em " + norm +
        ". " + ONL_AJUDA_LOCAL);
    });
  return true;
}
function onlAplicarServidor(modo, endereco, avisar){
  if (modo === "local") return onlAbrirServidorLocal(endereco, avisar);
  try{ localStorage.setItem(ONL_SERVIDOR_KEY,
    JSON.stringify({ modo:"oficial", endereco:onlServidor.endereco || "" })); }catch(e){}
  if (onlServidor.detectado){
    /* volta pro global já logado: passe emitido aqui, registrado lá */
    onlNavegarComLogin(ONL_URL_OFICIAL + "/", avisar);
    return true;
  }
  try{ localStorage.removeItem(ONL_SESSAO_KEY); }catch(e){}
  /* recarregar também é mudar de página: avisa antes, sem surpresa */
  if (onlTransicionando) return true;
  onlTransicionando = true;
  var desde = onlMostrarTransicao(ONL_URL_OFICIAL + "/");
  setTimeout(function(){ location.reload(); },
    Math.max(0, ONL_TRANSICAO_MS - (Date.now() - desde)));
  return true;
}
/* Resgate quando o servidor local some (Caio, 2026-12-20: saiu da
 * Wi-Fi de casa e o endereço velho virou página morta). O jogo se
 * adapta à rede onde o jogador está AGORA: se o servidor desta rede
 * não responde mais, oferece voltar pro mundo lá fora num toque.
 * Tenta levar o login com passe; se o servidor local já era (nem o
 * passe sai), navega mesmo assim — no oficial o login lembrado
 * entra sozinho, e o progresso já sincronizou dos dois lados. */
function onlVoltarProGlobalResgate(){
  if (onlTransicionando) return;
  onlTransicionando = true;
  var destino = ONL_URL_OFICIAL + "/";
  var desde = onlMostrarTransicao(destino);
  try{ onlSalvarAgora({ keepalive:true }).catch(function(){}); }catch(e){}
  var foi = false;
  function ir(url){
    if (foi) return; foi = true;
    onlNavegarAposTransicao(url, desde);
  }
  setTimeout(function(){ ir(destino); }, 2500);
  if (!onlSession){ ir(destino); return; }
  onlFetch("/api/ticket/emitir", { method:"POST", corpo:{} })
    .then(function(r){
      if (r.dados && r.dados.ok && r.dados.ticket)
        ir(destino + "#entrar=" + r.dados.ticket + "&u=" +
           encodeURIComponent(r.dados.username || onlUsername || ""));
      else ir(destino);
    }).catch(function(){ ir(destino); });
}
/* chaves que o jogo offline guarda no localStorage (ver index.html) */
var ONL_CHAVES_PROGRESSO = [
  "rpg-masmorras-progressao-v1", "rpg-masmorras-servos-v1",
  "rpg-masmorras-ordens-exercito-v1", "rpg-masmorras-servos-caidos-v1",
  "rpg-masmorras-livros-lidos", "rpg-masmorras-abertura-vista",
  "rpg-masmorras-esquadrao-v1", "rpg-masmorras-cavaleiro-memoria-v1"
];
/* preferências do aparelho: salvam na conta, mas só semeiam se o aparelho
   ainda não tem as suas (layout de toque de celular não vai pro PC) */
var ONL_CHAVES_APARELHO = [
  "rpg-masmorras-controles-touch-v1", "rpg-masmorras-teclas-v1",
  "rpg-masmorras-mouse-v1", "rpg-masmorras-agarrar-segurar-v1",
  "rpg-masmorras-aparelho-v1"
];
var ONL_DESTINO_POR_CENA = { arena:"gladiador", dragao:"dragao",
                             noite:"furia", demonio:"demonio",
                             cavaleiro:"cavaleiro",
                             biblioteca:"biblioteca" };
var ONL_CENA_POR_DESTINO = { gladiador:"arena", dragao:"dragao",
                             furia:"noite", demonio:"demonio",
                             cavaleiro:"cavaleiro",
                             biblioteca:"biblioteca" };

function onlAgora(){ return Date.now(); }
function onlClamp(v,a,b){ return v<a?a:(v>b?b:v); }
function onlNum(v, padrao){ v = Number(v); return isFinite(v) ? v : padrao; }
function onlR1(v){ return Math.round(v*10)/10; }
function onlEsc(s){ return String(s == null ? "" : s).replace(/[&<>"]/g, function(c){
  return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]; }); }
function onlEhMasmorra(){ return scene==="arena"||scene==="dragao"||scene==="noite"||scene==="demonio"||scene==="cavaleiro"; }
function onlAmbiente(){
  if (scene === "lobby") return "lobby";
  if (scene === "biblioteca") return "biblioteca";
  if (scene === "duelo") return "duelo";
  return scene + ":" + roomIdx;
}
function onlDueloTravado(){
  /* contagem regressiva ou já caí/encerrado: ninguém anda/ataca/invoca */
  return !!(onlDuelo && (onlDuelo.morri || onlDuelo.encerrado ||
            Date.now() < onlDuelo.comecaEmLocal));
}
function onlHostAtivo(){
  return !!(onlInstancia && onlInstancia.voceHost && onlConectado);
}
function onlConvidadoAtivo(){
  /* convidado só obedece o snapshot com a conexão viva: caiu, o jogo
     local volta a simular sozinho em vez de congelar os monstros */
  return !!(onlInstancia && !onlInstancia.voceHost && onlConectado && onlEhMasmorra());
}
function onlEnviar(obj){
  /* Na sala desta rede, o tráfego de luta anda DIRETO entre os
   * aparelhos (WebRTC na Wi-Fi). O relay do global vira reserva:
   * só entra se algum destinatário estiver sem ligação direta
   * (isolamento de clientes, navegador sem WebRTC) — e o _mid
   * impede a mesma mensagem de valer duas vezes. Controle (time,
   * portal, duelo, morte) continua pelo servidor, que é quem decide. */
  if (onlRede && obj && onlRedeEhRelay(obj.type)){
    obj = Object.assign({}, obj, {
      dados:Object.assign({}, obj.dados || {},
        { _mid:onlToken + ":" + (++onlRedeContador) + ":" +
               Math.random().toString(36).slice(2, 8) }) });
    var destinos = onlRedeDestinatarios(obj);
    var faltou = !destinos.length;
    var envelope = Object.assign({}, obj, { de:onlToken, nome:onlUsername,
      servidorEm:Date.now() });
    if (onlInstancia) envelope.instanciaId = onlInstancia.id;
    if (onlDuelo) envelope.dueloId = onlDuelo.id;
    destinos.forEach(function(token){
      if (!onlRedeMandar(token, envelope, obj.type === "snapshot"))
        faltou = true;
    });
    if (!faltou) return true;
    /* faltou alguém: manda também pelo servidor (ele entrega pra
       todos os de direito; quem já recebeu direto ignora pelo _mid) */
  }
  if (!onlWs || onlWs.readyState !== 1) return false;
  try{ onlWs.send(JSON.stringify(obj)); return true; }catch(e){ return false; }
}
function onlToast(msg, cor){ if (typeof toast === "function") toast(msg, cor || "#ffb03a"); }

/* Rei Demônio evolui por pessoa que entra (servidor guarda o nível).
 * Anúncio com debounce: time de 4 sobe 4 passinhos, mas o jogador vê
 * um aviso só com o nível final, não quatro toasts empilhados. */
var onlReiAvisoTimer = null;
function onlAplicarReiNivel(nivel, anunciar){
  if (!nivel || typeof definirReiDemonio !== "function") return;
  var antes = reiDemonioNivel;
  definirReiDemonio(nivel, null, false);
  if (!anunciar) return;
  if (onlReiAvisoTimer) clearTimeout(onlReiAvisoTimer);
  onlReiAvisoTimer = setTimeout(function(){
    onlReiAvisoTimer = null;
    if (scene !== "demonio") return;
    onlToast(reiDemonioNivel > antes
      ? "O Rei Demônio evoluiu: nível " + reiDemonioNivel +
        ", recruta. Cada pessoa que entra no salão dele conta um passinho."
      : "Rei Demônio nível " + reiDemonioNivel + " esperando no trono.",
      "#ff8a7a");
  }, 900);
}
function onlBuscarReiDemonio(){
  onlFetch("/api/rei-demonio", {}).then(function(r){
    if (r.dados && r.dados.rei)
      definirReiDemonio(r.dados.rei.nivel, r.dados.rei.entradas, false);
  }).catch(function(){ /* portal mostra o último nível conhecido */ });
}
window.__onlJogadoresNaLuta = function(){
  var lista = [{ token:"local", nome:player ? player.name : "Recruta",
                 nivel:player ? (player.level || 1) : 1,
                 vidaMax:player ? Math.round(player.maxHp || 120) : 120,
                 dano:(player && typeof weapon === "function")
                   ? Math.round(weapon().dmg * (player.dmgMult || 1)) : 20,
                 velocidade:player ? Math.round(player.speed || 242) : 242,
                 skin:player ? player.skin : "padrao",
                 arma:player ? player.weapon : "treino",
                 x:player ? player.x : 0, y:player ? player.y : 0 }];
  if (onlInstancia)
    Object.keys(onlRemotos).forEach(function(token){
      var r = onlRemotos[token];
      if (r.instanciaId === onlInstancia.id && !r.morto)
        /* arma e velocidade do remoto não viajam no protocolo: estimado
         * pelo nível, mesma lógica aproximada que já existia pra vida */
        lista.push({ token:token, nome:r.nome || "Recruta",
                     nivel:r.nivel || 1,
                     vidaMax:r.vidaMax ||
                       Math.round(120 + 8 * Math.max(0, (r.nivel || 1) - 1)),
                     dano:Math.round(20 + 3 * Math.max(0, (r.nivel || 1) - 1)),
                     velocidade:242, skin:r.skin || "padrao",
                     arma:r.arma || "treino", x:r.tx, y:r.ty });
    });
  return lista;
};
window.__onlPosicoesNaSala = function(){
  var lista = [];
  if (!onlInstancia) return lista;
  Object.keys(onlRemotos).forEach(function(token){
    var r = onlRemotos[token];
    if (r.instanciaId === onlInstancia.id && !r.morto)
      lista.push({ x:r.tx, y:r.ty, r:20 });
  });
  return lista;
};
window.__onlPuzzleAlavanca = function(idx){
  if (!onlConvidadoAtivo()) return false; /* host/solo resolve local */
  onlEnviar({ type:"acao", acao:"puzzle",
    dados:{ cena:scene, sala:roomIdx, alavanca:idx } });
  return true;
};
window.__onlVinculoIlusao = function(token, eco, nome, x, y){
  if (!onlHostAtivo() || !token || token === "local") return false;
  onlEnviar({ type:"acao", acao:"vinculoIlusao",
    dados:{ cena:scene, sala:roomIdx, alvoToken:token,
            quantidade:Math.max(1, Math.round(eco || 1)),
            nome:String(nome || "Recruta").slice(0, 24),
            x:onlR1(x || 0), y:onlR1(y || 0) } });
  return true;
};
window.__onlCavaleiroDominioGolpe = function(token, dano, nome, x, y){
  if (!onlHostAtivo() || !token || token === "local") return false;
  onlEnviar({ type:"acao", acao:"cavaleiroDominioGolpe",
    dados:{ cena:scene, sala:roomIdx, alvoToken:token,
            quantidade:Math.max(1, Math.round(dano || 1)),
            nome:String(nome || "Recruta").slice(0, 24),
            x:onlR1(x || 0), y:onlR1(y || 0) } });
  return true;
};
window.__onlRajadaRei = function(e, raio){
  if (!onlHostAtivo()) return;
  onlEnviar({ type:"acao", acao:"rajadaRei",
    dados:{ cena:scene, sala:roomIdx, x:onlR1(e.x), y:onlR1(e.y),
            r:raio } });
};

/* ---------------- movimento suave dos outros (Caio, 2026-12-20) ----------------
 * "mesmo o ping baixo os personagem pulam": o ping era inocente. A
 * posição desenhada perseguia o último pacote com suavização
 * exponencial e o dead reckoning nunca ligava — a idade era calculada
 * com performance.now() contra um vistoEm gravado com Date.now()
 * (relógios diferentes: idade sempre negativa, cortada pra 0). Alvo
 * parado entre pacotes + salto a cada pacote = andar aos pulos,
 * medido em simulação: deslocamento por frame variando ±23% em
 * combate e ±85% no lobby (ideal: constante).
 *
 * Agora cada entidade remota guarda um buffer de amostras com o
 * timestamp DO EMISSOR (`em`, Date.now() de quem mandou) e a tela
 * desenha um instante fixo no passado (atraso pequeno, proporcional
 * ao intervalo entre pacotes), interpolando entre as duas amostras
 * que cercam esse instante. Como o espaçamento entre amostras é o
 * do emissor (não o da chegada, que o jitter embaralha), a
 * velocidade desenhada é constante mesmo com pacote atrasado.
 * Sem amostra futura (pacote atrasou além do buffer), extrapola
 * pela velocidade relatada por no máximo 60 ms e para — nunca
 * dispara pra frente. Correção de rota nunca teleporta: a posição
 * desenhada alcança a calculada com velocidade extra limitada.
 * O próprio personagem não passa por aqui: zero atraso no input. */
function onlAmostra(ent, em, x, y, vx, vy){
  var chegada = performance.now();
  if (!isFinite(em) || em <= 0) em = Date.now(); /* cliente antigo: chegada vira carimbo */
  var buf = ent.onlAmostras || (ent.onlAmostras = []);
  var ultima = buf[buf.length - 1];
  if (ultima && em <= ultima.em) return; /* fora de ordem/duplicada */
  /* teleporte de verdade (portal/sala): buffer velho não desliza a tela */
  if (ultima && (Math.abs(x - ultima.x) > 240 || Math.abs(y - ultima.y) > 240)){
    buf.length = 0;
    ent.rx = x; ent.ry = y;
    if (ent.onlTx != null){ ent.x = x; ent.y = y; }
  }
  if (ultima){
    var intervalo = em - ultima.em;
    if (intervalo >= 16 && intervalo <= 1000)
      ent.onlIntervalo = ent.onlIntervalo
        ? ent.onlIntervalo * 0.7 + intervalo * 0.3 : intervalo;
  }
  buf.push({ em:em, x:x, y:y, vx:vx || 0, vy:vy || 0 });
  while (buf.length > 24) buf.shift();
  /* offset relógio do emissor -> meu performance.now(): o menor
   * trânsito observado é a melhor estimativa; sobe devagar pra
   * acompanhar deriva de relógio sem pular */
  var offset = chegada - em;
  if (ent.onlOffset == null || offset < ent.onlOffset) ent.onlOffset = offset;
  else ent.onlOffset += Math.min(2, (offset - ent.onlOffset) * 0.02);
}
function onlPosicaoSuave(ent, agoraPerf, dt){
  var buf = ent.onlAmostras;
  if (!buf || !buf.length || ent.onlOffset == null) return null;
  var atraso = onlClamp((ent.onlIntervalo || 66) * 1.7 + 50, 90, 320);
  var rt = agoraPerf - ent.onlOffset - atraso; /* instante desenhado, relógio do emissor */
  var a = null, b = null;
  for (var i = 0; i < buf.length; i++){
    if (buf[i].em <= rt) a = buf[i];
    else { b = buf[i]; break; }
  }
  var px, py;
  if (a && b){
    var f = (rt - a.em) / Math.max(1, b.em - a.em);
    px = a.x + (b.x - a.x) * f;
    py = a.y + (b.y - a.y) * f;
  } else if (a){
    var extra = Math.min(0.06, Math.max(0, (rt - a.em) / 1000));
    px = a.x + a.vx * extra;
    py = a.y + a.vy * extra;
  } else {
    px = b.x; py = b.y;
  }
  /* poda: amostra velha demais não volta a ser usada */
  while (buf.length > 2 && buf[1].em <= rt) buf.shift();
  /* sem pulo em correção: se a posição calculada divergir da
   * desenhada (extrapolou e a rota mudou), alcança com teto de
   * velocidade extra em vez de teleportar */
  var atualX = ent.onlTx != null ? ent.x : ent.rx;
  var atualY = ent.onlTx != null ? ent.y : ent.ry;
  if (atualX == null){ atualX = px; atualY = py; }
  var dx = px - atualX, dy = py - atualY;
  var dist = Math.hypot(dx, dy);
  var passoMax = 620 * Math.max(0.001, dt || 0.016);
  if (dist > passoMax && dist <= 240){
    px = atualX + dx / dist * passoMax;
    py = atualY + dy / dist * passoMax;
  }
  return { x:px, y:py };
}

/* ---------------- visual: placa de madeira, paleta do Tony ----------------
   Laranja do cabelo = ação, azul do moletom = secundário, pergaminho nos
   campos. Roxo NÃO é cor de UI aqui (só Fúria da Noite / Levantar Servo
   dentro do jogo). Sem emoji: texto e desenho CSS. */
var onlCss = [
".onl-conta{position:absolute;inset:0;z-index:70;display:grid;place-items:center;",
" padding:12px;background:rgba(16,10,6,.84)}",
".onl-conta[hidden]{display:none}",
".onl-placa{width:min(430px,94%);max-height:96%;overflow:auto;color:#f7ead2;",
" background:radial-gradient(circle at 15px 15px,#c9a24d 0 4px,#6e4f1c 5px 7px,transparent 8px),",
" radial-gradient(circle at calc(100% - 15px) 15px,#c9a24d 0 4px,#6e4f1c 5px 7px,transparent 8px),",
" radial-gradient(circle at 15px calc(100% - 15px),#c9a24d 0 4px,#6e4f1c 5px 7px,transparent 8px),",
" radial-gradient(circle at calc(100% - 15px) calc(100% - 15px),#c9a24d 0 4px,#6e4f1c 5px 7px,transparent 8px),",
" repeating-linear-gradient(0deg,rgba(0,0,0,.15) 0 2px,transparent 2px 46px),#3a2618;",
" border:3.5px solid #2a1a12;border-radius:8px 26px 10px 28px;",
" box-shadow:0 14px 0 rgba(0,0,0,.42);padding:20px 24px 18px;text-align:center}",
".onl-placa h1{font-family:'Luckiest Guy',Spectral,serif;font-weight:400;",
" font-size:clamp(24px,4.4vw,34px);line-height:1.05;margin:2px 0 6px;",
" color:#ffb03a;text-shadow:3px 3px 0 #2a1a12;transform:rotate(-1.1deg)}",
".onl-placa p{margin:0 auto 13px;font-size:15px;line-height:1.45;color:#ecd9b8;max-width:42ch}",
".onl-abas{display:flex;gap:8px;justify-content:center;margin:0 0 13px}",
".onl-aba{font-family:inherit;font-weight:800;font-size:15px;cursor:pointer;",
" color:#f7ead2;background:#5a3c20;border:2.5px solid #2a1a12;",
" border-radius:6px 16px 8px 18px;padding:9px 20px;min-height:44px;",
" box-shadow:0 4px 0 rgba(0,0,0,.4)}",
".onl-aba.on{background:#ff8a1f;color:#2a1a12}",
".onl-campo{display:block;text-align:left;margin:0 auto 10px;max-width:330px}",
".onl-campo span{display:block;font-weight:800;color:#ffb03a;font-size:14px;margin:0 0 4px 4px}",
".onl-campo input{width:100%;font-family:inherit;font-size:17px;font-weight:700;",
" color:#3a2a16;background:#f3e5c3;border:3px solid #2a1a12;",
" border-radius:6px 14px 8px 16px;padding:10px 14px;min-height:48px;outline:none}",
".onl-campo input:focus{border-color:#ff8a1f;background:#fff3d6}",
".onl-erro{display:none;max-width:340px;margin:0 auto 11px;background:#f3d2c4;",
" color:#6e1f10;border:2.5px solid #a53a2a;border-radius:5px 14px 6px 15px;",
" padding:8px 13px;font-weight:700;font-size:14.5px;line-height:1.4}",
".onl-erro.show{display:block}",
".onl-btn{font-family:'Luckiest Guy',Spectral,serif;font-size:18px;cursor:pointer;",
" color:#2a1a12;background:#ff8a1f;border:3px solid #2a1a12;border-radius:999px;",
" box-shadow:0 6px 0 #9a4a0a;padding:12px 34px;min-height:52px}",
".onl-btn:hover{background:#ffa03e}.onl-btn:active{transform:translateY(4px);box-shadow:0 2px 0 #9a4a0a}",
".onl-btn:disabled{opacity:.55;cursor:wait}",
".onl-btn.azul{background:#2f7de1;color:#fff8ec;box-shadow:0 6px 0 #173a6e}",
".onl-btn.azul:hover{background:#4a8fe8}",
".onl-btn.menor{font-size:15px;padding:8px 20px;min-height:44px}",
".onl-dica{font-size:13.5px;color:#c9ab7c;margin:11px auto 0}",
".onl-servidor{margin-top:14px;padding-top:12px;border-top:2px dashed rgba(201,171,124,.4)}",
".onl-servidor{text-align:center}",
".onl-servidor .onl-serv-status{font-weight:800;color:#ffb03a;font-size:15px;margin:0 auto 6px}",
".onl-servidor .onl-serv-explica{font-size:14px;color:#ecd9b8;line-height:1.45;margin:0 auto 10px;max-width:42ch}",
".onl-servidor .onl-serv-passos{text-align:left;font-size:14px;color:#ecd9b8;line-height:1.5;margin:0 auto 10px;max-width:42ch;padding-left:22px}",
".onl-servidor .onl-serv-endereco{display:block;font-weight:800;font-size:17px;color:#3a2a16;background:#f3e5c3;border:2.5px solid #2a1a12;border-radius:6px 14px 8px 16px;padding:10px 12px;margin:0 auto 10px;max-width:360px;word-break:break-all}",
".onl-servidor .onl-btn{margin:3px 4px}",
".onl-servidor details{margin:10px auto 0;max-width:360px;text-align:left}",
".onl-servidor summary{cursor:pointer;font-weight:800;color:#c9ab7c;font-size:13.5px;min-height:40px;display:flex;align-items:center}",
".onl-servidor .onl-serv-avancado .onl-dica{text-align:left}",
/* troca de servidor acessível no lobby (Caio, 2026-12-20): botão
   visível no HUD do lobby, modal claro — nada enterrado em pause */
".onl-serv-btn{font-family:inherit;cursor:pointer;min-height:44px;text-align:left}",
".onl-serv-btn .onl-serv-btn-txt{white-space:nowrap;color:#ffb03a}",
".onl-modal-serv{position:fixed;inset:0;z-index:65;display:grid;place-items:center;",
" padding:10px;background:rgba(16,10,6,.78)}",
".onl-modal-serv[hidden]{display:none}",
".onl-modal-serv .onl-placa{width:min(470px,96vw);max-height:calc(100dvh - 20px);overflow:auto}",
".onl-qr{display:block;margin:4px auto 8px;width:168px;height:168px;",
" background:#fff8e6;border:3px solid #2a1a12;border-radius:8px;padding:6px}",
".onl-qr[hidden]{display:none}",
".onl-modal-serv .onl-servidor{margin-top:4px;padding-top:0;border-top:0}",
".onl-modal-serv .onl-servidor .onl-btn{display:block;width:100%;max-width:400px;",
" margin:7px auto;min-height:52px;font-size:16px}",
".onl-modal-aviso{display:none;max-width:400px;margin:10px auto 0;background:#f3e5c3;",
" color:#3a2a16;border:2.5px solid #2a1a12;border-radius:5px 14px 6px 15px;",
" padding:9px 13px;font-weight:700;font-size:14.5px;line-height:1.45}",
".onl-modal-aviso.show{display:block}",
".onl-modal-fechar{margin-top:12px}",
/* transição de troca de servidor: tela cheia por cima de tudo (modal
   inclusive), placa no tom do jogo, animação leve de entrada */
".onl-transicao{position:fixed;inset:0;z-index:80;display:grid;place-items:center;",
" padding:16px;background:rgba(16,10,6,.97);text-align:center}",
".onl-transicao[hidden]{display:none}",
".onl-transicao-placa{width:min(520px,94vw);color:#3a2a16;background:#f3e5c3;",
" border:4px solid #2a1a12;border-radius:8px 30px 10px 32px;",
" box-shadow:0 14px 0 rgba(0,0,0,.45);padding:26px 28px 24px;transform:rotate(-1deg)}",
".onl-transicao h2{margin:0 0 8px;font-family:'Luckiest Guy',Spectral,serif;",
" font-weight:400;font-size:clamp(26px,5.4vw,40px);line-height:1.12;color:#6e3410}",
".onl-transicao p{margin:0;font-size:16px;font-weight:700;color:#5a4632;line-height:1.45}",
".onl-transicao-pontos{display:flex;gap:9px;justify-content:center;margin:18px 0 2px}",
".onl-transicao-pontos i{width:13px;height:13px;border-radius:50%;background:#ff8a1f;",
" border:2.5px solid #2a1a12;animation:onlTransicaoPula .9s ease-in-out infinite}",
".onl-transicao-pontos i:nth-child(2){animation-delay:.15s;background:#ffb03a}",
".onl-transicao-pontos i:nth-child(3){animation-delay:.3s;background:#57b84a}",
"@keyframes onlTransicaoPula{0%,100%{transform:translateY(0)}50%{transform:translateY(-9px)}}",
"@keyframes onlTransicaoEntra{from{opacity:0}to{opacity:1}}",
".onl-transicao-entra{animation:onlTransicaoEntra .18s ease-out}",
"@media (prefers-reduced-motion:reduce){",
" .onl-transicao-pontos i{animation:none}",
" .onl-transicao-entra{animation:none}",
"}",
"@media (orientation:landscape) and (max-height:540px){",
" .onl-modal-serv .onl-placa{padding:12px 18px}",
" .onl-modal-serv .onl-placa h1{font-size:22px}",
" .onl-modal-serv .onl-servidor .onl-btn{min-height:46px;font-size:14.5px;margin:5px auto}",
" .onl-serv-btn{min-height:40px}",
"}",
".onl-campo select{width:100%;min-height:48px;border-radius:10px;padding:10px 14px;",
" font:inherit;font-weight:700;color:#3a2a16;background:#f3e5c3;",
" border:2.5px solid #2a1a12;box-sizing:border-box}",
"/* HUD online: chip de conexão/conta + chip do time, sem cobrir o HUD do jogo */",
".onl-hud[hidden],.onl-chip[hidden]{display:none}",
/* --onl-hud-top vem do index.html: o topo do HUD do jogo muda de altura
   (em janela estreita o objetivo ganha uma linha própria), e o chip da
   conta tem que descer junto em vez de ficar por baixo dele */
".onl-hud{position:absolute;left:10px;top:var(--onl-hud-top,88px);z-index:7;display:flex;",
" flex-direction:column;gap:6px;align-items:flex-start;pointer-events:none}",
".onl-chip{pointer-events:auto;display:flex;align-items:center;gap:7px;",
" background:#3a2618;border:2.5px solid #2a1a12;border-radius:6px 14px 8px 16px;",
" box-shadow:0 4px 0 rgba(0,0,0,.4);color:#f7ead2;font-weight:700;",
" font-size:13.5px;padding:5px 11px;max-width:min(300px,62vw)}",
".onl-ponto{flex:0 0 auto;width:10px;height:10px;border-radius:50%;",
" background:#8a7a5e;border:2px solid #2a1a12}",
".onl-ponto.on{background:#57b84a}.onl-ponto.tentando{background:#ffb03a}",
".onl-chip .onl-quem{color:#ffb03a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
".onl-chip .onl-salvo{color:#c9ab7c;font-size:12px;white-space:nowrap}",
/* ping: número tabular pra não dançar a cada medida, e cor dizendo a
   verdade antes do número (verde joga, amarelo incomoda, vermelho atrapalha) */
".onl-ping{flex:0 0 auto;font-size:12px;font-weight:800;white-space:nowrap;",
" font-variant-numeric:tabular-nums;color:#8ad16f}",
".onl-ping[hidden]{display:none}",
".onl-ping.media{color:#ffb03a}",
".onl-ping.ruim{color:#ff8a7a}",
/* call: o botão É o aviso de estado. Mudo não pode ser discreto — o
   jogador precisa saber num relance se o time está ouvindo ele. */
".onl-voz{font-family:inherit;cursor:pointer;gap:8px;min-height:40px;text-align:left}",
".onl-voz[hidden]{display:none}",
".onl-voz .onl-voz-icone{flex:0 0 auto;width:17px;height:17px;display:block}",
".onl-voz .onl-voz-icone svg{width:17px;height:17px;display:block}",
".onl-voz .onl-voz-txt{white-space:nowrap}",
".onl-voz.falando{border-color:#57b84a;box-shadow:0 4px 0 rgba(0,0,0,.4),0 0 0 2px rgba(87,184,74,.5)}",
".onl-voz.falando .onl-voz-txt{color:#8ad16f}",
".onl-voz.mudo{background:#5a1f16;border-color:#2a1a12}",
".onl-voz.mudo .onl-voz-txt{color:#ff8a7a}",
".onl-voz.semmic .onl-voz-txt{color:#ffb03a}",
".onl-sair{font-family:inherit;font-weight:800;font-size:12.5px;cursor:pointer;",
" color:#f7ead2;background:#5a3c20;border:2px solid #2a1a12;border-radius:999px;",
" padding:3px 11px;min-height:30px}",
".onl-sair:hover{border-color:#ff8a1f}",
".onl-time{flex-direction:column;align-items:stretch;gap:3px;padding:6px 11px 8px}",
".onl-time-cab{display:flex;align-items:center;gap:8px;background:none;border:0;",
" color:#ffb03a;font-family:inherit;font-weight:800;font-size:13.5px;",
" cursor:pointer;padding:2px 0;text-align:left}",
".onl-time-lista{display:grid;gap:2px}",
".onl-time.fechado .onl-time-lista{display:none}",
".onl-membro{display:flex;justify-content:space-between;gap:12px;font-size:13px}",
".onl-membro b{color:#fff3d6}.onl-membro span{color:#c9ab7c}",
".onl-membro .onl-hosttag{color:#ffb03a;font-weight:800}",
"/* cartão-placa do jogador clicado + convite recebido */",
".onl-cartao{position:absolute;left:50%;bottom:86px;transform:translateX(-50%) rotate(-.6deg);",
" z-index:60;width:min(280px,88vw);text-align:center;color:#3a2a16;",
" background:#f3e5c3;border:3px solid #2a1a12;border-radius:5px 20px 7px 22px;",
" box-shadow:0 6px 0 rgba(0,0,0,.4);padding:12px 16px 13px}",
".onl-cartao[hidden]{display:none}",
".onl-cartao h3{margin:0 0 2px;font-family:'Luckiest Guy',Spectral,serif;",
" font-weight:400;font-size:21px;color:#6e3410}",
".onl-cartao p{margin:0 0 10px;font-size:14px;font-weight:700;color:#5a4632}",
".onl-cartao .onl-linha{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}",
".onl-convite{position:absolute;left:50%;top:64px;transform:translateX(-50%) rotate(-.6deg);",
" z-index:60;width:min(350px,92vw);text-align:center;color:#3a2a16;",
" background:#f3e5c3;border:3px solid #2a1a12;border-radius:5px 20px 7px 22px;",
" box-shadow:0 6px 0 rgba(0,0,0,.4);padding:11px 16px 13px;overflow:hidden}",
".onl-convite[hidden]{display:none}",
".onl-convite p{margin:0 0 9px;font-size:15px;font-weight:700;line-height:1.4}",
".onl-convite p b{color:#6e3410}",
".onl-convite .onl-linha{display:flex;gap:8px;justify-content:center}",
".onl-convite-barra{position:absolute;left:0;bottom:0;height:5px;width:100%;",
" background:#ff8a1f;transform-origin:0 50%}",
"/* modo espectador: placa no topo, botões de trocar aliado; sem controles",
"   de combate na tela (contexto: morto não ataca, não anda, só assiste) */",
".onl-espectador{position:absolute;left:50%;top:58px;transform:translateX(-50%) rotate(-.5deg);",
" z-index:12;width:min(430px,92vw);text-align:center;color:#3a2a16;",
" background:#f3e5c3;border:3px solid #2a1a12;border-radius:5px 20px 7px 22px;",
" box-shadow:0 6px 0 rgba(0,0,0,.4);padding:10px 16px 12px}",
".onl-espectador[hidden]{display:none}",
".onl-espectador h3{margin:0 0 2px;font-family:'Luckiest Guy',Spectral,serif;",
" font-weight:400;font-size:21px;color:#6e3410}",
".onl-espectador p{margin:0 0 9px;font-size:13.5px;font-weight:700;color:#5a4632;line-height:1.35}",
".onl-espectador .onl-linha{display:flex;gap:8px;justify-content:center;align-items:center}",
".onl-esp-btn{font-family:inherit;font-weight:800;font-size:14px;cursor:pointer;",
" color:#f7ead2;background:#2f7de1;border:2.5px solid #2a1a12;",
" border-radius:6px 14px 8px 16px;padding:8px 16px;min-height:44px;",
" box-shadow:0 4px 0 rgba(0,0,0,.4)}",
".onl-esp-btn:hover{background:#4a8fe8}",
".onl-esp-btn:disabled{opacity:.45;cursor:default}",
"body.onl-espectando .touch{display:none!important}",
"/* duelo: HUD da arena, contagem grande, banner de resultado, invocação */",
".onl-duelo-hud{position:absolute;left:50%;top:56px;transform:translateX(-50%);",
" z-index:11;display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:center",
" max-width:96vw}",
".onl-duelo-hud[hidden]{display:none}",
".onl-duelo-vs{background:#3a2618;border:2.5px solid #2a1a12;color:#ffe9a8;",
" border-radius:6px 14px 8px 16px;box-shadow:0 4px 0 rgba(0,0,0,.4);",
" font-weight:800;font-size:14px;padding:7px 14px;text-align:center}",
".onl-duelo-btn{font-family:'Luckiest Guy',Spectral,serif;font-size:15px;cursor:pointer;",
" color:#2a1a12;background:#b78cff;border:3px solid #2a1a12;border-radius:999px;",
" box-shadow:0 5px 0 #4a2a7a;padding:9px 20px;min-height:48px}",
".onl-duelo-btn:disabled{opacity:.5;cursor:default}",
".onl-duelo-btn.desistir{background:#f3e5c3;box-shadow:0 5px 0 #8a6c42;font-size:13px;min-height:44px}",
".onl-contagem{position:absolute;inset:0;z-index:14;display:grid;place-items:center;",
" pointer-events:none;text-align:center}",
".onl-contagem[hidden]{display:none}",
".onl-contagem b{font-family:'Luckiest Guy',Spectral,serif;font-weight:400;",
" font-size:clamp(72px,17vw,150px);color:#ffb03a;line-height:1;",
" text-shadow:5px 5px 0 #2a1a12,-2px -2px 0 #2a1a12;transform:rotate(-2deg)}",
".onl-contagem span{display:block;font-weight:800;font-size:clamp(15px,2.6vw,21px);",
" color:#fff3d6;text-shadow:2px 2px 0 #2a1a12;margin-top:6px}",
".onl-banner{position:absolute;left:50%;top:34%;transform:translate(-50%,-50%) rotate(-1.4deg);",
" z-index:15;width:min(520px,94vw);text-align:center;color:#3a2a16;pointer-events:none;",
" background:#f3e5c3;border:3.5px solid #2a1a12;border-radius:5px 24px 7px 26px;",
" box-shadow:0 8px 0 rgba(0,0,0,.45);padding:16px 22px 18px}",
".onl-banner[hidden]{display:none}",
".onl-banner h2{margin:0 0 4px;font-family:'Luckiest Guy',Spectral,serif;font-weight:400;",
" font-size:clamp(30px,6vw,46px);color:#6e3410;line-height:1.05}",
".onl-banner p{margin:0;font-size:15px;font-weight:700;color:#5a4632;line-height:1.4}",
"/* fim de duelo: resultado impossível de confundir, botão claro */",
".onl-fim-duelo{position:absolute;inset:0;z-index:18;display:grid;place-items:center;",
" padding:12px;background:rgba(14,8,4,.55)}",
".onl-fim-duelo[hidden]{display:none}",
".onl-fim-placa{width:min(560px,96vw);max-height:96%;overflow:auto;text-align:center;",
" color:#3a2a16;background:#f3e5c3;border:4px solid #2a1a12;",
" border-radius:8px 30px 10px 32px;box-shadow:0 14px 0 rgba(0,0,0,.45);",
" padding:20px 24px 22px;transform:rotate(-1deg)}",
".onl-fim-placa h2{margin:0;font-family:'Luckiest Guy',Spectral,serif;font-weight:400;",
" font-size:clamp(52px,11vw,84px);line-height:1;letter-spacing:.02em}",
".onl-fim-placa.vitoria h2{color:#b8860b;text-shadow:3px 3px 0 #2a1a12}",
".onl-fim-placa.derrota h2{color:#8a2a1e;text-shadow:3px 3px 0 rgba(42,26,18,.35)}",
".onl-fim-quem{margin:6px 0 2px;font-size:clamp(17px,3.4vw,22px);font-weight:900;color:#3a2a16}",
".onl-fim-motivo{margin:0 0 14px;font-size:15px;font-weight:700;color:#5a4632;line-height:1.4}",
".onl-fim-numeros{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin:0 0 16px}",
".onl-fim-num{background:#fff8e6;border:2.5px solid #2a1a12;border-radius:6px 14px 8px 16px;",
" box-shadow:0 4px 0 rgba(0,0,0,.3);padding:8px 14px;min-width:104px}",
".onl-fim-num b{display:block;font-size:22px;line-height:1.1;color:#6e3410}",
".onl-fim-num small{display:block;font-size:12px;font-weight:800;color:#5a4632}",
".onl-fim-btn{font-family:'Luckiest Guy',Spectral,serif;font-size:19px;cursor:pointer;",
" color:#2a1a12;background:#ffb03a;border:3px solid #2a1a12;border-radius:999px;",
" box-shadow:0 6px 0 #8a5a1e;padding:13px 34px;min-height:56px}",
".onl-fim-btn:hover{background:#ffc266}",
".onl-fim-auto{margin:10px 0 0;font-size:13px;font-weight:700;color:#5a4632}",
"@keyframes onlFimEntra{from{opacity:0;transform:translateY(26px) rotate(-1deg) scale(.96)}",
" to{opacity:1;transform:translateY(0) rotate(-1deg) scale(1)}}",
".onl-fim-placa{animation:onlFimEntra .55s ease-out}",
".onl-invocar{position:absolute;inset:0;z-index:16;display:grid;place-items:center;",
" padding:10px;background:rgba(16,10,6,.72)}",
".onl-invocar[hidden]{display:none}",
".onl-invocar-placa{width:min(680px,96vw);max-height:94%;overflow:auto;color:#f7ead2;",
" background:#3a2618;border:3.5px solid #2a1a12;border-radius:8px 26px 10px 28px;",
" box-shadow:0 14px 0 rgba(0,0,0,.42);padding:16px 18px;text-align:center}",
".onl-invocar-placa h2{margin:0 0 4px;font-family:'Luckiest Guy',Spectral,serif;",
" font-weight:400;font-size:27px;color:#d9c2ff;text-shadow:3px 3px 0 #2a1a12}",
".onl-invocar-placa p{margin:0 auto 10px;font-size:14px;font-weight:700;color:#ecd9b8;line-height:1.4}",
".onl-invocar-grade{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));",
" gap:9px;max-height:52dvh;overflow:auto;padding:3px;text-align:left}",
".onl-invocar-card{min-height:78px;display:grid;grid-template-columns:56px minmax(0,1fr);",
" gap:10px;align-items:center;text-align:left;padding:9px;cursor:pointer;font-family:inherit;",
" background:#f3e5c3;color:#3a2a16;border:3px solid #2a1a12;",
" border-radius:6px 14px 7px 15px;box-shadow:0 4px 0 #241408}",
".onl-invocar-card:hover{background:#ffe9a8}",
".onl-invocar-card canvas{width:56px;height:56px;background:#2b1d3d;",
" border:3px solid #2a1a12;border-radius:50%}",
".onl-invocar-card b{display:block;font-size:15.5px;line-height:1.15}",
".onl-invocar-card small{display:block;font-size:12.5px;opacity:.85;line-height:1.3}",
".onl-convite-duelo{top:196px}",
"@keyframes onlConviteTempo{from{transform:scaleX(1)}to{transform:scaleX(0)}}",
"/* celular deitado: os chips online moram numa coluna compacta à",
"   ESQUERDA, abaixo do chip do exército. À direita eles empilhavam",
"   sobre o cluster de magias (print do Caio, 2026-12-20: time, call",
"   e servidor tapando magia 1/2 nos dois tamanhos de tela). À",
"   esquerda o espaço entre o exército e o analógico estava livre;",
"   a lista do time aberta vira painel ao lado do chip, pra coluna",
"   nunca crescer até o analógico. */",
"@media (orientation:landscape) and (max-height:540px){",
" body.is-touch .onl-hud{left:6px;right:auto;top:92px;align-items:flex-start;gap:5px}",
" body.is-touch .onl-chip{font-size:11.5px;padding:3px 8px;max-width:min(224px,38vw)}",
" /* 'progresso salvo' recolhe no celular: nome + ping + sair já dizem",
"    o estado, e o chip não invade o centro da tela */",
" body.is-touch .onl-salvo{display:none}",
" body.is-touch .onl-voz{min-height:34px}",
" body.is-touch .onl-serv-btn{min-height:34px}",
" body.is-touch .onl-time{position:relative}",
" body.is-touch .onl-time-lista{position:absolute;left:calc(100% + 6px);top:-3px;",
"  min-width:164px;background:#3a2618;border:2.5px solid #2a1a12;",
"  border-radius:6px 14px 8px 16px;box-shadow:0 4px 0 rgba(0,0,0,.4);",
"  padding:6px 10px;z-index:8}",
" body.is-touch .onl-time-cab{font-size:11.5px}",
" body.is-touch .onl-membro{font-size:11.5px}",
" body.is-touch .onl-sair{min-height:26px;font-size:11px;padding:2px 9px}",
" /* duelo/espectador/convite são do centro: deslocados pra direita da",
"    coluna de chips, compactos, sem invadir magias nem chips */",
" body.is-touch .onl-duelo-hud{left:232px;right:6px;transform:none;top:48px;",
"  flex-wrap:nowrap;justify-content:center;max-width:none}",
" body.is-touch .onl-duelo-vs{font-size:12.5px;padding:5px 10px;white-space:nowrap}",
" body.is-touch .onl-duelo-btn{min-height:38px;font-size:13px;padding:6px 12px;white-space:nowrap}",
" body.is-touch .onl-duelo-btn.desistir{min-height:38px;font-size:12px}",
" body.is-touch .onl-espectador{left:calc(50% + 112px);",
"  width:min(400px,calc(100vw - 252px))}",
" body.is-touch .onl-convite{left:calc(50% + 112px);",
"  width:min(350px,calc(100vw - 252px))}",
" body.is-touch .onl-convite{top:46px;padding:8px 12px 11px}",
" body.is-touch .onl-convite-duelo{top:178px}",
" body.is-touch .onl-convite p{font-size:13px;margin-bottom:7px}",
" body.is-touch .onl-cartao{bottom:10px;padding:9px 12px 10px;width:min(250px,72vw)}",
" body.is-touch .onl-espectador{top:44px;padding:7px 12px 9px}",
" body.is-touch .onl-espectador h3{font-size:17px}",
" body.is-touch .onl-espectador p{font-size:12px;margin-bottom:6px}",
" body.is-touch .onl-esp-btn{min-height:40px;padding:6px 13px;font-size:13px}",
" body.is-touch .onl-placa{padding:12px 18px 12px}",
" body.is-touch .onl-placa h1{font-size:23px}",
" body.is-touch .onl-placa p{font-size:13.5px;margin-bottom:9px}",
" body.is-touch .onl-campo{margin-bottom:7px}",
" body.is-touch .onl-campo input{min-height:42px;padding:7px 12px;font-size:15px}",
" body.is-touch .onl-btn{min-height:46px;padding:9px 28px;font-size:16px}",
" body.is-touch .onl-aba{min-height:38px;padding:6px 16px}",
" body.is-touch .onl-dica{font-size:12px;margin-top:7px}",
"}"
].join("\n");

var onlStage = document.getElementById("stage");
var onlStyle = document.createElement("style");
onlStyle.textContent = onlCss;
document.head.appendChild(onlStyle);

var onlContaEl = document.createElement("div");
onlContaEl.className = "onl-conta";
onlContaEl.innerHTML =
  '<div class="onl-placa" role="dialog" aria-label="Conta do RPG de Masmorras">' +
  "<h1>RPG de Masmorras</h1>" +
  "<p>A base te espera, recruta. Entra com tua conta que teu progresso, " +
  "teus servos e teu time vêm junto — o nome da conta é o nome do herói.</p>" +
  '<div class="onl-abas">' +
  '<button type="button" class="onl-aba on" id="onlAbaEntrar">Entrar</button>' +
  '<button type="button" class="onl-aba" id="onlAbaCriar">Criar conta</button></div>' +
  '<div class="onl-erro" id="onlContaErro" role="alert"></div>' +
  '<label class="onl-campo"><span>Nome do herói (usuário)</span>' +
  '<input id="onlUsuario" maxlength="18" autocomplete="username" ' +
  'autocapitalize="none" spellcheck="false" placeholder="ex.: Caio"></label>' +
  '<label class="onl-campo"><span>Senha</span>' +
  '<input id="onlSenha" type="password" maxlength="64" ' +
  'autocomplete="current-password" placeholder="tua senha de recruta"></label>' +
  '<button type="button" class="onl-btn" id="onlContaBtn">ENTRAR NA BASE</button>' +
  '<p class="onl-dica" id="onlContaDica">Conta nova? Toca em Criar conta: ' +
  "usuário de 3 a 18 letras, números ou _, senha de 6 ou mais.</p>" +
  '<div class="onl-servidor" id="onlServidorBlocoLogin"></div></div>';
onlStage.appendChild(onlContaEl);

var onlHudEl = document.createElement("div");
onlHudEl.className = "onl-hud";
onlHudEl.hidden = true;
onlHudEl.innerHTML =
  '<div class="onl-chip" id="onlChipConta">' +
  '<span class="onl-ponto" id="onlPonto"></span>' +
  '<span class="onl-quem" id="onlQuem"></span>' +
  '<span class="onl-ping" id="onlPing" hidden></span>' +
  '<span class="onl-salvo" id="onlSalvo"></span>' +
  '<button type="button" class="onl-sair" id="onlSairBtn">Sair</button></div>' +
  '<div class="onl-chip onl-lobby-count" id="onlChipContagem" hidden>' +
  '<span class="onl-ponto on"></span>' +
  '<span id="onlContagemTxt"></span></div>' +
  '<div class="onl-chip onl-time" id="onlChipTime" hidden>' +
  '<button type="button" class="onl-time-cab" id="onlTimeCab">Time</button>' +
  '<div class="onl-time-lista" id="onlTimeLista"></div></div>' +
  '<button type="button" class="onl-chip onl-voz" id="onlVozBtn" hidden ' +
  'aria-pressed="false" title="Microfone da call do time">' +
  '<span class="onl-voz-icone" id="onlVozIcone"></span>' +
  '<span class="onl-voz-txt" id="onlVozTxt">Call</span></button>' +
  '<button type="button" class="onl-chip onl-serv-btn" id="onlServidorBtn" ' +
  'title="Trocar entre servidor do jogo e servidor local da rede">' +
  '<span class="onl-ponto on"></span>' +
  '<span class="onl-serv-btn-txt" id="onlServidorBtnTxt">Servidor</span></button>';
onlStage.appendChild(onlHudEl);

var onlModalServEl = document.createElement("div");
onlModalServEl.className = "onl-modal-serv";
onlModalServEl.hidden = true;
onlModalServEl.innerHTML =
  '<div class="onl-placa" role="dialog" aria-label="Trocar de servidor" tabindex="-1">' +
  "<h1>Trocar de servidor</h1>" +
  '<div class="onl-servidor" id="onlServidorBlocoModal"></div>' +
  '<div class="onl-modal-aviso" id="onlModalAviso" role="alert"></div>' +
  '<button type="button" class="onl-btn menor onl-modal-fechar" ' +
  'id="onlModalFechar">FECHAR</button></div>';
onlStage.appendChild(onlModalServEl);

var onlTransicaoEl = document.createElement("div");
onlTransicaoEl.className = "onl-transicao";
onlTransicaoEl.id = "onlTransicao";
onlTransicaoEl.hidden = true;
onlTransicaoEl.setAttribute("role", "alert");
onlTransicaoEl.setAttribute("aria-live", "polite");
onlTransicaoEl.innerHTML =
  '<div class="onl-transicao-placa">' +
  '<h2 id="onlTransicaoTitulo">Indo pra outro mundo…</h2>' +
  '<p id="onlTransicaoSub">Trocando de página já logado, recruta.</p>' +
  '<div class="onl-transicao-pontos" aria-hidden="true">' +
  "<i></i><i></i><i></i></div></div>";
onlStage.appendChild(onlTransicaoEl);

var onlCartaoEl = document.createElement("div");
onlCartaoEl.className = "onl-cartao";
onlCartaoEl.hidden = true;
onlStage.appendChild(onlCartaoEl);

var onlConviteEl = document.createElement("div");
onlConviteEl.className = "onl-convite";
onlConviteEl.hidden = true;
onlStage.appendChild(onlConviteEl);

var onlEspectadorEl = document.createElement("div");
onlEspectadorEl.className = "onl-espectador";
onlEspectadorEl.hidden = true;
onlEspectadorEl.innerHTML =
  '<h3 id="onlEspTitulo">Você caiu</h3>' +
  '<p id="onlEspTexto"></p>' +
  '<div class="onl-linha">' +
  '<button type="button" class="onl-esp-btn" id="onlEspAnterior">‹ Anterior</button>' +
  '<button type="button" class="onl-esp-btn" id="onlEspProximo">Próximo ›</button>' +
  '<button type="button" class="onl-esp-btn" id="onlEspBase">Voltar pra base</button>' +
  "</div>";
onlStage.appendChild(onlEspectadorEl);

var onlConviteDueloEl = document.createElement("div");
onlConviteDueloEl.className = "onl-convite onl-convite-duelo";
onlConviteDueloEl.hidden = true;
onlStage.appendChild(onlConviteDueloEl);

var onlDueloHudEl = document.createElement("div");
onlDueloHudEl.className = "onl-duelo-hud";
onlDueloHudEl.hidden = true;
onlDueloHudEl.innerHTML =
  '<div class="onl-duelo-vs" id="onlDueloVs">Duelo</div>' +
  '<button type="button" class="onl-duelo-btn" id="onlInvocarBtn">' +
  "INVOCAR SERVO</button>" +
  '<button type="button" class="onl-duelo-btn desistir" id="onlDesistirBtn">' +
  "DESISTIR</button>";
onlStage.appendChild(onlDueloHudEl);

var onlContagemEl = document.createElement("div");
onlContagemEl.className = "onl-contagem";
onlContagemEl.hidden = true;
onlContagemEl.innerHTML = "<div><b id=\"onlContagemNum\">3</b>" +
  '<span id="onlContagemSub"></span></div>';
onlStage.appendChild(onlContagemEl);

var onlBannerEl = document.createElement("div");
onlBannerEl.className = "onl-banner";
onlBannerEl.hidden = true;
onlStage.appendChild(onlBannerEl);

var onlInvocarEl = document.createElement("div");
onlInvocarEl.className = "onl-invocar";
onlInvocarEl.hidden = true;
onlStage.appendChild(onlInvocarEl);

var onlFimDueloEl = document.createElement("div");
onlFimDueloEl.className = "onl-fim-duelo";
onlFimDueloEl.hidden = true;
onlStage.appendChild(onlFimDueloEl);

function onlEl(id){ return document.getElementById(id); }
function onlStatusConexao(){
  var ponto = onlEl("onlPonto"), quem = onlEl("onlQuem");
  if (!ponto || !quem) return;
  ponto.className = "onl-ponto" + (onlConectado ? " on"
    : (onlUsername ? " tentando" : ""));
  quem.textContent = onlUsername
    ? onlUsername + (onlConectado ? "" : " · reconectando…")
    : "";
  /* passa por aqui toda troca de estado da conexão, então é o lugar certo
   * pra decidir o ping: caiu, zera (número velho vira mentira); voltou,
   * mede já — reconexão pode ter pegado rota pior, e esperar os 3 s do
   * intervalo deixaria o chip mudo bem na hora em que o jogador olha */
  if (!onlConectado){
    onlZerarPing();
    /* sem servidor não há sinalização: a call cai junto e volta quando o
     * time voltar (o servidor derruba o time ao desconectar mesmo) */
    if (typeof onlVozDesligar === "function" && onlVozEstado !== "off") onlVozDesligar();
  }
  else if (onlPingMedio == null && onlAgora() - onlPingEnviadoEm > 1500)
    setTimeout(onlPingar, 300);
  onlAtualizarContagemOnline();
}
function onlStatusSalvo(txt){
  var elx = onlEl("onlSalvo");
  if (elx) elx.textContent = txt || "";
}
/* contagem de jogadores no lobby (Caio, 2026-12-22): "quantos jogadores
 * estão no server" — onlRemotos já é exatamente essa lista (o servidor
 * só manda quem tá visível pra você: ninguém que já entrou numa
 * masmorra/duelo aparece aqui, então o número é "quem eu vejo mexendo
 * no lobby agora", não a conexão bruta do processo inteiro). +1 é você
 * mesmo, que não entra em onlRemotos (isso aqui só guarda os OUTROS). */
function onlAtualizarContagemOnline(){
  var chip = onlEl("onlChipContagem"), txt = onlEl("onlContagemTxt");
  if (!chip || !txt) return;
  if (!onlConectado){ chip.hidden = true; return; }
  var n = Object.keys(onlRemotos).length + 1;
  txt.textContent = n === 1 ? "só você no lobby" : n + " jogadores no lobby";
  chip.hidden = false;
}

/* ---------------- ping na tela ----------------
 * O ida-e-volta já existia no protocolo (`ping`/`pong`), mas a resposta
 * era descartada. Aqui ela vira número na placa da conta, do lado do
 * ponto de conexão — que já era o lugar onde o jogador olha pra saber se
 * está online.
 *
 * Duas decisões:
 *  - média móvel (EMA) em vez do valor cru: a medida isolada pula 30ms
 *    pra cima e pra baixo e um número piscando vira ruído, não
 *    informação. O pico recente (máximo das últimas 5 medidas) entra na
 *    COR, não no número — é o pico que estraga a luta, mas é o número
 *    estável que o jogador consegue ler.
 *  - sem ping cravado quando a aba está escondida: o navegador segura o
 *    timer e a medida volta absurda (vários segundos) por culpa da aba,
 *    não da rede. Medida assim é mentira; melhor não mostrar. */
var onlPingMedio = null, onlPingUltimos = [], onlPingEnviadoEm = 0;
function onlRegistrarPong(msg){
  if (!msg || msg.t == null) return;
  var rtt = onlAgora() - Number(msg.t);
  if (!isFinite(rtt) || rtt < 0 || rtt > 20000) return;
  /* aba escondida come o timer: o atraso é do navegador, não da rede */
  if (document.hidden) return;
  onlPingMedio = onlPingMedio == null ? rtt : onlPingMedio * 0.7 + rtt * 0.3;
  onlPingUltimos.push(rtt);
  if (onlPingUltimos.length > 5) onlPingUltimos.shift();
  onlMostrarPing();
}
function onlMostrarPing(){
  var elx = onlEl("onlPing");
  if (!elx) return;
  if (!onlConectado || onlPingMedio == null){ elx.hidden = true; return; }
  var pico = Math.max.apply(null, onlPingUltimos);
  elx.hidden = false;
  elx.textContent = Math.round(onlPingMedio) + " ms";
  /* limiares do Caio: acima de 150 incomoda, acima de 180 atrapalha */
  elx.className = "onl-ping" + (pico > 180 ? " ruim" : pico > 150 ? " media" : "");
  elx.title = "Ping: " + Math.round(onlPingMedio) + " ms de média" +
    (pico > 150 ? " · pico recente de " + Math.round(pico) + " ms" : "") +
    (onlRede ? (onlRedeLigacao === "direta"
      ? " · ligação direta nesta Wi-Fi"
      : onlRedeLigacao === "reserva"
        ? " · pelo mundo lá fora (ligação direta não fechou nesta Wi-Fi)"
        : " · ligando direto com os amigos desta Wi-Fi…") : "");
}
function onlPingar(){
  if (!onlConectado || document.hidden) return;
  onlPingEnviadoEm = onlAgora();
  /* na sala desta rede o ping que importa é o da ligação direta
     com o anfitrião (ou com um convidado, se eu sou o anfitrião) */
  if (onlRede){
    var alvoPing = onlRede.voceAnfitriao
      ? (onlRede.membros.map(function(m){ return m.token; })
          .filter(function(t){ return t !== onlToken; })[0])
      : onlRede.anfitriaoToken;
    if (alvoPing && onlRedeMandar(alvoPing,
        { type:"redePing", de:onlToken, t:onlPingEnviadoEm }, true))
      return;
  }
  onlEnviar({ type:"ping", t:onlPingEnviadoEm });
}
function onlZerarPing(){
  onlPingMedio = null; onlPingUltimos = [];
  var elx = onlEl("onlPing");
  if (elx) elx.hidden = true;
}

/* ---------------- call de voz (WebRTC, áudio direto entre jogadores) ----
 * Liga sozinha ao entrar em time ou duelo e desliga ao sair — não existe
 * "entrar na call": se você tem com quem falar, está falando.
 *
 * O áudio NÃO passa pelo servidor: ele só apresenta um par ao outro e é
 * quem decide pra quem a apresentação pode ir (ver tratarVoz no
 * server.js). Isso mantém a promessa "falo só com o meu time" sem botar
 * mixagem de áudio no notebook de 4 GB.
 *
 * Decisão de 2026-12-20: só STUN, sem TURN. Rede que bloqueia P2P
 * (CGNAT de operadora, comum no 4G) não fecha conexão — nesse caso o
 * jogo AVISA, porque call muda que não se explica parece bug do jogo.
 *
 * Quem oferece é sempre o token menor: sem isso os dois lados oferecem ao
 * mesmo tempo e a negociação se atropela. */
/* Vários STUN de operadores diferentes: se um estiver lento ou
 * bloqueado na rede da casa, outro responde — com um só, a coleta de
 * candidatos atrasa e a ligação direta desiste antes de tentar de
 * verdade. Sem TURN (decisão registrada): rede que separa os
 * aparelhos cai na reserva, avisada em português simples. */
var ONL_VOZ_ICE = [
  { urls:["stun:stun.l.google.com:19302",
          "stun:stun1.l.google.com:19302",
          "stun:stun2.l.google.com:19302"] },
  { urls:"stun:stun.cloudflare.com:3478" },
  { urls:"stun:stun.nextcloud.com:443" }];
var ONL_VOZ_LIMIAR = 0.018;   /* RMS acima disso = falando */
var ONL_VOZ_SEGURA = 420;     /* ms que o indicador fica aceso depois do som */
var onlVozPares = {};         /* token -> { pc, audio, analisador, buf, falando, ateQuando, nome } */
var onlVozMic = null;         /* MediaStream local (null = só escuto) */
var onlVozMudo = false;
var onlVozEstado = "off";     /* off | pedindo | ligada | sem_mic | falhou */
var onlVozEuFalando = false, onlVozEuAte = 0;
var onlVozMeuAnalisador = null, onlVozMeuBuf = null;
var onlVozCtx = null, onlVozAvisouFalha = false;
var onlVozRetryEm = {};       /* token -> quando recriar par que falhou */
var onlVozPediuMic = false;   /* getUserMedia já disparado nesta call */

function onlVozAlvos(){
  if (onlDuelo && onlDuelo.oponenteToken) return [onlDuelo.oponenteToken];
  if (onlTime && onlTime.membros && onlTime.membros.length > 1)
    return onlTime.membros.map(function(m){ return m.token; })
      .filter(function(t){ return t && t !== onlToken; });
  return [];
}
function onlVozAudioCtx(){
  /* reaproveita o contexto do jogo: abrir um segundo custa caro no celular */
  if (typeof AC !== "undefined" && AC) return AC;
  if (!onlVozCtx){
    var Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try{ onlVozCtx = new Ctor(); }catch(e){ return null; }
  }
  return onlVozCtx;
}
function onlVozMedidor(stream){
  var ctx2 = onlVozAudioCtx();
  if (!ctx2 || !stream) return null;
  try{
    var fonte = ctx2.createMediaStreamSource(stream);
    var an = ctx2.createAnalyser();
    an.fftSize = 512;
    fonte.connect(an); /* só mede: o som sai pelo <audio>, não por aqui */
    return an;
  }catch(e){ return null; }
}
function onlVozNivel(an, buf){
  if (!an) return 0;
  an.getByteTimeDomainData(buf);
  var soma = 0;
  for (var i = 0; i < buf.length; i++){
    var v = (buf[i] - 128) / 128;
    soma += v * v;
  }
  return Math.sqrt(soma / buf.length);
}
/* Falha de WebRTC engolida em catch vazio vira "a call não funciona e
 * ninguém sabe por quê". Aqui ela pelo menos aparece no console com o
 * passo que quebrou — e, se for coisa que o jogador resolve, vira aviso. */
function onlVozFalha(passo){
  return function(err){
    try{ console.warn("[call] falhou em " + passo + ":", err && (err.message || err)); }catch(e){}
  };
}
function onlVozNome(token){
  var r = onlRemotos[token];
  if (r && r.nome) return r.nome;
  var m = (onlTime && onlTime.membros || []).filter(function(x){ return x.token === token; })[0];
  return (m && m.nome) || "recruta";
}
/* Contexto inseguro mata a call e NÃO é culpa de permissão (Caio,
 * 2026-12-20: "não estamos nos ouvindo"). O navegador só entrega
 * microfone e WebRTC em https:// ou localhost — no servidor desta rede,
 * que é http://192.168.x.x, `navigator.mediaDevices` nem existe. Antes
 * isso caía no mesmo "Sem microfone" de permissão negada e mandava o
 * jogador liberar nas configurações, coisa que não resolve nunca. */
function onlVozContextoInseguro(){
  if (window.isSecureContext) return false;
  var h = location.hostname;
  return !(h === "localhost" || h === "127.0.0.1" || h === "::1");
}
/* microfone: pedido uma vez. Negado não derruba a call — continua ouvindo */
function onlVozPedirMic(){
  if (onlVozMic || onlVozPediuMic) return Promise.resolve(onlVozMic);
  if (onlVozContextoInseguro()){
    onlVozEstado = "inseguro"; return Promise.resolve(null);
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
    onlVozEstado = "sem_mic"; return Promise.resolve(null);
  }
  onlVozEstado = "pedindo";
  onlVozPediuMic = true;
  onlVozAtualizarChip();
  return navigator.mediaDevices.getUserMedia({
    audio:{ echoCancellation:true, noiseSuppression:true, autoGainControl:true },
    video:false
  }).then(function(stream){
    onlVozMic = stream;
    onlVozEstado = "ligada";
    onlVozAplicarMudo();
    onlVozMeuAnalisador = onlVozMedidor(stream);
    if (onlVozMeuAnalisador)
      onlVozMeuBuf = new Uint8Array(onlVozMeuAnalisador.fftSize);
    /* BUG (Caio, 2026-12-20): quem era CONVIDADO recebia a oferta antes
     * do microfone ser concedido, o par nascia sem track de envio e
     * ninguém ligava o mic depois — call só pra quem convidou. Agora a
     * track entra nos pares existentes via replaceTrack (sem
     * renegociar: a m-line já nasce sendrecv). */
    Object.keys(onlVozPares).forEach(function(t){
      onlVozLigarMicNoPar(onlVozPares[t]);
    });
    onlVozAtualizarChip();
    return stream;
  }).catch(function(){
    /* negou ou não tem microfone: ainda dá pra ouvir o time */
    onlVozEstado = "sem_mic";
    onlVozAtualizarChip();
    onlToast("Sem microfone na call, recruta — você ouve o time, mas " +
             "eles não te ouvem. Libera o microfone no navegador pra falar.",
             "#ffb03a");
    return null;
  });
}
function onlVozAplicarMudo(){
  if (!onlVozMic) return;
  onlVozMic.getAudioTracks().forEach(function(t){ t.enabled = !onlVozMudo; });
}
function onlVozAlternarMudo(){
  onlVozMudo = !onlVozMudo;
  onlVozAplicarMudo();
  if (onlVozMudo){ onlVozEuFalando = false; onlVozEuAte = 0; }
  onlVozAtualizarChip();
}
function onlVozLigarMicNoPar(par){
  if (!par || !onlVozMic) return;
  var track = onlVozMic.getAudioTracks()[0];
  if (!track) return;
  var senders = par.pc.getSenders ? par.pc.getSenders() : [];
  var sender = null;
  for (var i = 0; i < senders.length; i++)
    if (!senders[i].track || senders[i].track.kind === "audio"){ sender = senders[i]; break; }
  if (sender && sender.replaceTrack){
    if (sender.track !== track)
      sender.replaceTrack(track).catch(onlVozFalha("ligar microfone no par"));
  } else {
    try{ par.pc.addTrack(track, onlVozMic); }catch(e){}
  }
}
function onlVozCriarPar(token){
  if (onlVozPares[token]) return onlVozPares[token];
  var RTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  if (!RTC) return null;
  var pc;
  try{ pc = new RTC({ iceServers:ONL_VOZ_ICE }); }
  catch(e){ return null; }
  var par = { pc:pc, audio:null, analisador:null, buf:null,
              falando:false, ateQuando:0, nome:onlVozNome(token),
              pendentes:[], pronto:false };
  onlVozPares[token] = par;

  /* m-line SEMPRE sendrecv, mesmo sem mic ainda: quando o microfone
   * for concedido, replaceTrack liga o envio sem renegociação.
   * recvonly aqui era o que deixava o convidado mudo pra sempre. */
  try{ pc.addTransceiver("audio", { direction:"sendrecv" }); }catch(e){}
  if (onlVozMic) onlVozLigarMicNoPar(par);

  pc.onicecandidate = function(ev){
    if (ev.candidate)
      onlEnviar({ type:"voz", para:token, sinal:"ice",
                  dados:{ candidato:ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate } });
  };
  pc.ontrack = function(ev){
    var stream = ev.streams && ev.streams[0];
    if (!stream) return;
    if (!par.audio){
      par.audio = document.createElement("audio");
      par.audio.autoplay = true;
      par.audio.playsInline = true;
      par.audio.style.display = "none";
      document.body.appendChild(par.audio);
    }
    par.audio.srcObject = stream;
    var pr = par.audio.play();
    /* navegador barra áudio sem gesto do jogador: o time fala e ele não
     * ouve nada. Silêncio sem explicação parece defeito do jogo. */
    if (pr && pr.catch) pr.catch(function(){
      onlToast("Toca na tela pra liberar o áudio da call, recruta.", "#ffb03a");
    });
    par.analisador = onlVozMedidor(stream);
    if (par.analisador) par.buf = new Uint8Array(par.analisador.fftSize);
  };
  /* "a rede bloqueia" costumava avisar só em connectionState "failed" —
   * mas sem TURN, boa parte das redes fechadas (CGNAT de operadora, 4G)
   * nunca chega a "failed": o ICE fica preso em "checking"/"new" pra
   * sempre, call muda e sem nenhum aviso. Pro jogador isso é
   * indistinguível de bug do jogo. Timeout de 14s trata "nunca conectou"
   * igual a "falhou" — mesmo aviso, mesma retentativa (Caio, 2026-12-20:
   * "ainda não estamos nos ouvindo", sem erro nenhum na tela). */
  function vozFalhou(){
    if (par.pronto) return; /* já conectou antes de cair: outro caminho cuida */
    if (!onlVozAvisouFalha){
      onlVozAvisouFalha = true;
      onlToast("Não consegui abrir a call com " + par.nome +
               " — a rede de um dos dois bloqueia voz direta. O jogo " +
               "continua normal.", "#ffb03a");
    }
    onlVozFecharPar(token);
    onlVozRetryEm[token] = onlAgora() + 5000; /* recria em 5 s */
    onlVozAtualizarChip();
  }
  par.timeoutConexao = setTimeout(function(){
    if (onlVozPares[token] === par && !par.pronto &&
        pc.connectionState !== "connected") vozFalhou();
  }, 14000);
  pc.onconnectionstatechange = function(){
    if (pc.connectionState === "connected"){
      par.pronto = true;
      clearTimeout(par.timeoutConexao);
      onlVozAtualizarChip();
    } else if (pc.connectionState === "failed"){
      clearTimeout(par.timeoutConexao);
      vozFalhou();
    }
  };
  /* token menor oferece: evita os dois oferecerem juntos */
  if (String(onlToken) < String(token)){
    pc.createOffer().then(function(oferta){
      return pc.setLocalDescription(oferta).then(function(){
        onlEnviar({ type:"voz", para:token, sinal:"oferta",
                    dados:{ sdp:pc.localDescription.sdp, tipo:pc.localDescription.type } });
      });
    }).catch(onlVozFalha("criar oferta"));
  }
  return par;
}
function onlVozFecharPar(token){
  var par = onlVozPares[token];
  if (!par) return;
  clearTimeout(par.timeoutConexao);
  try{ par.pc.close(); }catch(e){}
  if (par.audio){
    try{ par.audio.srcObject = null; }catch(e){}
    if (par.audio.parentNode) par.audio.parentNode.removeChild(par.audio);
  }
  delete onlVozPares[token];
}
function onlVozDesligar(){
  Object.keys(onlVozPares).forEach(onlVozFecharPar);
  if (onlVozMic){
    onlVozMic.getTracks().forEach(function(t){ try{ t.stop(); }catch(e){} });
    onlVozMic = null;
  }
  onlVozMeuAnalisador = null; onlVozMeuBuf = null;
  onlVozEuFalando = false; onlVozEuAte = 0;
  onlVozEstado = "off"; onlVozAvisouFalha = false;
  onlVozPediuMic = false; onlVozRetryEm = {};
  onlVozAtualizarChip();
}
/* chamado toda vez que time/duelo mudam: abre com quem entrou, fecha com
 * quem saiu. Entrar no time já é entrar na call. */
function onlVozSincronizar(){
  var alvos = onlVozAlvos();
  if (!alvos.length){ if (onlVozEstado !== "off") onlVozDesligar(); return; }
  var euAntesOff = onlVozEstado === "off";
  Object.keys(onlVozPares).forEach(function(t){
    if (alvos.indexOf(t) < 0) onlVozFecharPar(t);
  });
  /* Endereço sem https (servidor desta rede, IP tipo 192.168.x.x): o
   * chip sozinho é fácil de não notar no meio do jogo — o jogador forma
   * o time, espera ouvir o outro e nada acontece, em silêncio. Aqui o
   * aviso aparece sem precisar passar o mouse no chip (Caio, 2026-12-20:
   * "ainda não conseguimos nos ouvir"). Uma vez por sessão de call. */
  if (euAntesOff && onlVozContextoInseguro()){
    onlVozEstado = "inseguro";
    onlVozAtualizarChip();
    onlToast("A call de voz não liga neste endereço (precisa de https), " +
             "recruta. Pra conversar com o time, entrem pelo endereço " +
             "oficial do jogo.", "#ffb03a");
    return;
  }
  /* A call NÃO espera o microfone: chip e pares nascem já (ouvir o
   * time não depende de permissão). Antes, quem aceitava o convite
   * ficava sem call nenhuma enquanto o prompt do mic não resolvia —
   * e se a oferta chegava nesse meio-tempo, o par nascia mudo. */
  if (onlVozEstado === "off")
    onlVozEstado = onlVozMic ? "ligada" : "pedindo";
  var agora = onlAgora();
  alvos.forEach(function(t){
    if (onlVozPares[t]) return;
    if (onlVozRetryEm[t] && agora < onlVozRetryEm[t]) return;
    delete onlVozRetryEm[t];
    onlVozCriarPar(t);
  });
  if (!onlVozMic && onlVozEstado !== "sem_mic" && onlVozEstado !== "pedindo")
    onlVozPedirMic();
  else if (!onlVozMic && onlVozEstado === "pedindo" && !onlVozPediuMic)
    onlVozPedirMic();
  onlVozAtualizarChip();
}
function onlVozReceber(msg){
  var token = msg.de;
  if (!token || onlVozAlvos().indexOf(token) < 0) return; /* fora do time: ignora */
  var dados = msg.dados || {};
  if (msg.sinal === "oferta"){
    var par = onlVozPares[token] || onlVozCriarPar(token);
    if (!par) return;
    par.pc.setRemoteDescription({ type:"offer", sdp:dados.sdp })
      .then(function(){ return par.pc.createAnswer(); })
      .then(function(resp){ return par.pc.setLocalDescription(resp); })
      .then(function(){
        onlEnviar({ type:"voz", para:token, sinal:"resposta",
                    dados:{ sdp:par.pc.localDescription.sdp } });
        (par.pendentes || []).forEach(function(c){
          par.pc.addIceCandidate(c).catch(onlVozFalha("candidato ICE em fila"));
        });
        par.pendentes = [];
      }).catch(onlVozFalha("responder oferta"));
  } else if (msg.sinal === "resposta"){
    var p2 = onlVozPares[token];
    if (!p2) return;
    p2.pc.setRemoteDescription({ type:"answer", sdp:dados.sdp })
      .then(function(){
        (p2.pendentes || []).forEach(function(c){
          p2.pc.addIceCandidate(c).catch(onlVozFalha("candidato ICE em fila"));
        });
        p2.pendentes = [];
      }).catch(onlVozFalha("aplicar resposta"));
  } else if (msg.sinal === "ice"){
    var p3 = onlVozPares[token];
    if (!p3 || !dados.candidato) return;
    /* candidato que chega antes da descrição remota fica na fila */
    if (!p3.pc.remoteDescription || !p3.pc.remoteDescription.type)
      p3.pendentes.push(dados.candidato);
    else p3.pc.addIceCandidate(dados.candidato).catch(onlVozFalha("candidato ICE"));
  }
}
/* quem está falando: medido do próprio áudio que chega, sem protocolo
 * extra. A "segura" evita o indicador piscando entre sílabas. */
function onlVozMedirFala(){
  if (onlVozEstado === "off") return;
  var agora = onlAgora();
  if (onlVozMeuAnalisador && !onlVozMudo){
    if (onlVozNivel(onlVozMeuAnalisador, onlVozMeuBuf) > ONL_VOZ_LIMIAR)
      onlVozEuAte = agora + ONL_VOZ_SEGURA;
  }
  var euAntes = onlVozEuFalando;
  onlVozEuFalando = !onlVozMudo && agora < onlVozEuAte;
  Object.keys(onlVozPares).forEach(function(token){
    var par = onlVozPares[token];
    if (par.analisador && onlVozNivel(par.analisador, par.buf) > ONL_VOZ_LIMIAR)
      par.ateQuando = agora + ONL_VOZ_SEGURA;
    par.falando = agora < par.ateQuando;
  });
  if (euAntes !== onlVozEuFalando) onlVozAtualizarChip();
}
setInterval(onlVozMedirFala, 100);

/* Diagnóstico da call pro console (F12). Quando um jogador disser "a call
 * não funciona", isto responde em uma linha de onde vem: sem microfone,
 * sem par, par criado mas sem conectar (rede bloqueando), ou tudo certo. */
window.__callDiag = function(){
  return {
    estado:onlVozEstado, mudo:onlVozMudo, euFalando:onlVozEuFalando,
    tenhoMic:!!onlVozMic, meuToken:onlToken,
    alvos:onlVozAlvos(),
    pares:Object.keys(onlVozPares).map(function(t){
      var p = onlVozPares[t];
      return { token:t, nome:p.nome, falando:p.falando,
               conexao:p.pc.connectionState, ice:p.pc.iceConnectionState,
               sinalizacao:p.pc.signalingState,
               temRemoto:!!(p.pc.remoteDescription && p.pc.remoteDescription.type),
               temTrackEnvio:!!(p.pc.getSenders && p.pc.getSenders()
                 .some(function(sd){ return sd.track && sd.track.kind === "audio"; })),
               temAudio:!!p.audio };
    })
  };
};

/* ícone desenhado, nunca emoji (DESIGN.md) */
var ONL_VOZ_MIC_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="9" y="2.5" width="6" height="11" rx="3"/>' +
  '<path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>';
var ONL_VOZ_MUDO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="9" y="2.5" width="6" height="11" rx="3"/>' +
  '<path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7M3 3l18 18"/></svg>';
function onlVozAtualizarChip(){
  var btn = onlEl("onlVozBtn"), icone = onlEl("onlVozIcone"), txt = onlEl("onlVozTxt");
  if (!btn || !icone || !txt) return;
  if (onlVozEstado === "off" && !onlVozAlvos().length){
    btn.hidden = true; return;
  }
  btn.hidden = false;
  var quantos = Object.keys(onlVozPares).length;
  var classe = "onl-chip onl-voz";
  if (onlVozEstado === "inseguro"){
    classe += " semmic";
    icone.innerHTML = ONL_VOZ_MUDO_SVG;
    txt.textContent = "Call indisponível";
    btn.title = "Neste endereço (http) o navegador não libera microfone " +
      "pra ninguém — não é permissão tua. Pra conversar, o time entra " +
      "pelo endereço oficial do jogo (https).";
  } else if (onlVozEstado === "sem_mic"){
    classe += " semmic";
    icone.innerHTML = ONL_VOZ_MUDO_SVG;
    txt.textContent = "Sem microfone";
    btn.title = "Você ouve o time, mas eles não te ouvem. " +
      "Toca aqui pra pedir o microfone de novo.";
  } else if (onlVozEstado === "pedindo"){
    icone.innerHTML = ONL_VOZ_MIC_SVG;
    txt.textContent = "Ligando…";
    btn.title = "Pedindo o microfone pro navegador.";
  } else if (onlVozMudo){
    classe += " mudo";
    icone.innerHTML = ONL_VOZ_MUDO_SVG;
    txt.textContent = "Mudo";
    btn.title = "Teu microfone está fechado. Toca pra voltar a falar.";
  } else {
    if (onlVozEuFalando) classe += " falando";
    icone.innerHTML = ONL_VOZ_MIC_SVG;
    txt.textContent = quantos ? "Call · " + quantos : "Call";
    btn.title = "Microfone aberto pro time. Toca pra ficar mudo.";
  }
  btn.className = classe;
  btn.setAttribute("aria-pressed", onlVozMudo ? "true" : "false");
}

/* ---------------- servidor desta rede, criado no navegador --------------
 * Ordem do Caio (2026-12-20): "se eu mudei pra outra casa, jogar pela
 * rede deles" — sem PC com servidor instalado naquela casa, sem IP,
 * sem código de sala. E rede local é SEMPRE OPCIONAL: amigo que
 * preferir fica no global, convite dispensável sem repetir na sessão.
 *
 * O que o navegador permite (evidência do que já roda aqui): página
 * nenhuma abre porta nem escuta a rede — não existe "servidor" de
 * verdade dentro do navegador. O caminho é WebRTC: o global só
 * APRESENTA quem tá na mesma rede (mesma saída pública, igual à
 * descoberta da parte 9) e carimba a sinalização; a partida anda
 * DIRETO entre os aparelhos na Wi-Fi por data channel, ping de rede
 * local. Conta, progresso, time, portal e fim de duelo seguem no
 * global (controle raro, não é ele que dá o ping da luta) — por isso
 * entrar/sair não muda de página, não pede senha e o progresso já
 * está salvo na conta o tempo todo.
 *
 * Malha completa entre os membros (teto 12 no servidor): presença e
 * snapshot pelo canal rápido (sem retransmissão — pacote velho não
 * serve), dano/ação/evento pelo canal seguro. Sem ligação direta
 * (Wi-Fi com isolamento de clientes, navegador velho), o relay do
 * global cobre e o jogo AVISA em português simples em vez de fingir
 * ping baixo. Anfitrião sai/cai: o global fecha a sala e todo mundo
 * volta pro mundo lá fora na hora, sem perder nada. */
function onlRedeSuporta(){
  return !onlServidor.detectado &&
    !!(window.RTCPeerConnection || window.webkitRTCPeerConnection);
}
function onlRedeEhRelay(tipo){
  return tipo === "snapshot" || tipo === "dano" || tipo === "acao" ||
         tipo === "evento" || tipo === "drop" || tipo === "inimigoMorto";
}
function onlRedeDestinatarios(msg){
  if (onlDuelo && onlDuelo.oponenteToken) return [onlDuelo.oponenteToken];
  if (onlInstancia){
    if (msg.type === "dano" && !onlInstancia.voceHost)
      return [onlInstancia.hostToken];
    if (msg.type === "evento" && msg.para === "host" &&
        !onlInstancia.voceHost) return [onlInstancia.hostToken];
    var membros = Object.keys(onlRemotos).filter(function(t){
      return onlRemotos[t].instanciaId === onlInstancia.id;
    });
    (onlTime.membros || []).forEach(function(m){
      if (m.token !== onlToken && membros.indexOf(m.token) < 0)
        membros.push(m.token);
    });
    return membros;
  }
  if (msg.type === "acao" && onlRede)
    return onlRede.membros.map(function(m){ return m.token; })
      .filter(function(t){ return t !== onlToken; });
  return [];
}
function onlRedeMandar(token, envelope, rapido){
  var par = onlRedePares[token];
  var dc = par && (rapido ? (par.rapido || par.seguro) : par.seguro);
  if (!dc || dc.readyState !== "open") return false;
  try{ dc.send(JSON.stringify(envelope)); return true; }
  catch(e){ return false; }
}
function onlRedeParesProntos(){
  return Object.keys(onlRedePares).filter(function(t){
    var par = onlRedePares[t];
    return par.seguro && par.seguro.readyState === "open";
  }).length;
}
function onlRedeSinalizar(para, sinal, dados){
  onlRedeDiag.enviados[sinal] = (onlRedeDiag.enviados[sinal] || 0) + 1;
  onlEnviar({ type:"redeSinal", para:para, sinal:sinal, dados:dados || {} });
}
function onlRedeCriar(){
  if (!onlRedeSuporta()){
    onlToast("Este navegador não abre ligação direta com os amigos " +
      "da rede, recruta. Você segue no mundo lá fora, sem problema.",
      "#ffb03a");
    return;
  }
  if (!onlConectado){
    onlToast("Espera a conexão firmar, recruta, e toca de novo.",
      "#ffb03a");
    return;
  }
  if (scene !== "lobby" && scene !== "biblioteca"){
    onlToast("Criar servidor desta rede é no lobby, recruta. " +
      "Volta pra base primeiro.", "#ffb03a");
    return;
  }
  /* placa leva o jogador pra dentro; pedido anda em paralelo */
  if (!onlIniciarTransicaoSala(true)) return;
  onlEnviar({ type:"redeCriar" });
}
function onlRedeEntrar(id){
  if (!onlConectado){
    onlToast("Espera a conexão firmar, recruta, e toca de novo.",
      "#ffb03a");
    return;
  }
  if (scene !== "lobby" && scene !== "biblioteca"){
    onlToast("Entrar no servidor desta rede é no lobby, recruta. " +
      "Volta pra base primeiro.", "#ffb03a");
    return;
  }
  if (!onlIniciarTransicaoSala(true)) return;
  onlEnviar({ type:"redeEntrar", id:id });
}
function onlRedeSair(){
  if (!onlRede) return;
  /* voltar pro global também avisa antes, com a placa */
  if (!onlIniciarTransicaoSala(false)) return;
  onlEnviar({ type:"redeSair" });
}
function onlRedeAplicarEstado(rede){
  var antes = onlRede;
  onlRede = rede || null;
  if (onlRede && (!antes || antes.id !== onlRede.id)){
    onlRedeEntrouEm = Date.now();
    onlRedeAvisouReserva = false;
    onlRedeTentativas = {};
    onlRedePresencaEm = {};
    onlZerarPing();
    var msgChegada = onlRede.voceAnfitriao
      ? "Você está no servidor desta rede, recruta — você é o " +
        "anfitrião. Quem abrir o jogo nesta Wi-Fi recebe o convite " +
        "e entra já logado; quem preferir fica no mundo lá fora. " +
        "Deixa esta aba aberta: pra voltar pro servidor do jogo " +
        "(global), toca no botão de servidor no lobby — voltar " +
        "fecha esta sala pra todo mundo, sem perder progresso."
      : "Você entrou no servidor de " + onlRede.anfitriaoNome +
        " nesta rede, recruta — já logado, progresso junto. " +
        "Ligando direto com os aparelhos desta Wi-Fi… Pra voltar " +
        "pro servidor do jogo (global), " +
        "toca no botão de servidor no lobby.";
    /* com a placa na tela, a confirmação espera ela sair */
    if (!(onlRedeTransicao && onlRedeTransicao.proRede &&
          onlChegouTransicaoSala(msgChegada)))
      onlToast(msgChegada, "#7ee787");
    setTimeout(onlPingar, 600);
  }
  if (!onlRede && antes){
    onlRedeFecharPares();
    onlZerarPing();
    setTimeout(onlPingar, 300);
    /* saída voluntária pelo botão: placa confirma a volta */
    if (onlRedeTransicao && !onlRedeTransicao.proRede)
      onlChegouTransicaoSala(antes.voceAnfitriao
        ? "Você voltou pro servidor do jogo (global), recruta — " +
          "o servidor desta rede fechou e todo mundo voltou junto, " +
          "progresso salvo."
        : "Você voltou pro servidor do jogo (global), recruta — " +
          "já logado, progresso salvo.");
  }
  onlRedeSincronizarPares();
  onlAtualizarBotaoServidor();
  if (!onlModalServEl.hidden) onlLigarBlocoServidor("Modal");
  if (document.getElementById("onlServidorBloco"))
    onlLigarBlocoServidor("");
}
function onlRedeFim(msg){
  var anfitriao = (msg && msg.anfitriaoNome) ||
    (onlRede && onlRede.anfitriaoNome) || "O anfitrião";
  onlRede = null;
  onlRedeFecharPares();
  onlZerarPing();
  try{ onlSalvarAgora({ keepalive:true }).catch(function(){}); }catch(e){}
  onlToast(anfitriao + " fechou o servidor desta rede, recruta — " +
    "você voltou pro mundo lá fora já logado, progresso salvo. " +
    "Quem quiser, cria outro servidor aqui num toque no botão de " +
    "servidor do lobby.", "#ffb03a");
  onlAtualizarBotaoServidor();
  if (!onlModalServEl.hidden) onlLigarBlocoServidor("Modal");
  setTimeout(onlPingar, 300);
}
function onlRedeFecharPares(){
  Object.keys(onlRedePares).forEach(onlRedeFecharPar);
}
function onlRedeFecharPar(token){
  var par = onlRedePares[token];
  if (!par) return;
  try{ if (par.rapido) par.rapido.close(); }catch(e){}
  try{ if (par.seguro) par.seguro.close(); }catch(e){}
  try{ par.pc.close(); }catch(e){}
  delete onlRedePares[token];
}
function onlRedeConfigurarCanal(token, par, dc){
  if (dc.label === "rapido") par.rapido = dc; else par.seguro = dc;
  dc.onopen = function(){
    par.pronto = !!(par.seguro && par.seguro.readyState === "open");
    if (par.pronto){
      onlEnviarPresenca(true); /* quem chegou me vê já, sem esperar tick */
      onlRedeAtualizarLigacao();
      setTimeout(onlPingar, 200);
    }
  };
  dc.onclose = function(){ par.pronto = false;
    onlRedeAtualizarLigacao(); };
  dc.onmessage = function(ev){
    var msg;
    try{ msg = JSON.parse(ev.data); }catch(e){ return; }
    if (!msg || msg.de !== token) return; /* canal é de quem diz ser */
    if (msg.type === "redePing"){
      onlRedeMandar(token, { type:"redePong", de:onlToken, t:msg.t }, true);
      return;
    }
    if (msg.type === "redePong"){ onlRegistrarPong(msg); return; }
    if (msg.type === "presencaRede"){
      var p = msg.jogador;
      if (!p || p.token !== token) return;
      if (p.em && onlRedePresencaEm[token] &&
          p.em <= onlRedePresencaEm[token]) return;
      if (p.em) onlRedePresencaEm[token] = p.em;
      onlAtualizarRemoto(p);
      onlVerificarEspectador();
      return;
    }
    if (onlRedeEhRelay(msg.type)) onlTratarMensagem(msg);
  };
}
/* Estado REAL da ligação direta (Caio, 2026-12-20: ping 142-155ms na
 * mesma Wi-Fi e nenhum aviso — o modal prometia "ping de rede local"
 * com o tráfego indo pelo relay). Regra: direta só quando o canal
 * seguro está aberto; reserva quando já deu tempo de tentar e não
 * fechou; ligando enquanto tenta. Modal, HUD e ping leem daqui. */
function onlRedeAtualizarLigacao(){
  var antes = onlRedeLigacao;
  if (!onlRede || onlRede.membros.length < 2) onlRedeLigacao = "sozinho";
  else if (onlRedeParesProntos() > 0) onlRedeLigacao = "direta";
  else if (Date.now() - onlRedeEntrouEm > 9000) onlRedeLigacao = "reserva";
  else onlRedeLigacao = "ligando";
  if (onlRedeLigacao === "direta" && antes === "reserva"){
    onlRedeAvisouReserva = false;
    onlToast("Ligação direta fechou nesta Wi-Fi, recruta — agora " +
      "o ping é o da rede local.", "#7ee787");
    onlZerarPing(); setTimeout(onlPingar, 200);
  }
  if (onlRedeLigacao === "reserva" && !onlRedeAvisouReserva){
    onlRedeAvisouReserva = true;
    onlToast("A ligação direta não fechou nesta Wi-Fi, recruta — " +
      "pode ser a rede separando os aparelhos. Vocês seguem juntos, " +
      "mas o ping segue o do mundo lá fora. No botão de servidor " +
      "dá pra tentar de novo sem sair daqui.", "#ffb03a");
  }
  if (antes !== onlRedeLigacao){
    onlAtualizarBotaoServidor();
    onlMostrarPing();
    if (!onlModalServEl.hidden) onlLigarBlocoServidor("Modal");
  }
  return onlRedeLigacao;
}
/* tentar de novo sem sair da sala: derruba os pares e renegocia do
 * zero (candidatos novos, oferta nova dos dois lados via "chama") */
function onlRedeTentarDireto(){
  if (!onlRede) return;
  onlRedeTentativas = {};
  onlRedeAvisouReserva = false;
  onlRedeEntrouEm = Date.now(); /* nova janela de tentativa */
  Object.keys(onlRedePares).forEach(onlRedeFecharPar);
  onlRedeRetry = {};
  onlRede.membros.forEach(function(m){
    if (m.token === onlToken) return;
    if (String(onlToken) < String(m.token)) onlRedeCriarPar(m.token, false);
    else onlRedeSinalizar(m.token, "chama", {});
  });
  onlRedeAtualizarLigacao();
  onlToast("Tentando a ligação direta de novo, recruta…", "#7ee787");
}
function onlRedeOferecer(token, par, reiniciarIce){
  var opcoes = reiniciarIce ? { iceRestart:true } : undefined;
  par.pc.createOffer(opcoes).then(function(oferta){
    return par.pc.setLocalDescription(oferta).then(function(){
      onlRedeSinalizar(token, "oferta",
        { sdp:par.pc.localDescription.sdp });
    });
  }).catch(function(){});
}
function onlRedeCriarPar(token, responder){
  if (onlRedePares[token]) return onlRedePares[token];
  var RTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  if (!RTC) return null;
  var pc;
  /* iceCandidatePoolSize: candidatos coletados antes da oferta, pra
   * negociação não esperar o STUN no meio do caminho. bundlePolicy
   * max-bundle: um transporte só pros dois canais. */
  try{ pc = new RTC({ iceServers:ONL_VOZ_ICE,
                      iceCandidatePoolSize:4,
                      bundlePolicy:"max-bundle" }); }
  catch(e){ return null; }
  var par = { pc:pc, rapido:null, seguro:null, pendentes:[],
              pronto:false, retryEm:0, criadoEm:Date.now(),
              reiniciouIce:false, desconectadoEm:0 };
  onlRedePares[token] = par;
  onlRedeTentativas[token] = (onlRedeTentativas[token] || 0) + 1;
  pc.onicecandidate = function(ev){
    if (ev.candidate){
      /* diagnóstico sem endereço: só o tipo do caminho tentado */
      var tipo = / typ ([a-z]+)/.exec(
        (ev.candidate.candidate || "")) || [];
      var chave = "cand_" + (tipo[1] || "?");
      onlRedeDiag.enviados[chave] = (onlRedeDiag.enviados[chave] || 0) + 1;
      onlRedeSinalizar(token, "ice", { candidato:ev.candidate.toJSON
          ? ev.candidate.toJSON() : ev.candidate });
    }
  };
  pc.ondatachannel = function(ev){
    onlRedeConfigurarCanal(token, par, ev.channel);
  };
  pc.onconnectionstatechange = function(){
    if (pc.connectionState === "connected"){
      par.desconectadoEm = 0;
      onlRedeAtualizarLigacao();
    } else if (pc.connectionState === "disconnected"){
      /* "disconnected" pode voltar sozinho; se ficar, o ciclo de
       * sincronização reinicia o ICE em vez de esperar o "failed",
       * que em rede doméstica pode levar meio minuto pra declarar */
      if (!par.desconectadoEm) par.desconectadoEm = Date.now();
    } else if (pc.connectionState === "failed" ||
        pc.connectionState === "closed"){
      onlRedeFecharPar(token);
      onlRedeRetry[token] = Date.now() + 3000;
      /* quem responde pede nova oferta; quem oferece recria no ciclo */
      if (String(onlToken) > String(token))
        onlRedeSinalizar(token, "chama", {});
      onlRedeAtualizarLigacao();
    }
  };
  /* token menor oferece (mesma regra da call: sem atropelo) */
  if (!responder && String(onlToken) < String(token)){
    try{
      onlRedeConfigurarCanal(token, par, pc.createDataChannel("rapido",
        { ordered:false, maxRetransmits:0 }));
      onlRedeConfigurarCanal(token, par, pc.createDataChannel("seguro"));
    }catch(e){}
    onlRedeOferecer(token, par, false);
  }
  return par;
}
var onlRedeRetry = {};
function onlRedeSincronizarPares(){
  if (!onlRede){ onlRedeFecharPares(); onlRedeLigacao = "sozinho";
    return; }
  var alvos = onlRede.membros.map(function(m){ return m.token; })
    .filter(function(t){ return t !== onlToken; });
  Object.keys(onlRedePares).forEach(function(t){
    if (alvos.indexOf(t) < 0) onlRedeFecharPar(t);
  });
  var agora = Date.now();
  alvos.forEach(function(token){
    var par = onlRedePares[token];
    if (par){
      /* Par preso em "connecting" era o buraco: ninguém mexia nele
       * até o navegador declarar "failed" (meio minuto ou nunca).
       * Watchdog: 7s sem fechar, quem oferece reinicia o ICE
       * (candidatos novos, mesma ligação); 16s, derruba e renegocia
       * do zero. Quem responde pede oferta nova pelo "chama". */
      var idade = agora - (par.criadoEm || agora);
      var travado = !par.pronto &&
        (idade > 16000 ||
         (par.desconectadoEm && agora - par.desconectadoEm > 6000));
      if (travado && (onlRedeTentativas[token] || 0) < 4){
        onlRedeFecharPar(token);
        onlRedeRetry[token] = agora + 1000;
        if (String(onlToken) > String(token))
          onlRedeSinalizar(token, "chama", {});
        return;
      }
      if (!par.pronto && !par.reiniciouIce && idade > 7000 &&
          String(onlToken) < String(token) &&
          par.pc.signalingState === "stable"){
        par.reiniciouIce = true;
        onlRedeOferecer(token, par, true);
      }
      return;
    }
    if (onlRedeRetry[token] && agora < onlRedeRetry[token]) return;
    if ((onlRedeTentativas[token] || 0) >= 4) return; /* reserva assume */
    if (String(onlToken) < String(token)){
      delete onlRedeRetry[token];
      onlRedeCriarPar(token, false);
    } else if (agora - onlRedeEntrouEm > 4000){
      /* sou quem responde e a oferta não veio: chama o outro lado */
      onlRedeRetry[token] = agora + 5000;
      onlRedeSinalizar(token, "chama", {});
    }
  });
  /* estado real + aviso honesto quando cai na reserva */
  onlRedeAtualizarLigacao();
}
setInterval(onlRedeSincronizarPares, 2000);
function onlRedeReceberSinal(msg){
  onlRedeDiag.recebidos[msg.sinal] =
    (onlRedeDiag.recebidos[msg.sinal] || 0) + 1;
  var token = msg.de;
  if (!onlRede || !token) return;
  if (!onlRede.membros.some(function(m){ return m.token === token; }))
    return;
  var dados = msg.dados || {};
  if (msg.sinal === "chama"){
    var atual = onlRedePares[token];
    if (atual && atual.pronto) return;
    /* negociação jovem em andamento não se derruba: o "chama"
     * repetido do outro lado matava a ligação que estava fechando */
    if (atual && Date.now() - (atual.criadoEm || 0) < 6000) return;
    if (String(onlToken) < String(token)){
      onlRedeFecharPar(token);
      delete onlRedeRetry[token];
      onlRedeCriarPar(token, false);
    }
    return;
  }
  if (msg.sinal === "oferta"){
    onlRedeFecharPar(token); /* oferta nova = ligação nova */
    var par = onlRedeCriarPar(token, true);
    if (!par) return;
    par.pc.setRemoteDescription({ type:"offer", sdp:dados.sdp })
      .then(function(){ return par.pc.createAnswer(); })
      .then(function(resp){ return par.pc.setLocalDescription(resp); })
      .then(function(){
        onlRedeSinalizar(token, "resposta", { sdp:par.pc.localDescription.sdp });
        (par.pendentes || []).forEach(function(c){
          par.pc.addIceCandidate(c).catch(function(){});
        });
        par.pendentes = [];
      }).catch(function(){});
  } else if (msg.sinal === "resposta"){
    var p2 = onlRedePares[token];
    if (!p2) return;
    p2.pc.setRemoteDescription({ type:"answer", sdp:dados.sdp })
      .then(function(){
        (p2.pendentes || []).forEach(function(c){
          p2.pc.addIceCandidate(c).catch(function(){});
        });
        p2.pendentes = [];
      }).catch(function(){});
  } else if (msg.sinal === "ice"){
    var p3 = onlRedePares[token];
    if (!p3 || !dados.candidato) return;
    if (!p3.pc.remoteDescription || !p3.pc.remoteDescription.type)
      p3.pendentes.push(dados.candidato);
    else p3.pc.addIceCandidate(dados.candidato).catch(function(){});
  }
}
/* presença direta: mesmo retrato que o servidor broadcastaria, mas
 * entregue na hora pelo canal rápido — é ela que a tela desenha */
function onlRedeEnviarPresenca(presenca){
  if (!onlRede) return;
  var sala = onlDuelo ? "duelo"
    : onlInstancia
      ? (onlInstancia.destino === "biblioteca" ? "biblioteca"
         : "masmorra:" + onlInstancia.destino)
      : "lobby";
  var jogador = Object.assign({}, presenca, {
    token:onlToken, nome:onlUsername, sala:sala,
    timeId:onlTime.timeId || null,
    instanciaId:onlInstancia ? onlInstancia.id : null,
    dueloId:onlDuelo ? onlDuelo.id : null,
    host:!!(onlInstancia && onlInstancia.voceHost),
    morto:!!onlMorto });
  delete jogador.type;
  var envelope = { type:"presencaRede", de:onlToken, jogador:jogador };
  onlRede.membros.forEach(function(m){
    if (m.token !== onlToken) onlRedeMandar(m.token, envelope, true);
  });
}

/* ---------------- HTTP: conta e perfil ---------------- */
function onlFetch(caminho, opcoes){
  opcoes = opcoes || {};
  var ctrl = ("AbortController" in window) ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function(){ ctrl.abort(); }, opcoes.timeout || 9000) : null;
  var init = { method: opcoes.method || "GET", headers: {} };
  if (ctrl) init.signal = ctrl.signal;
  if (opcoes.keepalive) init.keepalive = true;
  if (onlSession) init.headers["Authorization"] = "Bearer " + onlSession;
  if (opcoes.corpo !== undefined){
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(opcoes.corpo);
  }
  return fetch(onlBaseHttp() + caminho, init).then(function(resp){
    if (timer) clearTimeout(timer);
    return resp.json().catch(function(){ return {}; }).then(function(dados){
      return { status: resp.status, dados: dados || {} };
    });
  }, function(err){
    if (timer) clearTimeout(timer);
    throw err;
  });
}
/* falha de rede não é "fora do ar" na primeira: tenta de novo quietinho */
function onlFetchComRetry(caminho, opcoes, aoTentar){
  var tentativas = 0;
  function tenta(){
    tentativas++;
    return onlFetch(caminho, opcoes).catch(function(err){
      if (tentativas >= 3) throw err;
      if (aoTentar) aoTentar(tentativas + 1);
      return new Promise(function(res){ setTimeout(res, 700 * tentativas); })
        .then(tenta);
    });
  }
  return tenta();
}

var onlModoConta = "entrar"; /* entrar | criar */
function onlErroConta(msg){
  var elx = onlEl("onlContaErro");
  elx.textContent = msg || "";
  elx.classList.toggle("show", !!msg);
}
function onlModoContaUI(modo){
  onlModoConta = modo;
  onlEl("onlAbaEntrar").classList.toggle("on", modo === "entrar");
  onlEl("onlAbaCriar").classList.toggle("on", modo === "criar");
  onlEl("onlContaBtn").textContent =
    modo === "criar" ? "CRIAR E ENTRAR" : "ENTRAR NA BASE";
  onlEl("onlSenha").setAttribute("autocomplete",
    modo === "criar" ? "new-password" : "current-password");
  onlEl("onlContaDica").textContent = modo === "criar"
    ? "Usuário de 3 a 18 letras, números ou _. Senha de 6 ou mais. " +
      "Esse nome vai ficar acima da cabeça do teu herói."
    : "Conta nova? Toca em Criar conta: usuário de 3 a 18 letras, " +
      "números ou _, senha de 6 ou mais.";
  onlErroConta("");
}
onlEl("onlAbaEntrar").addEventListener("click", function(){ onlModoContaUI("entrar"); });
onlEl("onlAbaCriar").addEventListener("click", function(){ onlModoContaUI("criar"); });
["onlUsuario","onlSenha"].forEach(function(id){
  onlEl(id).addEventListener("keydown", function(e){
    if (e.key === "Enter"){ e.preventDefault(); onlSubmeterConta(); }
  });
});
onlEl("onlContaBtn").addEventListener("click", onlSubmeterConta);

/* QR code do endereço local (Caio, 2026-12-20): no celular Android o
 * nome masmorras.local NÃO resolve (DNS_PROBE_FINISHED_NXDOMAIN na
 * mão do Caio) — o caminho de um toque pro celular é a câmera no QR
 * da tela de quem hospeda. Encoder próprio, sem dependência: byte
 * mode, correção M, versões 1-10 (endereço local cabe folgado). */
var ONL_QR_TABELA = [ /* [totalCodewords, ecPorBloco, [[blocos, dadosPorBloco],...]] */
  [26,10,[[1,16]]],[44,16,[[1,28]]],[70,26,[[1,44]]],[100,18,[[2,32]]],
  [134,24,[[2,43]]],[172,16,[[4,27]]],[196,18,[[4,31]]],
  [242,22,[[2,38],[2,39]]],[292,22,[[3,36],[2,37]]],[346,26,[[4,43],[1,44]]]
];
var ONL_QR_ALINHA = [[],[6,18],[6,22],[6,26],[6,30],[6,34],
  [6,22,38],[6,24,42],[6,26,46],[6,28,50]];
var ONL_QR_RESTO = [0,7,7,7,7,7,0,0,0,0];
var ONL_QR_VERSAO_INFO = {7:0x07C94,8:0x085BC,9:0x09A99,10:0x0A4D3};
var onlQrExp = [], onlQrLog = [];
(function(){
  var x = 1;
  for (var i = 0; i < 255; i++){
    onlQrExp[i] = x; onlQrLog[x] = i;
    x <<= 1; if (x & 0x100) x ^= 0x11D;
  }
  for (var j = 255; j < 512; j++) onlQrExp[j] = onlQrExp[j - 255];
})();
function onlQrMul(a, b){ return (!a || !b) ? 0 : onlQrExp[onlQrLog[a] + onlQrLog[b]]; }
function onlQrEc(dados, nEc){
  var gen = [1];
  for (var i = 0; i < nEc; i++){
    var novo = new Array(gen.length + 1).fill(0);
    for (var j = 0; j < gen.length; j++){
      novo[j] ^= onlQrMul(gen[j], onlQrExp[i]);
      novo[j + 1] ^= gen[j];
    }
    gen = novo;
  }
  var resto = new Array(nEc).fill(0);
  dados.forEach(function(b){
    var fator = b ^ resto.shift();
    resto.push(0);
    for (var k = 0; k < nEc; k++)
      resto[k] ^= onlQrMul(gen[nEc - 1 - k], fator);
  });
  return resto;
}
function onlQrMatriz(texto){
  var bytes = [];
  for (var i = 0; i < texto.length; i++){
    var c = texto.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800){ bytes.push(0xC0 | (c >> 6), 0x80 | (c & 63)); }
    else bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  var versao = 0, tabela = null, capacidade = 0;
  for (var v = 1; v <= 10; v++){
    var t = ONL_QR_TABELA[v - 1];
    var dadosTotal = t[2].reduce(function(s, g){ return s + g[0] * g[1]; }, 0);
    var bitsCab = 4 + (v < 10 ? 8 : 16);
    if (bitsCab + bytes.length * 8 <= dadosTotal * 8){
      versao = v; tabela = t; capacidade = dadosTotal; break;
    }
  }
  if (!versao) return null;
  var bits = [];
  function empurrar(valor, n){
    for (var k = n - 1; k >= 0; k--) bits.push((valor >> k) & 1);
  }
  empurrar(0x4, 4); /* byte mode */
  empurrar(bytes.length, versao < 10 ? 8 : 16);
  bytes.forEach(function(b){ empurrar(b, 8); });
  var teto = capacidade * 8;
  empurrar(0, Math.min(4, teto - bits.length));
  while (bits.length % 8) bits.push(0);
  var dadosCw = [];
  for (var d = 0; d < bits.length; d += 8){
    var cw = 0;
    for (var b2 = 0; b2 < 8; b2++) cw = (cw << 1) | bits[d + b2];
    dadosCw.push(cw);
  }
  for (var p = 0; dadosCw.length < capacidade; p++)
    dadosCw.push(p % 2 ? 0x11 : 0xEC);
  var blocos = [], pos = 0;
  tabela[2].forEach(function(g){
    for (var n = 0; n < g[0]; n++){
      var bloco = dadosCw.slice(pos, pos + g[1]); pos += g[1];
      blocos.push({ dados:bloco, ec:onlQrEc(bloco, tabela[1]) });
    }
  });
  var finais = [];
  var maxDados = Math.max.apply(null, blocos.map(function(b){ return b.dados.length; }));
  for (var m = 0; m < maxDados; m++)
    blocos.forEach(function(b){ if (m < b.dados.length) finais.push(b.dados[m]); });
  for (var e = 0; e < tabela[1]; e++)
    blocos.forEach(function(b){ finais.push(b.ec[e]); });
  var fluxo = [];
  finais.forEach(function(cw){ empurrarFluxo(cw); });
  function empurrarFluxo(cw){
    for (var k = 7; k >= 0; k--) fluxo.push((cw >> k) & 1);
  }
  for (var r = 0; r < ONL_QR_RESTO[versao - 1]; r++) fluxo.push(0);

  var tam = versao * 4 + 17;
  function montar(mascara){
    var mod = [], fun = [];
    for (var y = 0; y < tam; y++){
      mod.push(new Array(tam).fill(false));
      fun.push(new Array(tam).fill(false));
    }
    function por(x, y, valor){
      if (x >= 0 && x < tam && y >= 0 && y < tam){
        mod[y][x] = !!valor; fun[y][x] = true;
      }
    }
    function buscador(cx, cy){
      for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++){
        var dist = Math.max(Math.abs(dx), Math.abs(dy));
        por(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
    buscador(3, 3); buscador(tam - 4, 3); buscador(3, tam - 4);
    for (var i2 = 0; i2 < tam; i2++){
      if (!fun[6][i2]) por(i2, 6, i2 % 2 === 0);
      if (!fun[i2][6]) por(6, i2, i2 % 2 === 0);
    }
    var centros = ONL_QR_ALINHA[versao - 1];
    centros.forEach(function(cy){
      centros.forEach(function(cx){
        if (fun[cy][cx]) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++)
          por(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    for (var f = 0; f < 9; f++){ fun[8][f] = true; fun[f][8] = true; }
    for (var f2 = 0; f2 < 8; f2++){
      fun[8][tam - 1 - f2] = true; fun[tam - 1 - f2][8] = true;
    }
    por(8, tam - 8, true); /* módulo escuro */
    if (versao >= 7){
      var info = ONL_QR_VERSAO_INFO[versao];
      for (var vi = 0; vi < 18; vi++){
        var bit = (info >> vi) & 1;
        por(Math.floor(vi / 3), vi % 3 + tam - 11, bit);
        por(vi % 3 + tam - 11, Math.floor(vi / 3), bit);
      }
    }
    var idx = 0;
    for (var direita = tam - 1; direita >= 1; direita -= 2){
      if (direita === 6) direita = 5;
      for (var vert = 0; vert < tam; vert++){
        for (var j2 = 0; j2 < 2; j2++){
          var x = direita - j2;
          var sobe = ((direita + 1) & 2) === 0;
          var y = sobe ? tam - 1 - vert : vert;
          if (fun[y][x]) continue;
          var bit2 = idx < fluxo.length ? fluxo[idx++] : 0;
          var inverte;
          switch (mascara){
            case 0: inverte = (x + y) % 2 === 0; break;
            case 1: inverte = y % 2 === 0; break;
            case 2: inverte = x % 3 === 0; break;
            case 3: inverte = (x + y) % 3 === 0; break;
            case 4: inverte = (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0; break;
            case 5: inverte = (x * y) % 2 + (x * y) % 3 === 0; break;
            case 6: inverte = ((x * y) % 2 + (x * y) % 3) % 2 === 0; break;
            default: inverte = ((x + y) % 2 + (x * y) % 3) % 2 === 0;
          }
          mod[y][x] = !!(bit2 ^ (inverte ? 1 : 0));
        }
      }
    }
    /* formato: correção M = 00, BCH + máscara fixa */
    var dadosFmt = mascara; /* (00 << 3) | mascara */
    var restoFmt = dadosFmt;
    for (var fb = 0; fb < 10; fb++)
      restoFmt = (restoFmt << 1) ^ ((restoFmt >> 9) * 0x537);
    var fmt = ((dadosFmt << 10) | restoFmt) ^ 0x5412;
    function bitFmt(i3){ return ((fmt >> i3) & 1) === 1; }
    for (var i4 = 0; i4 <= 5; i4++) por(8, i4, bitFmt(i4));
    por(8, 7, bitFmt(6)); por(8, 8, bitFmt(7)); por(7, 8, bitFmt(8));
    for (var i5 = 9; i5 < 15; i5++) por(14 - i5, 8, bitFmt(i5));
    for (var i6 = 0; i6 < 8; i6++) por(tam - 1 - i6, 8, bitFmt(i6));
    for (var i7 = 8; i7 < 15; i7++) por(8, tam - 15 + i7, bitFmt(i7));
    por(8, tam - 8, true);
    return mod;
  }
  function penalidade(mod){
    var pontos = 0, escuros = 0;
    for (var y = 0; y < tam; y++){
      var corrida = 1;
      for (var x = 0; x < tam; x++){
        if (mod[y][x]) escuros++;
        if (x > 0 && mod[y][x] === mod[y][x - 1]) corrida++;
        else { if (corrida >= 5) pontos += corrida - 2; corrida = 1; }
        if (x > 0 && y > 0 && mod[y][x] === mod[y][x - 1] &&
            mod[y][x] === mod[y - 1][x] && mod[y][x] === mod[y - 1][x - 1])
          pontos += 3;
      }
      if (corrida >= 5) pontos += corrida - 2;
    }
    var pct = escuros * 100 / (tam * tam);
    pontos += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return pontos;
  }
  var melhor = null, melhorPontos = Infinity;
  for (var masc = 0; masc < 8; masc++){
    var candidato = montar(masc);
    var pts = penalidade(candidato);
    if (pts < melhorPontos){ melhorPontos = pts; melhor = candidato; }
  }
  return { tamanho:tam, modulos:melhor };
}
function onlDesenharQr(canvas, texto){
  var qr = onlQrMatriz(texto);
  if (!qr || !canvas) return false;
  var margem = 2, escala = 8;
  canvas.width = (qr.tamanho + margem * 2) * escala;
  canvas.height = canvas.width;
  var ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff8e6";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#2a1a12";
  for (var y = 0; y < qr.tamanho; y++)
    for (var x = 0; x < qr.tamanho; x++)
      if (qr.modulos[y][x])
        ctx.fillRect((x + margem) * escala, (y + margem) * escala, escala, escala);
  canvas.setAttribute("aria-label", "QR code do endereço " + texto);
  return true;
}
window.__onlQr = { matriz:onlQrMatriz };

/* troca de servidor: mesmo bloco guiado no login e nas configs
 * (pause). Ninguém digita IP no caminho principal (Caio, 2026-12-20). */
/* Descoberta pelo servidor global (jogador só de celular, Caio
 * 2026-12-20): o servidor da casa se anuncia no global; quem está
 * logado no oficial e sai pela mesma rede vê o servidor aqui e entra
 * com um toque — sem QR, sem outra tela, sem digitar nada. */
var onlRedeGlobalCache = { em:0, servidores:[], salas:[] };
function onlBuscarServidoresRede(forcar){
  if (onlServidor.detectado || !onlSession)
    return Promise.resolve({ servidores:[], salas:[] });
  if (!forcar && Date.now() - onlRedeGlobalCache.em < 20000)
    return Promise.resolve(onlRedeGlobalCache);
  return onlFetch("/api/rede/procurar", {}).then(function(r){
    var dados = (r.dados && r.dados.ok) ? r.dados : {};
    onlRedeGlobalCache = { em:Date.now(),
      servidores:dados.servidores || [], salas:dados.salas || [] };
    window.__onlRedeGlobal = onlRedeGlobalCache;
    return onlRedeGlobalCache;
  }).catch(function(){ return onlRedeGlobalCache; });
}
function onlHtmlServidoresRede(achados){
  var lista = (achados && achados.servidores) || [];
  var salas = ((achados && achados.salas) || []).filter(function(v){
    return v.anfitriaoToken !== onlToken &&
      !(onlRede && onlRede.id === v.id);
  });
  if (!lista.length && !salas.length) return "";
  return '<p class="onl-serv-explica"><b>Achei servidor nesta ' +
    "Wi-Fi, recruta.</b> Toca pra entrar já logado, com teu " +
    "progresso junto:</p>" +
    salas.map(function(v, i){
      return '<button type="button" class="onl-btn menor" ' +
        'data-rede-sala="' + i + '">IR PRO SERVIDOR DE ' +
        onlEsc(String(v.anfitriao || "amigo").toUpperCase()) +
        " NESTA REDE" +
        (v.jogadores ? " (" + Number(v.jogadores) +
          (Number(v.jogadores) === 1 ? " jogador" : " jogadores") + ")" : "") +
        "</button>";
    }).join("") +
    lista.map(function(v, i){
      return '<button type="button" class="onl-btn menor" ' +
        'data-rede-global="' + i + '">IR PRO SERVIDOR DESTA REDE' +
        (v.jogadores ? " (" + Number(v.jogadores) +
          (Number(v.jogadores) === 1 ? " jogador" : " jogadores") + ")" : "") +
        "</button>";
    }).join("");
}
function onlHtmlAvancado(sufixo){
  return '<details class="onl-serv-avancado">' +
    "<summary>Avançado: abrir outro endereço</summary>" +
    '<label class="onl-campo"><span>Endereço do servidor local</span>' +
    '<input id="onlServidorEndereco' + sufixo + '" ' +
    'placeholder="ex.: 192.168.0.10:8090" autocapitalize="none" ' +
    'spellcheck="false" inputmode="url"></label>' +
    '<button type="button" class="onl-btn azul menor" ' +
    'id="onlServidorAplicar' + sufixo + '">ABRIR ESSE ENDEREÇO</button>' +
    '<p class="onl-dica">Só usa isso se o botão principal não ' +
    "resolver. O endereço aparece na tela do computador que está " +
    "rodando o jogo (login ou pause) e no console quando o servidor " +
    "sobe. Copia de lá — não precisa adivinhar nada.</p></details>";
}
function onlHtmlBlocoServidor(sufixo){
  var explica = '<p class="onl-serv-explica">Servidor local é jogar ' +
    "com amigos na mesma rede Wi-Fi, num computador aí da casa. " +
    "Trocando, teu login vai junto: já entra logado, sem digitar " +
    "senha de novo, e teu progresso acompanha dos dois lados.</p>";
  if (onlServidor.detectado){
    return '<p class="onl-serv-status">Você está no servidor local ' +
      "desta rede</p>" + explica +
      '<p class="onl-serv-explica">Pra um amigo entrar, ele abre ' +
      "este endereço no navegador dele, na mesma Wi-Fi:</p>" +
      '<span class="onl-serv-endereco" id="onlServidorCompartilhar' +
      sufixo + '">http://' + onlEsc(location.host) + "/</span>" +
      '<canvas class="onl-qr" id="onlServidorQr' + sufixo + '" ' +
      'role="img" aria-label="QR code do endereço do servidor local"></canvas>' +
      '<p class="onl-serv-explica">No celular, o caminho de um toque é ' +
      "apontar a câmera pra este código: ele abre o jogo já neste " +
      "servidor. Depois é só entrar com a conta de cada um.</p>" +
      '<button type="button" class="onl-btn azul menor" ' +
      'id="onlServidorCopiar' + sufixo + '">COPIAR ENDEREÇO</button>' +
      '<button type="button" class="onl-btn azul menor" ' +
      'id="onlServidorCompartilharBtn' + sufixo + '">MANDAR CONVITE PRO AMIGO</button>' +
      '<button type="button" class="onl-btn menor" ' +
      'id="onlServidorOficial' + sufixo + '">VOLTAR PRO SERVIDOR DO JOGO (GLOBAL)</button>' +
      '<button type="button" class="onl-btn azul menor" ' +
      'id="onlFicarAqui' + sufixo + '">FICAR NESTE SERVIDOR</button>' +
      '<div id="onlServidorVizinhos' + sufixo + '"></div>' +
      onlHtmlAvancado(sufixo);
  }
  /* Servidor desta rede criado no navegador (Caio, 2026-12-20):
   * chegou numa casa sem servidor instalado, cria um aqui num toque.
   * Rede local é OPCIONAL — quem preferir fica no mundo lá fora. */
  if (onlRede){
    var quantos = onlRede.membros.length;
    return '<p class="onl-serv-status">Você está no servidor ' +
      (onlRede.voceAnfitriao ? "desta rede (você é o anfitrião)"
        : "de " + onlEsc(onlRede.anfitriaoNome) + " nesta rede") +
      "</p>" +
      '<p class="onl-serv-explica">' + quantos +
      (quantos === 1 ? " recruta aqui" : " recrutas aqui") +
      ": " + onlRede.membros.map(function(m){
        return onlEsc(m.nome) + (m.token === onlToken ? " (você)" : "");
      }).join(", ") + ". " +
      (quantos < 2
        ? "Esperando os amigos entrarem; tua conta e teu " +
          "progresso seguem salvos no servidor do jogo."
        : onlRedeLigacao === "direta"
          ? "<b>Ligação direta nesta Wi-Fi</b> — o ping é o da " +
            "rede local. Tua conta e teu progresso seguem salvos " +
            "no servidor do jogo."
          : onlRedeLigacao === "reserva"
            ? "<b>A ligação direta não fechou nesta Wi-Fi</b>, " +
              "recruta — pode ser a rede separando os aparelhos. " +
              "Vocês seguem juntos, mas o ping segue o do mundo " +
              "lá fora. Tenta de novo aqui embaixo, sem sair."
            : "Ligando direto com os aparelhos desta Wi-Fi…") +
      "</p>" +
      (quantos >= 2 && onlRedeLigacao === "reserva"
        ? '<button type="button" class="onl-btn azul menor" ' +
          'id="onlRedeTentarDireto' + sufixo +
          '">TENTAR A LIGAÇÃO DIRETA DE NOVO</button>'
        : "") +
      (onlRede.voceAnfitriao
        ? '<p class="onl-serv-explica">Quem abrir o jogo nesta ' +
          "Wi-Fi recebe o convite e entra já logado. Deixa a aba " +
          "aberta — voltar pro global fecha a sala pra todo " +
          "mundo, sem perder progresso.</p>"
        : '<p class="onl-serv-explica">Voltar pro global é um ' +
          "toque, já logado — e dá pra entrar de novo aqui " +
          "quando quiser.</p>") +
      '<button type="button" class="onl-btn menor" ' +
      'id="onlRedeSair' + sufixo + '">VOLTAR PRO SERVIDOR DO JOGO (GLOBAL)</button>' +
      '<button type="button" class="onl-btn azul menor" ' +
      'id="onlFicarAqui' + sufixo + '">FICAR NESTE SERVIDOR</button>' +
      onlHtmlAvancado(sufixo);
  }
  var explicaOpcional = '<p class="onl-serv-explica">Rede local é ' +
    "<b>opcional</b>, recruta: amigos da mesma Wi-Fi, ping bem " +
    "baixo. Quem preferir fica aqui, com todo mundo. Login e " +
    "progresso vão junto dos dois lados, sem digitar senha.</p>";
  return '<p class="onl-serv-status">Você está no servidor do jogo ' +
    "(global)</p>" + explicaOpcional +
    '<div id="onlServidorRedeGlobal' + sufixo + '"></div>' +
    (onlRedeSuporta()
      ? '<button type="button" class="onl-btn menor" ' +
        'id="onlRedeCriar' + sufixo + '">CRIAR E IR PRO SERVIDOR DESTA REDE</button>' +
        '<p class="onl-serv-explica">Sem instalar nada: o jogo te ' +
        "leva pra dentro já logado e os amigos desta Wi-Fi " +
        "recebem o convite.</p>"
      : '<p class="onl-serv-explica">Este navegador não abre ' +
        "ligação direta com os amigos da rede, recruta — você " +
        "segue no mundo lá fora, sem problema.</p>") +
    '<button type="button" class="onl-btn azul menor" ' +
    'id="onlFicarAqui' + sufixo + '">FICAR NO SERVIDOR DO JOGO (GLOBAL)</button>' +
    onlHtmlAvancado(sufixo);
}
function onlLigarBlocoServidor(sufixo){
  var bloco = onlEl("onlServidorBloco" + sufixo);
  if (!bloco) return;
  bloco.innerHTML = onlHtmlBlocoServidor(sufixo);
  function avisar(msg){
    if (sufixo === "Login") onlErroConta(msg);
    else if (sufixo === "Modal"){
      var aviso = onlEl("onlModalAviso");
      if (aviso){ aviso.textContent = msg || ""; aviso.classList.toggle("show", !!msg); }
      else onlToast(msg, "#ffb03a");
    }
    else onlToast(msg, "#ffb03a");
  }
  var caixaRede = onlEl("onlServidorRedeGlobal" + sufixo);
  if (caixaRede){
    onlBuscarServidoresRede(true).then(function(achados){
      if (!document.body.contains(caixaRede)) return;
      var html = onlHtmlServidoresRede(achados);
      /* sem servidor nesta rede, nada de botão pro endereço velho
         de outra casa (era ele que virava página morta): as opções
         úteis aqui são criar um servidor nesta rede ou seguir no
         mundo lá fora, que é opcional e tá tudo bem. */
      caixaRede.innerHTML = html ||
        '<p class="onl-serv-explica">Não achei servidor nesta ' +
        "rede agora, recruta — cria um aqui embaixo pros amigos " +
        "desta Wi-Fi, ou segue no mundo lá fora.</p>";
      var salas = (achados.salas || []).filter(function(v){
        return v.anfitriaoToken !== onlToken &&
          !(onlRede && onlRede.id === v.id);
      });
      caixaRede.querySelectorAll("[data-rede-sala]").forEach(function(btn){
        btn.addEventListener("click", function(){
          var v = salas[Number(btn.getAttribute("data-rede-sala"))];
          if (v) onlRedeEntrar(v.id);
        });
      });
      caixaRede.querySelectorAll("[data-rede-global]").forEach(function(btn){
        btn.addEventListener("click", function(){
          var v = (achados.servidores || [])[
            Number(btn.getAttribute("data-rede-global"))];
          if (v) onlAbrirServidorLocal(
            String(v.endereco).replace(/^https?:\/\//, ""), avisar);
        });
      });
    });
  }
  var btnCriarRede = onlEl("onlRedeCriar" + sufixo);
  if (btnCriarRede) btnCriarRede.addEventListener("click", function(){
    if (!onlSession){
      avisar("Entra na tua conta primeiro, recruta — aí o botão " +
        "cria o servidor desta rede num toque.");
      return;
    }
    onlRedeCriar();
  });
  var btnSairRede = onlEl("onlRedeSair" + sufixo);
  if (btnSairRede) btnSairRede.addEventListener("click", onlRedeSair);
  var btnTentarDireto = onlEl("onlRedeTentarDireto" + sufixo);
  if (btnTentarDireto) btnTentarDireto.addEventListener("click",
    function(){ onlRedeTentarDireto();
      onlLigarBlocoServidor(sufixo); });
  /* o outro caminho, visível igual: ficar onde está, um toque */
  var btnFicar = onlEl("onlFicarAqui" + sufixo);
  if (btnFicar) btnFicar.addEventListener("click", function(){
    onlModalServEl.hidden = true;
    if ((state === "paused" || state === "panel") &&
        (scene === "lobby" || scene === "biblioteca") &&
        typeof closeToGame === "function") closeToGame();
    onlToast(onlRede || onlServidor.detectado
      ? "Você segue no servidor desta rede, recruta."
      : "Você segue no servidor do jogo (global), recruta — " +
        "rede local é opcional.", "#7ee787");
  });
  var btnOficial = onlEl("onlServidorOficial" + sufixo);
  if (btnOficial) btnOficial.addEventListener("click", function(){
    onlAplicarServidor("oficial", "", avisar);
  });
  var btnAplicar = onlEl("onlServidorAplicar" + sufixo);
  var inp = onlEl("onlServidorEndereco" + sufixo);
  if (btnAplicar && inp) btnAplicar.addEventListener("click", function(){
    onlAbrirServidorLocal(inp.value, avisar, true);
  });
  var caixa = onlEl("onlServidorCompartilhar" + sufixo);
  var qrCanvas = onlEl("onlServidorQr" + sufixo);
  function desenharQrDoEndereco(){
    if (qrCanvas && caixa)
      qrCanvas.hidden = !onlDesenharQr(qrCanvas, caixa.textContent.trim());
  }
  desenharQrDoEndereco();
  var btnCompartilhar = onlEl("onlServidorCompartilharBtn" + sufixo);
  if (btnCompartilhar && caixa) btnCompartilhar.addEventListener("click", function(){
    var txt = caixa.textContent.trim();
    if (navigator.share){
      navigator.share({ title:"RPG de Masmorras — servidor local",
        text:"Entra no meu servidor do RPG de Masmorras aqui de casa, na mesma Wi-Fi. É só tocar no link:",
        url:txt }).catch(function(){});
    } else if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(txt).then(function(){
        avisar("Endereço copiado, recruta: " + txt);
      }, function(){ avisar("Copia daqui, recruta: " + txt); });
    } else avisar("Copia daqui, recruta: " + txt);
  });
  var btnCopiar = onlEl("onlServidorCopiar" + sufixo);
  if (btnCopiar && caixa) btnCopiar.addEventListener("click", function(){
    var txt = caixa.textContent.trim();
    function feito(){ avisar("Endereço copiado, recruta: " + txt); }
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(txt).then(feito, function(){
        avisar("Copia daqui, recruta: " + txt);
      });
    else avisar("Copia daqui, recruta: " + txt);
  });
  /* quem já está no servidor local: pede ao servidor o nome fixo, o
   * endereço de compartilhar e os OUTROS servidores que ele ouviu
   * nesta rede (descoberta automática entre servidores) */
  if (onlServidor.detectado){
    fetch("/api/rede-local").then(function(r){ return r.json(); })
      .then(function(d){
        if (!d || !d.ok) return;
        if (caixa && /^(localhost|127\.|::1)/.test(location.hostname) &&
            d.enderecos && d.enderecos.length){
          caixa.textContent = d.enderecos[0];
          desenharQrDoEndereco(); /* QR com o IP real da rede */
        }
        var viz = onlEl("onlServidorVizinhos" + sufixo);
        if (viz && d.vizinhos && d.vizinhos.length){
          viz.innerHTML = '<p class="onl-serv-explica">Outros ' +
            "servidores encontrados nesta rede:</p>" +
            d.vizinhos.map(function(v, i){
              return '<button type="button" class="onl-btn azul menor" ' +
                'data-vizinho="' + i + '">ENTRAR EM ' +
                onlEsc(String(v.nome || "servidor da rede").toUpperCase()) +
                (v.jogadores ? " (" + Number(v.jogadores) +
                  (Number(v.jogadores) === 1 ? " jogador" : " jogadores") + ")" : "") +
                "</button>";
            }).join("");
          viz.querySelectorAll("[data-vizinho]").forEach(function(btn){
            btn.addEventListener("click", function(){
              var v = d.vizinhos[Number(btn.getAttribute("data-vizinho"))];
              if (v) onlAbrirServidorLocal(
                String(v.endereco).replace(/^https?:\/\//, ""), avisar);
            });
          });
        }
      }).catch(function(){});
  }
}
onlLigarBlocoServidor("Login");
/* botão visível no lobby + modal (Caio, 2026-12-20): servidor atual,
 * global, procurar nesta rede, encontrados e entrar já logado — o
 * mesmo bloco guiado do login/pause, sem enterrar em config */
function onlAtualizarBotaoServidor(){
  var btn = onlEl("onlServidorBtn"), txt = onlEl("onlServidorBtnTxt");
  if (!btn || !txt) return;
  txt.textContent = onlRede
    ? (onlRedeLigacao === "reserva"
        ? "Nesta rede, ping pelo mundo lá fora · trocar"
        : "Servidor desta rede · trocar")
    : onlServidor.detectado
      ? "Servidor local · trocar" : "Servidor do jogo · trocar";
  btn.hidden = !(onlComecou && (scene === "lobby" || scene === "biblioteca"));
}
function onlAbrirModalServidor(){
  var aviso = onlEl("onlModalAviso");
  if (aviso){ aviso.textContent = ""; aviso.classList.remove("show"); }
  onlLigarBlocoServidor("Modal");
  onlModalServEl.hidden = false;
  var placa = onlModalServEl.querySelector(".onl-placa");
  if (placa){ placa.scrollTop = 0; placa.focus({ preventScroll:true }); }
}
function onlFecharModalServidor(){ onlModalServEl.hidden = true; }
onlEl("onlServidorBtn").addEventListener("click", onlAbrirModalServidor);
onlEl("onlModalFechar").addEventListener("click", onlFecharModalServidor);
onlModalServEl.addEventListener("click", function(e){
  if (e.target === onlModalServEl) onlFecharModalServidor();
});
document.addEventListener("keydown", function(e){
  if (e.key === "Escape" && !onlModalServEl.hidden) onlFecharModalServidor();
});
setInterval(onlAtualizarBotaoServidor, 400);
onlAtualizarBotaoServidor();

/* Convite proativo (Caio, 2026-12-20): o jogo detecta servidor local
 * e PERGUNTA se quer se juntar aos amigos na mesma Wi-Fi, sem o
 * jogador precisar procurar. Limite honesto do navegador: a página
 * oficial (https) NÃO pode sondar a rede de casa — lá não há como
 * saber se existe servidor local agora, então o convite é pro
 * servidor local da última vez (conhecido neste aparelho). Já quem
 * está num servidor local ouve os vizinhos de verdade (o servidor
 * escuta a rede) e o convite é pro servidor encontrado. Não
 * incomodar: dispensou, não pergunta de novo na sessão; no máximo
 * 1 convite por servidor encontrado. */
var onlConviteServEl = document.createElement("div");
onlConviteServEl.className = "onl-convite";
onlConviteServEl.hidden = true;
onlStage.appendChild(onlConviteServEl);
function onlConviteDispensado(chave){
  try{ return sessionStorage.getItem("onl-convite-serv-" + chave) === "1"; }
  catch(e){ return false; }
}
function onlDispensarConvite(chave){
  try{ sessionStorage.setItem("onl-convite-serv-" + chave, "1"); }catch(e){}
}
function onlMostrarConviteServidor(chave, texto, aoEntrar){
  if (!onlConviteServEl.hidden) return;
  if (onlConviteDispensado(chave)) return;
  onlDispensarConvite(chave); /* 1 convite por servidor, mesmo ignorado */
  onlConviteServEl.innerHTML = "<p>" + texto + "</p>" +
    '<div class="onl-linha">' +
    '<button type="button" class="onl-btn menor" id="onlConviteServEntrar">' +
    "ENTRAR JÁ LOGADO</button>" +
    '<button type="button" class="onl-btn azul menor" id="onlConviteServNao">' +
    "AGORA NÃO</button></div>";
  onlConviteServEl.hidden = false;
  onlEl("onlConviteServEntrar").addEventListener("click", function(){
    onlConviteServEl.hidden = true;
    if (typeof aoEntrar === "function") aoEntrar();
    else onlAbrirServidorLocal(aoEntrar,
      function(msg){ onlToast(msg, "#ffb03a"); });
  });
  onlEl("onlConviteServNao").addEventListener("click", function(){
    onlConviteServEl.hidden = true;
  });
}
/* Resgate de troca de rede: estava no servidor local e ele sumiu
 * (mudou de Wi-Fi, computador desligou). Reconecta sozinho por um
 * tempo; se não voltar, oferece o mundo lá fora num toque — nunca
 * beco sem saída nem erro cru. Se reconectar, o cartão some. */
var onlResgateEl = document.createElement("div");
onlResgateEl.className = "onl-convite";
onlResgateEl.hidden = true;
onlStage.appendChild(onlResgateEl);
var onlResgateTimer = null, onlResgateDispensado = false;
function onlEsconderResgate(){
  if (onlResgateTimer){ clearTimeout(onlResgateTimer); onlResgateTimer = null; }
  onlResgateEl.hidden = true;
}
function onlAgendarResgate(){
  if (!onlServidor.detectado || !onlSession || onlResgateDispensado) return;
  if (onlResgateTimer || !onlResgateEl.hidden) return;
  onlResgateTimer = setTimeout(function(){
    onlResgateTimer = null;
    if (onlConectado || onlFecharDeProposito || onlOutraConexao) return;
    onlResgateEl.innerHTML = "<p>Perdi o servidor desta rede, " +
      "recruta — parece que você mudou de rede ou o computador de " +
      "lá desligou. Quer voltar pro <b>mundo lá fora</b> já logado? " +
      "Teu progresso vai junto.</p>" +
      '<div class="onl-linha">' +
      '<button type="button" class="onl-btn menor" id="onlResgateVoltar">' +
      "VOLTAR PRO MUNDO LÁ FORA</button>" +
      '<button type="button" class="onl-btn azul menor" id="onlResgateFicar">' +
      "FICAR TENTANDO AQUI</button></div>";
    onlResgateEl.hidden = false;
    window.__onlResgate = true;
    onlEl("onlResgateVoltar").addEventListener("click", function(){
      onlResgateEl.hidden = true;
      onlVoltarProGlobalResgate();
    });
    onlEl("onlResgateFicar").addEventListener("click", function(){
      onlResgateDispensado = true;
      onlResgateEl.hidden = true;
      onlToast("Seguimos tentando aqui, recruta. Se mudar de ideia, " +
        "o botão de servidor no lobby te leva de volta.", "#ffb03a");
    });
  }, 12000);
}
var onlUltimaBuscaVizinhos = 0;
function onlChecarConviteServidor(){
  if (!onlComecou || !onlSession) return;
  if (scene !== "lobby" && scene !== "biblioteca") return;
  if (!onlModalServEl.hidden || !onlConviteServEl.hidden) return;
  if (onlServidor.detectado){
    if (Date.now() - onlUltimaBuscaVizinhos < 15000) return;
    onlUltimaBuscaVizinhos = Date.now();
    fetch("/api/rede-local").then(function(r){ return r.json(); })
      .then(function(d){
        if (!d || !d.ok || !d.vizinhos || !d.vizinhos.length) return;
        for (var i = 0; i < d.vizinhos.length; i++){
          var v = d.vizinhos[i];
          var end = String(v.endereco || "").replace(/^https?:\/\//, "");
          if (!end || onlConviteDispensado(end)) continue;
          onlMostrarConviteServidor(end,
            "Achei outro servidor nesta rede, recruta: <b>" +
            onlEsc(String(v.nome || "servidor da rede")) + "</b>" +
            (v.jogadores ? " com " + Number(v.jogadores) +
              (Number(v.jogadores) === 1 ? " jogador" : " jogadores") : "") +
            ". Quer se juntar aos amigos na mesma Wi-Fi? Teu login " +
            "vai junto, sem digitar senha.", end);
          break;
        }
      }).catch(function(){});
  } else if (!onlServidor.detectado && !onlRede){
    if (Date.now() - onlUltimaBuscaVizinhos < 10000) return;
    onlUltimaBuscaVizinhos = Date.now();
    onlBuscarServidoresRede(true).then(function(achados){
      var salas = achados.salas || [];
      for (var k = 0; k < salas.length; k++){
        var sala = salas[k];
        if (sala.anfitriaoToken === onlToken) continue;
        var chaveSala = "sala:" + sala.id;
        if (onlConviteDispensado(chaveSala)) continue;
        (function(salaId){
          onlMostrarConviteServidor(chaveSala,
            "<b>" + onlEsc(String(sala.anfitriao || "Um amigo")) +
            "</b> criou um servidor nesta Wi-Fi, recruta" +
            (sala.jogadores ? ", com " + Number(sala.jogadores) +
              (Number(sala.jogadores) === 1 ? " jogador" : " jogadores") : "") +
            ". Quer se juntar aos amigos na mesma rede? Entra já " +
            "logado, progresso junto, pra jogar na mesma rede. Se " +
            "preferir, fica no mundo lá fora — é opcional.",
            function(){ onlRedeEntrar(salaId); });
        })(sala.id);
        return;
      }
      var lista = achados.servidores || [];
      for (var i = 0; i < lista.length; i++){
        var v = lista[i];
        var end = String(v.endereco || "").replace(/^https?:\/\//, "");
        if (!end || end === location.host || onlConviteDispensado(end)) continue;
        onlMostrarConviteServidor(end,
          "Achei um servidor nesta Wi-Fi, recruta" +
          (v.jogadores ? ", com " + Number(v.jogadores) +
            (Number(v.jogadores) === 1 ? " jogador" : " jogadores") : "") +
          ". Quer se juntar aos amigos na mesma rede? Teu login vai " +
          "junto, sem digitar senha — e o ping cai pra quase nada.", end);
        return;
      }
      /* nenhum servidor NESTA rede: sem convite pro endereço velho
         de outra rede — era ele que virava página morta quando o
         jogador trocava de Wi-Fi. Segue no global normalmente; se
         um amigo ligar um servidor aqui depois, a próxima checagem
         acha e o convite aparece sozinho. */
    });
  }
}
setInterval(onlChecarConviteServidor, 4000);
/* trocou de rede / voltou pra aba: checa já, sem esperar o ciclo */
document.addEventListener("visibilitychange", function(){
  if (!document.hidden){ onlUltimaBuscaVizinhos = 0;
    onlChecarConviteServidor(); }
});
window.addEventListener("focus", function(){
  onlUltimaBuscaVizinhos = 0; onlChecarConviteServidor();
});
window.addEventListener("online", function(){
  onlUltimaBuscaVizinhos = 0; onlChecarConviteServidor();
  if (onlSession && !onlConectado){ onlTentativa = 0; onlConectarWs(); }
});
window.addEventListener("offline", function(){
  if (onlComecou) onlToast("Sem rede por aqui, recruta. O jogo " +
    "espera você voltar — teu progresso está guardado.", "#ffb03a");
});
/* configs = pause do jogo (index.html): injeta o bloco do servidor
 * quando o pause abre, sem tocar no HTML do jogo offline */
(function onlInjetarServidorNoPause(){
  var painel = document.getElementById("overlayPanel");
  if (!painel || !window.MutationObserver) return;
  new MutationObserver(function(){
    if (!document.getElementById("resumeBtn")) return;
    if (document.getElementById("onlServidorBloco")) return;
    var bloco = document.createElement("div");
    bloco.className = "onl-servidor";
    bloco.id = "onlServidorBloco";
    painel.appendChild(bloco);
    onlLigarBlocoServidor("");
  }).observe(painel, { childList:true });
})();

function onlSubmeterConta(){
  var usuario = onlEl("onlUsuario").value.trim();
  var senha = onlEl("onlSenha").value;
  var btn = onlEl("onlContaBtn");
  if (!/^[A-Za-z0-9_]{3,18}$/.test(usuario)){
    onlErroConta("Nome de herói inválido, recruta: 3 a 18 letras, números ou _.");
    onlEl("onlUsuario").focus(); return;
  }
  if (senha.length < 6 || senha.length > 64){
    onlErroConta("A senha precisa de 6 a 64 caracteres, recruta.");
    onlEl("onlSenha").focus(); return;
  }
  btn.disabled = true;
  btn.textContent = onlModoConta === "criar" ? "CRIANDO…" : "ENTRANDO…";
  onlErroConta("");
  var rota = onlModoConta === "criar" ? "/api/cadastro" : "/api/login";
  onlFetchComRetry(rota, { method:"POST",
    corpo:{ username:usuario, password:senha } }, function(n){
      onlErroConta("A base demorou pra responder, recruta. Tentando de novo (" + n + "/3)…");
    }).then(function(r){
      btn.disabled = false;
      onlModoContaUI(onlModoConta);
      if (!r.dados.ok || !r.dados.session){
        onlErroConta(r.dados.erro ||
          "Não deu pra entrar agora, recruta. Confere os dados e tenta de novo.");
        return;
      }
      if (r.dados.sincronizacao && r.dados.sincronizacao.aviso)
        window.__onlSyncAviso = r.dados.sincronizacao.aviso;
      onlSession = r.dados.session;
      onlUsername = r.dados.username || usuario;
      onlToken = onlUsername.toLowerCase();
      onlSalvarSessao(r.dados.expiraEm);
      onlEl("onlSenha").value = "";
      onlDepoisDoLogin();
    }).catch(function(){
      btn.disabled = false;
      onlModoContaUI(onlModoConta);
      onlErroConta(onlServidor.modo === "local"
        ? "Sem resposta do servidor local, recruta. " + ONL_AJUDA_LOCAL +
          " Teu progresso continua salvo na conta."
        : "Sem resposta da base depois de 3 tentativas, recruta. " +
          "Confere a conexão e toca no botão pra tentar de novo — " +
          "teu progresso continua salvo na conta.");
    });
}

function onlDepoisDoLogin(){
  /* busca o perfil; se a rede falhar aqui, entra mesmo assim com o que
     houver no aparelho e salva depois (nunca trava na tela de conta) */
  onlFetchComRetry("/api/perfil", {}).then(function(r){
    if (r.status === 401){ onlSessaoCaiu(); return; }
    var perfil = (r.dados && r.dados.perfil) || null;
    /* conta antiga (legado): o servidor devolve perfil null + legado.
       Ignora o formato antigo com elegância: vale o snapshot local,
       se houver um deste mesmo dono no aparelho. O "true" diz que o
       servidor CONFIRMOU o perfil (null = conta sem progresso salvo):
       é isso que separa conta nova de falha de rede. */
    onlPrepararProgresso(perfil, true);
    onlEntrarNoJogo();
  }).catch(function(){
    onlPrepararProgresso(null, false);
    onlEntrarNoJogo();
    onlToast("Entrei sem carregar o perfil da conta, recruta — " +
      "vou salvar teu progresso assim que a conexão firmar.", "#ffb03a");
  });
}

function onlSessaoCaiu(){
  onlSession = null;
  try{ localStorage.removeItem(ONL_SESSAO_KEY); }catch(e){}
  onlRelogin = onlComecou;
  onlContaEl.hidden = false;
  onlErroConta("Tua sessão venceu ou foi encerrada, recruta. " +
    "Entra de novo que o progresso tá salvo na conta — depois disso " +
    "o login fica lembrado neste servidor.");
  if (onlUsername) onlEl("onlUsuario").value = onlUsername;
}

function onlEntrarNoJogo(){
  if (window.__onlSyncAviso){
    var avisoSync = window.__onlSyncAviso;
    window.__onlSyncAviso = null;
    setTimeout(function(){ onlToast(avisoSync, "#7be495"); }, 800);
  }
  onlContaEl.hidden = true;
  onlHudEl.hidden = false;
  onlStatusConexao();
  /* nome do herói = nome da conta, sem edição no menu */
  var nomeInput = document.getElementById("nameInput");
  if (nomeInput && !onlComecou){
    nomeInput.value = onlUsername;
    nomeInput.readOnly = true;
    nomeInput.title = "Nome da tua conta";
    var subs = document.querySelectorAll("#overlayPanel .sub");
    for (var i = 0; i < subs.length; i++)
      if (/offline/i.test(subs[i].textContent))
        subs[i].textContent = "Online, recruta: clica num personagem no lobby " +
          "pra chamar pro time. O portal puxa o time junto.";
  }
  if (player && onlComecou){
    player.name = onlUsername;
    /* corrida rara: começou antes do perfil chegar — aplica agora */
    onlAplicarSnapshotConta();
  }
  onlOutraConexao = false;
  onlFecharDeProposito = false;
  onlConectarWs();
  if (onlRelogin){
    onlRelogin = false;
    onlAgendarSalvar(300);
  }
}

onlEl("onlSairBtn").addEventListener("click", function(){
  /* salva, encerra a sessão e recarrega: próximo recruta entra limpo.
   * A marca do dono (ONL_DONO_KEY) FICA: é ela que diz de quem é o
   * progresso guardado no aparelho. Apagar a marca no logout era o
   * que fazia a conta nova seguinte herdar o nível de quem saiu. */
  var btn = this;
  btn.disabled = true; btn.textContent = "Salvando…";
  onlSalvarAgora().catch(function(){}).then(function(){
    return onlFetch("/api/logout", { method:"POST", corpo:{} })
      .catch(function(){ return null; });
  }).then(function(){
    try{
      localStorage.removeItem(ONL_SESSAO_KEY);
    }catch(e){}
    onlFecharDeProposito = true;
    onlRedeFecharPares();
    if (onlWs) try{ onlWs.close(); }catch(e){}
    location.reload();
  });
});

/* ---------------- perfil: semear, snapshot do herói, salvar ---------------- */
function onlSnapshotDoHeroi(){
  if (!player || !onlComecou) return onlSnapshotConta;
  return {
    v:1,
    gold:player.gold, materials:player.materials,
    weapons:player.weapons, weapon:player.weapon,
    weaponLevels:player.weaponLevels,
    spells:player.spells, spell:player.spell,
    spellSlots:player.spellSlots, activeSlot:player.activeSlot,
    spellLevels:player.spellLevels, manaLevel:player.manaLevel,
    skins:player.skins, skin:player.skin,
    pets:player.pets, pet:player.pet,
    level:player.level, xp:player.xp, xpNext:player.xpNext,
    /* na arena o maxHp tá inflado (x6): o save guarda sempre o base */
    maxHp:(onlDuelo && onlDuelo.maxHpBase) || player.maxHp,
    bonusMaxMp:player.bonusMaxMp || 0,
    potions:player.potions, kills:player.kills,
    magicBase:player.magicBase, speed:player.speed,
    critBonus:player.critBonus, dmgMult:player.dmgMult || 1,
    bossKills:bossKills, deathChests:deathChests,
    introVista:(typeof introSeen === "function" && introSeen())
  };
}
function onlMontarPerfil(){
  var perfil = {};
  ONL_CHAVES_PROGRESSO.concat(ONL_CHAVES_APARELHO).forEach(function(chave){
    try{
      var v = localStorage.getItem(chave);
      if (v !== null) perfil[chave] = v;
    }catch(e){}
  });
  var snap = onlSnapshotDoHeroi();
  if (snap) perfil[ONL_CONTA_KEY] = JSON.stringify(snap);
  return perfil;
}
function onlPrepararProgresso(perfil, perfilConfirmado){
  var donoLocal = null;
  try{ donoLocal = localStorage.getItem(ONL_DONO_KEY); }catch(e){}
  if (perfil && typeof perfil === "object"){
    ONL_CHAVES_PROGRESSO.concat([ONL_CONTA_KEY]).forEach(function(chave){
      try{
        if (typeof perfil[chave] === "string")
          localStorage.setItem(chave, perfil[chave]);
        else localStorage.removeItem(chave);
      }catch(e){}
    });
    ONL_CHAVES_APARELHO.forEach(function(chave){
      try{
        if (localStorage.getItem(chave) === null &&
            typeof perfil[chave] === "string")
          localStorage.setItem(chave, perfil[chave]);
      }catch(e){}
    });
    onlUltimoSalvo = JSON.stringify(onlMontarPerfil());
  } else if (donoLocal !== onlToken &&
             (donoLocal || perfilConfirmado)){
    /* Progresso no aparelho que NÃO é desta conta: outro recruta
     * usou o aparelho (dono diferente) ou ninguém assinou o save
     * local (save offline antigo / dono apagado no logout antigo).
     * Sem perfil salvo no servidor, conta nova nasce do zero —
     * era aqui que ela herdava nível 100+ de quem jogou antes no
     * aparelho e ainda salvava a herança na conta nova.
     * Só limpa com perfil confirmado pelo servidor ou dono
     * conhecido diferente: em falha de rede, sem dono conhecido,
     * vale o local pra não apagar progresso de quem só caiu. */
    ONL_CHAVES_PROGRESSO.concat([ONL_CONTA_KEY]).forEach(function(chave){
      try{ localStorage.removeItem(chave); }catch(e){}
    });
    onlUltimoSalvo = "";
  } else {
    /* mesmo dono no aparelho e nada salvo no servidor (ou rede
       falhou sem dono conhecido): vale o local */
    onlUltimoSalvo = "";
  }
  try{ localStorage.setItem(ONL_DONO_KEY, onlToken); }catch(e){}
  /* snapshot do herói pra aplicar depois do newPlayer do menu */
  onlSnapshotConta = null;
  try{
    var bruto = localStorage.getItem(ONL_CONTA_KEY);
    if (bruto) onlSnapshotConta = JSON.parse(bruto);
  }catch(e){ onlSnapshotConta = null; }
  if (onlSnapshotConta && onlSnapshotConta.introVista){
    try{ localStorage.setItem("rpg-masmorras-abertura-vista", "1"); }catch(e){}
  }
  onlReaplicarChavesSemeadas();
}
/* o jogo leu várias chaves no boot, antes do login: reaplica nos globais */
function onlReaplicarChavesSemeadas(){
  function ler(chave){
    try{ return JSON.parse(localStorage.getItem(chave) || "null"); }
    catch(e){ return null; }
  }
  var prog = ler("rpg-masmorras-progressao-v1");
  if (prog && typeof prog === "object"){
    savedProgression = {
      weaponLevels: prog.weaponLevels || { treino:1 },
      spellLevels: prog.spellLevels || { fogo:1 },
      manaLevel: onlClamp(Math.round(onlNum(prog.manaLevel,1)),1,5)
    };
  }
  var ordens = ler("rpg-masmorras-ordens-exercito-v1");
  if (ordens && typeof ordens === "object")
    ARMY_ORDER_DEFS.forEach(function(o){
      if (typeof ordens[o.id] === "boolean") armyOrders[o.id] = ordens[o.id];
    });
  var caidos = ler("rpg-masmorras-servos-caidos-v1");
  if (Array.isArray(caidos)) fallenServants = caidos.slice(0,60);
  if (typeof cavaleiroLerMemoria === "function") cavaleiroLerMemoria();
  var livros = ler("rpg-masmorras-livros-lidos");
  if (Array.isArray(livros)){
    booksRead = {};
    livros.forEach(function(id){ booksRead[id] = true; });
  }
  try{
    grabHoldMode = localStorage.getItem("rpg-masmorras-agarrar-segurar-v1") === "1";
  }catch(e){}
  /* aparelho: só reaplica o que foi semeado porque não existia local;
     os globais já refletem o local quando ele existia no boot */
  var touch = ler("rpg-masmorras-controles-touch-v1");
  if (touch && typeof touch === "object" && typeof TOUCH_CONTROL_DEFS !== "undefined"){
    Object.keys(TOUCH_CONTROL_DEFS).forEach(function(id){
      var s = touch[id];
      if (!s || !touchLayout[id]) return;
      if (isFinite(s.x)) touchLayout[id].x = onlClamp(Number(s.x),0.03,0.97);
      if (isFinite(s.y)) touchLayout[id].y = onlClamp(Number(s.y),0.05,0.95);
      if (isFinite(s.scale)) touchLayout[id].scale = onlClamp(Number(s.scale),0.7,1.5);
      if (isFinite(s.opacity)) touchLayout[id].opacity = onlClamp(Number(s.opacity),0.25,1);
    });
    if (typeof applyTouchLayout === "function") applyTouchLayout();
  }
  var teclas = ler("rpg-masmorras-teclas-v1");
  if (teclas && typeof teclas === "object"){
    var usadas = {};
    KEY_ACTIONS.forEach(function(a){
      var s = teclas[a.id];
      if (s && typeof s.code === "string" && s.code && !usadas[s.code]){
        keyBindings[a.id] = { code:s.code,
          label:String(s.label || s.code).slice(0,18) };
        usadas[s.code] = true;
      }
    });
  }
  var mouseB = ler("rpg-masmorras-mouse-v1");
  if (mouseB && typeof mouseB === "object"){
    ["left","right"].forEach(function(lado){
      if (MOUSE_ACTION_OPTIONS.some(function(o){ return o.id === mouseB[lado]; }))
        mouseBindings[lado] = mouseB[lado];
    });
  }
  if (typeof refreshControlLabels === "function") refreshControlLabels();
}
/* aplica o snapshot da conta no herói recém-criado pelo menu */
function onlAplicarSnapshotConta(){
  var s = onlSnapshotConta;
  if (!s || !player || onlPerfilAplicado) return;
  onlPerfilAplicado = true;
  function mapaValido(src, catalogo, padrao){
    var out = {};
    if (src && typeof src === "object")
      Object.keys(catalogo).forEach(function(id){ if (src[id]) out[id] = true; });
    if (!Object.keys(out).length) out[padrao] = true;
    return out;
  }
  function niveis(src, catalogo){
    var out = {};
    if (src && typeof src === "object")
      Object.keys(catalogo).forEach(function(id){
        var n = Math.round(Number(src[id]));
        if (isFinite(n)) out[id] = onlClamp(n,1,5);
      });
    return out;
  }
  player.gold = Math.max(0, Math.round(onlNum(s.gold, player.gold)));
  player.materials = {};
  if (s.materials && typeof s.materials === "object")
    Object.keys(MATERIALS).forEach(function(id){
      var n = Math.round(Number(s.materials[id]));
      if (isFinite(n) && n > 0) player.materials[id] = n;
    });
  player.weapons = mapaValido(s.weapons, WEAPONS, "treino");
  player.weapon = player.weapons[s.weapon] ? s.weapon
    : Object.keys(player.weapons)[0];
  player.weaponLevels = niveis(s.weaponLevels, WEAPONS);
  if (!player.weaponLevels.treino) player.weaponLevels.treino = 1;
  player.spells = mapaValido(s.spells, SPELLS, "fogo");
  player.spell = player.spells[s.spell] ? s.spell : Object.keys(player.spells)[0];
  player.spellLevels = niveis(s.spellLevels, SPELLS);
  if (!player.spellLevels.fogo) player.spellLevels.fogo = 1;
  player.spellSlots = [null,null,null];
  if (Array.isArray(s.spellSlots))
    for (var i = 0; i < 3; i++)
      if (s.spellSlots[i] && player.spells[s.spellSlots[i]])
        player.spellSlots[i] = s.spellSlots[i];
  if (!player.spellSlots.some(Boolean)) player.spellSlots[0] = player.spell;
  player.activeSlot = onlClamp(Math.round(onlNum(s.activeSlot,0)),0,2);
  if (!player.spellSlots[player.activeSlot]){
    player.activeSlot = player.spellSlots.findIndex(Boolean);
    if (player.activeSlot < 0) player.activeSlot = 0;
  }
  player.spell = player.spellSlots[player.activeSlot] || player.spell;
  player.manaLevel = onlClamp(Math.round(onlNum(s.manaLevel,1)),1,5);
  player.skins = mapaValido(s.skins, SKINS, "padrao");
  player.skin = player.skins[s.skin] ? s.skin : "padrao";
  /* bichinho de estimação (Caio, 2026-12-21): diferente da skin, dá
   * pra não ter nenhum equipado — sem mapaValido (ela sempre força um
   * dono por padrão, certo pra skin, errado pro pet) */
  player.pets = {};
  if (s.pets && typeof s.pets === "object")
    Object.keys(PETS).forEach(function(id){ if (s.pets[id]) player.pets[id] = true; });
  player.pet = (s.pet && player.pets[s.pet]) ? s.pet : null;
  /* Tetos (Caio, 2026-12-21): mesmos valores de PLAYER_NIVEL_MAX/
   * PLAYER_DMG_MULT_MAX/PLAYER_SPEED_MAX/PLAYER_CRIT_BONUS_MAX no
   * index.html — com fallback pro caso (hoje não acontece: online.js
   * carrega depois) de online.js rodar sem esses globais. Antes os
   * tetos de dmgMult/velocidade (50/900) eram MENORES que o recorde
   * real já salvo na base — teriam rebaixado a conta mais forte no
   * próximo login dela; agora ficam acima com folga. */
  var nivelMax = typeof PLAYER_NIVEL_MAX !== "undefined" ? PLAYER_NIVEL_MAX : 1200;
  var dmgMultMax = typeof PLAYER_DMG_MULT_MAX !== "undefined" ? PLAYER_DMG_MULT_MAX : 800;
  var speedMax = typeof PLAYER_SPEED_MAX !== "undefined" ? PLAYER_SPEED_MAX : 2700;
  var critBonusMax = typeof PLAYER_CRIT_BONUS_MAX !== "undefined" ? PLAYER_CRIT_BONUS_MAX : 3;
  player.level = onlClamp(Math.round(onlNum(s.level,1)),1,nivelMax);
  player.xp = Math.max(0, Math.round(onlNum(s.xp,0)));
  player.xpNext = Math.max(10, Math.round(onlNum(s.xpNext,
    40 + (player.level-1)*34)));
  player.maxHp = onlClamp(Math.round(onlNum(s.maxHp,120)),40,100000);
  player.hp = player.maxHp;
  player.bonusMaxMp = Math.max(0, Math.round(onlNum(s.bonusMaxMp,0)));
  player.potions = Math.max(0, Math.round(onlNum(s.potions,2)));
  player.kills = Math.max(0, Math.round(onlNum(s.kills,0)));
  player.magicBase = onlClamp(onlNum(s.magicBase,34),1,100000);
  player.speed = onlClamp(onlNum(s.speed,242),80,speedMax);
  player.critBonus = onlClamp(onlNum(s.critBonus,0),0,critBonusMax);
  player.dmgMult = onlClamp(onlNum(s.dmgMult,1),0.2,dmgMultMax);
  if (player.level >= nivelMax) player.xp = 0;
  bossKills = { arena:0, dragao:0, noite:0, demonio:0, cavaleiro:0 };
  if (s.bossKills && typeof s.bossKills === "object")
    Object.keys(bossKills).forEach(function(id){
      bossKills[id] = Math.max(0, Math.round(onlNum(s.bossKills[id],0)));
    });
  deathChests = Array.isArray(s.deathChests)
    ? s.deathChests.filter(function(c){
        return c && ONL_DESTINO_POR_CENA[c.dungeon] &&
               isFinite(c.x) && isFinite(c.y);
      }).slice(0,20).map(function(c){
        /* baú de versão antiga (mundo 960x600) continua alcançável */
        var ws = WORLD_SIZES[c.dungeon] || WORLD_SIZES.arena;
        c.x = onlClamp(c.x, WALL + 40, ws.w - WALL - 40);
        c.y = onlClamp(c.y, WALL + 40, ws.h - WALL - 40);
        return c;
      })
    : [];
  if (typeof recalcManaStats === "function") recalcManaStats(true);
  if (typeof saveProgression === "function") saveProgression();
  if (typeof updateHUD === "function") updateHUD();
  if (typeof updateObjective === "function") updateObjective();
}

function onlAgendarSalvar(ms){
  if (!onlSession) return;
  if (onlSalvarTimer) clearTimeout(onlSalvarTimer);
  onlSalvarTimer = setTimeout(function(){
    onlSalvarTimer = null;
    onlSalvarAgora().catch(function(){});
  }, ms == null ? 1500 : ms);
}
function onlSalvarAgora(opcoes){
  opcoes = opcoes || {};
  if (!onlSession || !onlUsername) return Promise.resolve(false);
  if (onlSalvando && !opcoes.keepalive){
    onlSalvarPendente = true;
    return Promise.resolve(false);
  }
  /* sincroniza as chaves que o jogo mantém em memória antes de montar */
  if (player && onlComecou){
    if (typeof saveServants === "function") saveServants();
    if (typeof saveProgression === "function") saveProgression();
  }
  var perfil = onlMontarPerfil();
  var texto = JSON.stringify(perfil);
  if (texto === onlUltimoSalvo && !opcoes.forcar) return Promise.resolve(true);
  onlSalvando = true;
  onlStatusSalvo("salvando…");
  return onlFetch("/api/perfil", { method:"PUT", corpo:{ perfil:perfil },
      keepalive:!!opcoes.keepalive, timeout:9000 })
    .then(function(r){
      onlSalvando = false;
      if (r.dados && r.dados.ok){
        onlUltimoSalvo = texto;
        onlStatusSalvo("progresso salvo");
        if (onlSalvarPendente){
          onlSalvarPendente = false;
          onlAgendarSalvar(800);
        }
        return true;
      }
      if (r.status === 401){ onlStatusSalvo("sessão expirada"); onlSessaoCaiu(); }
      else if (r.status === 429){
        onlStatusSalvo("salvando já já…");
        onlAgendarSalvar(6000);
      } else {
        onlStatusSalvo("sem salvar");
        onlAgendarSalvar(8000);
      }
      return false;
    }).catch(function(){
      onlSalvando = false;
      onlStatusSalvo("sem salvar (rede)");
      onlAgendarSalvar(8000);
      return false;
    });
}
document.addEventListener("visibilitychange", function(){
  if (document.hidden) onlSalvarAgora({ keepalive:true }).catch(function(){});
});
window.addEventListener("beforeunload", function(){
  onlSalvarAgora({ keepalive:true }).catch(function(){});
});

/* ---------------- WebSocket: conexão e reconexão ---------------- */
function onlConectarWs(){
  if (!onlSession) return;
  if (onlWs && (onlWs.readyState === 0 || onlWs.readyState === 1)) return;
  var url = onlBaseWs() + "/ws?session=" +
            encodeURIComponent(onlSession);
  var ws;
  try{ ws = new WebSocket(url); }catch(e){ onlAgendarReconexao(); return; }
  onlWs = ws;
  ws.onopen = function(){ /* bemVindo confirma; presença sai no tick */ };
  ws.onmessage = function(ev){
    var msg;
    try{ msg = JSON.parse(ev.data); }catch(e){ return; }
    onlTratarMensagem(msg);
  };
  ws.onclose = function(ev){
    if (onlWs === ws) onlWs = null;
    var estava = onlConectado;
    onlConectado = false;
    onlStatusConexao();
    /* caiu espectando: sem time pra assistir, volta pro lobby
       (o baú da morte já ficou onde caiu; desconectar = sair) */
    if (onlEspectador)
      onlSairEspectadorParaLobby(
        "Conexão caiu espectando, recruta. Você voltou pro lobby — teu baú ficou na masmorra.");
    if (onlFecharDeProposito || onlOutraConexao) return;
    if (ev && ev.code === 4001){ onlSessaoCaiu(); return; }
    if (ev && ev.code === 4002) return; /* outra_conexao já avisou */
    if (estava && onlComecou)
      onlToast("Conexão caiu, recruta. O jogo continua aqui — " +
        "tô reconectando sozinho.", "#ffb03a");
    onlAgendarResgate(); /* servidor local sumiu: saída num toque */
    onlAgendarReconexao();
  };
  ws.onerror = function(){ try{ ws.close(); }catch(e){} };
}
function onlAgendarReconexao(){
  if (onlFecharDeProposito || onlOutraConexao || !onlSession) return;
  onlTentativa++;
  var espera = Math.min(15000, 1000 * Math.pow(2, onlTentativa - 1)) +
               Math.random() * 500;
  setTimeout(function(){
    if (!onlConectado) onlConectarWs();
  }, espera);
}

/* presença: o protocolo só carrega x/y/vx/vy/nivel/skin/ambiente/anim/
   direcao. Arma+nível, vida %, golpe, movimento, rolamento, conjuração,
   Prisão e bichinho vão codificados no `anim` (texto curto
   [A-Za-z0-9_:-] até 40):
   a-<arma>-<nivelArma>-<vidaPct>-<golpe>-<andando>-<rolando>-<conjurando>-<vidaMax>-<prisaoT>-<pet>
   (vidaMax, prisaoT e pet no fim: cliente antigo ignora; vidaMax é que
   o Avaliar do Rei usa pra calcular o ganho de quem ele escolheu;
   prisaoT — Caio, 2026-12-21 — é o segundo que faltava: a gaiola da
   Prisão só rodava local, no próprio preso; sem isso no `anim` ninguém
   mais via a gaiola em cima de quem foi preso, só ele mesmo; pet é o
   código de 1 letra do bichinho de estimação equipado, ver PET_COD) */
function onlCodAnim(){
  if (!player) return "parado";
  var vidaPct = onlClamp(Math.round(player.hp / Math.max(1,player.maxHp) * 100),0,100);
  var nivelArma = (player.weaponLevels && player.weaponLevels[player.weapon]) || 1;
  return "a-" + player.weapon + "-" + nivelArma + "-" + vidaPct + "-" +
    (player.swingT > 0 ? 1 : 0) + "-" + (player.moving ? 1 : 0) + "-" +
    (player.rollT > 0 ? 1 : 0) + "-" + ((player.castT || 0) > 0 ? 1 : 0) +
    "-" + Math.round(player.maxHp || 120) +
    "-" + Math.ceil(player.prisaoT || 0) +
    "-" + (PET_COD[player.pet] || "-");
}
function onlDecAnim(anim, remoto){
  remoto.arma = remoto.arma || "treino";
  remoto.armaNivel = remoto.armaNivel || 1;
  remoto.vidaPct = remoto.vidaPct == null ? 100 : remoto.vidaPct;
  remoto.golpe = false; remoto.andando = false;
  remoto.rolando = false; remoto.conjurando = false;
  remoto.prisaoT = 0; remoto.pet = null;
  if (typeof anim !== "string") return;
  var p = anim.split("-");
  if (p[0] !== "a" || p.length < 8) return;
  if (WEAPONS[p[1]]) remoto.arma = p[1];
  remoto.armaNivel = onlClamp(Math.round(onlNum(p[2],1)),1,5);
  remoto.vidaPct = onlClamp(Math.round(onlNum(p[3],100)),0,100);
  remoto.golpe = p[4] === "1";
  remoto.andando = p[5] === "1";
  remoto.rolando = p[6] === "1";
  remoto.conjurando = p[7] === "1";
  if (p[8] !== undefined)
    remoto.vidaMax = onlClamp(Math.round(onlNum(p[8],0)), 0, 100000);
  if (p[9] !== undefined)
    remoto.prisaoT = onlClamp(Math.round(onlNum(p[9],0)), 0, 30);
  if (p[10] !== undefined && PET_COD_REV[p[10]])
    remoto.pet = PET_COD_REV[p[10]];
}
function onlEnviarPresenca(forcar){
  if (!onlConectado || !player) return;
  var presenca = {
    type:"presenca",
    em:Date.now(), /* carimbo do emissor: base do buffer de interpolação */
    x:onlR1(player.x), y:onlR1(player.y),
    vx:onlR1(player.vx || 0), vy:onlR1(player.vy || 0),
    nivel:player.level, skin:player.skin,
    ambiente:onlComecou ? onlAmbiente() : "menu",
    anim:onlCodAnim(), direcao:Math.round(player.face * 1000) / 1000
  };
  /* Tropa chamada aparece pra TODO MUNDO no lobby (Caio, 2026-12-20):
   * os servos visíveis (teto 8, o mesmo do dono) vão na presença.
   * Guardada/dispensada = lista vazia, lobby limpo e leve como antes.
   * Posição inteira: presença de lobby é 5 Hz e ninguém precisa de
   * decimal pra ver a tropa seguindo o dono (interpolação cobre). */
  if (onlComecou && (scene === "lobby" || scene === "biblioteca") &&
      typeof servosChamados !== "undefined" && servosChamados &&
      typeof visibleServants === "function"){
    presenca.servos = visibleServants().filter(function(sv){ return !sv.dead; })
      .slice(0, 8).map(function(sv){
        return { id:sv.id, t:sv.type, x:Math.round(sv.x), y:Math.round(sv.y),
                 vx:onlR1(sv.vx || 0), vy:onlR1(sv.vy || 0),
                 f:Math.round(sv.face * 100) / 100, w:onlR1(sv.walk),
                 b:sv.boss ? 1 : 0, r:sv.r, swing:onlR1(sv.swingT || 0),
                 hp:Math.round(sv.hp), maxHp:Math.round(sv.maxHp) };
      });
  } else if (onlComecou && (scene === "lobby" || scene === "biblioteca")){
    presenca.servos = [];
  }
  /* dedupe sem o carimbo: parado continua sem gastar broadcast */
  var semEm = Object.assign({}, presenca); delete semEm.em;
  var texto = JSON.stringify(semEm);
  var agora = onlAgora();
  if (!forcar && texto === onlUltimaPresenca &&
      agora - onlUltimaPresencaEm < 1000) return;
  var mandou = onlEnviar(presenca);
  onlRedeEnviarPresenca(presenca); /* direto pros amigos da rede */
  if (mandou || onlRede){
    onlUltimaPresenca = texto;
    onlUltimaPresencaEm = agora;
  }
}
function onlAtualizarRemoto(p){
  if (!p || !p.token || p.token === onlToken) return;
  var r = onlRemotos[p.token];
  if (!r){
    r = onlRemotos[p.token] = {
      token:p.token, rx:p.x, ry:p.y, walk:Math.random()*6,
      swingT:0, swingSide:1, rollT:0, golpeAntes:false, rolandoAntes:false
    };
  }
  r.nome = p.nome || p.token;
  r.tx = onlNum(p.x, r.tx || 480); r.ty = onlNum(p.y, r.ty || 430);
  r.vx = onlNum(p.vx,0); r.vy = onlNum(p.vy,0);
  r.nivel = Math.max(1, Math.round(onlNum(p.nivel,1)));
  r.skin = SKINS[p.skin] ? p.skin : "padrao";
  r.ambiente = p.ambiente || "lobby";
  r.sala = p.sala || "lobby";
  r.timeId = p.timeId || null;
  r.instanciaId = p.instanciaId || null;
  r.dueloId = p.dueloId || null;
  r.host = !!p.host;
  r.morto = !!p.morto;
  if (isFinite(p.direcao)) r.face = Number(p.direcao);
  if (r.face == null) r.face = Math.PI/2;
  onlDecAnim(p.anim, r);
  if (r.golpe && !r.golpeAntes){
    r.swingT = 0.2; r.swingSide *= -1; r.swingDir = r.face;
  }
  if (r.rolando && !r.rolandoAntes) r.rollT = 0.32;
  r.golpeAntes = r.golpe;
  r.rolandoAntes = r.rolando;
  /* teleporte (portal/sala): não desliza pela tela inteira */
  if (Math.abs(r.rx - r.tx) > 240 || Math.abs(r.ry - r.ty) > 240){
    r.rx = r.tx; r.ry = r.ty;
    r.onlAmostras = [];
  }
  onlAmostra(r, p.em, r.tx, r.ty, r.vx, r.vy);
  r.vistoEm = onlAgora();
  /* servos chamados no lobby/biblioteca viram fantasmas desenháveis;
   * lista vazia (dispensou/saiu) apaga na hora. Em instância/duelo os
   * fantasmas vêm pelo relay, presença não mexe neles. */
  if (!r.instanciaId && !r.dueloId &&
      (r.ambiente === "lobby" || r.ambiente === "biblioteca")){
    if (Array.isArray(p.servos) && p.servos.length)
      onlGuardarFantasmas(p.token, r.nome, p.servos.slice(0, 8), p.em);
    else if (Array.isArray(p.servos))
      delete onlFantasmas[p.token];
  }
}
function onlEhDoTime(token){
  if (!onlTime.timeId) return false;
  return onlTime.membros.some(function(m){ return m.token === token; });
}

/* ---------------- modo espectador (morreu em time) ----------------
   Regra do Caio: em time, quem morre na masmorra ESPECTA um aliado vivo
   até o último do time morrer. Decisões desta camada:
   - o baú da morte é criado na hora da morte, onde o jogador caiu
     (finishDeath do jogo, sem o painel); espectando não pega loot novo;
   - se o time sobreviver e sair da masmorra, o espectador volta junto
     pro lobby (renasce lá, vida cheia) — não renasce no meio da ida;
   - se o último vivo cair, todo mundo volta pro lobby na hora
     (inclusive quem acabou de cair: sem painel de renascer);
   - servos do espectador somem visualmente (local + fantasmas) sem
     morrer: morte permanente de servo só em combate real, e eles voltam
     com o dono no lobby;
   - host morto: o servidor passa o bastão pra um vivo e o espectador
     vira convidado comum recebendo snapshot. */
function onlAliadosNaInstancia(){
  if (!onlInstancia || !onlTime.timeId) return [];
  return Object.keys(onlRemotos).map(function(t){ return onlRemotos[t]; })
    .filter(function(r){
      return onlEhDoTime(r.token) && r.instanciaId === onlInstancia.id;
    });
}
function onlAliadosVivos(){
  return onlAliadosNaInstancia().filter(function(r){ return !r.morto; });
}
function onlPodeEspectar(){
  return !!(onlConectado && onlInstancia && onlEhMasmorra() &&
            onlTime.timeId && onlTime.membros.length >= 2 &&
            onlAliadosVivos().length > 0);
}
function onlAtualizarEspectadorUI(){
  if (!onlEspectador){ onlEspectadorEl.hidden = true; return; }
  var vivos = onlAliadosVivos();
  var alvo = onlRemotos[onlEspectador.alvo];
  onlEl("onlEspTitulo").textContent =
    "Você caiu — espectando " + (alvo ? alvo.nome : "o time");
  onlEl("onlEspTexto").textContent =
    "Teu baú ficou onde você caiu, recruta. Se o time sair vivo, você " +
    "volta com ele; se o último cair, derrota pra todo mundo. " +
    "Dá pra voltar pra base quando quiser no botão." +
    (vivos.length > 1 ? " Troca de aliado nos botões, no clique ou no Tab." : "");
  onlEl("onlEspAnterior").disabled = vivos.length < 2;
  onlEl("onlEspProximo").disabled = vivos.length < 2;
  onlEspectadorEl.hidden = false;
}
function onlTrocarAliadoEspectado(passo){
  if (!onlEspectador) return;
  var vivos = onlAliadosVivos();
  if (vivos.length < 2) return;
  var i = vivos.findIndex(function(r){ return r.token === onlEspectador.alvo; });
  i = ((i + passo) % vivos.length + vivos.length) % vivos.length;
  onlEspectador.alvo = vivos[i].token;
  onlAtualizarEspectadorUI();
}
onlEl("onlEspAnterior").addEventListener("click", function(){
  onlTrocarAliadoEspectado(-1);
});
onlEl("onlEspProximo").addEventListener("click", function(){
  onlTrocarAliadoEspectado(1);
});
onlEl("onlEspBase").addEventListener("click", function(){
  /* sair quando quiser: volta pra base, baú continua onde caiu */
  onlSairEspectadorParaLobby("Você voltou pra base, recruta. " +
    "Teu baú continua onde você caiu — volta lá e pega de volta.");
});
document.addEventListener("keydown", function(e){
  if (!onlEspectador || e.key !== "Tab") return;
  e.preventDefault();
  onlTrocarAliadoEspectado(e.shiftKey ? -1 : 1);
});
function onlEntrarEspectador(){
  var vivos = onlAliadosVivos();
  if (!vivos.length) return false;
  /* prefere espectar o host: é quem lidera a sala e o snapshot */
  var alvo = vivos.filter(function(r){
    return onlInstancia && r.token === onlInstancia.hostToken;
  })[0] || vivos[0];
  onlEspectador = { alvo:alvo.token };
  onlCamEspectador = null;
  document.body.classList.remove("morte-cinema");
  hidePanel();
  document.body.classList.add("onl-espectando");
  /* fantasmas dos meus servos já sumiram: o aviso saiu no dieInDungeon,
     antes da mensagem de morte (morto não manda relay de combate) */
  onlUltimoServosN = -1;
  onlAtualizarEspectadorUI();
  onlToast("Você caiu, recruta. Espectando " + alvo.nome +
    " até o último do time cair ou a ida acabar.", "#ffb03a");
  return true;
}
function onlSairEspectadorParaLobby(motivo){
  if (!onlEspectador) return;
  onlEspectador = null;
  onlCamEspectador = null;
  document.body.classList.remove("onl-espectando");
  onlEspectadorEl.hidden = true;
  snapCamera();
  if (motivo) onlToast(motivo, "#ffb03a");
  hidePanel();
  state = "playing";
  loadLobby(); /* wrapper manda respawn + sairInstancia e salva */
}
/* time inteiro caiu: quem já espectava também vê a placa de derrota
 * (relato da própria queda guardado em ultimaMorte), com botão claro
 * pra base — ninguém é jogado pro lobby sem ver o que aconteceu */
function onlMostrarDerrotaTimeTodo(){
  onlEspectador = null;
  onlCamEspectador = null;
  document.body.classList.remove("onl-espectando");
  onlEspectadorEl.hidden = true;
  state = "dead";
  var m = (typeof ultimaMorte !== "undefined" && ultimaMorte) || {};
  showPanel(
    '<p class="death-kicker">DERROTA DO TIME' +
      (m.dungeonNome ? " · " + esc(String(m.dungeonNome).toUpperCase()) : "") +
      "</p>" +
    "<h2>O time inteiro caiu, recruta.</h2>" +
    (m.causa ? '<div class="death-cause">Quem te derrubou: <b>' +
      esc(m.causa) + "</b></div>" : "") +
    "<p>Ninguém sobrou de pé pra espectar. Os baús ficaram onde cada " +
    "um caiu — arma, magias, nível e exército continuam teus.</p>" +
    '<div class="death-report">' +
      '<div class="death-card"><h3>Ficou no baú onde você caiu</h3>' +
        (m.bauHtml || "<p>Teu baú ficou lá, recruta.</p>") + "</div>" +
      '<div class="death-card"><h3>Servos caídos nesta ida</h3>' +
        (m.caidosHtml || "<p>Nenhum servo caiu contigo nesta ida.</p>") + "</div>" +
    "</div>" +
    '<div class="btn-row"><button class="big-btn" id="respawnBtn">' +
    "VOLTAR PRA BASE</button></div>");
  overlayPanel.classList.add("death-panel");
  document.getElementById("respawnBtn").addEventListener("click", function(){
    document.body.classList.remove("morte-cinema");
    hidePanel(); state = "playing"; loadLobby();
  });
}
/* confere se ainda há aliado vivo pra espectar; troca de alvo se o
   atual caiu/saiu, e encerra pro lobby quando a ida acaba */
function onlVerificarEspectador(){
  if (!onlEspectador) return;
  var vivos = onlAliadosVivos();
  if (vivos.length){
    if (!vivos.some(function(r){ return r.token === onlEspectador.alvo; })){
      onlEspectador.alvo = vivos[0].token;
      onlToast("Espectando " + vivos[0].nome + " agora, recruta.", "#ffb03a");
    }
    onlAtualizarEspectadorUI();
    return;
  }
  /* ninguém vivo na instância: ou o time inteiro caiu (derrota pra
     todos, placa na tela), ou quem sobrou saiu/desconectou e a ida
     acabou (volta junto pro lobby) */
  var algumMorto = onlAliadosNaInstancia().some(function(r){ return r.morto; });
  if (algumMorto){ onlMostrarDerrotaTimeTodo(); return; }
  onlSairEspectadorParaLobby(
    "A ida acabou, recruta. Você voltou com o time pro lobby.");
}

function onlTratarMensagem(msg){
  /* mesma mensagem pelo canal direto e pelo relay reserva: vale uma */
  if (msg && onlRedeEhRelay(msg.type) && msg.dados && msg.dados._mid){
    if (onlRedeVistos[msg.dados._mid]) return;
    onlRedeVistos[msg.dados._mid] = Date.now();
    var chaves = Object.keys(onlRedeVistos);
    if (chaves.length > 400)
      chaves.slice(0, 200).forEach(function(k){ delete onlRedeVistos[k]; });
  }
  switch (msg.type){
    case "bemVindo": {
      var reconectou = onlJaConectou;
      if (onlRede){
        /* a ligação com o global caiu e voltou: a sala fechou sem
           mim. Resgate sem drama — progresso sempre esteve na conta */
        onlRede = null;
        onlRedeFecharPares();
        if (reconectou && onlComecou)
          setTimeout(function(){
            onlToast("A ligação caiu e o servidor desta rede " +
              "fechou, recruta — você tá de volta no mundo lá fora, " +
              "progresso salvo. Cria outro num toque se quiser.",
              "#ffb03a");
          }, 600);
      }
      onlConectado = true;
      onlJaConectou = true;
      onlBuscarReiDemonio();
      onlEsconderResgate();
      onlResgateDispensado = false;
      onlTentativa = 0;
      onlToken = msg.token || onlToken;
      onlRemotos = {};
      onlFantasmas = {};
      (msg.jogadores || []).forEach(onlAtualizarRemoto);
      onlTime = { timeId:null, membros:[] };
      onlInstancia = null;
      if (onlDuelo && scene === "duelo"){
        /* caiu a conexão na arena = derrota; servidor já anunciou o outro */
        onlMostrarBanner("Conexão caiu — derrota",
          "Desconectar na arena conta como derrota, recruta. " +
          "Teu loot e teus servos estão intactos.");
        onlSairDaArena();
      }
      onlDuelo = null;
      onlAtualizarTimeUI();
      onlStatusConexao();
      onlEnviarPresenca(true);
      if (reconectou && onlComecou){
        onlToast("Conexão de volta, recruta.", "#7ee787");
        /* caiu no meio da ida: o servidor tirou da instância/time.
           Portal de novo recria a instância (host de si) sem sair da sala. */
        if ((onlEhMasmorra() || scene === "biblioteca") && !onlInstancia)
          onlEnviar({ type:"portal",
            destino:ONL_DESTINO_POR_CENA[scene] });
      }
      break;
    }
    case "presenca":
      /* retrato do servidor mais velho que o direto não regride a tela */
      (msg.jogadores || []).filter(function(p){
        return !(onlRede && p.em && onlRedePresencaEm[p.token] &&
                 p.em < onlRedePresencaEm[p.token]);
      }).forEach(onlAtualizarRemoto);
      (msg.removidos || []).forEach(function(token){
        delete onlRemotos[token];
        delete onlFantasmas[token];
        if (onlCartaoToken === token) onlFecharCartao();
      });
      onlVerificarEspectador();
      onlAtualizarContagemOnline();
      break;
    case "aviso":
      if (msg.mensagem){
        /* aviso da sala durante a placa: se a chegada ainda não
           confirmou, é recusa — placa sai e o motivo aparece; se já
           chegou, é o eco do sucesso e a confirmação da placa cobre */
        var avisoSala = /servidor desta rede|mundo lá fora|nesse servidor/
          .test(msg.mensagem);
        if (avisoSala && onlRedeTransicao && !onlRedeTransicao.chegou)
          onlCancelarTransicaoSala(msg.mensagem);
        else if (!(avisoSala && onlRedeTransicao))
          onlToast(msg.mensagem, "#ffb03a");
      }
      break;
    case "erro":
      if (msg.codigo === "sessao"){ onlSessaoCaiu(); }
      else if (msg.codigo === "outra_conexao"){
        onlOutraConexao = true;
        onlConectado = false;
        onlStatusConexao();
        onlContaEl.hidden = false;
        onlErroConta("Tua conta entrou em outro lugar, recruta, e esta " +
          "conexão foi encerrada. Entra de novo aqui se foi você mesmo.");
        if (onlUsername) onlEl("onlUsuario").value = onlUsername;
      }
      else if (msg.codigo === "ja_em_instancia" ||
               msg.codigo === "destino_invalido" ||
               msg.codigo === "em_duelo" || msg.codigo === "contagem"){
        if (msg.mensagem) onlToast(msg.mensagem, "#ffb03a");
      }
      /* limite/tamanho/mensagem_invalida/nao_host/sem_instancia/morto:
         ruído de protocolo, não assusta o recruta */
      break;
    case "convite":
      onlMostrarConvite(msg);
      break;
    case "conviteFim":
      onlEsconderConvite();
      break;
    case "conviteDuelo":
      onlMostrarConviteDuelo(msg);
      break;
    case "conviteDueloFim":
      onlEsconderConviteDuelo();
      break;
    case "dueloInicio":
      onlEntrarArena(msg);
      break;
    case "dueloFim":
      onlFimDuelo(msg);
      break;
    case "time":
      onlTime = { timeId:msg.timeId || null, membros:msg.membros || [] };
      onlAtualizarTimeUI();
      if (onlCartaoToken) onlMostrarCartao(onlCartaoToken);
      break;
    case "entrouInstancia":
      onlEntrouInstancia(msg);
      break;
    case "saiuInstancia":
      if (onlInstancia && onlInstancia.id === msg.instanciaId)
        onlInstancia = null;
      break;
    case "membroEntrou":
      if (msg.nome) onlToast(msg.nome + " entrou na mesma ida, recruta.", "#7ee787");
      if (msg.reiNivel) onlAplicarReiNivel(msg.reiNivel, true);
      break;
    case "membroSaiu": {
      delete onlFantasmas[msg.token];
      var saiu = onlRemotos[msg.token];
      if (saiu){ saiu.instanciaId = null; saiu.morto = false; }
      if (msg.nome) onlToast(msg.nome +
        (msg.motivo === "desconectou" ? " desconectou da ida." : " saiu da ida."),
        "#ffb03a");
      /* espectando: se era o último vivo e ele saiu, a ida acabou */
      onlVerificarEspectador();
      break;
    }
    case "host":
      if (onlInstancia && onlInstancia.id === msg.instanciaId){
        onlInstancia.hostToken = msg.hostToken;
        onlInstancia.voceHost = !!msg.voceHost;
        /* novo host retoma o snapshot do estado que já tem na tela */
        if (onlInstancia.voceHost) onlEnviarSnapshot();
      }
      onlAtualizarTimeUI();
      break;
    case "snapshot": onlAplicarSnapshot(msg); break;
    case "inimigoMorto": onlInimigoMortoRemoto(msg); break;
    case "drop": onlDropRemoto(msg); break;
    case "dano": onlDanoRemoto(msg); break;
    case "acao": onlAcaoRemota(msg); break;
    case "evento": onlEventoRemoto(msg); break;
    case "morte": {
      var rm = onlRemotos[msg.de];
      if (rm) rm.morto = true;
      if (msg.nome && !onlEspectador) onlToast(msg.nome + " caiu" +
        (msg.dados && msg.dados.causa ? " pra " + msg.dados.causa : "") +
        " na masmorra e tá espectando o time, recruta. " +
        "Se o time inteiro cair, derrota pra todo mundo.", "#ffb03a");
      /* era o aliado que eu espectava (ou o último vivo): troca/encerra */
      onlVerificarEspectador();
      onlAtualizarTimeUI();
      break;
    }
    case "respawn": {
      var rr2 = onlRemotos[msg.de];
      if (rr2) rr2.morto = false;
      break;
    }
    case "pong": onlRegistrarPong(msg); break;
    case "voz": onlVozReceber(msg); break;
    case "redeEstado": onlRedeAplicarEstado(msg.rede); break;
    case "redeFim": onlRedeFim(msg); break;
    case "redeSinal": onlRedeReceberSinal(msg); break;
  }
}

function onlEntrouInstancia(msg){
  if (msg.reiNivel)
    onlAplicarReiNivel(msg.reiNivel, msg.destino === "demonio");
  onlInstancia = {
    id:msg.instanciaId, destino:msg.destino, seed:msg.seed,
    hostToken:msg.hostToken, voceHost:!!msg.voceHost
  };
  var cenaDestino = ONL_CENA_POR_DESTINO[msg.destino];
  if (!cenaDestino) return;
  if (scene === cenaDestino){
    /* já entrei clicando no portal (ou reconectei no meio da ida) */
    onlEnviarPresenca(true);
    if (onlInstancia.voceHost) onlEnviarSnapshot();
    return;
  }
  if (!onlComecou || state === "menu" || state === "intro"){
    onlPendenteEntrar = msg.destino;
    return;
  }
  /* puxado pelo portal do time: entra junto, sem mandar portal de novo.
     O aviso "Fulano entrou no portal — o time foi junto" vem do servidor. */
  onlEntrarCenaRemota(cenaDestino);
}
function onlEntrarCenaRemota(cenaDestino){
  onlAplicandoRemoto = true;
  try{
    if (cenaDestino === "biblioteca") origEnterLibrary();
    else origEnterDungeon(cenaDestino, { squadOk:true }); /* puxado: esquadrão salvo */
  } finally { onlAplicandoRemoto = false; }
  state = (state === "cutscene") ? state : "playing";
  onlEnviarPresenca(true);
}

/* ---------------- time: HUD, convite, cartão do jogador ---------------- */
function onlAtualizarTimeUI(){
  var chip = onlEl("onlChipTime"), lista = onlEl("onlTimeLista"),
      cab = onlEl("onlTimeCab");
  /* formou/desfez time = entrou/saiu da call. Não existe botão de entrar:
   * quem tem com quem falar já está falando. */
  onlVozSincronizar();
  if (!chip) return;
  if (!onlTime.timeId || onlTime.membros.length < 2){
    chip.hidden = true;
    return;
  }
  chip.hidden = false;
  cab.textContent = "Time · " + onlTime.membros.length + "/4" +
    (chip.classList.contains("fechado") ? "  (mostrar)" : "  (esconder)");
  var htmlTime = onlTime.membros.map(function(m){
    var remoto = onlRemotos[m.token];
    var nivel = remoto ? remoto.nivel : m.nivel;
    var ehHost = onlInstancia && onlInstancia.hostToken === m.token;
    var caiu = m.morto || (remoto && remoto.morto);
    return '<div class="onl-membro"><b>' + onlEsc(m.nome) +
      (m.token === onlToken ? " (você)" : "") +
      (ehHost ? ' <span class="onl-hosttag">host</span>' : "") +
      "</b><span>" + (caiu ? "caiu · espectando" : "Nv " + nivel) +
      "</span></div>";
  }).join("") +
  '<button type="button" class="onl-sair" id="onlSairTimeBtn">Sair do time</button>';
  if (lista.innerHTML === htmlTime) return; /* sem rebuild à toa */
  lista.innerHTML = htmlTime;
  var btn = onlEl("onlSairTimeBtn");
  if (btn) btn.addEventListener("click", function(){
    onlEnviar({ type:"sairTime" });
  });
}
onlEl("onlTimeCab").addEventListener("click", function(){
  onlEl("onlChipTime").classList.toggle("fechado");
  onlAtualizarTimeUI();
});
if (window.innerWidth < 760) onlEl("onlChipTime").classList.add("fechado");
onlEl("onlVozBtn").addEventListener("click", function(){
  if (onlVozEstado === "inseguro"){
    /* permissão não resolve isto: o endereço é que precisa mudar */
    onlToast("A call precisa de endereço seguro (https), recruta. " +
             "Neste servidor da rede o navegador não libera microfone " +
             "pra ninguém. Pra conversar, o time entra pelo endereço " +
             "oficial do jogo.", "#ffb03a");
    return;
  }
  if (onlVozEstado === "sem_mic"){
    /* BUG (Caio, 2026-12-20: "não estamos nos ouvindo"): isto só mudava
     * o estado pra "off" e ressincronizava — mas onlVozPediuMic seguia
     * true, então NENHUM dos dois ramos de onlVozSincronizar chamava
     * onlVozPedirMic de novo. O chip ia pra "Ligando…" e ficava lá pra
     * sempre, sem nunca repetir o pedido. Tentar de novo é justamente
     * limpar a trava do pedido. */
    onlVozPediuMic = false;
    onlVozEstado = "off";
    onlVozSincronizar();
    onlVozPedirMic().then(onlVozAtualizarChip);
    return;
  }
  onlVozAlternarMudo();
});

function onlMostrarConvite(msg){
  onlConvite = msg;
  var segundos = Math.max(1, Math.round(onlNum(msg.expiraEmSegundos,30)));
  onlConviteEl.innerHTML =
    "<p><b>" + onlEsc(msg.deNome || "Um recruta") + "</b> (Nv " +
    Math.max(1, Math.round(onlNum(msg.deNivel,1))) +
    ") te chamou pro time, recruta. Portal puxa todo mundo junto.</p>" +
    '<div class="onl-linha">' +
    '<button type="button" class="onl-btn menor" id="onlConviteSim">ACEITAR</button>' +
    '<button type="button" class="onl-btn azul menor" id="onlConviteNao">RECUSAR</button>' +
    "</div>" +
    '<div class="onl-convite-barra" style="animation:onlConviteTempo ' +
    segundos + 's linear forwards"></div>';
  onlConviteEl.hidden = false;
  onlEl("onlConviteSim").addEventListener("click", function(){
    onlEnviar({ type:"conviteResposta", aceito:true });
    onlEsconderConvite();
  });
  onlEl("onlConviteNao").addEventListener("click", function(){
    onlEnviar({ type:"conviteResposta", aceito:false });
    onlEsconderConvite();
  });
}
function onlEsconderConvite(){
  onlConvite = null;
  onlConviteEl.hidden = true;
  onlConviteEl.innerHTML = "";
}

function onlMostrarCartao(token){
  var r = onlRemotos[token];
  if (!r){ onlFecharCartao(); return; }
  onlCartaoToken = token;
  var doTime = onlEhDoTime(token);
  var cheio = onlTime.timeId && onlTime.membros.length >= 4;
  var acao;
  if (doTime)
    acao = '<button type="button" class="onl-btn azul menor" ' +
           'id="onlCartaoSairTime">SAIR DO TIME</button>';
  else if (cheio)
    acao = '<button type="button" class="onl-btn menor" disabled>' +
           "TIME CHEIO (4/4)</button>";
  else
    acao = '<button type="button" class="onl-btn menor" ' +
           'id="onlCartaoConvidar">CONVIDAR PRO TIME</button>';
  onlCartaoEl.innerHTML =
    "<h3>" + onlEsc(r.nome) + "</h3>" +
    "<p>Nível " + r.nivel + " · " +
    onlEsc((SKINS[r.skin] || SKINS.padrao).name) +
    (doTime ? " · já é do teu time" : "") + "</p>" +
    '<div class="onl-linha">' + acao +
    '<button type="button" class="onl-btn menor" ' +
    'id="onlCartaoDuelo">CHAMAR PRA DUELO</button>' +
    '<button type="button" class="onl-btn azul menor" ' +
    'id="onlCartaoFechar">FECHAR</button></div>';
  onlCartaoEl.hidden = false;
  var convidar = onlEl("onlCartaoConvidar");
  if (convidar) convidar.addEventListener("click", function(){
    onlEnviar({ type:"convite", alvo:token });
    onlFecharCartao();
  });
  var sair = onlEl("onlCartaoSairTime");
  if (sair) sair.addEventListener("click", function(){
    onlEnviar({ type:"sairTime" });
    onlFecharCartao();
  });
  onlEl("onlCartaoDuelo").addEventListener("click", function(){
    onlEnviar({ type:"conviteDuelo", alvo:token });
    onlFecharCartao();
  });
  onlEl("onlCartaoFechar").addEventListener("click", onlFecharCartao);
}
function onlFecharCartao(){
  onlCartaoToken = null;
  onlCartaoEl.hidden = true;
  onlCartaoEl.innerHTML = "";
}
/* clique/toque no personagem remoto no lobby abre o cartão-placa.
   Capture no document: roda antes do handler de ataque do canvas. */
document.addEventListener("pointerdown", function(e){
  if (e.target !== canvas) return;
  if (onlEspectador){
    /* clicar num aliado vivo troca a câmera pra ele */
    var rectE = canvas.getBoundingClientRect();
    if (!rectE.width) return;
    var sxE = (e.clientX - rectE.left) / rectE.width * W;
    var syE = (e.clientY - rectE.top) / rectE.height * H;
    /* desfaz a câmera do espectador (zoom/foco) antes de voltar ao mundo */
    sxE = cam.x + (sxE - W/2) / cam.zoom;
    syE = cam.y + (syE - H/2) / cam.zoom;
    var mundoE = unprojPoint(sxE, syE);
    var melhorE = null, melhorDE = 70;
    onlAliadosVivos().forEach(function(r){
      var dx = mundoE.x - r.rx, dy = mundoE.y - (r.ry - 14);
      var d = Math.sqrt(dx*dx + dy*dy);
      if (d < melhorDE){ melhorDE = d; melhorE = r.token; }
    });
    if (melhorE && melhorE !== onlEspectador.alvo){
      e.preventDefault();
      e.stopPropagation();
      onlEspectador.alvo = melhorE;
      onlAtualizarEspectadorUI();
    }
    return;
  }
  if (scene !== "lobby" || state !== "playing" || !onlComecou) return;
  var rect = canvas.getBoundingClientRect();
  if (!rect.width) return;
  var sx = (e.clientX - rect.left) / rect.width * W;
  var sy = (e.clientY - rect.top) / rect.height * H;
  /* desfaz a câmera que segue o jogador antes de voltar ao mundo */
  sx = cam.x + (sx - W/2) / cam.zoom;
  sy = cam.y + (sy - H/2) / cam.zoom;
  var mundo = unprojPoint(sx, sy);
  /* alvo generoso: elipse cobrindo corpo, cabeça e nome (o clique no
   * PC caía no nome/cabeça ou no personagem andando e não abria nada) */
  var melhor = null, melhorD = 1;
  Object.keys(onlRemotos).forEach(function(token){
    var r = onlRemotos[token];
    if (r.ambiente !== "lobby" || r.instanciaId || r.dueloId) return;
    var dx = (mundo.x - r.rx) / 72, dy = (mundo.y - (r.ry - 34)) / 104;
    var d = dx*dx + dy*dy;
    if (d < melhorD){ melhorD = d; melhor = token; }
  });
  if (melhor){
    e.preventDefault();
    e.stopPropagation();
    onlMostrarCartao(melhor);
  } else if (onlCartaoToken){
    onlFecharCartao();
  }
}, true);

/* ---------------- duelo 1x1: convite, arena, invocação ----------------
 * Regras (Caio): cartão no lobby chama; aceito, os dois vão pra arena
 * grande posicionados, vida/mana cheias, contagem 3-2-1-LUTEM
 * sincronizada pelo servidor (ninguém anda/ataca/invoca até o LUTEM);
 * armas/magias de verdade (proxy do oponente em enemies + relay de
 * dano validado pelo servidor); servos NÃO entram de cara — invoca na
 * hora, máx. 5 na arena por jogador, escolhendo qual; a apresentação
 * (portal, servo emergindo com aura, tremor leve, som grave, nome)
 * toca pros DOIS via relay e o invocador fica parado e VULNERÁVEL
 * conjurando (risco/recompensa: pode apanhar e a invocação cancela se
 * ele cair). Servo que cai na arena NÃO é morte permanente — volta pro
 * exército com a vida de antes; permanente só na masmorra. Morrer,
 * desistir/sair ou desconectar = derrota; vencedor anunciado pros
 * dois; ninguém perde loot/progresso. */
var ONL_DUELO_MAX_SERVOS = 5;
/* Invocação com SLOW MOTION de verdade (pedido do Caio): 2,6s reais de
 * apresentação pros DOIS — o tempo do jogo cai pra 0,16x (summonSlowFx
 * no index), câmera foca no portal, servo emerge em câmera lenta e o
 * tempo volta no impacto. Invocador segue vulnerável o tempo todo. */
var ONL_INVOCACAO_MS = 2600;
/* Luta de duelo dura (pedido do Caio): só na arena, HP do jogador x6
 * (base 120 -> 720) e dano entre duelistas/servos x0,5 (golpe de 20
 * vira 10) = piscina efetiva 12x. Espada de Treino: ~72 golpes;
 * Katana Lunar (42): ~34 golpes. Com rolamento/esquiva/invocação,
 * duelo entre parecidos dura 1-3 min em vez de segundos. Masmorra e
 * lobby não mudam; o HP base volta ao sair e nunca vai pro save. */
var ONL_DUELO_HP_MULT = 6;
var ONL_DUELO_DANO_MULT = 0.5;
var onlSlowDuck = false; /* música abaixada pelo slow-mo da invocação */
function onlMostrarConviteDuelo(msg){
  onlConviteDuelo = msg;
  onlToast((msg.deNome || "Um recruta") +
    " te chamou pra DUELO 1x1, recruta! Aceita ou recusa na placa aí em cima.",
    "#ffb03a");
  if (typeof SFX !== "undefined" && SFX.learn) SFX.learn();
  var segundos = Math.max(1, Math.round(onlNum(msg.expiraEmSegundos,30)));
  onlConviteDueloEl.innerHTML =
    "<p><b>" + onlEsc(msg.deNome || "Um recruta") + "</b> (Nv " +
    Math.max(1, Math.round(onlNum(msg.deNivel,1))) +
    ") te chamou pra <b>duelo 1x1</b> na arena, recruta. " +
    "Vida e mana cheias, sem perder loot.</p>" +
    '<div class="onl-linha">' +
    '<button type="button" class="onl-btn menor" id="onlDueloSim">ACEITAR O DUELO</button>' +
    '<button type="button" class="onl-btn azul menor" id="onlDueloNao">RECUSAR</button>' +
    "</div>" +
    '<div class="onl-convite-barra" style="animation:onlConviteTempo ' +
    segundos + 's linear forwards"></div>';
  onlConviteDueloEl.hidden = false;
  onlEl("onlDueloSim").addEventListener("click", function(){
    onlEnviar({ type:"conviteDueloResposta", aceito:true });
    onlEsconderConviteDuelo();
  });
  onlEl("onlDueloNao").addEventListener("click", function(){
    onlEnviar({ type:"conviteDueloResposta", aceito:false });
    onlEsconderConviteDuelo();
  });
}
function onlEsconderConviteDuelo(){
  onlConviteDuelo = null;
  onlConviteDueloEl.hidden = true;
  onlConviteDueloEl.innerHTML = "";
}
function onlMostrarBanner(titulo, texto){
  onlBannerEl.innerHTML = "<h2>" + onlEsc(titulo) + "</h2><p>" +
    onlEsc(texto) + "</p>";
  onlBannerEl.hidden = false;
  setTimeout(function(){ onlBannerEl.hidden = true; }, 3400);
}
function onlAtualizarDueloHud(){
  if (!onlDuelo){ onlDueloHudEl.hidden = true; return; }
  onlDueloHudEl.hidden = false;
  var r = onlRemotos[onlDuelo.oponenteToken];
  onlEl("onlDueloVs").textContent =
    (onlUsername || "Você") + "  ×  " + onlDuelo.oponenteNome +
    (r ? " · vida dele " + r.vidaPct + "%" : "");
  var btn = onlEl("onlInvocarBtn");
  var naArena = servants.filter(function(sv){ return !sv.dead; }).length;
  var disponiveis = guardedServants.filter(function(sv){
    return !sv.arenaCaido;
  }).length;
  btn.textContent = "INVOCAR SERVO (" + naArena + "/" +
    ONL_DUELO_MAX_SERVOS + " na arena)";
  btn.disabled = onlDueloTravado() || !!onlDuelo.invocando ||
    naArena >= ONL_DUELO_MAX_SERVOS || disponiveis === 0;
  btn.title = disponiveis === 0
    ? "Nenhum servo no exército pra invocar"
    : naArena >= ONL_DUELO_MAX_SERVOS
      ? "Arena cheia: máx. " + ONL_DUELO_MAX_SERVOS + " servos por jogador"
      : "Escolhe qual servo invocar (apresentação pros dois; você fica vulnerável conjurando)";
}
function onlEntrarArena(msg){
  onlFecharCartao();
  onlEsconderConvite();
  onlEsconderConviteDuelo();
  hidePanel();
  /* exército inteiro guardado: ninguém entra de cara, invoca na hora.
   * Vida de cada servo fotografada pra devolver igual no fim. */
  mergeGuarded();
  var hpAntes = {};
  servants.forEach(function(sv){ hpAntes[sv.id] = sv.hp; });
  guardedServants = servants;
  servants = [];
  var contagemMs = Math.max(0, onlNum(msg.contagemMs, 3000));
  onlDuelo = {
    id:msg.dueloId, lado:msg.lado || 0,
    oponenteToken:msg.oponente && msg.oponente.token,
    oponenteNome:(msg.oponente && msg.oponente.nome) || "Oponente",
    comecaEmLocal:Date.now() + contagemMs,
    encerrado:false, morri:false, hpAntes:hpAntes,
    maxHpBase:player.maxHp,
    mortosNaArena:[], invocando:null, invocadosTotal:0,
    lutaComecouEm:Date.now() + contagemMs
  };
  /* vida de arena: x6 só aqui dentro, pra luta durar (volta no sair) */
  player.maxHp = Math.round(player.maxHp * ONL_DUELO_HP_MULT);
  onlUltimoNumeroContagem = null;
  onlInvocacoes = [];
  onlFantasmas = {};
  onlVozSincronizar(); /* entrou na arena = call aberta com o oponente */
  scene = "duelo"; setWorld("duelo"); roomIdx = 0; runSnapshot = null;
  clearEntities();
  pillars = [{ x:640, y:380, r:27 }, { x:1280, y:380, r:27 },
             { x:640, y:820, r:27 }, { x:1280, y:820, r:27 }];
  barrels = [];
  player.x = onlDuelo.lado === 0 ? 300 : WW - 300;
  player.y = WH / 2;
  player.vx = 0; player.vy = 0;
  player.face = onlDuelo.lado === 0 ? 0 : Math.PI;
  player.hp = player.maxHp; player.mp = player.maxMp;
  player.shield = 0; player.shieldT = 0; player.invulnT = 0;
  state = "playing";
  snapCamera();
  /* sem splash: a contagem grande já apresenta os dois */
  updateObjective(); updateHUD();
  onlAtualizarDueloHud();
  onlEnviarPresenca(true);
  onlAgendarSalvar(1500);
}
function onlSairDaArena(){
  /* devolve o exército inteiro (invocados + guardados + caídos na arena)
   * com a vida de antes do duelo: arena não mata servo pra sempre */
  if (onlDuelo){
    armyAll().forEach(function(sv){
      if (onlDuelo.hpAntes[sv.id] != null) sv.hp = onlDuelo.hpAntes[sv.id];
      sv.dead = false; sv.arenaCaido = false;
      sv.aggro = null; sv.aggroT = 0;
    });
  }
  mergeGuarded();
  enemies = [];
  /* devolve o HP base (loadLobby enche a vida) e mata qualquer slow-mo */
  if (onlDuelo && onlDuelo.maxHpBase) player.maxHp = onlDuelo.maxHpBase;
  if (typeof summonSlowFx !== "undefined") summonSlowFx = null;
  if (onlSlowDuck){ onlSlowDuck = false; musicDuck = 1; applyVolumes(); }
  onlInvocacoes = [];
  onlFantasmas = {};
  onlDuelo = null;
  onlVozSincronizar(); /* saiu da arena: só continua na call se tiver time */
  onlDueloHudEl.hidden = true;
  onlContagemEl.hidden = true;
  onlInvocarEl.hidden = true;
  onlFimDueloEl.hidden = true;
  saveServants();
  state = "playing";
  loadLobby();
  onlEnviarPresenca(true);
  onlAgendarSalvar(800);
}
function onlFimDuelo(msg){
  if (!onlDuelo || onlDuelo.id !== msg.dueloId) return;
  if (onlDuelo.encerrado) return;
  onlDuelo.encerrado = true;
  onlDuelo.invocando = null;
  onlInvocarEl.hidden = true;
  var motivo = {
    morte:"caiu na arena", desistiu:"desistiu da arena",
    desconectou:"desconectou da arena", tempo:"tempo da arena esgotado"
  }[msg.motivo] || "fim do duelo";
  /* Ritmo do fim (pedido do Caio): golpe final em slow-mo breve,
   * pausa vendo o caído/vencedor na arena, e só aí a tela de
   * resultado entra com calma — e FICA até o jogador clicar. */
  var remotoFim = onlRemotos[onlDuelo.oponenteToken];
  var focoFim = msg.voceVenceu && remotoFim
    ? { x:remotoFim.rx, y:remotoFim.ry }
    : { x:player.x, y:player.y };
  if (typeof summonSlowFx !== "undefined")
    summonSlowFx = { t0:performance.now(), dur:1500,
                     x:focoFim.x, y:focoFim.y };
  onlSlowDuck = true;
  musicDuck = 0.3; applyVolumes();
  shake = Math.max(shake, 8);
  floater(focoFim.x, focoFim.y - 96,
    msg.voceVenceu ? "CAIU!" : "Você caiu, recruta…",
    msg.voceVenceu ? "#ffd23e" : "#ff9db0", 27);
  var dueloIdPausa = msg.dueloId;
  setTimeout(function(){
    if (onlDuelo && onlDuelo.id === dueloIdPausa)
      onlMostrarFimDuelo(msg, motivo);
  }, 2300);
}
function onlMostrarFimDuelo(msg, motivo){
  if (!onlDuelo || onlDuelo.id !== msg.dueloId) return;
  /* tela de fim intuitiva: resultado gigante sem ambiguidade, quem
   * venceu, números da luta e botão claro pro lobby. Sem sumir
   * sozinha: fica até o jogador clicar pra voltar. */
  var venceu = !!msg.voceVenceu;
  var vencedorNome = venceu ? (onlUsername || "Você") : msg.vencedorNome;
  var perdedorNome = venceu ? msg.perdedorNome : (onlUsername || "Você");
  var duracaoS = Math.max(0, Math.round(
    (Date.now() - (onlDuelo.lutaComecouEm || Date.now())) / 1000));
  var duracaoTxt = Math.floor(duracaoS / 60) + ":" +
    ("0" + (duracaoS % 60)).slice(-2);
  var hpRestante = Math.max(0, Math.ceil(player.hp));
  var hpPct = Math.round(hpRestante / Math.max(1, player.maxHp) * 100);
  onlFimDueloEl.innerHTML =
    '<div class="onl-fim-placa ' + (venceu ? "vitoria" : "derrota") +
    '" role="dialog" aria-label="Resultado do duelo">' +
    "<h2>" + (venceu ? "VITÓRIA!" : "DERROTA") + "</h2>" +
    '<p class="onl-fim-quem">' + onlEsc(vencedorNome) +
    " venceu o duelo</p>" +
    '<p class="onl-fim-motivo">' + onlEsc(perdedorNome) + " " +
    onlEsc(motivo) + ". " + (venceu
      ? "Boa luta, recruta — loot e servos intactos."
      : "Sem perder loot nem servo pra sempre, recruta. Levanta e tenta de novo.") +
    "</p>" +
    '<div class="onl-fim-numeros">' +
    '<span class="onl-fim-num"><b>' + hpRestante + "</b><small>" +
    (venceu ? "tua vida restante (" + hpPct + "%)" : "tua vida no fim") +
    "</small></span>" +
    '<span class="onl-fim-num"><b>' +
    (onlDuelo.invocadosTotal || 0) +
    "</b><small>servos que você invocou</small></span>" +
    '<span class="onl-fim-num"><b>' + duracaoTxt +
    "</b><small>duração da luta</small></span>" +
    "</div>" +
    '<button type="button" class="onl-fim-btn" id="onlFimLobbyBtn">' +
    "VOLTAR AO LOBBY</button>" +
    '<p class="onl-fim-auto">Sem pressa, recruta: a tela fica aqui ' +
    "até você clicar.</p></div>";
  onlFimDueloEl.hidden = false;
  onlBannerEl.hidden = true;
  if (venceu){
    if (typeof SFX !== "undefined" && SFX.win) SFX.win();
    /* celebração: confete de partículas ao redor do vencedor */
    ["#ffd23e", "#ff8a1f", "#7ee787", "#8fc2ff"].forEach(function(cor, i){
      setTimeout(function(){
        burst(player.x + rand(-90, 90), player.y - 70, cor, 34, 280);
        ringFx(player.x, player.y + 8, 110 + i * 26, cor, 0.7);
      }, i * 220);
    });
    shake = Math.max(shake, 5);
  } else if (typeof SFX !== "undefined" && SFX.lose) SFX.lose();
  onlToast(venceu
    ? "VITÓRIA no duelo contra " + msg.perdedorNome + ", recruta!"
    : msg.vencedorNome + " venceu o duelo. Sem perda de loot.",
    venceu ? "#7ee787" : "#ffb03a");
  var dueloIdFim = msg.dueloId;
  onlEl("onlFimLobbyBtn").addEventListener("click", function(){
    if (onlDuelo && onlDuelo.id === dueloIdFim) onlSairDaArena();
  });
}
/* painel de invocação: escolhe QUAL servo, cartões grandes pro toque */
function onlAbrirInvocar(){
  if (!onlDuelo || onlDueloTravado() || onlDuelo.invocando) return;
  var naArena = servants.filter(function(sv){ return !sv.dead; }).length;
  if (naArena >= ONL_DUELO_MAX_SERVOS)
    return onlToast("Arena cheia, recruta: máx. " + ONL_DUELO_MAX_SERVOS +
      " servos teus na arena.", "#ffb03a");
  var disponiveis = guardedServants.filter(function(sv){
    return !sv.arenaCaido;
  });
  if (!disponiveis.length)
    return onlToast("Nenhum servo disponível pra invocar, recruta.", "#ffb03a");
  var cards = disponiveis.map(function(sv){
    var spells = (sv.spells || []).filter(Boolean)
      .map(function(id){ return SPELLS[id].name; }).join(" + ");
    return '<button type="button" class="onl-invocar-card" data-invocar="' +
      sv.id + '"><canvas width="112" height="112" data-invocar-retrato="' +
      sv.id + '"></canvas><span><b>' + onlEsc(sv.name) +
      (sv.boss ? " · CHEFE" : "") + "</b><small>Vida " +
      Math.ceil(sv.hp) + "/" + sv.maxHp + " · dano " + sv.dmg +
      (sv.weaponId ? " · " + onlEsc(WEAPONS[sv.weaponId].name) : "") +
      "</small><small>" + (spells ? "Magia: " + onlEsc(spells)
        : "Sem magia equipada") + " · toca pra invocar</small></span></button>";
  }).join("");
  onlInvocarEl.innerHTML =
    '<div class="onl-invocar-placa" role="dialog" aria-label="Invocar servo">' +
    "<h2>Invocar servo</h2>" +
    "<p>Escolhe quem entra na arena (" + naArena + "/" +
    ONL_DUELO_MAX_SERVOS + "). A apresentação toca pros dois e você fica " +
    "<b>parado e vulnerável</b> conjurando — escolhe o momento, recruta.</p>" +
    '<div class="onl-invocar-grade">' + cards + "</div>" +
    '<div class="onl-linha" style="margin-top:12px;display:flex;justify-content:center">' +
    '<button type="button" class="onl-btn azul menor" id="onlInvocarFechar">' +
    "VOLTAR PRA LUTA</button></div></div>";
  onlInvocarEl.hidden = false;
  onlInvocarEl.querySelectorAll("[data-invocar-retrato]").forEach(function(cv){
    var sv = disponiveis.filter(function(x){
      return x.id === cv.getAttribute("data-invocar-retrato");
    })[0];
    if (sv && typeof drawServantPortrait === "function")
      drawServantPortrait(cv.getContext("2d"), sv, cv.width);
  });
  onlInvocarEl.querySelectorAll("[data-invocar]").forEach(function(btn){
    btn.addEventListener("click", function(){
      onlInvocarEl.hidden = true;
      onlComecarInvocacao(btn.getAttribute("data-invocar"));
    });
  });
  onlEl("onlInvocarFechar").addEventListener("click", function(){
    onlInvocarEl.hidden = true;
  });
}
function onlComecarInvocacao(servoId){
  if (!onlDuelo || onlDueloTravado() || onlDuelo.invocando) return;
  var sv = guardedServants.filter(function(x){ return x.id === servoId; })[0];
  if (!sv) return;
  if (servants.filter(function(x){ return !x.dead; }).length >=
      ONL_DUELO_MAX_SERVOS)
    return onlToast("Arena cheia, recruta: máx. " + ONL_DUELO_MAX_SERVOS +
      " servos teus na arena.", "#ffb03a");
  var x = onlClamp(player.x + Math.cos(player.face) * 96, WALL + 40, WW - WALL - 40);
  var y = onlClamp(player.y + Math.sin(player.face) * 96, WALL + 40, WH - WALL - 40);
  onlDuelo.invocando = { servoId:servoId, x:x, y:y,
                         ate:Date.now() + ONL_INVOCACAO_MS };
  /* relay ANTES de entrar: o oponente vê a apresentação inteira também */
  onlEnviar({ type:"acao", acao:"invocarServo", dados:{
    servo:{ id:sv.id, type:sv.type, name:sv.name, boss:!!sv.boss, r:sv.r,
            hp:Math.round(sv.hp), maxHp:sv.maxHp,
            spellLevel:sv.spellLevel || 1 },
    x:onlR1(x), y:onlR1(y), durMs:ONL_INVOCACAO_MS, cena:"duelo" } });
  onlAnimacaoInvocacao({ id:sv.id, type:sv.type, name:sv.name,
    boss:!!sv.boss, r:sv.r, hp:sv.hp, maxHp:sv.maxHp }, x, y, true);
  onlAtualizarDueloHud();
}
function onlAnimacaoInvocacao(servo, x, y, meu){
  onlInvocacoes.push({ servo:servo, x:x, y:y, meu:!!meu,
    t0:Date.now(), dur:ONL_INVOCACAO_MS, impacto:false });
  /* SLOW MOTION de verdade pros dois: quem invoca liga aqui e o
   * oponente liga ao receber o relay — o dt do jogo inteiro cai pra
   * 0,16x, a câmera foca no portal (draw) e a música abaixa. */
  if (typeof summonSlowFx !== "undefined")
    summonSlowFx = { t0:performance.now(), dur:ONL_INVOCACAO_MS, x:x, y:y };
  onlSlowDuck = true;
  musicDuck = 0.32; applyVolumes();
  /* som grave e longo + tremor + portal: medo nos dois lados */
  if (typeof tone === "function"){
    tone(52, 2.3, "sine", 0.26, 30);
    tone(78, 2.0, "triangle", 0.15, 44, 0.18);
    tone(156, 1.6, "sine", 0.07, 104, 0.5);
  }
  if (typeof SFX !== "undefined" && SFX.raise) SFX.raise();
  shake = Math.max(shake, 7);
  ringFx(x, y + 8, 130, "#b78cff", 1.4);
  soulParticles(x, y + 10, "#b78cff", 44);
  burst(x, y, "#7a4fd0", 30, 210);
  floater(x, y - 152, meu ? "Invocando…" : "Ele está invocando…",
          "#d9c2ff", 19);
}
function onlConcluirInvocacao(){
  if (!onlDuelo || !onlDuelo.invocando) return;
  var inv = onlDuelo.invocando;
  onlDuelo.invocando = null;
  if (onlDuelo.encerrado || onlDuelo.morri || player.hp <= 0){
    if (typeof summonSlowFx !== "undefined") summonSlowFx = null;
    if (onlSlowDuck){ onlSlowDuck = false; musicDuck = 1; applyVolumes(); }
    onlToast("Invocação cancelada: você caiu conjurando, recruta.", "#ffb03a");
    onlAtualizarDueloHud();
    return;
  }
  var i = guardedServants.findIndex(function(x){ return x.id === inv.servoId; });
  if (i < 0){ onlAtualizarDueloHud(); return; }
  var sv = guardedServants.splice(i, 1)[0];
  sv.x = inv.x; sv.y = inv.y; sv.vx = 0; sv.vy = 0;
  sv.face = player.face; sv.rise = 0; sv.dead = false;
  sv.aggro = null; sv.aggroT = 0;
  servants.push(sv);
  if (onlDuelo) onlDuelo.invocadosTotal = (onlDuelo.invocadosTotal || 0) + 1;
  /* impacto: o tempo volta de uma vez, com hitstop e tremor */
  if (typeof summonSlowFx !== "undefined") summonSlowFx = null;
  if (onlSlowDuck){ onlSlowDuck = false; musicDuck = 1; applyVolumes(); }
  hitstopT = Math.max(hitstopT, 0.07);
  shake = Math.max(shake, 10);
  screenFlash("#d9c2ff", 0.22);
  if (typeof tone === "function") tone(64, 0.5, "sine", 0.24, 38);
  burst(sv.x, sv.y, "#b78cff", 36, 260);
  ringFx(sv.x, sv.y + 8, 120, "#b78cff", 0.7);
  floater(sv.x, sv.y - sv.r - 34, sv.name + " entrou na arena!",
          "#d9c2ff", 19);
  onlUltimoServosN = -1; /* fantasma pro oponente já */
  onlEnviar({ type:"acao", acao:"servos",
    dados:{ em:Date.now(), servos:onlSerializarServos() } });
  onlAtualizarDueloHud();
  updateHUD();
}
/* servo meu apanhando na arena: cai da arena, NÃO morre pra sempre */
function onlFerirServoArena(sv, dmg, deX, deY){
  if (!sv || sv.dead) return;
  sv.hp -= dmg; sv.flash = 0.14;
  floater(sv.x, sv.y - sv.r - 10, "-" + Math.round(dmg), "#d9c2ff", 15);
  burst(sv.x, sv.y, "#b78cff", 8, 140);
  if (sv.hp > 0) return;
  sv.dead = true;
  sv.arenaCaido = true;
  servants = servants.filter(function(x){ return x !== sv; });
  guardedServants.push(sv); /* continua no exército/save, só fora da arena */
  if (onlDuelo) onlDuelo.mortosNaArena.push(sv);
  soulParticles(sv.x, sv.y, "#b78cff", 34);
  ringFx(sv.x, sv.y, 110, "#7a4fd0", 0.7);
  floater(sv.x, sv.y - 52, sv.name + " caiu na arena!", "#ff9db0", 19);
  onlToast(sv.name + " caiu na arena — volta pro exército depois do duelo " +
    "(morte permanente é só na masmorra).", "#ffb03a");
  onlUltimoServosN = -1;
  onlEnviar({ type:"acao", acao:"servos",
    dados:{ em:Date.now(), servos:onlSerializarServos() } });
  onlAtualizarDueloHud();
}
onlEl("onlInvocarBtn").addEventListener("click", onlAbrirInvocar);
onlEl("onlDesistirBtn").addEventListener("click", function(){
  if (!onlDuelo || onlDuelo.encerrado) return;
  onlEnviar({ type:"sairDuelo" }); /* desistir = derrota, servidor anuncia */
});

/* ---------------- masmorra em grupo: snapshot do host ----------------
   Host simula inimigos/boss (IA só enxerga o host — limitação honesta,
   ver README). Convidado renderiza pelo snapshot, manda intenção de
   dano e recebe dano quando um monstro está em cima dele. */
function onlSerializarInimigo(e, idx){
  return {
    i:idx, type:e.type, x:onlR1(e.x), y:onlR1(e.y),
    face:Math.round(e.face*1000)/1000, walk:onlR1(e.walk), t:onlR1(e.t),
    hp:Math.round(e.hp), maxHp:Math.round(e.maxHp), r:e.r,
    state:e.state, stateT:onlR1(e.stateT || 0),
    alpha:e.alpha == null ? 1 : onlR1(e.alpha),
    introY:Math.round(e.introY || 0), flash:onlR1(e.flash || 0),
    shieldUp:!!e.shieldUp, swingT:onlR1(e.swingT || 0),
    boss:!!e.boss, dead:!!e.dead, seen:!!e.seen,
    freezeT:onlR1(e.freezeT || 0), stunT:onlR1(e.stunT || 0),
    prisaoT:onlR1(e.prisaoT || 0),
    prisaoImuneT:onlR1(e.prisaoImuneT || 0),
    fearT:onlR1(e.fearT || 0), phase:e.phase || 0,
    seated:onlR1(e.seated || 0),
    reiNivel:e.reiNivel || 0, dmg:Math.round(e.dmg || 0),
    controlado:!!e.controlado,
    controladoNome:e.controlado ? String(e.name || "").slice(0, 48) : "",
    avaliacaoUsos:e.avaliacaoUsos || 0,
    avaliacaoLiberados:e.avaliacaoLiberados || 1,
    pressaoNivel:e.pressaoNivel || 0,
    avaliacao:e.avaliacao ? {
      fase:e.avaliacao.fase, t:onlR1(Math.max(0, e.avaliacao.t)),
      alvoNome:String(e.avaliacao.alvoNome || "").slice(0, 24),
      alvoNivel:e.avaliacao.alvoNivel || 0,
      uso:e.avaliacao.uso || 0, criterio:e.avaliacao.criterio || "dano",
      /* Avaliar lê a ficha e aplica na hora, pra sempre (Caio,
       * 2026-12-20) — não é mais medir+escudo temporário */
      ganhoHp:e.avaliacao.ganhoHp || 0, ganhoDmg:e.avaliacao.ganhoDmg || 0,
      ganhoVel:e.avaliacao.ganhoVel || 0 } : null,
    cav:e.cav ? {
      jogadores:e.cav.jogadores || 1,
      aprendido:e.cav.aprendido || {},
      regenPausaT:onlR1(Math.max(0, e.cav.regenPausaT || 0)),
      regenAtiva:!!e.cav.regenAtiva,
      regenPorSegundo:Math.round(e.cav.regenPorSegundo || 0),
      regenUltimo:Math.round(e.cav.regenUltimo || 0),
      regenPulso:e.cav.regenPulso || 0,
      vinculoUltimo:Math.round(e.cav.vinculoUltimo || 0),
      vinculoPulso:e.cav.vinculoPulso || 0,
      vinculoAlvoNome:String(e.cav.vinculoAlvoNome || "").slice(0, 24),
      vinculoAlvoToken:String(e.cav.vinculoAlvoToken || "").slice(0, 40),
      invocacoes:e.cav.invocacoes || 0,
      invocandoTipo:e.cav.invocandoTipo || "",
      controladoTipo:e.cav.controladoTipo || "",
      controladoT:onlR1(Math.max(0, e.cav.controladoT || 0)),
      controladoAlvoNome:String(e.cav.controladoAlvoNome || "").slice(0, 24),
      cavalo:e.cav.cavalo || "",
      rolando:e.state === "cavRolando",
      levantarAprendido:e.cav.levantarAprendido || {},
      ilusao:e.cav.ilusao ? {
        nome:String(e.cav.ilusao.nome || "").slice(0, 24),
        token:String(e.cav.ilusao.token || "").slice(0, 40),
        vidaMax:Math.round(e.cav.ilusao.vidaMax || 120),
        skin:e.cav.ilusao.skin || "padrao",
        arma:e.cav.ilusao.arma || "treino",
        nivel:e.cav.ilusao.nivel || 1,
        t:onlR1(Math.max(0, e.cav.ilusao.t || 0)),
        controle:!!e.cav.ilusao.controle } : null } : null,
  };
}
function onlSerializarServos(){
  /* tropa guardada na masmorra: fantasma nenhum pros outros */
  if (typeof tropaOculta !== "undefined" && tropaOculta &&
      scene !== "duelo") return [];
  /* fantasmas: teto de 12, os mais perto do dono. Em área segura só os
   * visíveis (teto 8); no lobby nem transmite (relay nem existe lá). */
  var fonte = (scene === "lobby" || scene === "biblioteca")
    ? visibleServants() : servants;
  return fonte.filter(function(s){ return !s.dead; })
    .slice().sort(function(a,b){
      var da = (a.x-player.x)*(a.x-player.x) + (a.y-player.y)*(a.y-player.y);
      var db = (b.x-player.x)*(b.x-player.x) + (b.y-player.y)*(b.y-player.y);
      return da - db;
    }).slice(0,12).map(function(s){
      return { id:s.id, t:s.type, x:onlR1(s.x), y:onlR1(s.y),
        vx:onlR1(s.vx || 0), vy:onlR1(s.vy || 0),
        f:Math.round(s.face*1000)/1000, w:onlR1(s.walk),
        b:s.boss?1:0, r:s.r, swing:onlR1(s.swingT || 0),
        hp:Math.round(s.hp), maxHp:Math.round(s.maxHp) };
    });
}
function onlEnviarSnapshot(){
  if (!onlHostAtivo() || !onlEhMasmorra() || !player) return;
  var inimigos = enemies.map(onlSerializarInimigo);
  var tickSnap = ++onlTickSnapshot;
  var dadosSnap = {
      em:Date.now(), /* carimbo do host pro buffer do convidado */
      cena:scene, sala:roomIdx, porta:!!doorOpen,
      bau:chest ? { x:chest.x, y:chest.y, r:chest.r,
                    opened:!!chest.opened, bossChest:!!chest.bossChest } : null,
      /* só projétil de monstro: o amigável (meu e dos meus servos)
       * já chega no convidado pela replicação visual — mandar aqui
       * também desenharia a Bola de Fogo duas vezes */
      projeteis:projectiles.filter(function(p){ return !p.friendly; })
        .slice(0,60).map(function(p){
        return { kind:p.kind, x:onlR1(p.x), y:onlR1(p.y),
                 vx:onlR1(p.vx), vy:onlR1(p.vy), r:p.r,
                 friendly:!!p.friendly, life:onlR1(p.life || 1),
                 dmg:Math.round(p.dmg || 10) };
      }),
      servos:onlSerializarServos(),
      puzzle:(typeof puzzleSala !== "undefined" && puzzleSala) ? {
        tipo:puzzleSala.tipo, resolvido:!!puzzleSala.resolvido,
        progresso:onlR1(puzzleSala.progresso || 0),
        placas:(puzzleSala.placas || []).map(function(pl){
          return onlR1(Math.max(0, pl.pressT || 0)); }),
        alavancas:(puzzleSala.alavancas || []).map(function(al){
          return onlR1(Math.max(0, al.pressT || 0)); }),
        runas:(puzzleSala.runas || []).map(function(rn){
          return { prog:onlR1(rn.prog || 0), off:!!rn.off }; })
      } : null,
      /* telegrafes e arcos do chefe: convidado vê onde vai explodir
       * (chuva infernal, erupção, salto e combo do Rei Demônio) */
      efeitos:(typeof effects !== "undefined" ? effects : [])
        .filter(function(fx){
          return fx.kind === "telegraph" || fx.kind === "slash" ||
                 fx.kind === "vento";
        }).slice(0,40).map(function(fx){
          return { kind:fx.kind, x:onlR1(fx.x), y:onlR1(fx.y),
                   r:fx.r || 0, dir:fx.dir || 0, range:fx.range || 0,
                   arc:fx.arc || 0, color:fx.color || "#ff5a3c",
                   t:onlR1(fx.t || 0), maxT:onlR1(fx.maxT || fx.t || 1) };
        })
  };
  /* barris/cadáveres mudam devagar: vão a cada 5 ticks (snapshot
   * menor = menos serialização no host e menos parse no convidado) */
  if (tickSnap % 5 === 1){
    dadosSnap.barris = barrels.map(function(b){
      return { kind:b.kind, x:b.x, y:b.y, r:b.r,
               hp:Math.round(b.hp), maxHp:b.maxHp, dead:!!b.dead };
    });
    dadosSnap.cadaveres = corpses.slice(0,40).map(function(c){
      return { type:c.type, x:onlR1(c.x), y:onlR1(c.y), r:c.r,
               boss:!!c.boss, face:Math.round((c.face||0)*1000)/1000,
               reiNivel:c.reiNivel || 0,
               controlado:!!c.controlado,
               levantarBloqueados:c.levantarBloqueados || undefined,
               t:onlR1(c.t || 30) };
    });
  }
  onlEnviar({ type:"snapshot", tick:tickSnap, inimigos:inimigos,
              dados:dadosSnap });
  onlHostBaterNosConvidados();
}
/* a IA mira no host; quem encosta em monstro mesmo assim apanha:
   o host confere a presença dos convidados e manda o dano por relay */
function onlHostBaterNosConvidados(){
  var agora = onlAgora();
  var ambiente = onlAmbiente();
  Object.keys(onlRemotos).forEach(function(token){
    var r = onlRemotos[token];
    if (r.ambiente !== ambiente || r.morto) return;
    if (!onlInstancia || r.instanciaId !== onlInstancia.id) return;
    enemies.forEach(function(e, idx){
      if (e.dead) return;
      var dx = r.tx - e.x, dy = r.ty - e.y;
      if (dx*dx + dy*dy > (e.r + 32) * (e.r + 32)) return;
      var chave = token + ":" + idx;
      if (agora - (onlDanoCooldown[chave] || 0) < 950) return;
      onlDanoCooldown[chave] = agora;
      onlEnviar({ type:"dano", alvoId:token, quantidade:e.dmg,
        dados:{ alvoToken:token, deX:onlR1(e.x), deY:onlR1(e.y),
                sala:roomIdx, cena:scene } });
    });
  });
}
function onlNovoInimigoRemoto(s){
  var base = MONSTERS[s.type] || MONSTERS.recruta;
  var escala = 1 + roomIdx * 0.12;
  return {
    type:s.type, name:base.name, x:s.x, y:s.y, vx:0, vy:0,
    r:s.r || base.r, boss:!!s.boss,
    hp:s.hp, maxHp:s.maxHp || Math.round(base.hp * (s.boss ? 1 : escala)),
    speed:base.speed, dmg:base.dmg, xp:base.xp, gold:base.gold,
    ai:base.ai, proj:base.proj, t:s.t || 0, walk:s.walk || 0,
    face:s.face || Math.PI/2, flash:0, kx:0, ky:0, dead:!!s.dead,
    state:s.state || "chase", stateT:s.stateT || 0, atkCd:1,
    patternCd:3, phase:s.phase || 0, burnT:0, bleedT:0,
    freezeT:s.freezeT || 0, slowT:0, stunT:s.stunT || 0,
    prisaoT:s.prisaoT || 0, prisaoImuneT:s.prisaoImuneT || 0,
    fearT:s.fearT || 0, dotAcc:0, alpha:s.alpha == null ? 1 : s.alpha,
    shieldUp:!!s.shieldUp, summonStage:0, chargeDir:0, hitDone:false,
    seed:Math.random()*100, seen:!!s.seen, stepBackT:0,
    grabCd:0, qteCd:0, vulnerableT:0,
    introY:s.introY || 0, swingT:s.swingT || 0, hopT:0,
    seated:s.seated || 0, reiNivel:s.reiNivel || 0,
    controlado:!!s.controlado,
    name:s.controlado && s.controladoNome ? s.controladoNome : base.name,
    avaliacao:s.avaliacao || null, dmgBase:s.dmg || base.dmg,
    avaliacaoUsos:s.avaliacaoUsos || 0,
    avaliacaoLiberados:s.avaliacaoLiberados || 1,
    pressaoNivel:s.pressaoNivel || 0,
    cav:s.cav || null
  };
}
function onlAplicarSnapshot(msg){
  if (!onlInstancia || msg.instanciaId !== onlInstancia.id) return;
  if (onlInstancia.voceHost) return;
  var dados = msg.dados || {};
  if (!ONL_DESTINO_POR_CENA[dados.cena]) return;
  if (scene === "lobby" || scene === "biblioteca") return; /* morto/rejoin */
  onlUltimoSnapshot = onlAgora();
  /* sala/cena do host manda: troca de sala junto, nunca direto no boss
     (as salas são sequenciais e o host lidera a progressão) */
  if (dados.cena !== scene || dados.sala !== roomIdx){
    onlAplicandoRemoto = true;
    try{
      if (dados.cena !== scene){
        scene = dados.cena;
        runSnapshot = runSnapshot || { gold:player.gold,
          potions:player.potions, mats:Object.assign({}, player.materials) };
      }
      origLoadRoom(dados.sala);
      if (bossRef && state === "playing") startCutscene("boss");
    } finally { onlAplicandoRemoto = false; }
    onlEnviarPresenca(true);
  }
  var lista = Array.isArray(msg.inimigos) ? msg.inimigos : [];
  lista.forEach(function(s){
    if (!s || !MONSTERS[s.type]) return;
    var idx = Math.round(onlNum(s.i, -1));
    if (idx < 0 || idx > 60) return;
    var e = enemies[idx];
    if (!e || e.type !== s.type){
      e = onlNovoInimigoRemoto(s);
      enemies[idx] = e;
    }
    var estavaVivo = !e.dead;
    /* posição entra no buffer com carimbo do host e o desenho
     * interpola no passado fixo (antes: alvo parado + perseguição
     * exponencial a cada snapshot de 100 ms = inimigo aos pulos) */
    if (e.onlTx == null || Math.abs(e.x - s.x) > 260 ||
        Math.abs(e.y - s.y) > 260){ e.x = s.x; e.y = s.y; e.onlAmostras = []; }
    e.onlTx = s.x; e.onlTy = s.y;
    var velEstX = e.onlUltimaAmostraX != null && dados.em && e.onlUltimoEm
      ? (s.x - e.onlUltimaAmostraX) / Math.max(0.05, (dados.em - e.onlUltimoEm) / 1000) : 0;
    var velEstY = e.onlUltimaAmostraY != null && dados.em && e.onlUltimoEm
      ? (s.y - e.onlUltimaAmostraY) / Math.max(0.05, (dados.em - e.onlUltimoEm) / 1000) : 0;
    onlAmostra(e, dados.em, s.x, s.y,
               onlClamp(velEstX, -720, 720), onlClamp(velEstY, -720, 720));
    e.onlUltimaAmostraX = s.x; e.onlUltimaAmostraY = s.y;
    e.onlUltimoEm = dados.em || Date.now();
    e.face = s.face; e.walk = s.walk; e.t = s.t;
    e.controlado = !!s.controlado;
    if (s.controlado && s.controladoNome) e.name = s.controladoNome;
    e.hp = s.hp; e.maxHp = s.maxHp; e.r = s.r || e.r;
    e.state = s.state; e.stateT = s.stateT;
    e.alpha = s.alpha == null ? 1 : s.alpha;
    e.introY = s.introY || 0; e.flash = s.flash || 0;
    e.shieldUp = !!s.shieldUp; e.swingT = s.swingT || 0;
    e.boss = !!s.boss; e.dead = !!s.dead; e.seen = !!s.seen;
    e.freezeT = s.freezeT || 0; e.stunT = s.stunT || 0;
    e.prisaoT = s.prisaoT || 0; e.prisaoImuneT = s.prisaoImuneT || 0;
    e.fearT = s.fearT || 0; e.phase = s.phase || 0;
    e.seated = s.seated || 0;
    if (s.reiNivel){ e.reiNivel = s.reiNivel;
      if (typeof definirReiDemonio === "function")
        definirReiDemonio(s.reiNivel, null, false); }
    if (s.dmg) e.dmg = s.dmg;
    var faseAntes = e.avaliacao ? e.avaliacao.fase : null;
    var pressaoAntes = e.pressaoNivel || 0;
    e.avaliacaoUsos = s.avaliacaoUsos || 0;
    e.avaliacaoLiberados = s.avaliacaoLiberados || 1;
    e.pressaoNivel = s.pressaoNivel || 0;
    e.avaliacao = s.avaliacao || null;
    if (e.type === "demonio" && e.pressaoNivel > pressaoAntes)
      onlToast("O Rei Demônio se sente pressionado, recruta: o Avaliar " +
        e.avaliacaoLiberados + "/3 foi liberado" +
        (e.avaliacaoLiberados === 2
          ? " — e dessa vez ele escolhe o jogador mais forte do time."
          : ".") + " Um Avaliar por vez, sem empilhar bônus.", "#ff8a7a");
    /* Avaliar hoje tem uma fase só ("aura") — o ganho já foi aplicado
     * de verdade no host no instante do gatilho; aqui é só anunciar
     * pro convidado o que mudou (antes: "avaliando"/"bonus" de uma
     * mecânica que não existe mais — ficou morto depois do redesenho
     * e o convidado parava de ver qualquer aviso do Avaliar) */
    if (e.type === "demonio" && faseAntes !== (e.avaliacao && e.avaliacao.fase)){
      if (e.avaliacao && e.avaliacao.fase === "aura")
        onlToast((e.avaliacao.criterio === "golpe"
            ? "Logo no primeiro golpe o Rei Demônio sentiu que "
            : "Avaliar " + (e.avaliacao.uso || 1) + "/3: o Rei Demônio avalia ") +
          e.avaliacao.alvoNome +
          (e.avaliacao.criterio === "forte"
            ? " (o mais forte do time, Nv " + (e.avaliacao.alvoNivel || 1) + ")"
            : e.avaliacao.criterio === "golpe" ? " é forte e já avaliou"
            : " (quem mais bateu nele)") +
          ": +" + (e.avaliacao.ganhoHp || 0) + " de vida, +" +
          (e.avaliacao.ganhoDmg || 0) + " de dano e +" +
          (e.avaliacao.ganhoVel || 0) + " de velocidade — PRA SEMPRE " +
          "nesta luta. A aura de 60s é só aviso.", "#ffb03a");
      else if (faseAntes === "aura" && !e.avaliacao)
        onlToast("A aura do Rei apagou, recruta — o ganho dele fica.",
          "#e8f4ff");
    }
    if (e.type === "cavaleiro" && s.cav){
      var cavAntes = e.cav || {};
      var aprendidosAntes = Object.keys(cavAntes.aprendido || {}).length;
      e.cav = Object.assign({}, cavAntes, s.cav);
      var aprendidosAgora = Object.keys(e.cav.aprendido || {});
      if (aprendidosAgora.length > aprendidosAntes)
        onlToast("O Cavaleiro aprendeu teu estilo, recruta — repetir " +
          "o mesmo golpe entra cada vez menos. Troca de estratégia.", "#8fe3ff");
      if (!cavAntes.invocandoTipo && e.cav.invocandoTipo)
        onlToast("O Cavaleiro invoca um chefe controlado, recruta — " +
          "um por vez, escalado pela ficha. Enquanto comanda, ele " +
          "não regenera.", "#8fe3ff");
      if (cavAntes.controladoTipo && !e.cav.controladoTipo && !e.dead)
        onlToast("O fantoche caiu ou o controle quebrou, recruta.", "#8fe3ff");
      if (!cavAntes.ilusao && e.cav.ilusao && !e.cav.ilusao.controle)
        onlToast("ILUSÃO: um " + e.cav.ilusao.nome + " a mais na sala, " +
          "recruta. O falso luta igual a ele — descobre pelo " +
          "comportamento.", "#8fe3ff");
      if (!cavAntes.ilusao && e.cav.ilusao && e.cav.ilusao.controle)
        onlToast("ILUSÃO: o Cavaleiro domina " + e.cav.ilusao.nome +
          ", recruta — ele ataca sozinho quem chegar perto. Bater nele " +
          "não afeta o Cavaleiro; bater no Cavaleiro ecoa nele.",
          "#8fe3ff");
      /* domínio em mim: liga/desliga o travamento local de input pelo
       * mesmo relógio que o host usa (ver cav.ilusao.t) */
      if (typeof player !== "undefined" && player){
        if (e.cav.ilusao && e.cav.ilusao.controle &&
            e.cav.ilusao.token === onlToken)
          player.cavDominadoT = Math.max(0, e.cav.ilusao.t || 0);
        else if (cavAntes.ilusao && cavAntes.ilusao.controle &&
                 cavAntes.ilusao.token === onlToken)
          player.cavDominadoT = 0; /* era eu e acabou (ou ele morreu/fugiu) */
      }
      cavaleiroDominadoAtual = (e.cav.ilusao && e.cav.ilusao.controle)
        ? { token:e.cav.ilusao.token, t:e.cav.ilusao.t } : null;
      if (cavAntes.cavalo !== "montado" && e.cav.cavalo === "montado")
        onlToast("Ele montou no cavalo roxo alado, recruta — investida " +
          "vem aí. Bate até derrubar da sela.", "#d9c2ff");
      var levAntes = cavAntes.levantarAprendido || {};
      Object.keys(e.cav.levantarAprendido || {}).forEach(function(k){
        if (!levAntes[k])
          onlToast("O Cavaleiro viu " + e.cav.levantarAprendido[k] +
            " levantar um cadáver e aprendeu, recruta: o Levantar " +
            "Servo DELE não funciona mais no Cavaleiro nesta luta. " +
            "Quem ele não viu levantando ainda pode recrutar.",
            "#8fe3ff");
      });
      if (cavAntes.cavalo === "montado" && !e.cav.cavalo && !e.dead)
        onlToast("Derrubado da sela! Janela aberta, recruta.", "#ffd23e");
      /* regeneração: mesmo número verde que o host vê, uma vez por
       * pulso do snapshot (sala desta rede usa o mesmo caminho) */
      if ((e.cav.regenPulso || 0) > (cavAntes.regenPulso || 0) &&
          e.cav.regenUltimo > 0 && !e.dead &&
          typeof floater === "function")
        floater(e.x, e.y - e.r - 34, "+" + e.cav.regenUltimo,
                "#7ee787", 19);
      if ((e.cav.vinculoPulso || 0) > (cavAntes.vinculoPulso || 0) &&
          e.cav.vinculoUltimo > 0 && !e.dead &&
          typeof floater === "function"){
        floater(e.x, e.y - e.r - 58,
          "vínculo -" + e.cav.vinculoUltimo + " em " +
          (e.cav.vinculoAlvoNome || "Recruta"), "#ff9db0", 19);
        if (e.cav.vinculoAlvoToken !== onlToken)
          onlToast("O vínculo da ilusão machuca " +
            (e.cav.vinculoAlvoNome || "Recruta") + ", recruta: 25% do " +
            "dano no disfarçado ecoa nele (teto de 5%/golpe, piso " +
            "de 1 — não mata).", "#ff9db0");
      }
    }
    if (estavaVivo && e.dead) onlCelebrarMorteRemota(idx, e);
  });
  if (enemies.length > lista.length) enemies.length = lista.length;
  bossRef = null;
  enemies.forEach(function(e){
    if (e.boss && !e.controlado &&
        (!bossRef || e.type === "cavaleiro")) bossRef = e;
  });
  doorOpen = !!dados.porta;
  if (dados.puzzle && typeof puzzleSala !== "undefined" && puzzleSala &&
      dados.puzzle.tipo === puzzleSala.tipo){
    puzzleSala.resolvido = !!dados.puzzle.resolvido;
    puzzleSala.progresso = dados.puzzle.progresso || 0;
    (dados.puzzle.placas || []).forEach(function(v, i){
      if (puzzleSala.placas && puzzleSala.placas[i])
        puzzleSala.placas[i].pressT = v;
    });
    (dados.puzzle.alavancas || []).forEach(function(v, i){
      if (puzzleSala.alavancas && puzzleSala.alavancas[i])
        puzzleSala.alavancas[i].pressT = v;
    });
    (dados.puzzle.runas || []).forEach(function(v, i){
      if (puzzleSala.runas && puzzleSala.runas[i]){
        puzzleSala.runas[i].prog = v.prog || 0;
        puzzleSala.runas[i].off = !!v.off;
      }
    });
    if (puzzleSala.resolvido) hazards = [];
    if (typeof updateObjective === "function") updateObjective();
  }
  /* baú: loot de cada um — o host abrir não rouba o meu, e o meu
     abrir não some quando o snapshot volta */
  var chaveBau = dados.cena + ":" + dados.sala;
  if (dados.bau){
    if (!chest || Math.abs(chest.x - dados.bau.x) > 2 ||
        Math.abs(chest.y - dados.bau.y) > 2)
      chest = { x:dados.bau.x, y:dados.bau.y, r:dados.bau.r || 26,
                opened:false, bossChest:!!dados.bau.bossChest };
    chest.bossChest = !!dados.bau.bossChest;
    chest.opened = !!onlBauMeu[chaveBau];
  } else chest = null;
  if (Array.isArray(dados.barris)){
    if (barrels.length !== dados.barris.length){
      barrels = dados.barris.map(function(b){
        return { kind:b.kind, x:b.x, y:b.y, r:b.r, hp:b.hp,
                 maxHp:b.maxHp, dead:!!b.dead, wobble:0,
                 seed:Math.random()*10 };
      });
    } else {
      dados.barris.forEach(function(b, idx){
        var local = barrels[idx];
        if (!local) return;
        var chave = dados.cena + ":" + dados.sala + ":" + idx;
        local.hp = onlBarrisMeus[chave] ? 0 : b.hp;
        local.dead = !!b.dead || !!onlBarrisMeus[chave];
      });
    }
  }
  if (Array.isArray(dados.cadaveres)){
    var permanentes = corpses.filter(function(c){
      return c.permanent || c.fallenServant;
    });
    var remotos = dados.cadaveres.filter(function(c){
      var chave = c.type + ":" + Math.round(c.x) + ":" + Math.round(c.y);
      return !onlCadaveresLevantados[chave];
    }).map(function(c){
      return { type:c.type, x:c.x, y:c.y, r:c.r, boss:!!c.boss,
               reiNivel:c.reiNivel || undefined,
               controlado:!!c.controlado,
               levantarBloqueados:Array.isArray(c.levantarBloqueados)
                 ? c.levantarBloqueados.slice(0, 8) : undefined,
               t:c.t || 30, face:c.face || 0 };
    });
    corpses = permanentes.concat(remotos);
  }
  if (Array.isArray(dados.projeteis)){
    var meus = projectiles.filter(function(p){ return p.onlLocal; });
    var doHost = dados.projeteis.map(function(p){
      return { kind:p.kind, x:p.x, y:p.y, vx:p.vx, vy:p.vy, r:p.r,
               friendly:!!p.friendly, life:p.life || 1, dmg:p.dmg || 10,
               onlRemoto:true,
               /* projétil amigo do host é só desenho aqui: o dano dele
                  já acontece no host, não vira intenção duplicada.
                  Projétil de monstro colide comigo de verdade. */
               onlVisual:!!p.friendly };
    });
    projectiles = meus.concat(doHost);
  }
  if (Array.isArray(dados.servos))
    onlGuardarFantasmas(msg.de, msg.nome, dados.servos, dados.em);
  if (Array.isArray(dados.efeitos) && typeof effects !== "undefined"){
    /* só troca os efeitos que vieram do host; os meus (magia minha,
     * slash meu) continuam */
    effects = effects.filter(function(fx){ return !fx.remoto; })
      .concat(dados.efeitos.map(function(fx){
        return { kind:fx.kind, x:fx.x, y:fx.y, r:fx.r, dir:fx.dir,
                 range:fx.range, arc:fx.arc, color:fx.color,
                 t:fx.t, maxT:fx.maxT, remoto:true };
      }));
  }
  var agora = onlAgora();
  if (agora - onlUltimoObjetivoEm > 200){
    onlUltimoObjetivoEm = agora;
    if (typeof updateObjective === "function") updateObjective();
  }
}
function onlCelebrarMorteRemota(idx, e){
  var chave = scene + ":" + roomIdx + ":" + idx;
  if (onlMortesVistas[chave]) return;
  onlMortesVistas[chave] = true;
  burst(e.x, e.y, "#cfc4a4", e.boss ? 60 : 22, e.boss ? 340 : 210);
  soulParticles(e.x, e.y, "#b78cff", e.boss ? 44 : 14);
  ringFx(e.x, e.y, e.boss ? 240 : 76,
    DUNGEONS[scene] ? DUNGEONS[scene].portal : "#cfc4a4", e.boss ? 0.9 : 0.45);
  if (e.boss && !e.controlado){
    screenFlash("#ffffff", 0.5);
    shake = Math.max(shake, 15);
    bossKills[scene] = (bossKills[scene] || 0) + 1;
    splash("CHEFE DERROTADO", e.name + " caiu!",
      "Pegue o tesouro e volte pelo portal");
    onlAgendarSalvar(600);
  }
  if (typeof updateObjective === "function") updateObjective();
}
function onlInimigoMortoRemoto(msg){
  var dados = msg.dados || {};
  if (dados.cena !== scene || dados.sala !== roomIdx) return;
  var idx = Math.round(onlNum(dados.idx, -1));
  var e = enemies[idx];
  if (e && !e.dead){
    e.dead = true;
    e.hp = 0;
    onlCelebrarMorteRemota(idx, e);
  }
}
function onlDropRemoto(msg){
  if (onlEspectador || onlMorto) return; /* morto não pega loot novo */
  /* loot de cada um: o host anuncia a morte, meu cliente rola meu loot
     (boss garante pergaminho/arma/melhorias como no offline) */
  var dados = msg.dados || {};
  if (dados.cena !== scene || dados.sala !== roomIdx) return;
  if (!MONSTERS[dados.type]) return;
  var falso = { type:dados.type, x:dados.x, y:dados.y,
                boss:!!dados.boss, gold:dados.gold || [5,10] };
  player.kills++;
  dropLoot(falso);
  dropXpOrbs(dados.x, dados.y, Math.round(onlNum(dados.xp,10)),
             dados.boss ? 12 : null);
  dropSpecialLoot(falso);
  if (dados.boss){
    for (var i = 0; i < 10; i++)
      dropItem("coin", dados.x + rand(-70,70), dados.y + rand(-40,40),
               { value:irand(18,36) });
    dropItem("heart", dados.x, dados.y, { value:44 });
    dropItem("potion", dados.x, dados.y, { value:1 });
  }
  onlAgendarSalvar(1200);
}
function onlDanoRemoto(msg){
  var dados = msg.dados || {};
  if (onlDuelo && msg.dueloId === onlDuelo.id){
    if (onlDuelo.encerrado || onlDuelo.morri) return;
    var qtd = Math.max(1, Math.round(onlNum(msg.quantidade,1)));
    /* revide: quem bateu vira aggro — servo apanhando mira no
     * agressor; dono apanhando, os servos defendem ele */
    var agressor = dados.deServoId
      ? enemies.filter(function(x){
          return x.duelServoProxy && x.duelServoId === dados.deServoId;
        })[0]
      : enemies.filter(function(x){ return x.duelProxy; })[0];
    if (dados.alvoServo){
      var sv = servants.filter(function(x){
        return x.id === dados.alvoServo;
      })[0];
      if (sv){
        if (agressor){ sv.aggro = agressor; sv.aggroT = 6; }
        onlFerirServoArena(sv, qtd, dados.x, dados.y);
      }
      return;
    }
    if (agressor) servants.forEach(function(sv2){
      if (!sv2.dead){ sv2.aggro = agressor; sv2.aggroT = 5; }
    });
    if (dados.alvoToken && dados.alvoToken !== onlToken) return;
    /* invulnerabilidade curta no duelo (rolamento continua protegendo):
     * sem isso o golpe de 0,3 s do outro seria ignorado em sequência */
    if (player.rollT <= 0 && !(player.dashT > 0))
      player.invulnT = Math.min(player.invulnT, 0.22);
    origHurtPlayer(qtd, onlNum(dados.x, player.x),
                   onlNum(dados.y, player.y), null);
    onlAtualizarDueloHud();
    return;
  }
  if (onlHostAtivo()){
    /* intenção de dano do convidado: aplico de verdade no inimigo */
    var idx = Math.round(onlNum(msg.alvoId, -1));
    var e = enemies[idx];
    if (!e || e.dead) return;
    if (dados.cena && (dados.cena !== scene || dados.sala !== roomIdx)) return;
    var arma = null;
    if (dados.arma && typeof dados.arma === "object")
      arma = { burn:dados.arma.burn || 0, bleed:dados.arma.bleed || 0,
               stun:dados.arma.stun || 0, color:dados.arma.color || "#fff3d6",
               level:onlClamp(Math.round(onlNum(dados.arma.level,1)),1,5) };
    /* escudo frontal do Gladiador olha de onde veio o golpe: uso a
       posição de quem bateu durante a chamada e devolvo a minha */
    var px = player.x, py = player.y;
    if (isFinite(dados.x) && isFinite(dados.y)){
      player.x = dados.x; player.y = dados.y;
    }
    window.__reiAtacante = dados.deServo ? null
      : { token:msg.de || "convidado", nome:msg.nome || "Recruta",
          x:isFinite(dados.x) ? dados.x : null,
          y:isFinite(dados.y) ? dados.y : null };
    window.__ultimaMagiaRemota =
      (dados.magia && SPELLS[dados.magia]) ? dados.magia : null;
    try{
      origHurtEnemy(e, Math.max(1, Math.round(onlNum(msg.quantidade,1))),
        onlNum(dados.dir, 0), !!dados.crit, arma);
    } finally { player.x = px; player.y = py; window.__reiAtacante = null;
                window.__ultimaMagiaRemota = null; }
    onlEnviarSnapshot();
    return;
  }
  /* dano em mim, decidido pelo host */
  if (dados.alvoToken && dados.alvoToken !== onlToken) return;
  if (!onlEhMasmorra()) return;
  origHurtPlayer(Math.max(1, Math.round(onlNum(msg.quantidade,1))),
    onlNum(dados.deX, player.x), onlNum(dados.deY, player.y), null);
}
function onlGuardarFantasmas(token, nome, servos, em){
  if (!token || token === onlToken) return;
  var antigos = (onlFantasmas[token] && onlFantasmas[token].servos) || [];
  onlFantasmas[token] = {
    nome:nome || token, vistoEm:onlAgora(),
    servos:(servos || []).slice(0,12).map(function(s, i){
      var velho = antigos.filter(function(a){ return a.id === s.id; })[0] ||
                  antigos[i];
      /* velocidade: relatada pelo dono quando vem; senão estimada
       * (mira adiantada dos meus servos ranged na arena) */
      var agora = onlAgora();
      var dtG = velho && velho.em ? Math.max(0.08, (agora - velho.em) / 1000) : 0;
      var vxG = isFinite(s.vx) ? s.vx
        : (dtG && velho.id === s.id ? (s.x - velho.x) / dtG : 0);
      var vyG = isFinite(s.vy) ? s.vy
        : (dtG && velho.id === s.id ? (s.y - velho.y) / dtG : 0);
      var fantasma = { id:s.id, t:s.t, x:s.x, y:s.y, em:agora,
               vx:onlClamp(vxG, -340, 340), vy:onlClamp(vyG, -340, 340),
               f:s.f, w:s.w, b:!!s.b, r:s.r,
               swing:s.swing || 0, hp:s.hp, maxHp:s.maxHp,
               rx:velho ? velho.rx : s.x, ry:velho ? velho.ry : s.y,
               onlAmostras:velho && velho.id === s.id ? velho.onlAmostras : null,
               onlOffset:velho && velho.id === s.id ? velho.onlOffset : null,
               onlIntervalo:velho && velho.id === s.id ? velho.onlIntervalo : null };
      onlAmostra(fantasma, em, s.x, s.y, fantasma.vx, fantasma.vy);
      return fantasma;
    })
  };
}
/* ---------------- replicação visual de golpes/magias ----------------
 * Bug do Caio (2026-12-20): Bola de Fogo aparecia pra quem atira e
 * não pro oponente. A ação "magia" só levava floater+anel na posição
 * de quem conjurou — projétil, raio, anel de gelo, rastro de dash,
 * meteoro e o arco do golpe de arma nunca atravessavam. Dano já
 * atravessava (proxy/relay), então o outro apanhava de magia
 * invisível. Agora quem conjura/ataca captura o que NASCEU na
 * conjuração (diff de projectiles/effects/meteors) e manda a cópia
 * visual; quem recebe desenha sem colidir nem dar dano (dano
 * continua pelo caminho de sempre, sem duplicar).
 * Lobby idem (Caio, 2026-12-20): atirar magia no lobby não tem
 * utilidade de combate, mas quem tá lá tem que VER — o visual
 * atravessa pra todo mundo no lobby, sem dano nem colisão (a cópia
 * já nasce dmg:0/onlVisual). Biblioteca já atravessava, porque ela
 * é instância; o lobby era o único lugar sem relay. */
function onlFotoVisuais(){
  return { p:new Set(projectiles), e:new Set(effects), m:new Set(meteors) };
}
function onlNovosVisuais(foto){
  var projeteis = projectiles.filter(function(p){
    return !foto.p.has(p) && p.friendly && !p.onlVisual;
  }).slice(0, 8).map(function(p){
    return { kind:p.kind, x:onlR1(p.x), y:onlR1(p.y),
             vx:onlR1(p.vx), vy:onlR1(p.vy), r:p.r, life:onlR1(p.life || 1),
             blastRadius:p.blastRadius || 0, spellLevel:p.spellLevel || 1 };
  });
  var efeitos = effects.filter(function(f){
    return !foto.e.has(f) &&
      ["lightning","ring","dashTrail","intimidate","slash"].indexOf(f.kind) >= 0;
  }).slice(0, 12).map(function(f){
    var o = { kind:f.kind, t:onlR1(f.maxT || f.t || 0.25) };
    ["x","y","x1","y1","x2","y2","r","maxR","dir","length","range","arc","level"]
      .forEach(function(k){ if (isFinite(f[k])) o[k] = onlR1(f[k]); });
    ["color","element","weaponKind"].forEach(function(k){
      if (typeof f[k] === "string") o[k] = f[k].slice(0, 24);
    });
    return o;
  });
  var meteoros = meteors.filter(function(m){ return !foto.m.has(m); })
    .slice(0, 24).map(function(m){
      return { x:onlR1(m.x), y:onlR1(m.y), t:onlR1(m.t),
               radius:m.radius || 96, spellLevel:m.spellLevel || 1 };
    });
  if (!projeteis.length && !efeitos.length && !meteoros.length) return null;
  return { projeteis:projeteis, efeitos:efeitos, meteoros:meteoros };
}
/* onde o visual de golpe/magia atravessa: instância (masmorra e
 * biblioteca), duelo e lobby (só desenho, sem dano) */
function onlPodeReplicarVisual(){
  return onlConectado && !!(onlInstancia || onlDuelo || scene === "lobby");
}
/* guardar/chamar a tropa é momento de todo mundo: o gesto atravessa
 * (lobby, biblioteca e masmorra em time; host e convidado) e cada
 * aparelho toca o cinema focando em quem fez. Só desenho — o sumiço/
 * volta dos fantasmas vem pela presença/relay de servos de sempre. */
window.__onlTropaMomento = function(chamando){
  if (!onlConectado || !player) return;
  onlEnviar({ type:"acao", acao:"tropa",
    dados:{ cena:scene, sala:roomIdx,
            x:Math.round(player.x), y:Math.round(player.y),
            chamando:!!chamando } });
  onlEnviarPresenca(true); /* fantasmas do lobby somem/voltam já */
};
function onlEnviarVisuais(visuais){
  if (!visuais || !onlPodeReplicarVisual()) return;
  onlEnviar({ type:"acao", acao:"visual",
    dados:{ cena:scene, sala:roomIdx, visuais:visuais } });
}
function onlReceberVisuais(dados){
  var v = dados && dados.visuais;
  if (!v || dados.cena !== scene) return;
  if (scene !== "duelo" && scene !== "lobby" && scene !== "biblioteca" &&
      dados.sala !== roomIdx) return;
  (Array.isArray(v.projeteis) ? v.projeteis : []).slice(0, 8).forEach(function(p){
    if (!p || !isFinite(p.x) || !isFinite(p.y)) return;
    projectiles.push({ friendly:true, kind:String(p.kind || "fogo").slice(0, 16),
      x:p.x, y:p.y, vx:onlNum(p.vx, 0), vy:onlNum(p.vy, 0),
      r:onlClamp(onlNum(p.r, 10), 3, 40), dmg:0,
      life:onlClamp(onlNum(p.life, 1), 0.05, 3),
      blastRadius:onlNum(p.blastRadius, 0), spellLevel:p.spellLevel || 1,
      onlVisual:true, onlRemoto:true });
  });
  (Array.isArray(v.efeitos) ? v.efeitos : []).slice(0, 12).forEach(function(f){
    if (!f || ["lightning","ring","dashTrail","intimidate","slash"]
        .indexOf(f.kind) < 0) return;
    var o = { kind:f.kind, t:onlClamp(onlNum(f.t, 0.25), 0.05, 1.2) };
    o.maxT = o.t;
    ["x","y","x1","y1","x2","y2","r","maxR","dir","length","range","arc","level"]
      .forEach(function(k){ if (isFinite(f[k])) o[k] = Number(f[k]); });
    ["color","element","weaponKind"].forEach(function(k){
      if (typeof f[k] === "string") o[k] = f[k].slice(0, 24);
    });
    effects.push(o);
  });
  (Array.isArray(v.meteoros) ? v.meteoros : []).slice(0, 24).forEach(function(m){
    if (!m || !isFinite(m.x) || !isFinite(m.y)) return;
    meteors.push({ x:m.x, y:m.y, t:onlClamp(onlNum(m.t, 0.6), 0.05, 3),
      dmg:0, radius:onlClamp(onlNum(m.radius, 96), 20, 260),
      spellLevel:m.spellLevel || 1, onlVisual:true });
  });
}
function onlAcaoRemota(msg){
  var dados = msg.dados || {};
  if (msg.acao === "invocarServo" && onlDuelo &&
      msg.dueloId === onlDuelo.id && dados.servo){
    /* apresentação sincronizada: vejo o portal e o servo emergindo */
    onlAnimacaoInvocacao(dados.servo, onlNum(dados.x, player.x),
                         onlNum(dados.y, player.y), false);
    return;
  }
  if (msg.acao === "servos"){
    onlGuardarFantasmas(msg.de, msg.nome, dados.servos || [], dados.em);
    return;
  }
  if (msg.acao === "tropa"){
    if (dados.cena === scene && isFinite(dados.x) && isFinite(dados.y) &&
        (scene === "lobby" || scene === "biblioteca" ||
         dados.sala === roomIdx) &&
        typeof tropaCinema === "function")
      tropaCinema(Number(dados.x), Number(dados.y), !!dados.chamando,
                  msg.nome || "Um recruta");
    return;
  }
  if (msg.acao === "visual"){
    onlReceberVisuais(dados);
    return;
  }
  if (msg.acao === "puzzle"){
    if (onlHostAtivo() && dados.cena === scene && dados.sala === roomIdx &&
        typeof puzzlePuxarAlavanca === "function"){
      puzzlePuxarAlavanca(Math.round(onlNum(dados.alavanca, -1)));
      onlEnviarSnapshot();
    }
    return;
  }
  if (msg.acao === "levantouServo"){
    if (onlHostAtivo() && dados.cena === scene && dados.sala === roomIdx &&
        bossRef && bossRef.type === "cavaleiro" && !bossRef.dead &&
        typeof cavaleiroAprenderLevantar === "function"){
      cavaleiroAprenderLevantar(bossRef, msg.de || "convidado",
                                msg.nome || "Recruta");
      onlEnviarSnapshot();
    }
    return;
  }
  if (msg.acao === "vinculoIlusao"){
    if (dados.cena !== scene || dados.sala !== roomIdx) return;
    if (dados.alvoToken && dados.alvoToken !== onlToken) return;
    if (typeof cavaleiroAplicarVinculoLocal === "function")
      cavaleiroAplicarVinculoLocal(
        onlClamp(Math.round(onlNum(dados.quantidade, 1)), 1, 9999),
        String(dados.nome || player.name).slice(0, 24), true);
    onlEnviarPresenca(true);
    return;
  }
  if (msg.acao === "cavaleiroDominioGolpe"){
    if (dados.cena !== scene || dados.sala !== roomIdx) return;
    if (dados.alvoToken && dados.alvoToken !== onlToken) return;
    if (typeof cavaleiroAplicarDominioGolpeLocal === "function")
      cavaleiroAplicarDominioGolpeLocal(
        onlClamp(Math.round(onlNum(dados.quantidade, 1)), 1, 9999),
        String(dados.nome || "Recruta").slice(0, 24));
    onlEnviarPresenca(true);
    return;
  }
  if (msg.acao === "rajadaRei"){
    if (dados.cena !== scene || dados.sala !== roomIdx) return;
    var rx = onlNum(dados.x, player.x), ry = onlNum(dados.y, player.y);
    var rr2 = onlClamp(onlNum(dados.r, 360), 60, 520);
    effects.push({ kind:"vento", x:rx, y:ry, r:rr2, t:0.75, maxT:0.75,
                   remoto:true });
    floater(rx, ry - 92, "RAJADA DO TRONO!", "#e8f4ff", 24);
    noiseBurst(0.85, 0.32, 900); shake = Math.max(shake, 10);
    if (typeof reiAplicarVento === "function")
      reiAplicarVento(bossRef, rx, ry, rr2);
    return;
  }
  if (msg.acao === "magia"){
    onlReceberVisuais(dados); /* projétil/efeito/meteoro da conjuração */
    var magia = SPELLS[dados.magia];
    if (magia && isFinite(dados.x) && isFinite(dados.y) &&
        dados.cena === scene){
      floater(dados.x, dados.y - 62, magia.name, magia.color, 17);
      ringFx(dados.x, dados.y + 8, 54, magia.color, 0.35);
    }
    /* no duelo, medo/gelo do oponente travam meu gesto um instante
     * (dano de gelo/meteoro/fogo vem pelo proxy + relay de dano) */
    if (onlDuelo && msg.dueloId === onlDuelo.id && dados.cena === "duelo" &&
        isFinite(dados.x) && isFinite(dados.y)){
      var distOp = Math.hypot(player.x - dados.x, player.y - dados.y);
      if (dados.magia === "intimidacao" &&
          distOp < onlNum(dados.raio,215) + player.r){
        player.castAnimT = Math.max(player.castAnimT || 0, 0.85);
        shake = Math.max(shake, 7);
        floater(player.x, player.y - 64, "INTIMIDADO!", "#ffb03a", 20);
      } else if (dados.magia === "gelo" &&
                 distOp < onlNum(dados.raio,185) + player.r){
        player.castAnimT = Math.max(player.castAnimT || 0, 0.6);
        floater(player.x, player.y - 64, "CONGELADO!", "#8fe3ff", 20);
      }
      /* Prisão no duelo: jaula fecha em mim (20s) ou no meu servo */
      if (dados.magia === "prisao"){
        var tempoPrisao = onlClamp(onlNum(dados.tempo, 20), 1, 20);
        if (dados.alvoDuelProxy &&
            typeof aplicarPrisaoEmMim === "function" &&
            (player.prisaoImuneT || 0) <= 0){
          aplicarPrisaoEmMim(tempoPrisao);
          player.prisaoImuneT = tempoPrisao + 10;
        } else if (dados.alvoServoId){
          var svPreso = servants.filter(function(x){
            return x.id === dados.alvoServoId; })[0];
          if (svPreso){
            svPreso.prisaoT = Math.max(svPreso.prisaoT || 0, tempoPrisao);
            floater(svPreso.x, svPreso.y - svPreso.r - 40,
              "PRESO por " + tempoPrisao + "s!", "#ffd23e", 19);
          }
        }
      }
    }
    /* efeitos de área do convidado valem no host: medo e gelo */
    if (onlHostAtivo() && dados.cena === scene && dados.sala === roomIdx){
      if (dados.magia === "prisao"){
        var alvoPrisao = enemies[Math.round(onlNum(dados.alvoIdx, -1))];
        if (alvoPrisao && !alvoPrisao.dead &&
            !(alvoPrisao.type === "cavaleiro" &&
              alvoPrisao.state === "cavRolando") &&
            (alvoPrisao.prisaoImuneT || 0) <= 0 &&
            typeof aplicarPrisao === "function"){
          aplicarPrisao(alvoPrisao,
            { level:5, prisaoTempo:onlClamp(onlNum(dados.tempo,20),1,20),
              prisaoTempoBoss:onlClamp(onlNum(dados.tempo,4),1,8) });
          onlEnviarSnapshot();
        }
      } else if (dados.magia === "intimidacao"){
        enemies.forEach(function(e){
          if (e.dead) return;
          if (e.type === "cavaleiro" && e.state === "cavRolando") return;
          var d = Math.hypot(e.x - dados.x, e.y - dados.y);
          if (d < onlNum(dados.raio,215) + e.r){
            var fator = e.boss ? 0.16 : 1;
            e.fearT = Math.max(e.fearT || 0, onlNum(dados.tempo,2.3) * fator);
            e.state = "chase";
          }
        });
      } else if (dados.magia === "gelo"){
        enemies.forEach(function(e){
          if (e.dead) return;
          if (e.type === "cavaleiro" && e.state === "cavRolando") return;
          var d = Math.hypot(e.x - dados.x, e.y - dados.y);
          if (d < onlNum(dados.raio,185) + e.r)
            e.freezeT = Math.max(e.freezeT || 0,
              e.boss ? 0.9 : onlNum(dados.tempo,2.4));
        });
      }
    }
  }
}
function onlEventoRemoto(msg){
  var dados = msg.dados || {};
  if (msg.evento === "sala"){
    if (onlInstancia && !onlInstancia.voceHost &&
        dados.cena === scene && dados.sala !== roomIdx &&
        onlEhMasmorra()){
      onlAplicandoRemoto = true;
      try{
        origLoadRoom(dados.sala);
        if (bossRef && state === "playing") startCutscene("boss");
      } finally { onlAplicandoRemoto = false; }
      onlEnviarPresenca(true);
    }
    return;
  }
  if (msg.evento === "salaLimpa"){
    if (dados.cena === scene && dados.sala === roomIdx && onlEhMasmorra()){
      doorOpen = true;
      if (roomIdx < DUNGEONS[scene].rooms.length - 1){
        SFX.door();
        floater(player.x, player.y - 90, "A porta se abriu!", "#ffe9a8", 26);
        burst(WW/2, WALL + 12, "#ffe9a8", 26, 180);
        if (!onlEspectador && !onlMorto) roomClearRain(); /* loot de cada um vivo */
      }
      if (typeof updateObjective === "function") updateObjective();
      onlAgendarSalvar(1200);
    }
    return;
  }
  if (msg.evento === "barril" && onlHostAtivo()){
    if (dados.cena !== scene || dados.sala !== roomIdx) return;
    var b = barrels[Math.round(onlNum(dados.idx,-1))];
    if (b && !b.dead)
      origDamageProp(b, Math.max(1, Math.round(onlNum(dados.dmg,10))),
                     onlNum(dados.dir,0));
    return;
  }
}

/* ---------------- embrulhos nas funções do jogo ----------------
   Script clássico: chamada interna resolve o nome global na hora, então
   trocar window.<funcao> intercepta também quem chama de dentro. */
var origDraw = draw, origEnterDungeon = enterDungeon,
    origEnterLibrary = enterLibrary, origLoadLobby = loadLobby,
    origLoadRoom = loadRoom, origHurtEnemy = hurtEnemy,
    origKillEnemy = killEnemy, origCheckRoomCleared = checkRoomCleared,
    origHurtPlayer = hurtPlayer, origDieInDungeon = dieInDungeon,
    origFinishDeath = finishDeath, origCastSpell = castSpell,
    origUpdateEnemy = updateEnemy, origUpdateProjectiles = updateProjectiles,
    origDamageProp = damageProp, origOpenChest = openChest,
    origCollect = collect, origGainXP = gainXP,
    origRaiseServant = raiseServant,
    origDrawPlayerInWorld = drawPlayerInWorld,
    origDrawServant = drawServant,
    origTryAttack = tryAttack, origTryRoll = tryRoll,
    origTryServantCast = tryServantCast,
    origUpdateServants = updateServants,
    origUpdateMeteors = updateMeteors,
    origTryRaiseServant = tryRaiseServant,
    origUpdatePlayer = updatePlayer, origHurtServant = hurtServant;

enterDungeon = function(id, opts){
  opts = opts || {};
  /* rejoin na ida do time: entra direto com o esquadrão salvo, sem tela */
  if (!opts.squadOk && onlTime.timeId && onlTime.membros.some(function(m){
        return m.instanciaId && m.token !== onlToken;
      }))
    opts.squadOk = true;
  var r = origEnterDungeon(id, opts);
  if (r === false) return r; /* tela do esquadrão abriu: portal espera */
  var destino = ONL_DESTINO_POR_CENA[id];
  if (destino && onlConectado && !onlInstancia && !onlDuelo)
    onlEnviar({ type:"portal", destino:destino });
  onlEnviarPresenca(true);
  return r;
};
enterLibrary = function(){
  if (onlConectado && !onlInstancia)
    onlEnviar({ type:"portal", destino:"biblioteca" });
  var r = origEnterLibrary();
  onlEnviarPresenca(true);
  return r;
};
loadLobby = function(announce){
  if (onlDuelo && scene === "duelo" && !onlDuelo.encerrado){
    onlEnviar({ type:"sairDuelo" });
    onlToast("Você desistiu do duelo, recruta. Derrota registrada.", "#ffb03a");
    return; /* o dueloFim do servidor traz de volta ao lobby */
  }
  var cenaAntes = scene;
  if (onlEspectador){
    onlEspectador = null;
    onlCamEspectador = null;
    document.body.classList.remove("onl-espectando");
    onlEspectadorEl.hidden = true;
    snapCamera();
  }
  var r = origLoadLobby(announce);
  onlFantasmas = {}; /* lobby: servo dos outros não aparece nem transmite */
  onlUltimoServosN = -1;
  if (cenaAntes !== "lobby"){
    if (onlInstancia){
      if (onlMorto)
        onlEnviar({ type:"respawn", x:onlR1(player.x), y:onlR1(player.y),
                    dados:{} });
      onlEnviar({ type:"sairInstancia" });
      onlInstancia = null;
      onlFantasmas = {};
    }
    onlMorto = false;
    onlAgendarSalvar(500);
  }
  onlEnviarPresenca(true);
  return r;
};
loadRoom = function(idx){
  if (onlConvidadoAtivo() && !onlAplicandoRemoto && idx !== roomIdx){
    /* quem lidera a troca de sala é o host; a porta abre pra todos,
       mas ninguém atravessa sozinho e dessincroniza a ida */
    var agora = onlAgora();
    if (agora - onlUltimoAvisoPorta > 3500){
      onlUltimoAvisoPorta = agora;
      floater(player.x, player.y - 64,
        "Espera o host abrir caminho, recruta!", "#ffe9a8", 18);
    }
    player.y = Math.max(player.y, WALL + 26);
    return;
  }
  var r = origLoadRoom(idx);
  if (onlHostAtivo() && onlEhMasmorra()){
    onlEnviar({ type:"evento", evento:"sala",
      dados:{ cena:scene, sala:roomIdx, boss:!!bossRef } });
    onlEnviarSnapshot();
  }
  onlEnviarPresenca(true);
  return r;
};
hurtEnemy = function(e, dmg, dir, crit, w){
  if (onlEspectador || onlMorto) return; /* arquibancada não bate */
  if (onlDuelo && e && (e.duelProxy || e.duelServoProxy)){
    if (onlDueloTravado()) return; /* contagem: ninguém bate */
    /* dano de arena x0,5 (vale arma, magia e servo dos dois lados:
     * tudo passa por aqui) — junto do HP x6, a luta dura minutos */
    var dmgArena = Math.max(1, Math.round(dmg * ONL_DUELO_DANO_MULT));
    e.flash = 0.14;
    floater(e.x + rand(-8,8), e.y - e.r - 10, String(dmgArena),
            crit ? "#ffd23e" : "#ffffff", crit ? 25 : 18);
    burst(e.x, e.y, w ? w.color : "#e8e2d0", crit ? 14 : 8, 150);
    if (crit) SFX.crit(); else SFX.hit();
    /* quem bateu: eu ou um servo meu — o outro lado usa pra revide
     * (aggro) e pra posição de onde veio o golpe */
    var atacanteServo = window.__ultimoAtacanteServo &&
      servants.indexOf(window.__ultimoAtacanteServo) >= 0
      ? window.__ultimoAtacanteServo : null;
    onlEnviar({ type:"dano", alvoId:onlDuelo.oponenteToken,
      quantidade:dmgArena,
      dados:{ duelo:true, alvoToken:onlDuelo.oponenteToken,
              alvoServo:e.duelServoProxy ? e.duelServoId : null,
              deServoId:atacanteServo ? atacanteServo.id : null,
              dir:Math.round(dir*1000)/1000, crit:!!crit,
              x:onlR1(atacanteServo ? atacanteServo.x : player.x),
              y:onlR1(atacanteServo ? atacanteServo.y : player.y),
              cena:"duelo" } });
    return;
  }
  if (onlConvidadoAtivo()){
    if (!e || e.dead) return;
    if (e.type === "cavaleiro" && e.state === "cavRolando"){
      floater(e.x, e.y - e.r - 30, "rolou!", "#8fe3ff", 17);
      return; /* invencível rolando: nem intenção de dano sai */
    }
    var idx = enemies.indexOf(e);
    if (idx < 0) return;
    /* sensação local imediata; o HP de verdade vem no snapshot */
    e.flash = 0.14;
    floater(e.x + rand(-8,8), e.y - e.r - 10, String(Math.round(dmg)),
            crit ? "#ffd23e" : "#ffffff", crit ? 25 : 18);
    burst(e.x, e.y, w ? w.color : "#e8e2d0", crit ? 14 : 8, 150);
    if (crit) SFX.crit(); else SFX.hit();
    onlEnviar({ type:"dano", alvoId:idx,
      quantidade:Math.max(1, Math.round(dmg)),
      dados:{ dir:Math.round(dir*1000)/1000, crit:!!crit,
              deServo:!!(window.__ultimoAtacanteServo &&
                servants.indexOf(window.__ultimoAtacanteServo) >= 0),
              x:onlR1(player.x), y:onlR1(player.y),
              cena:scene, sala:roomIdx,
              magia:(typeof window !== "undefined" && window.__ultimaMagia) || null,
              arma:w ? { burn:w.burn || 0, bleed:w.bleed || 0,
                         stun:w.stun || 0, color:w.color,
                         level:w.level || 1 } : null } });
    return;
  }
  return origHurtEnemy(e, dmg, dir, crit, w);
};
killEnemy = function(e){
  if (onlConvidadoAtivo()) return; /* morte só vale via host */
  var idx = enemies.indexOf(e);
  var eraHost = onlHostAtivo() && onlEhMasmorra();
  var r = origKillEnemy(e);
  if (eraHost && idx >= 0){
    onlEnviar({ type:"inimigoMorto", inimigoId:idx,
      dados:{ idx:idx, type:e.type, x:onlR1(e.x), y:onlR1(e.y),
              boss:!!e.boss && !e.controlado, controlado:!!e.controlado,
              cena:scene, sala:roomIdx } });
    onlEnviar({ type:"drop",
      drop:{ type:e.type, x:onlR1(e.x), y:onlR1(e.y), boss:!!e.boss },
      dados:{ idx:idx, type:e.type, x:onlR1(e.x), y:onlR1(e.y),
              boss:!!e.boss && !e.controlado, controlado:!!e.controlado,
              xp:e.xp, gold:e.gold,
              cena:scene, sala:roomIdx } });
    onlEnviarSnapshot();
  }
  onlAgendarSalvar(2000);
  return r;
};
checkRoomCleared = function(){
  if (onlConvidadoAtivo()){
    if (typeof updateObjective === "function") updateObjective();
    return; /* porta só abre pela palavra do host */
  }
  var antes = doorOpen;
  var r = origCheckRoomCleared();
  if (!antes && doorOpen && onlHostAtivo() && onlEhMasmorra()){
    onlEnviar({ type:"evento", evento:"salaLimpa",
      dados:{ cena:scene, sala:roomIdx } });
    onlEnviarSnapshot();
  }
  return r;
};
hurtPlayer = function(dmg, fromX, fromY, attacker){
  var r = origHurtPlayer(dmg, fromX, fromY, attacker);
  /* golpe em área: convidado colado no monstro que me acertou apanha
     junto (o host decide e manda por relay; invuln dele filtra) */
  if (onlHostAtivo() && onlEhMasmorra() && attacker && !attacker.dead &&
      typeof attacker.x === "number"){
    var agora = onlAgora();
    var ambiente = onlAmbiente();
    Object.keys(onlRemotos).forEach(function(token){
      var remoto = onlRemotos[token];
      if (remoto.ambiente !== ambiente || remoto.morto) return;
      if (!onlInstancia || remoto.instanciaId !== onlInstancia.id) return;
      var dx = remoto.tx - attacker.x, dy = remoto.ty - attacker.y;
      var alcance = (attacker.r || 24) + 44;
      if (dx*dx + dy*dy > alcance*alcance) return;
      var chave = token + ":area";
      if (agora - (onlDanoCooldown[chave] || 0) < 950) return;
      onlDanoCooldown[chave] = agora;
      onlEnviar({ type:"dano", alvoId:token,
        quantidade:Math.max(1, Math.round(dmg)),
        dados:{ alvoToken:token, deX:onlR1(attacker.x),
                deY:onlR1(attacker.y), cena:scene, sala:roomIdx } });
    });
  }
  return r;
};
dieInDungeon = function(){
  if (onlDuelo && scene === "duelo"){
    if (onlDuelo.morri) return;
    onlDuelo.morri = true;
    onlDuelo.invocando = null;
    player.hp = 0;
    shake = 12; screenFlash("#8fc2ff", 0.4); hurtVignette = 1;
    burst(player.x, player.y, "#8fc2ff", 44, 260);
    soulParticles(player.x, player.y, "#8fc2ff", 30);
    ringFx(player.x, player.y, 150, "#8fc2ff", 0.8);
    SFX.lose();
    onlEnviar({ type:"morte", dados:{ duelo:true } });
    onlEnviarPresenca(true);
    /* se o servidor não responder, volta ao lobby mesmo assim */
    var dueloIdMorte = onlDuelo.id;
    setTimeout(function(){
      if (onlDuelo && onlDuelo.id === dueloIdMorte && !onlDuelo.encerrado)
        onlSairDaArena();
    }, 20000); /* folga pro slow-mo + pausa + tela de resultado */
    return;
  }
  var vaiEspectar = onlPodeEspectar();
  /* captura AGORA: quando o finishDeath rodar (1,25 s depois), os
     espectadores já podem ter saído da instância pro lobby — e quem
     caiu por último também volta junto, sem painel */
  onlMorteEmTime = !!(onlConectado && onlInstancia && onlEhMasmorra() &&
                      onlTime.timeId && onlTime.membros.length >= 2 &&
                      onlAliadosNaInstancia().length > 0);
  var r = origDieInDungeon();
  onlMorto = true;
  if (onlInstancia){
    /* servos somem pros outros ANTES da morte (morto não manda relay) */
    if (vaiEspectar)
      onlEnviar({ type:"acao", acao:"servos", dados:{ servos:[] } });
    onlEnviar({ type:"morte", dados:{ cena:scene, sala:roomIdx,
      espectando:vaiEspectar,
      causa:(typeof ultimaMorte !== "undefined" && ultimaMorte)
        ? String(ultimaMorte.causa || "").slice(0, 40) : "" } });
  }
  onlEnviarPresenca(true);
  onlAgendarSalvar(800);
  return r;
};
finishDeath = function(){
  /* finishDeath do jogo cria o baú onde caiu e mostra a placa de
     derrota. Em time com aliado vivo: a placa fica primeiro (relato
     da queda) e o jogador escolhe ESPECTAR O TIME ou VOLTAR PRA
     BASE. Time inteiro caído: placa de derrota pra todos, botão pra
     base. Solo: placa e volta pra base. */
  var emTimeNaIda = onlMorteEmTime;
  onlMorteEmTime = false;
  var r = origFinishDeath();
  onlAgendarSalvar(500);
  if (emTimeNaIda){
    var vivos = onlAliadosVivos();
    var btnBase = document.getElementById("respawnBtn");
    if (vivos.length && btnBase){
      var linha = btnBase.parentNode;
      var btnEsp = document.createElement("button");
      btnEsp.className = "big-btn";
      btnEsp.id = "espectarBtn";
      btnEsp.textContent = "ESPECTAR O TIME";
      linha.insertBefore(btnEsp, btnBase);
      btnEsp.addEventListener("click", function(){
        if (!onlEntrarEspectador()){
          /* último vivo caiu enquanto lia a placa: derrota pra todos */
          onlMostrarDerrotaTimeTodo();
        }
      });
      var aviso = document.createElement("p");
      aviso.className = "sub";
      aviso.textContent = "Teu time continua lá dentro, recruta: " +
        "especta os companheiros ou volta pra base quando quiser.";
      linha.parentNode.insertBefore(aviso, linha);
    } else if (!vivos.length){
      var aviso2 = document.createElement("p");
      aviso2.className = "sub";
      aviso2.textContent = "O time inteiro caiu, recruta. " +
        "Derrota pra todo mundo — os baús ficaram lá.";
      if (btnBase) btnBase.parentNode.parentNode.insertBefore(aviso2, btnBase.parentNode);
    }
  }
  return r;
};
drawPlayerInWorld = function(){
  if (onlEspectador) return; /* câmera fantasma: corpo não aparece */
  if (onlDuelo && onlDuelo.morri) return; /* caí na arena: alma subiu */
  return origDrawPlayerInWorld();
};
drawServant = function(s){
  /* servos do espectador somem visualmente (sem morrer); os fantasmas
     dos outros têm ownerName e continuam aparecendo */
  if (onlEspectador && servants.indexOf(s) >= 0) return;
  return origDrawServant(s);
};
/* magia conjurada por SERVO meu: aviso + efeito de área chegam no
 * outro lado igual à magia do jogador (projétil/efeito visual vai
 * pelo diff em tryServantCast, aqui vai o floater e o medo/gelo) */
/* levantei um cadáver na frente do Cavaleiro: host registra que
 * ele aprendeu o MEU Levantar (por jogador, sem comprometer time) */
window.__onlLevantarNaLuta = function(){
  if (!onlPodeReplicarVisual() || onlHostAtivo()) return;
  onlEnviar({ type:"acao", acao:"levantouServo",
    dados:{ cena:scene, sala:roomIdx } });
};
window.__onlMagiaServo = function(id, sv, alvo, stats){
  if (!onlPodeReplicarVisual()) return;
  onlEnviar({ type:"acao", acao:"magia",
    dados:{ magia:id, x:onlR1(sv.x), y:onlR1(sv.y),
            cena:scene, sala:roomIdx,
            raio:id === "intimidacao" ? stats.fearRadius
                 : id === "gelo" ? stats.freezeRadius : 0,
            tempo:id === "intimidacao" ? stats.fearTime
                  : id === "gelo" ? stats.freezeTime
                  : id === "prisao" && alvo
                    ? prisaoTempoPara(alvo, stats) : 0,
            alvoIdx:id === "prisao" && alvo ? enemies.indexOf(alvo) : -1,
            alvoServoId:id === "prisao" && alvo && alvo.duelServoProxy
              ? alvo.duelServoId : null,
            alvoDuelProxy:id === "prisao" && alvo && alvo.duelProxy
              ? true : false } });
};
tryServantCast = function(s, foe){
  var foto = onlPodeReplicarVisual() ? onlFotoVisuais() : null;
  var r = origTryServantCast(s, foe);
  if (foto && r) onlEnviarVisuais(onlNovosVisuais(foto));
  return r;
};
updateServants = function(dt){
  /* tiro de servo ranged e arco de arma de servo também atravessam */
  var foto = onlPodeReplicarVisual() ? onlFotoVisuais() : null;
  var r = origUpdateServants(dt);
  if (foto) onlEnviarVisuais(onlNovosVisuais(foto));
  return r;
};
castSpell = function(){
  window.__ultimoAtacanteServo = null;
  if (onlEspectador) return;
  if (onlDueloTravado() || (onlDuelo && onlDuelo.invocando)) return;
  var magiaAntes = player ? player.spell : null;
  var manaAntes = player ? player.mp : 0;
  var foto = onlPodeReplicarVisual() ? onlFotoVisuais() : null;
  var r = origCastSpell();
  if (onlPodeReplicarVisual() && magiaAntes &&
      player && player.mp < manaAntes){
    var stats = spellStats(magiaAntes);
    onlEnviar({ type:"acao", acao:"magia",
      dados:{ magia:magiaAntes, x:onlR1(player.x), y:onlR1(player.y),
              cena:scene, sala:roomIdx,
              visuais:foto ? onlNovosVisuais(foto) : null,
              raio:magiaAntes === "intimidacao" ? stats.fearRadius
                   : magiaAntes === "gelo" ? stats.freezeRadius : 0,
              tempo:magiaAntes === "intimidacao" ? stats.fearTime
                    : magiaAntes === "gelo" ? stats.freezeTime
                    : magiaAntes === "prisao" && window.__prisaoAlvo
                      ? prisaoTempoPara(window.__prisaoAlvo, stats) : 0,
              alvoIdx:magiaAntes === "prisao" && window.__prisaoAlvo
                ? enemies.indexOf(window.__prisaoAlvo) : -1,
              alvoServoId:magiaAntes === "prisao" && window.__prisaoAlvo &&
                window.__prisaoAlvo.duelServoProxy
                ? window.__prisaoAlvo.duelServoId : null,
              alvoDuelProxy:magiaAntes === "prisao" && window.__prisaoAlvo &&
                window.__prisaoAlvo.duelProxy ? true : false } });
  }
  return r;
};
updateEnemy = function(e, dt){
  if (onlConvidadoAtivo()) return; /* IA é do host, incl. boss/agarrão/QTE */
  return origUpdateEnemy(e, dt);
};
updateProjectiles = function(dt){
  /* marca o que nasceu aqui (meu) pra o snapshot não apagar no voo */
  projectiles.forEach(function(p){
    if (!p.onlRemoto && !p.onlLocal) p.onlLocal = true;
  });
  /* projétil VISUAL (do outro jogador) só voa e explode em desenho:
   * nunca colide nem dá dano aqui — dano vem pelo relay de sempre */
  var visuais = projectiles.filter(function(p){ return p.onlVisual; });
  if (visuais.length)
    projectiles = projectiles.filter(function(p){ return !p.onlVisual; });
  var r = origUpdateProjectiles(dt);
  visuais.forEach(function(p){
    p.life -= dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.kind === "fogo" && Math.random() < 0.8)
      particles.push({ x:p.x, y:p.y, vx:rand(-24,24), vy:rand(-24,24),
        life:0.35, maxLife:0.35, size:rand(3,6), color:"#ff9d5c", grav:0, glow:true });
    if (p.life > 0 && p.x > WALL-6 && p.x < WW-WALL+6 &&
        p.y > WALL-6 && p.y < WH-WALL+6){
      projectiles.push(p);
    } else if (p.kind === "fogo"){
      ringFx(p.x, p.y, p.blastRadius || 70, "#ff7a2e", 0.4);
      burst(p.x, p.y, "#ff9d5c", 22, 280);
      SFX.boom();
    }
  });
  return r;
};
updateMeteors = function(dt){
  var visuais = meteors.filter(function(m){ return m.onlVisual; });
  if (!visuais.length) return origUpdateMeteors(dt);
  meteors = meteors.filter(function(m){ return !m.onlVisual; });
  var r = origUpdateMeteors(dt);
  visuais.forEach(function(m){
    m.t -= dt;
    if (m.t > 0){ meteors.push(m); return; }
    var mlvl = m.spellLevel || 1;
    SFX.boom(); shake = Math.max(shake, 5 + mlvl * 1.2);
    ringFx(m.x, m.y, m.radius || 96, "#ff5a2e", 0.4);
    burst(m.x, m.y, "#ff7a2e", 22 + mlvl * 7, 280 + mlvl * 24);
    burst(m.x, m.y, "#8a6a44", 10 + mlvl * 4, 190 + mlvl * 18);
  });
  return r;
};
damageProp = function(b, dmg, dir){
  var idx = barrels.indexOf(b);
  var r = origDamageProp(b, dmg, dir);
  if (onlConvidadoAtivo() && idx >= 0){
    if (b.dead)
      onlBarrisMeus[scene + ":" + roomIdx + ":" + idx] = true;
    onlEnviar({ type:"evento", evento:"barril", para:"host",
      dados:{ idx:idx, dmg:Math.round(dmg),
              dir:Math.round(dir*1000)/1000, cena:scene, sala:roomIdx } });
  }
  return r;
};
openChest = function(){
  if (chest) onlBauMeu[scene + ":" + roomIdx] = true;
  var r = origOpenChest();
  onlAgendarSalvar(1500);
  return r;
};
collect = function(pk){
  var r = origCollect(pk);
  onlAgendarSalvar(2500);
  return r;
};
gainXP = function(n){
  var r = origGainXP(n);
  onlAgendarSalvar(2500);
  return r;
};
raiseServant = function(corpse, stats){
  if (corpse)
    onlCadaveresLevantados[corpse.type + ":" + Math.round(corpse.x) +
                           ":" + Math.round(corpse.y)] = true;
  var r = origRaiseServant(corpse, stats);
  onlUltimoServosN = -1; /* força mandar os fantasmas já */
  onlAgendarSalvar(1200);
  return r;
};

tryAttack = function(){
  if (onlDueloTravado() || (onlDuelo && onlDuelo.invocando)) return;
  window.__ultimoAtacanteServo = null;
  var foto = onlPodeReplicarVisual() ? onlFotoVisuais() : null;
  var r = origTryAttack();
  if (foto) onlEnviarVisuais(onlNovosVisuais(foto)); /* arco do golpe */
  return r;
};
tryRoll = function(){
  if (onlDueloTravado() || (onlDuelo && onlDuelo.invocando)) return;
  return origTryRoll();
};
tryRaiseServant = function(){
  if (onlDuelo){
    if (!onlDueloTravado())
      floater(player.x, player.y - 56,
        "Na arena é pelo botão INVOCAR SERVO, recruta!", "#d9c2ff", 16);
    return;
  }
  return origTryRaiseServant();
};
updatePlayer = function(dt){
  if (player) player.prisaoImuneT =
    Math.max(0, (player.prisaoImuneT || 0) - dt);
  var travado = onlDueloTravado() || (onlDuelo && onlDuelo.invocando);
  var px = player.x, py = player.y;
  var r = origUpdatePlayer(dt);
  if (travado){
    /* contagem/invocação: posicionado, sem andar (e vulnerável) */
    player.x = px; player.y = py; player.vx = 0; player.vy = 0;
    player.moving = false;
  }
  return r;
};
hurtServant = function(sv, dmg, fromX, fromY, attacker){
  if (onlDuelo && scene === "duelo"){
    onlFerirServoArena(sv, dmg, fromX, fromY);
    return;
  }
  return origHurtServant(sv, dmg, fromX, fromY, attacker);
};

/* ---------------- desenho dos outros recrutas e fantasmas ---------------- */
draw = function(){
  /* câmera do espectador: a mesma câmera que segue o jogador, agora
     mirando o aliado vivo (zoom leve, suavizado, clamp nas bordas).
     Trocar de aliado (botão/clique/Tab) só muda o alvo: a câmera
     desliza até ele. */
  if (onlEspectador){
    var alvoCam = onlRemotos[onlEspectador.alvo];
    if (alvoCam){
      var pc = projPoint(alvoCam.rx, alvoCam.ry);
      var destinoClamp = clampCamPoint(pc.x, pc.y - 26, 1.16);
      var destinoCam = { x:destinoClamp.x, y:destinoClamp.y, zoom:1.16 };
      if (!onlCamEspectador) onlCamEspectador = destinoCam;
      var kc = 0.08;
      onlCamEspectador.x += (destinoCam.x - onlCamEspectador.x) * kc;
      onlCamEspectador.y += (destinoCam.y - onlCamEspectador.y) * kc;
      onlCamEspectador.zoom += (destinoCam.zoom - onlCamEspectador.zoom) * kc;
      cam.x = onlCamEspectador.x;
      cam.y = onlCamEspectador.y;
      cam.zoom = onlCamEspectador.zoom;
    }
  }
  /* câmera da invocação: foca no portal com zoom enquanto o tempo
   * tá parado — pros dois duelistas, igual. Ao acabar o slow, o
   * follow normal retoma e desliza de volta pro jogador. */
  if (typeof summonSlowFx !== "undefined" && summonSlowFx &&
      scene === "duelo"){
    var pf = projPoint(summonSlowFx.x, summonSlowFx.y);
    var destinoFoco = clampCamPoint(pf.x, pf.y - 34, 1.38);
    cam.x += (destinoFoco.x - cam.x) * 0.07;
    cam.y += (destinoFoco.y - cam.y) * 0.07;
    cam.zoom += (1.38 - cam.zoom) * 0.07;
  }
  onlSincronizarProxiesDuelo();
  /* interpola inimigos do snapshot do host pelo buffer de amostras */
  if (onlConvidadoAtivo()){
    var agoraI = performance.now();
    var dtI = onlUltimoDraw ? Math.min(0.05, (agoraI - onlUltimoDraw)/1000) : 0.016;
    enemies.forEach(function(e){
      if (e.dead || e.onlTx == null) return;
      var posI = onlPosicaoSuave(e, agoraI, dtI);
      if (posI){ e.x = posI.x; e.y = posI.y; }
      e.walk += dtI * 9;
    });
  }
  origDraw();
  var agora = performance.now();
  var dt = onlUltimoDraw ? Math.min(0.05, (agora - onlUltimoDraw)/1000) : 0.016;
  onlUltimoDraw = agora;
  if (!onlComecou || state === "menu" || state === "intro") return;
  var ambiente = onlAmbiente();
  var desenhar = [];
  Object.keys(onlRemotos).forEach(function(token){
    var r = onlRemotos[token];
    if (r.ambiente !== ambiente) return;
    if (onlInstancia && r.instanciaId !== onlInstancia.id) return;
    if (!onlInstancia && r.instanciaId) return;
    if (onlDuelo && token !== onlDuelo.oponenteToken) return;
    if (!onlDuelo && r.dueloId) return;
    /* interpolação SEMPRE, mesmo fora da câmera: na arena o proxy do
     * oponente é o alvo dos meus servos — se a posição congelasse fora
     * da tela, eles perseguiriam um fantasma parado (culling é só do
     * desenho, mais abaixo) */
    /* buffer de interpolação com carimbo do emissor (ver
     * onlPosicaoSuave): velocidade desenhada constante, sem pulo
     * quando o pacote atrasa */
    var posR = onlPosicaoSuave(r, agora, dt);
    if (posR){ r.rx = posR.x; r.ry = posR.y; }
    if (r.andando) r.walk += dt * 10.5;
    r.swingT = Math.max(0, r.swingT - dt);
    r.rollT = Math.max(0, r.rollT - dt);
    desenhar.push({ y:r.ry, remoto:r });
  });
  Object.keys(onlFantasmas).forEach(function(token){
    /* lobby/biblioteca: servo CHAMADO dos outros aparece (Caio,
     * 2026-12-20) — teto 8 por dono já veio na presença, culling
     * abaixo corta fora da câmera. Guardado nem é transmitido. */
    var grupo = onlFantasmas[token];
    if (onlAgora() - grupo.vistoEm > 1600) return;
    var dono = onlRemotos[token];
    if (dono && dono.ambiente !== ambiente) return;
    if ((scene === "lobby" || scene === "biblioteca") &&
        dono && (dono.instanciaId || dono.dueloId)) return;
    grupo.servos.forEach(function(s){
      var posG = onlPosicaoSuave(s, agora, dt);
      if (posG){ s.rx = posG.x; s.ry = posG.y; }
      desenhar.push({ y:s.ry, fantasma:s, donoNome:grupo.nome, donoToken:token });
    });
  });
  /* culling: remoto/fantasma fora da câmera não desenha */
  var visiveis = desenhar.filter(function(item){
    var o = item.remoto || item.fantasma;
    return onScreenWorld(o.rx, o.ry, 160);
  });
  if (visiveis.length){
    /* corpos: servos (fantasmas) atrás, jogadores na frente — jogador
     * sempre visível, inclusive espectando o aliado */
    visiveis.sort(function(a,b){
      var pa = a.fantasma ? 0 : 1, pb = b.fantasma ? 0 : 1;
      return pa !== pb ? pa - pb : a.y - b.y;
    });
    ctx.save();
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    ctx.translate(W/2, H/2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
    visiveis.forEach(function(item){
      if (item.remoto) onlDesenharRemoto(item.remoto);
      else onlDesenharFantasma(item.fantasma, item.donoNome, item.donoToken);
    });
    /* dono local por cima se um servo/jogador remoto sobrepor ele */
    if (player && !onlEspectador && !(onlDuelo && onlDuelo.morri) &&
        visiveis.some(function(item){
          var o = item.remoto || item.fantasma;
          return Math.abs(o.rx - player.x) < 74 &&
                 o.ry > player.y - 96 && o.ry < player.y + 64;
        }))
      withProj(player.x, player.y, drawPlayerInWorld);
    ctx.restore();
  }
  onlDesenharInvocacoes();
  onlDesenharSetasAliados(ambiente);
};
/* Proxy do oponente (e dos servos invocados dele) em enemies: é assim
 * que arma, magia e meus servos miram de verdade no duelo — o golpe
 * vira relay de dano (hurtEnemy embrulhado), nada morre localmente. */
function onlNovoProxy(base){
  return Object.assign({
    type:"recruta", name:"", x:0, y:0, vx:0, vy:0, r:22, boss:false,
    hp:999999, maxHp:999999, speed:0, dmg:0, xp:0, gold:0,
    ai:"melee", proj:null, t:0, walk:0, face:Math.PI/2, flash:0,
    kx:0, ky:0, dead:false, state:"chase", stateT:0, atkCd:1,
    patternCd:3, phase:0, burnT:0, bleedT:0, freezeT:0, slowT:0,
    stunT:0, fearT:0, dotAcc:0, alpha:1, shieldUp:false,
    summonStage:0, chargeDir:0, hitDone:false, seed:1, seen:true,
    stepBackT:0, grabCd:0, qteCd:0, vulnerableT:0, introY:0, swingT:0
  }, base || {});
}
function onlSincronizarProxiesDuelo(){
  if (!onlDuelo || scene !== "duelo") return;
  var r = onlRemotos[onlDuelo.oponenteToken];
  var proxy = enemies.filter(function(e){ return e.duelProxy; })[0];
  if (r && !proxy){
    proxy = onlNovoProxy({ duelProxy:true, name:onlDuelo.oponenteNome,
                           x:r.rx, y:r.ry });
    enemies.push(proxy);
  }
  if (proxy && r){
    proxy.x = r.rx; proxy.y = r.ry; proxy.face = r.face;
    proxy.vx = r.vx || 0; proxy.vy = r.vy || 0;
    proxy.walk = r.walk; proxy.dead = !!r.morto;
    /* HP como fração real (vidaPct): "finalizar pouca vida" e magia
     * dos servos enxergam o oponente de verdade, não um tanque infinito */
    proxy.maxHp = 100;
    proxy.hp = Math.max(1, r.vidaPct == null ? 100 : r.vidaPct);
    proxy.flash = Math.max(0, (proxy.flash || 0) - 0.016);
  }
  /* servos invocados do oponente: proxy por servo (dá pra bater neles) */
  var grupo = onlFantasmas[onlDuelo.oponenteToken];
  var vivos = {};
  if (grupo) grupo.servos.forEach(function(g){
    if (!g.id) return;
    vivos[g.id] = g;
    var sp = enemies.filter(function(e){
      return e.duelServoProxy && e.duelServoId === g.id;
    })[0];
    if (!sp){
      var baseServo = MONSTERS[g.t] || {};
      sp = onlNovoProxy({ duelServoProxy:true, duelServoId:g.id,
        type:g.t, name:baseServo.name || "Servo",
        ai:baseServo.ai || "melee", proj:baseServo.proj || null,
        x:g.rx, y:g.ry, r:g.r || 22, boss:!!g.b });
      enemies.push(sp);
    }
    sp.x = g.rx; sp.y = g.ry; sp.face = g.f; sp.walk = g.w;
    sp.vx = g.vx || 0; sp.vy = g.vy || 0;
    if (g.hp != null) sp.hp = Math.max(1, g.hp);
    if (g.maxHp) sp.maxHp = g.maxHp;
    sp.dead = false;
    sp.flash = Math.max(0, (sp.flash || 0) - 0.016);
  });
  enemies = enemies.filter(function(e){
    return !e.duelServoProxy || vivos[e.duelServoId];
  });
}
/* apresentação da invocação: círculo/portal no chão, servo emergindo
 * com aura e nome — desenhada igual pros dois duelistas */
function onlDesenharInvocacoes(){
  if (!onlInvocacoes.length) return;
  var agora = Date.now();
  onlInvocacoes = onlInvocacoes.filter(function(inv){
    return agora - inv.t0 < inv.dur + 250;
  });
  if (!onlInvocacoes.length) return;
  ctx.save();
  ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  ctx.translate(W/2, H/2);
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-cam.x, -cam.y);
  onlInvocacoes.forEach(function(inv){
    var p = onlClamp((agora - inv.t0) / inv.dur, 0, 1);
    /* impacto do fim do slow-mo também pra quem só assistiu (oponente):
     * tempo volta com tremor, anel e som — igual nos dois lados */
    if (p >= 1 && !inv.impacto){
      inv.impacto = true;
      if (!inv.meu){
        shake = Math.max(shake, 9);
        screenFlash("#d9c2ff", 0.18);
        ringFx(inv.x, inv.y + 8, 120, "#b78cff", 0.7);
        burst(inv.x, inv.y, "#b78cff", 32, 250);
        if (typeof tone === "function") tone(64, 0.5, "sine", 0.22, 38);
      }
    }
    if (!onScreenWorld(inv.x, inv.y, 240)) return;
    /* emergência em câmera lenta: sobe devagar no meio, fecha no impacto */
    var rise = Math.pow(onlClamp(p / 0.96, 0, 1), 1.6);
    withProj(inv.x, inv.y, function(){
      /* círculo de invocação girando no chão */
      ctx.save();
      ctx.strokeStyle = "#b78cff"; ctx.lineWidth = 3.4;
      ell(ctx, inv.x, inv.y + 12, 30 + p * 42, (30 + p * 42) * 0.42);
      ctx.stroke();
      ctx.strokeStyle = "rgba(217,194,255,0.85)"; ctx.lineWidth = 2.2;
      ell(ctx, inv.x, inv.y + 12, 18 + p * 26, (18 + p * 26) * 0.42);
      ctx.stroke();
      for (var i = 0; i < 8; i++){
        var a = roomTime * 2.6 + i * Math.PI / 4;
        var rx = inv.x + Math.cos(a) * (30 + p * 42);
        var ry = inv.y + 12 + Math.sin(a) * (30 + p * 42) * 0.42;
        ctx.fillStyle = "#e6d4ff";
        ell(ctx, rx, ry, 3.4, 3.4); ctx.fill();
      }
      /* coluna de luz do portal */
      var grad = ctx.createLinearGradient(0, inv.y - 150, 0, inv.y + 14);
      grad.addColorStop(0, "rgba(183,140,255,0)");
      grad.addColorStop(1, "rgba(183,140,255," + (0.42 * Math.sin(p * Math.PI)) + ")");
      ctx.fillStyle = grad;
      ctx.fillRect(inv.x - 30, inv.y - 150, 60, 164);
      ctx.restore();
      /* servo emergindo com aura (rise acompanha a apresentação) */
      var base = MONSTERS[inv.servo.type];
      if (base){
        var falso = {
          type:inv.servo.type, name:inv.servo.name || base.name,
          ownerName:inv.meu ? (onlUsername || player.name)
                            : onlDuelo.oponenteNome,
          servantSide:inv.meu ? "meu" : "oponente",
          x:inv.x, y:inv.y, r:inv.servo.r || base.r,
          boss:!!inv.servo.boss, face:inv.meu ? player.face : Math.PI,
          walk:roomTime * 4, t:roomTime, flash:0, alpha:0.3 + rise * 0.7,
          rise:rise, swingT:0, state:"chase", shieldUp:false,
          spells:[], weaponId:null, spellLevel:inv.servo.spellLevel || 1,
          hp:inv.servo.hp || 1, maxHp:inv.servo.maxHp || 1,
          energy:0, maxEnergy:1, auraT:1
        };
        drawServant(falso, true);
      }
      /* nome do servo aparecendo */
      ctx.save();
      ctx.globalAlpha = onlClamp(p * 2.2, 0, 1);
      ctx.textAlign = "center";
      ctx.font = "800 19px Spectral, serif";
      var rotulo = inv.servo.name || "Servo";
      var tw = ctx.measureText(rotulo).width + 26;
      ctx.fillStyle = "rgba(32,16,54,0.85)";
      rr(ctx, inv.x - tw/2, inv.y - 118, tw, 27, 13); ctx.fill();
      ctx.strokeStyle = "#b78cff"; ctx.lineWidth = 2;
      rr(ctx, inv.x - tw/2, inv.y - 118, tw, 27, 13); ctx.stroke();
      ctx.fillStyle = "#e6d4ff";
      ctx.fillText(rotulo, inv.x, inv.y - 99);
      ctx.restore();
    });
  });
  ctx.restore();
}
/* aliado do time fora da câmera: setinha discreta na borda com o nome,
   apontando pra onde ele está. Dentro da tela, nada (a placa já diz). */
function onlDesenharSetasAliados(ambiente){
  if (!onlTime.timeId && !onlDuelo) return;
  var setas = [];
  Object.keys(onlRemotos).forEach(function(token){
    var r = onlRemotos[token];
    var ehOponente = onlDuelo && token === onlDuelo.oponenteToken;
    if ((!onlEhDoTime(token) && !ehOponente) ||
        r.ambiente !== ambiente || r.morto) return;
    if (onlInstancia && r.instanciaId !== onlInstancia.id) return;
    if (!onlInstancia && r.instanciaId) return;
    if (onlEspectador && token === onlEspectador.alvo) return;
    var pp = projPoint(r.rx, r.ry);
    var sx = W/2 + (pp.x - cam.x) * cam.zoom;
    var sy = H/2 + (pp.y - 30 - cam.y) * cam.zoom;
    if (sx > 46 && sx < W - 46 && sy > 40 && sy < H - 40) return;
    setas.push({ nome:r.nome, sx:sx, sy:sy });
  });
  if (!setas.length) return;
  ctx.save();
  ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  setas.forEach(function(st){
    /* margem maior no topo/lados pra não ficar atrás do HUD */
    var cx = onlClamp(st.sx, 68, W - 68);
    var cy = onlClamp(st.sy, 112, H - 64);
    if (cx < 225 && cy < 245) cy = 245;          /* painel conta/time */
    if (cx > W - 230 && cy < 135) cy = 135;      /* botões do topo */
    if (cx < 400 && cy > H - 115) cy = H - 115;  /* barra de arma/magias */
    var ang = Math.atan2(st.sy - cy, st.sx - cx);
    if (st.sx === cx && st.sy === cy) ang = Math.atan2(st.sy - H/2, st.sx - W/2);
    ctx.save();
    ctx.translate(cx, cy);
    /* plaquinha de madeira com nome (objeto físico, sem roxo de UI) */
    ctx.font = "800 12.5px Spectral, serif";
    var tw = ctx.measureText(st.nome).width + 34;
    ctx.fillStyle = "rgba(58,32,8,0.85)";
    rr(ctx, -tw/2, -13, tw, 26, 9); ctx.fill();
    ctx.strokeStyle = "#ff8a1f"; ctx.lineWidth = 1.8;
    rr(ctx, -tw/2, -13, tw, 26, 9); ctx.stroke();
    ctx.fillStyle = "#ffd9a0"; ctx.textAlign = "center";
    ctx.fillText(st.nome, 6, 4.5);
    /* setinha laranja apontando pro aliado */
    ctx.save();
    ctx.translate(-tw/2 + 13, 0); ctx.rotate(ang);
    ctx.fillStyle = "#ff8a1f";
    poly(ctx, [[8,0],[-5,-6],[-2,0],[-5,6]]); ctx.fill();
    ctx.strokeStyle = OUTLINE; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.restore();
    ctx.restore();
  });
  ctx.restore();
}
function onlDesenharRemoto(r){
  var doTime = onlEhDoTime(r.token);
  withProj(r.rx, r.ry, function(){
    if (doTime){
      /* anel laranja sob os pés: esse é do meu time */
      ctx.strokeStyle = "#ff8a1f";
      ctx.lineWidth = 3.4;
      ell(ctx, r.rx, r.ry + 27, 30, 10.5); ctx.stroke();
      ctx.strokeStyle = "rgba(255,138,31,0.45)";
      ctx.lineWidth = 2;
      ell(ctx, r.rx, r.ry + 27, 38, 13.5); ctx.stroke();
    }
    if (r.morto){
      /* companheiro caído: corpo tombado no chão, não fantasma em pé */
      ctx.globalAlpha = 0.75;
      ctx.save();
      ctx.translate(r.rx, r.ry + 24);
      ctx.rotate(1.32);
      ctx.translate(-r.rx, -(r.ry + 24));
    }
    drawPlayerFigure(ctx, r.rx, r.ry, 1, {
      skin:SKINS[r.skin] || SKINS.padrao, face:r.face, walk:r.walk,
      moving:r.andando, swingT:r.swingT,
      swingDir:r.swingDir == null ? r.face : r.swingDir,
      swingSide:r.swingSide,
      weapon:effectiveWeapon(r.arma || "treino", r.armaNivel || 1),
      hurt:false, roll:r.rollT > 0 ? 1 - r.rollT/0.32 : 0,
      castT:r.conjurando ? 0.2 : 0
    });
    if (!r.morto && cavaleiroDominadoAtual &&
        cavaleiroDominadoAtual.token === r.token &&
        typeof drawDominado === "function")
      drawDominado(r.rx, r.ry, 26, cavaleiroDominadoAtual.t);
    if (!r.morto && (r.prisaoT || 0) > 0 && typeof drawPrisao === "function")
      drawPrisao(r.rx, r.ry, 26, r.prisaoT);
    if (!r.morto && r.pet && typeof drawPet === "function")
      drawPet(r.rx, r.ry, r.pet);
    if (r.morto) ctx.restore();
    ctx.globalAlpha = 1;
  });
}
/* placa do jogador remoto: camada entre cenário e corpos (hook chamado
 * pelo draw do jogo) — legível sobre o chão, atrás de qualquer corpo.
 * Só de perto; time e oponente do duelo sempre têm placa. */
function onlDesenharPlacaRemoto(r){
  var doTime = onlEhDoTime(r.token);
  var distJogador = player
    ? Math.hypot(r.rx - player.x, r.ry - player.y) : 0;
  var ehOponente = onlDuelo && r.token === onlDuelo.oponenteToken;
  if (!doTime && !ehOponente &&
      distJogador > (qualityLevel === 0 ? 380 : 560)) return;
  withProj(r.rx, r.ry, function(){
    ctx.textAlign = "center";
    ctx.font = "800 14.5px Spectral, serif";
    var rotulo = r.nome + "  ·  Nv " + r.nivel + (r.morto ? "  ·  caiu" : "");
    var tw = plateWidth(rotulo, ctx.font) + 20;
    ctx.fillStyle = doTime ? "rgba(58,32,8,0.88)" : "rgba(8,8,16,0.74)";
    rr(ctx, r.rx - tw/2, r.ry - 96, tw, 23, 11); ctx.fill();
    ctx.strokeStyle = doTime ? "#ff8a1f" : "rgba(232,184,75,0.85)";
    ctx.lineWidth = doTime ? 2.2 : 1.5;
    rr(ctx, r.rx - tw/2, r.ry - 96, tw, 23, 11); ctx.stroke();
    ctx.fillStyle = doTime ? "#ffd9a0" : "#fff3d6";
    ctx.fillText(rotulo, r.rx, r.ry - 79.5);
    if (r.vidaPct < 100 && scene !== "lobby" && !r.morto){
      ctx.fillStyle = "rgba(0,0,0,0.65)";
      rr(ctx, r.rx - 26, r.ry - 70, 52, 7, 3.5); ctx.fill();
      ctx.fillStyle = r.vidaPct > 30 ? "#57b84a" : "#d63a2a";
      rr(ctx, r.rx - 25, r.ry - 69, 50 * onlClamp(r.vidaPct/100,0,1), 5, 2.5);
      ctx.fill();
    }
    var vozPar = onlVozPares[r.token];
    if (vozPar && vozPar.falando) onlDesenharFalando(r.rx, r.ry - 112);
  });
}
/* Quem está falando: ondinhas saindo de um microfone, acima da placa.
 * Desenhado, não emoji (DESIGN.md), e no traço de tinta do resto do jogo.
 * As ondas pulsam com o tempo porque indicador parado some no meio de uma
 * luta cheia de partícula. */
function onlDesenharFalando(x, y){
  var t = onlAgora() / 1000;
  var pulso = 0.5 + 0.5 * Math.sin(t * 7);
  ctx.save();
  ctx.translate(x, y);
  /* pastilha de fundo pra ler sobre qualquer chão */
  ctx.fillStyle = "rgba(18,30,14,0.82)";
  ctx.strokeStyle = "#57b84a";
  ctx.lineWidth = 2.2;
  ell(ctx, 0, 0, 15, 13); ctx.fill(); ctx.stroke();
  /* microfone */
  ctx.strokeStyle = "#bdf0a8";
  ctx.lineWidth = 2.1;
  ctx.lineCap = "round";
  ctx.fillStyle = "#bdf0a8";
  rr(ctx, -2.6, -7.5, 5.2, 9, 2.6); ctx.fill();
  ctx.beginPath();
  ctx.arc(0, -1.6, 5.2, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, 4.2); ctx.lineTo(0, 6.6);
  ctx.stroke();
  /* ondas */
  ctx.strokeStyle = "rgba(141,224,120," + (0.45 + 0.5 * pulso) + ")";
  ctx.lineWidth = 2;
  for (var i = 1; i <= 2; i++){
    var raio = 15 + i * 5 + pulso * 2.5;
    ctx.beginPath();
    ctx.arc(-1, 0, raio, -0.55, 0.55);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(1, 0, raio, Math.PI - 0.55, Math.PI + 0.55);
    ctx.stroke();
  }
  ctx.restore();
}
function onlFantasmaObj(s, donoNome, lado){
  var base = MONSTERS[s.t];
  if (!base) return null;
  return {
    type:s.t, name:base.name, ownerName:donoNome,
    servantSide:lado || "aliado",
    x:s.rx, y:s.ry, r:s.r || base.r, boss:!!s.b,
    face:s.f, walk:s.w, t:roomTime, flash:0, alpha:0.88,
    rise:1, swingT:s.swing || 0, state:"chase", shieldUp:false,
    spells:[], weaponId:null, spellLevel:1,
    hp:s.hp || 1, maxHp:s.maxHp || 1, energy:0, maxEnergy:1
  };
}
/* camada de placas da camada online (chamada pelo draw do jogo entre o
 * cenário e os corpos): nomes de jogadores e barrinhas dos servos
 * dos outros (servo não tem nickname flutuante, só contorno) */
window.__onlDrawPlates = function(){
  if (!onlComecou || state === "menu" || state === "intro") return;
  /* eu também apareço falando: sem isso o jogador não tem como saber que
   * o microfone dele está aberto olhando pra tela, só pelo chip */
  if (onlVozEuFalando && player && player.hp > 0)
    withProj(player.x, player.y, function(){
      onlDesenharFalando(player.x, player.y - 112);
    });
  var ambiente = onlAmbiente();
  Object.keys(onlRemotos).forEach(function(token){
    var r = onlRemotos[token];
    if (r.ambiente !== ambiente) return;
    if (onlInstancia && r.instanciaId !== onlInstancia.id) return;
    if (!onlInstancia && r.instanciaId) return;
    if (onlDuelo && token !== onlDuelo.oponenteToken) return;
    if (!onlDuelo && r.dueloId) return;
    if (!onScreenWorld(r.rx, r.ry, 190)) return;
    onlDesenharPlacaRemoto(r);
  });
  if (scene === "lobby") return;
  Object.keys(onlFantasmas).forEach(function(token){
    var grupo = onlFantasmas[token];
    if (onlAgora() - grupo.vistoEm > 1600) return;
    var dono = onlRemotos[token];
    if (dono && dono.ambiente !== ambiente) return;
    grupo.servos.forEach(function(sv){
      if (!onScreenWorld(sv.rx, sv.ry, 190)) return;
      var lado = (onlDuelo && token === onlDuelo.oponenteToken)
        ? "oponente" : "aliado";
      var falso = onlFantasmaObj(sv, grupo.nome, lado);
      if (falso) withProj(sv.rx, sv.ry, function(){
        drawServantPlate(falso);
      });
    });
  });
};
function onlDesenharFantasma(s, donoNome, donoToken){
  var lado = (onlDuelo && donoToken === onlDuelo.oponenteToken)
    ? "oponente" : "aliado";
  var falso = onlFantasmaObj(s, donoNome, lado);
  if (!falso) return;
  withProj(s.rx, s.ry, function(){ drawServant(falso, true); });
}

/* ---------------- começo do jogo e relógios da camada ---------------- */
document.addEventListener("click", function(e){
  if (!e.target || e.target.id !== "startBtn") return;
  /* o handler do jogo cria o herói e restaura servos (chaves já
     semeadas); logo depois aplico o snapshot da conta por cima */
  setTimeout(function(){
    onlComecou = true;
    if (player) player.name = onlUsername || player.name;
    onlAplicarSnapshotConta();
    onlEnviarPresenca(true);
    if (onlPendenteEntrar && state !== "intro"){
      var destino = onlPendenteEntrar;
      onlPendenteEntrar = null;
      onlEntrarCenaRemota(ONL_CENA_POR_DESTINO[destino]);
    }
    onlAgendarSalvar(2500);
  }, 0);
}, true);

/* Relay rápido (lag da arena, Caio 2026-12-19): presença e servos
 * iam no timer de 500 ms = 2 Hz — o oponente e os servos dele
 * andavam aos pulos, sensação de lag terrível mesmo com FPS ok.
 * Agora: duelo/instância manda presença a cada ~33 ms e servos a
 * cada ~66 ms; lobby a cada 100 ms (parado é deduplicado). O buffer
 * de interpolação com carimbo do emissor faz o resto. */
setInterval(function(){
  var emCombate = !!(onlDuelo || onlInstancia);
  if (emCombate || (onlAgora() - onlUltimaPresencaEm >= 100))
    onlEnviarPresenca(false);
  if ((onlInstancia || onlDuelo) && onlConectado && player && onlComecou &&
      !onlEspectador && scene !== "lobby" &&
      !(onlInstancia && onlInstancia.voceHost && onlEhMasmorra())){
    var agora = onlAgora();
    var n = (typeof tropaOculta !== "undefined" && tropaOculta &&
             scene !== "duelo")
      ? 0 : servants.filter(function(s){ return !s.dead; }).length;
    if (agora - onlUltimoServosEm >= 66 &&
        (n > 0 || onlUltimoServosN !== 0)){
      onlUltimoServosEm = agora;
      onlUltimoServosN = n;
      onlEnviar({ type:"acao", acao:"servos",
        dados:{ em:Date.now(), servos:onlSerializarServos() } });
    }
  }
}, 33);

setInterval(function(){
  if (onlPendenteEntrar && onlComecou &&
      state !== "intro" && state !== "menu"){
    var destino = onlPendenteEntrar;
    onlPendenteEntrar = null;
    onlEntrarCenaRemota(ONL_CENA_POR_DESTINO[destino]);
  }
  /* diff do progresso a cada 2 s (serializar o perfil inteiro, com
   * exército grande, a cada 500 ms roubava frame no meio da luta) */
  onlTickPerfil = (onlTickPerfil || 0) + 1;
  if (onlTickPerfil % 10 === 0 &&
      onlSession && onlComecou && player && !onlSalvando){
    if (typeof saveServants === "function") saveServants();
    if (typeof saveProgression === "function") saveProgression();
    var texto = JSON.stringify(onlMontarPerfil());
    if (texto !== onlUltimoSalvo) onlAgendarSalvar(1800);
  }
  if (onlTime.timeId) onlAtualizarTimeUI();
  /* call se cura sozinha: se um sync se perdeu (convite aceito com a
   * aba ocupada, par que falhou), em até 2 s ela volta pros dois lados */
  if (onlTickPerfil % 4 === 0 && onlConectado && onlVozAlvos().length)
    onlVozSincronizar();
}, 500);

setInterval(function(){
  if (onlHostAtivo() && onlEhMasmorra() && !onlEspectador && !onlMorto)
    onlEnviarSnapshot();
}, 100);

setInterval(function(){
  /* slow-mo acabou (impacto ou envelope): música volta ao normal */
  if (onlSlowDuck && (typeof summonSlowFx === "undefined" || !summonSlowFx)){
    onlSlowDuck = false; musicDuck = 1; applyVolumes();
  }
  if (!onlDuelo) return;
  if (onlDuelo.invocando && Date.now() >= onlDuelo.invocando.ate)
    onlConcluirInvocacao();
  /* contagem 3-2-1-LUTEM grande, sincronizada pelo comecaEm do servidor */
  var restante = onlDuelo.comecaEmLocal - Date.now();
  if (restante > -750 && !onlDuelo.encerrado){
    var numero = restante > 2000 ? "3" : restante > 1000 ? "2"
               : restante > 0 ? "1" : "LUTEM!";
    onlContagemEl.hidden = false;
    onlEl("onlContagemNum").textContent = numero;
    onlEl("onlContagemSub").textContent = restante > 0
      ? (onlUsername || "Você") + " × " + onlDuelo.oponenteNome +
        " — posiciona, recruta. Ninguém anda até o LUTEM."
      : "Vale arma, magia e invocar servo (máx. 5 na arena)!";
    if (numero !== onlUltimoNumeroContagem){
      onlUltimoNumeroContagem = numero;
      if (typeof tone === "function")
        tone(numero === "LUTEM!" ? 660 : 330, numero === "LUTEM!" ? 0.42 : 0.18,
             "triangle", 0.16, numero === "LUTEM!" ? 990 : 330);
      if (numero === "LUTEM!") shake = Math.max(shake, 4);
    }
  } else {
    onlContagemEl.hidden = true;
  }
  onlAtualizarDueloHud();
}, 90);

/* 25 s servia pra manter a conexão viva; pra mostrar ping na tela isso é
 * uma medida por rodada de luta. A 3 s o número acompanha a partida e
 * custa uma mensagem minúscula (o relay de presença já manda 20/s). */
setInterval(onlPingar, 3000);
/* voltou do segundo plano: mede na hora em vez de deixar número velho */
document.addEventListener("visibilitychange", function(){
  if (!document.hidden) setTimeout(onlPingar, 250);
});

/* sessão salva no aparelho: valida e entra direto, sem piscar formulário */
(function onlBoot(){
  if (onlTicketEntrada){
    /* veio trocando de servidor: entra com o passe, sem senha */
    var passe = onlTicketEntrada;
    onlTicketEntrada = null;
    onlEl("onlContaBtn").disabled = true;
    onlEl("onlContaBtn").textContent = "ENTRANDO…";
    onlErroConta("Entrando com tua conta, recruta — sem digitar senha…");
    if (passe.username) onlEl("onlUsuario").value = passe.username;
    onlFetch("/api/ticket/entrar", { method:"POST",
      corpo:{ ticket:passe.ticket, username:passe.username } })
      .then(function(r){
        onlEl("onlContaBtn").disabled = false;
        onlModoContaUI("entrar");
        if (!r.dados.ok || !r.dados.session){
          onlErroConta(r.dados.erro ||
            "Não deu pra entrar com teu login da outra aba, recruta. " +
            "Entra aqui com tua conta e senha.");
          onlEl("onlSenha").focus();
          return;
        }
        if (r.dados.sincronizacao && r.dados.sincronizacao.aviso)
          window.__onlSyncAviso = r.dados.sincronizacao.aviso;
        onlSession = r.dados.session;
        onlUsername = r.dados.username || passe.username;
        onlToken = onlUsername.toLowerCase();
        onlSalvarSessao(r.dados.expiraEm);
        onlErroConta("");
        onlDepoisDoLogin();
        setTimeout(function(){
          onlToast("Entrou como " + onlUsername +
            ", recruta — login veio junto, sem digitar senha.", "#7be495");
        }, 900);
      })
      .catch(function(){
        onlEl("onlContaBtn").disabled = false;
        onlModoContaUI("entrar");
        onlErroConta(onlServidor.modo === "local"
          ? "Sem resposta do servidor local pra confirmar teu login, " +
            "recruta. " + ONL_AJUDA_LOCAL
          : "Sem resposta da base pra confirmar teu login, recruta. " +
            "Confere a conexão e entra com tua conta e senha.");
        onlEl("onlSenha").focus();
      });
    return;
  }
  var salva = null;
  try{ salva = JSON.parse(localStorage.getItem(ONL_SESSAO_KEY) || "null"); }
  catch(e){}
  if (!salva || !salva.session){
    onlEl("onlUsuario").focus();
    return;
  }
  onlSession = salva.session;
  onlUsername = salva.username || null;
  onlToken = onlUsername ? onlUsername.toLowerCase() : null;
  onlEl("onlContaBtn").disabled = true;
  onlEl("onlContaBtn").textContent = "ENTRANDO…";
  onlFetchComRetry("/api/eu", {}, function(n){
    onlErroConta("A base demorou pra responder, recruta. " +
      "Tentando de novo (" + n + "/3)…");
  }).then(function(r){
    onlEl("onlContaBtn").disabled = false;
    onlModoContaUI("entrar");
    if (r.status === 401 || !r.dados.ok){
      onlSession = null;
      try{ localStorage.removeItem(ONL_SESSAO_KEY); }catch(e){}
      if (onlUsername) onlEl("onlUsuario").value = onlUsername;
      onlErroConta("Tua sessão expirou, recruta. Entra de novo que " +
        "o progresso tá salvo na conta.");
      return;
    }
    onlUsername = r.dados.username || onlUsername;
    onlToken = onlUsername.toLowerCase();
    onlSalvarSessao(r.dados.expiraEm);
    onlErroConta("");
    onlDepoisDoLogin();
    setTimeout(function(){
      onlToast("Bem-vindo de volta, " + onlUsername +
        " — login lembrado neste servidor, recruta.", "#7be495");
    }, 900);
  }).catch(function(){
    onlEl("onlContaBtn").disabled = false;
    onlModoContaUI("entrar");
    if (onlUsername) onlEl("onlUsuario").value = onlUsername;
    onlErroConta("Sem resposta da base agora, recruta. Confere a " +
      "conexão e entra de novo — tua conta e progresso estão salvos.");
  });
})();

/* gancho de diagnóstico/teste (sem segredo): estado resumido da camada */
window.__onl = {
  estado:function(){
    return {
      conectado:onlConectado, username:onlUsername, token:onlToken,
      comecou:onlComecou, cena:scene, sala:roomIdx, estadoJogo:state,
      deathT:typeof deathT === "number" ? Math.round(deathT*100)/100 : null,
      roomTime:Math.round(roomTime*10)/10,
      instancia:onlInstancia, time:onlTime, morto:onlMorto,
      rede:onlRede ? { id:onlRede.id,
        anfitriaoToken:onlRede.anfitriaoToken,
        anfitriaoNome:onlRede.anfitriaoNome,
        voceAnfitriao:onlRede.voceAnfitriao,
        membros:onlRede.membros.map(function(m){ return m.token; }),
        paresProntos:onlRedeParesProntos(),
        pares:Object.keys(onlRedePares).map(function(t){
          var par = onlRedePares[t];
          return { token:t, conexao:par.pc.connectionState,
            ice:par.pc.iceConnectionState,
            seguro:par.seguro ? par.seguro.readyState : null };
        }),
        ligacao:onlRedeLigacao,
        diag:{ enviados:onlRedeDiag.enviados,
               recebidos:onlRedeDiag.recebidos,
               avisouReserva:onlRedeAvisouReserva },
        pingMedio:onlPingMedio == null ? null
          : Math.round(onlPingMedio) } : null,
      espectador:onlEspectador ? {
        alvo:onlEspectador.alvo,
        alvoNome:(onlRemotos[onlEspectador.alvo] || {}).nome || null,
        hudVisivel:!onlEspectadorEl.hidden,
        titulo:onlEl("onlEspTitulo").textContent
      } : null,
      morte:(typeof ultimaMorte !== "undefined" && ultimaMorte) ? {
        causa:ultimaMorte.causa, dungeon:ultimaMorte.dungeon,
        sala:ultimaMorte.sala, hasLoot:!!ultimaMorte.hasLoot,
        caidos:(ultimaMorte.caidos || []).map(function(f){ return f.name; })
      } : null,
      bausMorte:deathChests.map(function(c){
        return { dungeon:c.dungeon, room:c.room, gold:c.gold,
                 potions:c.potions, mats:c.mats };
      }),
      remotos:Object.keys(onlRemotos).map(function(t){
        var r = onlRemotos[t];
        return { token:t, nome:r.nome, ambiente:r.ambiente,
                 x:Math.round(r.rx * 10) / 10, y:Math.round(r.ry * 10) / 10,
                 morto:!!r.morto,
        amostras:(r.onlAmostras || []).length,
                 intervaloMs:r.onlIntervalo ? Math.round(r.onlIntervalo) : null,
                 nivel:r.nivel };
      }),
      camera:{ x:Math.round(cam.x), y:Math.round(cam.y),
               zoom:Math.round(cam.zoom*100)/100 },
      mundo:{ w:WW, h:WH },
      duelo:onlDuelo ? {
        id:onlDuelo.id, oponente:onlDuelo.oponenteToken,
        oponenteNome:onlDuelo.oponenteNome, lado:onlDuelo.lado,
        travado:onlDueloTravado(), encerrado:onlDuelo.encerrado,
        morri:onlDuelo.morri, invocando:!!onlDuelo.invocando,
        contagem:onlContagemEl.hidden ? null
          : onlEl("onlContagemNum").textContent,
        servosNaArena:servants.length,
        hpArena:Math.round(player.hp), maxHpArena:player.maxHp,
        maxHpBase:onlDuelo.maxHpBase || null,
        mortosNaArena:onlDuelo.mortosNaArena.length,
        banner:!onlFimDueloEl.hidden
          ? onlFimDueloEl.querySelector("h2").textContent
          : onlBannerEl.hidden ? null
          : onlBannerEl.querySelector("h2").textContent,
        fimDuelo:!onlFimDueloEl.hidden,
        invocadosTotal:onlDuelo.invocadosTotal || 0
      } : null,
      exercito:{ total:armySize(), contigo:servants.length,
                 guardados:guardedServants.length,
                 visiveis:visibleServants().length,
                 oculta:typeof tropaOculta !== "undefined" && tropaOculta,
                 cinema:typeof tropaFx !== "undefined" && !!tropaFx },
      custoLevantar:raiseServantCost(),
      qualidade:{ nivel:qualityLevel, particulas:particles.length,
                  teto:particleCap() },
      fantasmas:Object.keys(onlFantasmas).reduce(function(n, t){
        return n + onlFantasmas[t].servos.length;
      }, 0),
      invocacoesAtivas:onlInvocacoes.length,
      slowMo:(typeof summonSlowFx !== "undefined" && summonSlowFx) ? {
        ativo:true,
        escala:Math.round(summonSlowScale() * 100) / 100,
        restanteMs:Math.max(0, Math.round(
          summonSlowFx.t0 + summonSlowFx.dur - performance.now()))
      } : { ativo:false, escala:1, restanteMs:0 },
      jogador:player ? { x:Math.round(player.x), y:Math.round(player.y),
        gold:player.gold, level:player.level, hp:Math.round(player.hp),
        maxHp:player.maxHp } : null,
      inimigos:enemies.map(function(e){
        return { type:e.type, hp:Math.round(e.hp), dead:!!e.dead,
                 x:Math.round(e.x), y:Math.round(e.y) };
      })
    };
  },
  salvarAgora:function(){ return onlSalvarAgora({ forcar:true }); }
};
})();
