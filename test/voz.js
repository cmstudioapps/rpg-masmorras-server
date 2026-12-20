'use strict';
/* Call de voz: o servidor só apresenta um recruta ao outro (oferta /
 * resposta / candidato ICE do WebRTC) e decide PRA QUEM a apresentação
 * pode ir. Áudio nenhum passa por aqui.
 *
 * O que este teste trava é a promessa que o jogador ouviu: "você fala só
 * com quem está no teu time". Se alguém afrouxar a validação e a
 * sinalização começar a vazar pra quem não é do time, isso vira um
 * estranho entrando na conversa — então é teste, não revisão de código. */
const { subirServidor, cadastrar, assert, Cliente, sleep } = require('./ajuda');

const PORTA = 18115;

(async () => {
  const srv = subirServidor(PORTA);
  try {
    await srv.iniciar();

    const sA = await cadastrar(PORTA, 'VozAna');
    const sB = await cadastrar(PORTA, 'VozBeto');
    const sC = await cadastrar(PORTA, 'VozCaio');

    const ana = new Cliente(PORTA, 'Ana', sA);
    const beto = new Cliente(PORTA, 'Beto', sB);
    const caio = new Cliente(PORTA, 'Caio', sC);
    await ana.conectar({ x: 300, y: 700, ambiente: 'lobby' });
    await beto.conectar({ x: 340, y: 700, ambiente: 'lobby' });
    await caio.conectar({ x: 900, y: 700, ambiente: 'lobby' });
    const tokenA = ana.bemVindo.token, tokenB = beto.bemVindo.token,
          tokenC = caio.bemVindo.token;

    // --- sem time: não existe canal pra falar com ninguém
    ana.enviar({ type: 'voz', para: tokenB, sinal: 'oferta', dados: { sdp: 'x' } });
    const semCanal = await ana.esperar('erro');
    assert(semCanal.codigo === 'voz_sem_canal',
      'fora de time/duelo não há call: ' + semCanal.codigo);
    await beto.naoRecebe('voz');

    // --- time formado: a sinalização passa, carimbada
    ana.enviar({ type: 'convite', alvo: tokenB });
    await beto.esperar('convite');
    beto.enviar({ type: 'conviteResposta', aceito: true });
    await ana.esperar('time', m => m.membros.length === 2);
    await beto.esperar('time', m => m.membros.length === 2);
    assert(true, 'Ana e Beto formaram time');

    ana.enviar({ type: 'voz', para: tokenB, sinal: 'oferta', dados: { sdp: 'oferta-da-ana' } });
    const recebida = await beto.esperar('voz');
    assert(recebida.sinal === 'oferta' && recebida.dados.sdp === 'oferta-da-ana',
      'oferta chega inteira no companheiro de time');
    assert(recebida.de === tokenA && recebida.nome === 'VozAna',
      'servidor carimba quem falou (cliente não forja remetente)');

    beto.enviar({ type: 'voz', para: tokenA, sinal: 'resposta', dados: { sdp: 'resposta-do-beto' } });
    const volta = await ana.esperar('voz');
    assert(volta.sinal === 'resposta' && volta.de === tokenB, 'a resposta volta pro par certo');

    beto.enviar({ type: 'voz', para: tokenA, sinal: 'ice', dados: { candidato: 'cand:1' } });
    const ice = await ana.esperar('voz');
    assert(ice.sinal === 'ice' && ice.dados.candidato === 'cand:1', 'candidato ICE também passa');

    // --- de fora do time ninguém entra na conversa
    caio.limparBuffer();
    ana.limparBuffer();
    ana.enviar({ type: 'voz', para: tokenC, sinal: 'oferta', dados: { sdp: 'invasao' } });
    const barrado = await ana.esperar('erro');
    assert(barrado.codigo === 'voz_sem_canal',
      'quem não é do time é recusado: ' + barrado.codigo);
    await caio.naoRecebe('voz');

    caio.enviar({ type: 'voz', para: tokenA, sinal: 'oferta', dados: { sdp: 'invasao2' } });
    const barrado2 = await caio.esperar('erro');
    assert(barrado2.codigo === 'voz_sem_canal', 'de fora pra dentro também é recusado');
    await ana.naoRecebe('voz');

    // --- sair do time fecha o canal na hora
    beto.enviar({ type: 'sairTime' });
    await ana.esperar('time', m => !m.timeId || m.membros.length <= 1);
    await sleep(120);
    ana.limparBuffer(); beto.limparBuffer();
    ana.enviar({ type: 'voz', para: tokenB, sinal: 'oferta', dados: { sdp: 'ex-time' } });
    const saiu = await ana.esperar('erro');
    assert(saiu.codigo === 'voz_sem_canal', 'saiu do time, acabou a call');
    await beto.naoRecebe('voz');

    // --- duelo: os dois duelistas se falam
    ana.limparBuffer(); beto.limparBuffer();
    ana.enviar({ type: 'conviteDuelo', alvo: tokenB });
    await beto.esperar('conviteDuelo');
    beto.enviar({ type: 'conviteDueloResposta', aceito: true });
    await ana.esperar('dueloInicio');
    await beto.esperar('dueloInicio');
    assert(true, 'Ana e Beto entraram em duelo');

    ana.enviar({ type: 'voz', para: tokenB, sinal: 'oferta', dados: { sdp: 'duelo' } });
    const naArena = await beto.esperar('voz');
    assert(naArena.de === tokenA && naArena.dados.sdp === 'duelo',
      'na arena os dois duelistas se falam');

    caio.limparBuffer();
    ana.enviar({ type: 'voz', para: tokenC, sinal: 'oferta', dados: { sdp: 'platéia' } });
    const semPlateia = await ana.esperar('erro');
    assert(semPlateia.codigo === 'voz_sem_canal', 'quem está fora do duelo não ouve');
    await caio.naoRecebe('voz');

    // --- alvo inexistente não derruba o servidor
    ana.limparBuffer();
    ana.enviar({ type: 'voz', para: 'ninguem', sinal: 'oferta', dados: {} });
    const fantasma = await ana.esperar('erro');
    assert(fantasma.codigo === 'voz_sem_canal', 'alvo inexistente é recusado sem quebrar nada');

    // --- falar consigo mesmo não cria eco
    ana.limparBuffer();
    ana.enviar({ type: 'voz', para: tokenA, sinal: 'oferta', dados: {} });
    const eco = await ana.esperar('erro');
    assert(eco.codigo === 'voz_sem_canal', 'ninguém abre call consigo mesmo');

    ana.fechar(); beto.fechar(); caio.fechar();
    console.log('\nVoz: a call só alcança o time e o duelo, recruta.');
  } finally {
    await srv.parar().catch(() => {});
    srv.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
