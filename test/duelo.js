'use strict';
/* Duelo 1x1 no servidor: convite pelo cartão (aceitar/recusar/expirar),
 * cooldown anti-spam, validações (só lobby, ninguém em masmorra/duelo),
 * arena com presença isolada, relay só entre os dois, fim por morte,
 * desistência e desconexão — vencedor anunciado pros dois. */
const { sleep, assert, subirServidor, cadastrar, Cliente } = require('./ajuda');

/* TTL/cooldown curtos pra testar expiração sem esperar 30 s de verdade */
const srv = subirServidor(18121, {
  RPG_DUELO_TTL_MS: '700', RPG_DUELO_COOLDOWN_MS: '900', RPG_DUELO_CONTAGEM_MS: '800',
});
const PORTA = srv.porta;

(async () => {
  await srv.iniciar();
  const clientes = [];
  async function novo(nome) {
    const session = await cadastrar(PORTA, nome);
    const c = new Cliente(PORTA, nome, session);
    await c.conectar({ x: 880, y: 720, ambiente: 'lobby' });
    clientes.push(c);
    return c;
  }
  try {
    const ana = await novo('AnaDuelo');
    const bia = await novo('BiaDuelo');
    const caio = await novo('CaioDuelo');
    await sleep(300);

    /* convite + recusa */
    ana.enviar({ type: 'conviteDuelo', alvo: 'biaduelo' });
    const convite = await bia.esperar('conviteDuelo');
    assert(convite.de === 'anaduelo' && convite.deNome === 'AnaDuelo',
      'convite de duelo chega carimbado (de/deNome)');
    bia.enviar({ type: 'conviteDueloResposta', aceito: false });
    const fimRecusa = await bia.esperar('conviteDueloFim');
    assert(fimRecusa.motivo === 'recusado', 'recusa registrada pra quem recusou');
    const avisoRecusa = await ana.esperar('aviso', m => /recusou o duelo/.test(m.mensagem));
    assert(!!avisoRecusa, 'quem chamou é avisado da recusa');

    /* cooldown anti-spam: chamar de novo na hora é barrado */
    ana.limparBuffer(); bia.limparBuffer();
    ana.enviar({ type: 'conviteDuelo', alvo: 'biaduelo' });
    const avisoCd = await ana.esperar('aviso', m => /Sem spam/.test(m.mensagem));
    assert(!!avisoCd, 'cooldown anti-spam barra chamar de novo na hora');
    await bia.naoRecebe('conviteDuelo', 350);

    /* expiração do convite */
    await sleep(700); /* cooldown de 900 ms já passou desde o 1º chamado */
    ana.limparBuffer(); bia.limparBuffer();
    ana.enviar({ type: 'conviteDuelo', alvo: 'biaduelo' });
    await bia.esperar('conviteDuelo');
    const fimExp = await bia.esperar('conviteDueloFim', m => m.motivo === 'expirado', 3000);
    assert(!!fimExp, 'convite de duelo expira sozinho');
    /* aceitar depois de expirado não forja duelo */
    bia.enviar({ type: 'conviteDueloResposta', aceito: true });
    await bia.naoRecebe('dueloInicio', 400);
    await ana.naoRecebe('dueloInicio', 200);

    /* aceite: arena pros dois, lados opostos, oponente identificado */
    await sleep(1000); /* cooldown */
    ana.limparBuffer(); bia.limparBuffer(); caio.limparBuffer();
    ana.enviar({ type: 'conviteDuelo', alvo: 'biaduelo' });
    await bia.esperar('conviteDuelo');
    bia.enviar({ type: 'conviteDueloResposta', aceito: true });
    const iniA = await ana.esperar('dueloInicio');
    const iniB = await bia.esperar('dueloInicio');
    assert(iniA.dueloId === iniB.dueloId && iniA.lado !== iniB.lado,
      'os dois entram na mesma arena, lados opostos');
    assert(iniA.oponente.token === 'biaduelo' && iniB.oponente.token === 'anaduelo',
      'cada um sabe quem é o oponente');
    assert(iniA.comecaEm === iniB.comecaEm && iniA.comecaEm > iniA.servidorEm &&
           iniA.contagemMs === 800,
      'contagem 3-2-1-LUTEM sincronizada pelo servidor (mesmo comecaEm pros dois)');
    /* durante a contagem ninguém bate: dano é recusado pelo servidor */
    ana.enviar({ type: 'dano', alvoId: 'biaduelo', quantidade: 10, dados: {} });
    const erroContagem = await ana.esperar('erro', m => m.codigo === 'contagem');
    assert(!!erroContagem, 'dano durante a contagem é recusado');
    await bia.naoRecebe('dano', 300);
    await sleep(900); /* LUTEM */

    /* presença isolada: duelista só vê o oponente; lobby não vê duelista */
    ana.enviar({ type: 'presenca', x: 300, y: 600, ambiente: 'duelo' });
    bia.enviar({ type: 'presenca', x: 1620, y: 600, ambiente: 'duelo' });
    const presB = await bia.esperar('presenca',
      m => m.jogadores.some(j => j.token === 'anaduelo' && j.sala === 'duelo'));
    assert(presB.jogadores.every(j => j.token === 'anaduelo'),
      'na arena, presença só do oponente');
    await sleep(400);
    const lobbyViu = caio.buffer.filter(m => m.type === 'presenca')
      .some(m => m.jogadores.some(j => j.token === 'anaduelo' || j.token === 'biaduelo'));
    assert(!lobbyViu, 'quem tá no lobby não vê os duelistas (nem os servos deles)');

    /* validações durante o duelo */
    caio.enviar({ type: 'conviteDuelo', alvo: 'anaduelo' });
    const avisoArena = await caio.esperar('aviso', m => /arena/.test(m.mensagem));
    assert(!!avisoArena, 'não chama pra duelo quem já tá na arena');
    ana.enviar({ type: 'portal', destino: 'gladiador' });
    const erroPortal = await ana.esperar('erro', m => m.codigo === 'em_duelo');
    assert(!!erroPortal, 'portal barrado durante o duelo');
    ana.enviar({ type: 'convite', alvo: 'caioduelo' });
    const avisoTime = await ana.esperar('aviso', m => /Convite de time é no lobby/.test(m.mensagem));
    assert(!!avisoTime, 'convite de time barrado durante o duelo');

    /* relay só entre os dois: dano/ação chegam carimbados, terceiro não */
    caio.limparBuffer();
    ana.enviar({ type: 'dano', alvoId: 'biaduelo', quantidade: 42,
      dados: { alvoToken: 'biaduelo', dir: 0 } });
    const dano = await bia.esperar('dano');
    assert(dano.de === 'anaduelo' && dano.quantidade === 42 && dano.dueloId === iniA.dueloId,
      'dano do duelo chega carimbado no oponente');
    bia.enviar({ type: 'acao', acao: 'invocarServo',
      dados: { servo: { id: 'sv1', type: 'lobo' }, x: 1500, y: 600 } });
    const invoc = await ana.esperar('acao', m => m.acao === 'invocarServo');
    assert(invoc.de === 'biaduelo', 'invocação de servo chega no oponente (animação pros dois)');
    await caio.naoRecebe('dano', 350);
    await caio.naoRecebe('acao', 200);
    /* snapshot de masmorra não vale na arena */
    ana.enviar({ type: 'snapshot', inimigos: [], dados: {} });
    const erroSnap = await ana.esperar('erro', m => m.codigo === 'mensagem_invalida');
    assert(!!erroSnap, 'snapshot recusado na arena');

    /* morte declara derrota: servidor anuncia vencedor pros dois */
    bia.enviar({ type: 'morte', dados: { duelo: true } });
    const fimA = await ana.esperar('dueloFim');
    const fimB = await bia.esperar('dueloFim');
    assert(fimA.vencedor === 'anaduelo' && fimA.voceVenceu === true &&
           fimB.voceVenceu === false && fimA.motivo === 'morte',
      'morte encerra: vencedor anunciado pros dois');
    /* de volta ao lobby: presença volta a enxergar o lobby */
    ana.enviar({ type: 'presenca', x: 880, y: 720, ambiente: 'lobby' });
    const presLobby = await caio.esperar('presenca',
      m => m.jogadores.some(j => j.token === 'anaduelo' && j.sala === 'lobby'), 4000);
    assert(!!presLobby, 'depois do duelo, os dois voltam a aparecer no lobby');

    /* desistir = derrota */
    await sleep(1000);
    ana.limparBuffer(); bia.limparBuffer();
    ana.enviar({ type: 'conviteDuelo', alvo: 'biaduelo' });
    await bia.esperar('conviteDuelo');
    bia.enviar({ type: 'conviteDueloResposta', aceito: true });
    await ana.esperar('dueloInicio'); await bia.esperar('dueloInicio');
    ana.enviar({ type: 'sairDuelo' });
    const fimDesistiu = await bia.esperar('dueloFim');
    assert(fimDesistiu.vencedor === 'biaduelo' && fimDesistiu.motivo === 'desistiu',
      'desistir/sair da arena é derrota');

    /* desconectar = derrota */
    await sleep(1000);
    ana.limparBuffer(); bia.limparBuffer();
    bia.enviar({ type: 'conviteDuelo', alvo: 'anaduelo' });
    await ana.esperar('conviteDuelo');
    ana.enviar({ type: 'conviteDueloResposta', aceito: true });
    await ana.esperar('dueloInicio'); await bia.esperar('dueloInicio');
    bia.fechar();
    const fimDesconectou = await ana.esperar('dueloFim', null, 5000);
    assert(fimDesconectou.vencedor === 'anaduelo' &&
           fimDesconectou.motivo === 'desconectou' &&
           fimDesconectou.perdedorNome === 'BiaDuelo',
      'desconectar na arena é derrota e o outro volta vencedor');

    /* alvo em masmorra não recebe chamado; quem tá na masmorra não chama */
    const duda = await novo('DudaDuelo');
    duda.enviar({ type: 'portal', destino: 'gladiador' });
    await duda.esperar('entrouInstancia');
    ana.limparBuffer();
    ana.enviar({ type: 'conviteDuelo', alvo: 'dudaduelo' });
    const avisoMasmorra = await ana.esperar('aviso', m => /masmorra/.test(m.mensagem));
    assert(!!avisoMasmorra, 'não chama pra duelo quem tá na masmorra');
    duda.enviar({ type: 'conviteDuelo', alvo: 'anaduelo' });
    const avisoChama = await duda.esperar('aviso', m => /Duelo se chama no lobby/.test(m.mensagem));
    assert(!!avisoChama, 'quem tá na masmorra não chama pra duelo');
    /* entrar no portal cancela chamado pendente */
    duda.enviar({ type: 'sairInstancia' });
    await duda.esperar('saiuInstancia');
    await sleep(300);
    ana.limparBuffer(); duda.limparBuffer();
    ana.enviar({ type: 'conviteDuelo', alvo: 'dudaduelo' });
    await duda.esperar('conviteDuelo');
    duda.enviar({ type: 'portal', destino: 'dragao' });
    const fimCancelado = await duda.esperar('conviteDueloFim',
      m => m.motivo === 'cancelado', 4000);
    assert(!!fimCancelado, 'entrar no portal cancela o chamado de duelo pendente');
    duda.enviar({ type: 'conviteDueloResposta', aceito: true });
    await duda.naoRecebe('dueloInicio', 400);

    /* /saude conta duelos */
    const saude = await (await fetch(`http://127.0.0.1:${PORTA}/saude`)).json();
    assert(saude.duelos === 0, '/saude reporta duelos ativos (0 no fim)');

    console.log('\nDUELO OK');
  } finally {
    clientes.forEach(c => c.fechar());
    await srv.parar();
    srv.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
