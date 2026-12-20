'use strict';
/* Portal + instância + relay do host: portal puxa o time do lobby pra mesma
 * instância (destino+seed), snapshot/drop/inimigoMorto só do host, dano do
 * membro vai pro host, ação/morte/respawn pros membros, nada vaza pra quem
 * está fora, migração de host, rejoin na mesma ida, limites de tamanho/ritmo. */
const { assert, sleep, subirServidor, cadastrar, Cliente } = require('./ajuda');

const PORTA = 18105;
const srv = subirServidor(PORTA);

async function formarTime(lider, ...membros) {
  for (const m of membros) {
    lider.enviar({ type: 'convite', alvo: m.nome.toLowerCase() });
    await m.esperar('convite');
    m.enviar({ type: 'conviteResposta', aceito: true });
    await lider.esperar('time', t => t.membros.some(x => x.token === m.nome.toLowerCase()));
  }
}

(async () => {
  await srv.iniciar();
  const clientes = {};
  for (const nome of ['Ana', 'Bia', 'Enzo', 'Caio', 'Duda', 'Fabio']) {
    clientes[nome] = new Cliente(PORTA, nome, await cadastrar(PORTA, nome));
    await clientes[nome].conectar();
  }
  const { Ana: ana, Bia: bia, Enzo: enzo, Caio: caio, Duda: duda, Fabio: fabio } = clientes;
  await formarTime(ana, bia, enzo);

  // solo entra na própria instância
  duda.enviar({ type: 'portal', destino: 'dragao' });
  const instDuda = await duda.esperar('entrouInstancia');
  assert(instDuda.voceHost && instDuda.destino === 'dragao' && typeof instDuda.seed === 'number',
    'solo entra como host da própria instância, com seed');

  // portal puxa o time do lobby pra mesma instância
  ana.enviar({ type: 'portal', destino: 'gladiador' });
  const instAna = await ana.esperar('entrouInstancia');
  const instBia = await bia.esperar('entrouInstancia');
  const instEnzo = await enzo.esperar('entrouInstancia');
  assert(instAna.voceHost && instAna.puxadoPor === null, 'quem usa o portal vira host');
  assert(instBia.instanciaId === instAna.instanciaId && instEnzo.instanciaId === instAna.instanciaId
    && instBia.seed === instAna.seed && instEnzo.seed === instAna.seed,
    'time puxado pra MESMA instância, com a mesma seed');
  assert(instBia.puxadoPor === 'ana' && !instBia.voceHost, 'puxado sabe quem puxou e não é host');
  await caio.naoRecebe('entrouInstancia', 400);
  assert(true, 'quem está solo no lobby não é puxado');
  await caio.esperar('presenca', m => m.removidos.includes('ana'));
  assert(true, 'lobby para de ver quem entrou na masmorra (removidos)');
  await ana.esperar('presenca', m => m.jogadores.some(j => j.token === 'bia' && j.sala === 'masmorra:gladiador'));
  assert(true, 'dentro da instância, membros se veem com a sala da masmorra');

  // snapshot: só o host transmite; só membros recebem
  bia.enviar({ type: 'snapshot', tick: 1, inimigos: [], boss: null });
  await bia.esperar('erro', m => m.codigo === 'nao_host');
  await ana.naoRecebe('snapshot', 350);
  assert(true, 'snapshot de quem não é host é recusado');
  ana.enviar({ type: 'snapshot', tick: 2, inimigos: [{ id: 'e1', x: 10, y: 20, hp: 30 }],
    boss: { id: 'gladiador', hp: 900 } });
  let msg = await bia.esperar('snapshot', m => m.tick === 2);
  assert(msg.de === 'ana' && msg.boss.hp === 900 && msg.inimigos[0].id === 'e1',
    'snapshot do host chega pros membros (inimigos + boss)');
  await enzo.esperar('snapshot', m => m.tick === 2);
  await caio.naoRecebe('snapshot', 350);
  await duda.naoRecebe('snapshot', 200);
  assert(true, 'snapshot não vaza pra lobby nem pra outra instância');

  // dano: membro -> host; host -> membros
  bia.enviar({ type: 'dano', alvoId: 'e1', quantidade: 25, dados: { arma: 'espada' } });
  msg = await ana.esperar('dano', m => m.de === 'bia');
  assert(msg.alvoId === 'e1' && msg.quantidade === 25, 'dano do membro chega no host');
  await enzo.naoRecebe('dano', 300, m => m.de === 'bia');
  ana.enviar({ type: 'dano', alvoId: 'bia', quantidade: 10 });
  await bia.esperar('dano', m => m.de === 'ana' && m.quantidade === 10);
  assert(true, 'dano do host chega pros membros');

  // ação pros membros; drop/inimigoMorto só do host; evento genérico
  enzo.enviar({ type: 'acao', acao: 'magia', dados: { magia: 'bola_fogo', x: 1, y: 2 } });
  await ana.esperar('acao', m => m.de === 'enzo' && m.acao === 'magia');
  await bia.esperar('acao', m => m.de === 'enzo');
  ana.enviar({ type: 'drop', drop: { item: 'ferro', x: 5, y: 6 } });
  msg = await bia.esperar('drop');
  assert(msg.drop.item === 'ferro', 'drop do host chega pros membros');
  bia.enviar({ type: 'drop', drop: { item: 'ouro' } });
  await bia.esperar('erro', m => m.codigo === 'nao_host');
  ana.enviar({ type: 'inimigoMorto', inimigoId: 'e1', dados: { xp: 14 } });
  await enzo.esperar('inimigoMorto', m => m.inimigoId === 'e1');
  bia.enviar({ type: 'evento', evento: 'pegarDrop', para: 'host', dados: { id: 'd1' } });
  await ana.esperar('evento', m => m.evento === 'pegarDrop' && m.de === 'bia');
  await enzo.naoRecebe('evento', 300, m => m.evento === 'pegarDrop');
  ana.enviar({ type: 'evento', evento: 'salaLimpa', dados: { sala: 1 } });
  await bia.esperar('evento', m => m.evento === 'salaLimpa');
  assert(true, 'relay de ação/drop/inimigoMorto/evento só dentro da instância');

  // quem está fora não injeta relay; host de outra instância não vaza pra cá
  caio.enviar({ type: 'dano', alvoId: 'e1', quantidade: 999 });
  await caio.esperar('erro', m => m.codigo === 'sem_instancia');
  duda.enviar({ type: 'snapshot', tick: 99, inimigos: [], boss: null });
  await ana.naoRecebe('snapshot', 350, m => m.tick === 99);
  assert(true, 'relay de fora da instância é recusado e não vaza entre instâncias');

  // morte/respawn individuais com relay + presença
  bia.enviar({ type: 'morte', dados: { causa: 'espinhos' } });
  await ana.esperar('morte', m => m.de === 'bia');
  await ana.esperar('presenca', m => m.jogadores.some(j => j.token === 'bia' && j.morto === true));
  bia.enviar({ type: 'respawn', x: 50, y: 60 });
  msg = await ana.esperar('respawn', m => m.de === 'bia');
  assert(msg.x === 50 && msg.y === 60, 'respawn individual chega pros membros');
  await ana.esperar('presenca', m => m.jogadores.some(j => j.token === 'bia' && j.morto === false));

  // migração de host: Ana sai, Bia (membro mais antigo) assume e transmite
  ana.enviar({ type: 'sairInstancia' });
  await ana.esperar('saiuInstancia');
  msg = await bia.esperar('host');
  assert(msg.hostToken === 'bia' && msg.voceHost === true, 'host saiu: membro mais antigo assume');
  await enzo.esperar('host', m => m.hostToken === 'bia' && m.voceHost === false);
  bia.enviar({ type: 'snapshot', tick: 3, inimigos: [], boss: null });
  await enzo.esperar('snapshot', m => m.tick === 3 && m.de === 'bia');
  await ana.naoRecebe('snapshot', 350, m => m.tick === 3);
  assert(true, 'novo host transmite; quem voltou ao lobby não recebe mais');

  // rejoin: portal do mesmo destino cai na mesma ida do time
  ana.enviar({ type: 'portal', destino: 'gladiador' });
  const rejoin = await ana.esperar('entrouInstancia');
  assert(rejoin.instanciaId === instAna.instanciaId && rejoin.seed === instAna.seed && !rejoin.voceHost,
    'rejoin pelo portal cai na mesma instância/seed do time');
  await bia.esperar('membroEntrou', m => m.token === 'ana');

  // todo mundo sai: instância morre; próximo portal é ida nova
  for (const c of [bia, enzo, ana]) { c.enviar({ type: 'sairInstancia' }); await c.esperar('saiuInstancia'); }
  duda.enviar({ type: 'sairInstancia' }); await duda.esperar('saiuInstancia');
  ana.enviar({ type: 'portal', destino: 'gladiador' });
  const novaIda = await ana.esperar('entrouInstancia');
  assert(novaIda.instanciaId !== instAna.instanciaId, 'instância vazia é encerrada; portal abre ida nova');
  await bia.esperar('entrouInstancia', m => m.instanciaId === novaIda.instanciaId);
  for (const c of [ana, bia, enzo]) { c.enviar({ type: 'sairInstancia' }); await c.esperar('saiuInstancia'); }

  // biblioteca pelo portal + validações de destino/estado/tamanho
  caio.enviar({ type: 'portal', destino: 'narnia' });
  await caio.esperar('erro', m => m.codigo === 'destino_invalido');
  caio.enviar({ type: 'portal', destino: 'biblioteca' });
  msg = await caio.esperar('entrouInstancia');
  assert(msg.destino === 'biblioteca' && msg.voceHost, 'biblioteca também é instância pelo portal');
  caio.enviar({ type: 'portal', destino: 'dragao' });
  await caio.esperar('erro', m => m.codigo === 'ja_em_instancia');
  caio.enviar({ type: 'evento', evento: 'grande', dados: { texto: 'x'.repeat(20 * 1024) } });
  await caio.esperar('erro', m => m.codigo === 'tamanho');
  assert(true, 'destino inválido, portal repetido e payload grande são recusados');
  caio.enviar({ type: 'sairInstancia' }); await caio.esperar('saiuInstancia');

  // rate limit por conexão: flood de ping é descartado com erro claro
  for (let i = 0; i < 250; i++) fabio.enviar({ type: 'ping', t: i });
  await fabio.esperar('erro', m => m.codigo === 'limite', 4000);
  assert(true, 'rate limit por conexão descarta o excesso com erro "limite"');

  for (const c of Object.values(clientes)) c.fechar();
  await sleep(200);
  await srv.parar();
  srv.limpar();
  console.log('\nPortal + relay: OK');
})().catch(async e => { console.error(e); await srv.parar('SIGKILL').catch(() => {}); srv.limpar(); process.exit(1); });
