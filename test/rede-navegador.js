'use strict';
/* Servidor desta rede criado no navegador (Caio, 2026-12-20): chegou
 * numa casa sem servidor instalado, um toque cria a sala daquela
 * rede; amigos da mesma Wi-Fi acham e entram já logados; rede local
 * é OPCIONAL (quem fica no global não vê a sala nem é puxado);
 * anfitrião sai/cai, convidados voltam pro mundo lá fora. O global
 * só apresenta: escopo de presença/time/duelo e sinalização WebRTC
 * carimbada só entre membros da mesma sala. */
const { subirServidor, pedir, cadastrar, assert, sleep, Cliente } =
  require('./ajuda');
const P = 18211;
(async () => {
  const srv = subirServidor(P, { SERVIDOR_GLOBAL: '0', DESCOBERTA: '0' });
  const clientes = [];
  try {
    await srv.iniciar();
    const sessAnfitriao = await cadastrar(P, 'AnfitriaoCasa');
    const sessAmigo = await cadastrar(P, 'AmigoCasa');
    const sessFora = await cadastrar(P, 'FicouGlobal');
    const anfitriao = new Cliente(P, 'AnfitriaoCasa', sessAnfitriao);
    const amigo = new Cliente(P, 'AmigoCasa', sessAmigo);
    const fora = new Cliente(P, 'FicouGlobal', sessFora);
    clientes.push(anfitriao, amigo, fora);
    await anfitriao.conectar({ ambiente: 'lobby', x: 500, y: 430 });
    await amigo.conectar({ ambiente: 'lobby', x: 560, y: 430 });
    await fora.conectar({ ambiente: 'lobby', x: 620, y: 430 });
    await sleep(300);

    /* sem sala: descoberta não inventa nada */
    let r = await pedir(P, 'GET', '/api/rede/procurar',
      { session: sessAmigo });
    assert(r.dados.ok && (r.dados.salas || []).length === 0,
      'sem servidor nesta rede: nenhuma sala anunciada');

    /* anfitrião cria num toque */
    anfitriao.limparBuffer(); amigo.limparBuffer(); fora.limparBuffer();
    anfitriao.enviar({ type: 'redeCriar' });
    const estado = await anfitriao.esperar('redeEstado',
      m => m.rede && m.rede.voceAnfitriao);
    const salaId = estado.rede.id;
    assert(estado.rede.membros.length === 1,
      'sala criada no navegador do anfitrião, ele dentro');

    /* amigo na mesma rede acha pela descoberta, já logado */
    r = await pedir(P, 'GET', '/api/rede/procurar',
      { session: sessAmigo });
    const achada = (r.dados.salas || []).find(v => v.id === salaId);
    assert(achada && achada.anfitriao === 'AnfitriaoCasa',
      'amigo na mesma rede acha a sala sem digitar nada');
    /* outra rede (saída pública diferente) não vê a sala */
    const outra = await fetch('http://127.0.0.1:' + P + '/api/rede/procurar', {
      headers: { Authorization: 'Bearer ' + sessAmigo,
        'cf-connecting-ip': '203.0.113.99' } });
    const dadosOutra = await outra.json();
    assert((dadosOutra.salas || []).length === 0,
      'outra rede: sala da casa não vaza');

    /* amigo entra; quem ficou no global não é puxado nem vê a sala */
    amigo.enviar({ type: 'redeEntrar', id: salaId });
    const estadoAmigo = await amigo.esperar('redeEstado',
      m => m.rede && m.rede.membros.length === 2);
    assert(!estadoAmigo.rede.voceAnfitriao &&
      estadoAmigo.rede.anfitriaoNome === 'AnfitriaoCasa',
      'amigo entrou já logado no servidor desta rede');
    await anfitriao.esperar('redeEstado',
      m => m.rede && m.rede.membros.length === 2);
    await sleep(400);
    const presFora = fora.buffer.filter(m => m.type === 'presenca');
    const viuSala = presFora.some(m => (m.jogadores || []).some(j =>
      j.token === 'anfitriaocasa' || j.token === 'amigocasa'));
    /* removidos contam como saída de visão, não como presença nova */
    const removidos = presFora.flatMap(m => m.removidos || []);
    assert(!viuSala || removidos.includes('anfitriaocasa'),
      'quem ficou no global não enxerga quem entrou na sala');
    fora.limparBuffer();
    anfitriao.enviar({ type: 'presenca', ambiente: 'lobby', x: 510, y: 430 });
    amigo.enviar({ type: 'presenca', ambiente: 'lobby', x: 570, y: 430 });
    await fora.naoRecebe('presenca', 500, m =>
      (m.jogadores || []).some(j => j.redeId === salaId));

    /* time/duelo não atravessam a fronteira da sala */
    fora.enviar({ type: 'convite', alvo: 'amigocasa' });
    const avisoFora = await fora.esperar('aviso',
      m => /outro servidor/.test(m.mensagem || ''));
    assert(!!avisoFora, 'convite de time do global pra sala: recusado');
    amigo.enviar({ type: 'convite', alvo: 'anfitriaocasa' });
    await anfitriao.esperar('convite');
    assert(true, 'dentro da sala, time por clique funciona');
    anfitriao.enviar({ type: 'conviteResposta', aceito: false });

    /* sinalização WebRTC: só entre membros, carimbada */
    amigo.enviar({ type: 'redeSinal', para: 'anfitriaocasa',
      sinal: 'oferta', dados: { sdp: 'fake' } });
    const sinal = await anfitriao.esperar('redeSinal');
    assert(sinal.de === 'amigocasa' && sinal.sinal === 'oferta',
      'sinalização direta entregue carimbada entre membros');
    fora.enviar({ type: 'redeSinal', para: 'amigocasa',
      sinal: 'oferta', dados: { sdp: 'fake' } });
    await fora.esperar('erro', m => m.codigo === 'rede_sem_canal');
    assert(true, 'sinalização de fora da sala: recusada');

    /* magia visual no lobby da sala não vaza pro global */
    fora.limparBuffer();
    amigo.enviar({ type: 'acao', acao: 'visual',
      dados: { cena: 'lobby', visuais: {} } });
    await anfitriao.esperar('acao', m => m.acao === 'visual');
    await fora.naoRecebe('acao', 450, m => m.acao === 'visual');

    /* convidado sai por vontade: volta ao global, sala continua */
    amigo.enviar({ type: 'redeSair' });
    await amigo.esperar('redeEstado', m => m.rede === null);
    r = await pedir(P, 'GET', '/api/rede/procurar',
      { session: sessAmigo });
    assert((r.dados.salas || []).some(v => v.id === salaId),
      'convidado saiu e a sala do anfitrião continua de pé');
    amigo.enviar({ type: 'redeEntrar', id: salaId });
    await amigo.esperar('redeEstado',
      m => m.rede && m.rede.membros.length === 2);

    /* anfitrião cai: sala fecha, convidado resgatado pro global */
    anfitriao.fechar();
    const fim = await amigo.esperar('redeFim');
    assert(fim.motivo === 'anfitriaoCaiu' &&
      fim.anfitriaoNome === 'AnfitriaoCasa',
      'anfitrião caiu: convidado avisado e de volta ao global');
    await amigo.esperar('redeEstado', m => m.rede === null);
    r = await pedir(P, 'GET', '/api/rede/procurar',
      { session: sessAmigo });
    assert((r.dados.salas || []).length === 0,
      'sala fechada some da descoberta');
    /* e o convidado enxerga o lobby global de novo */
    amigo.limparBuffer(); fora.limparBuffer();
    fora.enviar({ type: 'presenca', ambiente: 'lobby', x: 630, y: 430 });
    const pres = await amigo.esperar('presenca', m =>
      (m.jogadores || []).some(j => j.token === 'ficouglobal'));
    assert(!!pres, 'resgatado enxerga o mundo lá fora de novo');

    console.log('rede-navegador: tudo verde');
  } finally {
    clientes.forEach(c => c.fechar());
    await srv.parar().catch(() => {});
    srv.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
