'use strict';
/* Presença no lobby + time por clique: 2+ clientes se veem andando (~10 Hz,
 * só quem mudou), convite/recusa/cooldown/expiração/aceite, time cheio (4),
 * sair do time e desconectar saindo do time.
 * TTL/cooldown encurtados via env só neste teste (produção: 30 s / 12 s). */
const WebSocket = require('ws');
const { assert, sleep, subirServidor, cadastrar, Cliente } = require('./ajuda');

const PORTA = 18104;
const srv = subirServidor(PORTA, { RPG_CONVITE_TTL_MS: '900', RPG_CONVITE_COOLDOWN_MS: '250' });

(async () => {
  await srv.iniciar();
  const sessoes = {};
  for (const nome of ['Ana', 'Bia', 'Caio', 'Duda', 'Enzo']) sessoes[nome] = await cadastrar(PORTA, nome);

  // token inválido não entra
  const fechamento = await new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORTA}/ws`);
    const msgs = [];
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', session: 'token-falso' })));
    ws.on('message', raw => msgs.push(JSON.parse(raw.toString())));
    ws.on('close', code => resolve({ code, msgs }));
    setTimeout(() => resolve({ code: null, msgs }), 3000).unref();
  });
  assert(fechamento.code === 4001 && fechamento.msgs.some(m => m.type === 'erro' && m.codigo === 'sessao'),
    'join com sessão inválida = erro + conexão fechada');

  // presença: quem entra vê quem já está; movimento chega pro outro
  const ana = new Cliente(PORTA, 'Ana', sessoes.Ana);
  await ana.conectar({ x: 100, y: 200, nivel: 5, skin: 'capitao' });
  assert(ana.bemVindo.token === 'ana' && ana.bemVindo.jogadores.length === 0, 'Ana entra no lobby vazio');
  const bia = new Cliente(PORTA, 'Bia', sessoes.Bia);
  await bia.conectar({ x: 300, y: 250, nivel: 3, skin: 'cometa' });
  const anaVista = bia.bemVindo.jogadores.find(j => j.token === 'ana');
  assert(anaVista && anaVista.x === 100 && anaVista.y === 200 && anaVista.nivel === 5
    && anaVista.skin === 'capitao' && anaVista.sala === 'lobby',
    'Bia entra vendo a Ana (posição, nível, skin, sala)');
  let msg = await ana.esperar('presenca', m => m.jogadores.some(j => j.token === 'bia' && j.x === 300));
  assert(msg.jogadores.find(j => j.token === 'bia').nome === 'Bia', 'Ana recebe a presença da Bia');
  bia.enviar({ type: 'presenca', x: 340, y: 260, anim: 'andando', direcao: 0.5 });
  msg = await ana.esperar('presenca', m => m.jogadores.some(j => j.token === 'bia' && j.x === 340));
  assert(msg.jogadores[0].anim === 'andando', 'movimento da Bia chega pra Ana no broadcast');
  // tropa chamada no lobby aparece pros outros (Caio, 2026-12-20):
  // teto 8 no servidor, e dispensar (lista vazia) apaga pros outros
  const muitos = Array.from({ length: 12 }, (_, i) => ({
    id: 'sv' + i, t: 'recruta', x: 300 + i * 10, y: 280, f: 0, w: 0,
    b: 0, r: 20, swing: 0, hp: 50, maxHp: 50 }));
  bia.enviar({ type: 'presenca', x: 340, y: 260, servos: muitos });
  msg = await ana.esperar('presenca', m =>
    m.jogadores.some(j => j.token === 'bia' && Array.isArray(j.servos) && j.servos.length));
  assert(msg.jogadores.find(j => j.token === 'bia').servos.length === 8,
    'servos chamados da Bia chegam pra Ana com teto de 8');
  bia.enviar({ type: 'presenca', x: 340, y: 260, servos: [] });
  msg = await ana.esperar('presenca', m =>
    m.jogadores.some(j => j.token === 'bia' && Array.isArray(j.servos) && !j.servos.length));
  assert(true, 'dispensar a tropa manda lista vazia (apaga os fantasmas)');
  ana.limparBuffer();
  await ana.naoRecebe('presenca', 350); // ninguém mudou: nada é reenviado

  // convite -> recusa -> cooldown anti-spam
  ana.enviar({ type: 'convite', alvo: 'bia' });
  msg = await bia.esperar('convite');
  assert(msg.de === 'ana' && msg.deNome === 'Ana' && msg.expiraEmSegundos >= 1, 'Bia recebe o convite da Ana');
  bia.enviar({ type: 'conviteResposta', aceito: false });
  await bia.esperar('conviteFim', m => m.motivo === 'recusado');
  await ana.esperar('aviso', m => /recusou/.test(m.mensagem));
  assert(true, 'recusa avisa quem convidou');
  ana.enviar({ type: 'convite', alvo: 'bia' });
  await ana.esperar('aviso', m => /Espera um pouco/.test(m.mensagem));
  await bia.naoRecebe('convite', 300);
  assert(true, 'cooldown: convite repetido na hora não chega');

  // expiração: convite sem resposta morre e aceitar depois não forja time
  const caio = new Cliente(PORTA, 'Caio', sessoes.Caio); await caio.conectar();
  const duda = new Cliente(PORTA, 'Duda', sessoes.Duda); await duda.conectar();
  caio.enviar({ type: 'convite', alvo: 'duda' });
  await duda.esperar('convite');
  await duda.esperar('conviteFim', m => m.motivo === 'expirado', 4000);
  await caio.esperar('aviso', m => /expirou/.test(m.mensagem));
  duda.enviar({ type: 'conviteResposta', aceito: true });
  await duda.naoRecebe('time', 400, m => m.timeId);
  assert(true, 'convite expira (30 s em produção) e aceite tardio não forma time');

  // aceite forma time; convidar mais gente enche até 4
  await sleep(400); // cooldown Ana->Bia passa
  ana.enviar({ type: 'convite', alvo: 'bia' });
  await bia.esperar('convite');
  bia.enviar({ type: 'conviteResposta', aceito: true });
  msg = await ana.esperar('time', m => m.membros.length === 2);
  const timeId = msg.timeId;
  msg = await bia.esperar('time', m => m.membros.length === 2);
  assert(msg.timeId === timeId, 'aceite forma o mesmo time pros dois');

  ana.enviar({ type: 'convite', alvo: 'caio' });
  await caio.esperar('convite');
  caio.enviar({ type: 'conviteResposta', aceito: true });
  await ana.esperar('time', m => m.membros.length === 3);
  ana.enviar({ type: 'convite', alvo: 'duda' });
  await duda.esperar('convite');
  duda.enviar({ type: 'conviteResposta', aceito: true });
  msg = await ana.esperar('time', m => m.membros.length === 4);
  assert(msg.membros.length === 4, 'time cheio com 4 recrutas');

  // o quinto não entra: nem sendo convidado, nem convidando membro do time
  const enzo = new Cliente(PORTA, 'Enzo', sessoes.Enzo); await enzo.conectar();
  ana.enviar({ type: 'convite', alvo: 'enzo' });
  await ana.esperar('aviso', m => /cheio/.test(m.mensagem));
  await enzo.naoRecebe('convite', 300);
  enzo.enviar({ type: 'convite', alvo: 'ana' });
  await enzo.esperar('aviso', m => /cheio/.test(m.mensagem));
  assert(true, 'time cheio (4/4) recusa o quinto dos dois lados');

  const saude = await (await fetch(`http://127.0.0.1:${PORTA}/saude`)).json();
  assert(saude.jogadores === 5 && saude.times === 1, '/saude conta jogadores e times online');

  // desconectar sai do time
  duda.fechar();
  msg = await ana.esperar('time', m => m.membros.length === 3);
  assert(!msg.membros.some(m => m.token === 'duda'), 'desconectar sai do time');

  // sair do time libera vaga; sobrando um, o time se desfaz
  caio.enviar({ type: 'sairTime' });
  msg = await caio.esperar('time', m => m.timeId === null);
  await ana.esperar('time', m => m.membros.length === 2);
  assert(true, 'sair do time funciona');
  bia.enviar({ type: 'sairTime' });
  await ana.esperar('time', m => m.timeId === null);
  assert(true, 'sobrou um só: time se desfaz');

  for (const c of [ana, bia, caio, enzo]) c.fechar();
  await sleep(200);
  await srv.parar();
  srv.limpar();
  console.log('\nPresença + time: OK');
})().catch(async e => { console.error(e); await srv.parar('SIGKILL').catch(() => {}); srv.limpar(); process.exit(1); });
