'use strict';
/* Modo espectador (servidor): host que morre em time passa o bastão pra um
 * membro VIVO na hora; morto não manda relay de combate (snapshot/dano/
 * ação/evento/drop); presença/time marcam morto; sair da instância também
 * prefere vivo; solo morto não muda nada; respawn/sair limpa o morto. */
const { assert, sleep, subirServidor, cadastrar, Cliente } = require('./ajuda');

const PORTA = 18106;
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
  for (const nome of ['Ana', 'Bia', 'Enzo', 'Solo']) {
    clientes[nome] = new Cliente(PORTA, nome, await cadastrar(PORTA, nome));
    await clientes[nome].conectar();
  }
  const { Ana: ana, Bia: bia, Enzo: enzo, Solo: solo } = clientes;
  await formarTime(ana, bia, enzo);

  ana.enviar({ type: 'portal', destino: 'gladiador' });
  const instAna = await ana.esperar('entrouInstancia');
  await bia.esperar('entrouInstancia');
  await enzo.esperar('entrouInstancia');
  assert(instAna.voceHost, 'Ana entra como host do time');

  // host morre em time: bastão vai pra Bia (viva mais antiga), todos sabem
  ana.enviar({ type: 'morte', dados: { cena: 'arena', sala: 0, espectando: true } });
  await bia.esperar('morte', m => m.de === 'ana');
  let msg = await bia.esperar('host');
  assert(msg.hostToken === 'bia' && msg.voceHost === true,
    'host morto espectando: bastão passa pra viva mais antiga (Bia)');
  msg = await ana.esperar('host');
  assert(msg.hostToken === 'bia' && msg.voceHost === false,
    'espectadora recebe o novo host (vira convidada)');
  await enzo.esperar('host', m => m.hostToken === 'bia');
  await bia.esperar('presenca', m => m.jogadores.some(j => j.token === 'ana' && j.morto === true && j.host === false));
  assert(true, 'presença marca Ana morta e sem host');
  msg = await bia.esperar('time', t => t.membros.some(m => m.token === 'ana' && m.morto === true));
  assert(!!msg, 'estado do time marca quem caiu (espectando)');

  // novo host transmite; espectadora recebe snapshot normalmente
  bia.enviar({ type: 'snapshot', tick: 1, inimigos: [], boss: null });
  await ana.esperar('snapshot', m => m.tick === 1 && m.de === 'bia');
  await enzo.esperar('snapshot', m => m.tick === 1);
  assert(true, 'novo host transmite e a espectadora recebe o snapshot');

  // morto não luta da arquibancada: relay de combate é recusado
  for (const tentativa of [
    { type: 'snapshot', tick: 2, inimigos: [], boss: null },
    { type: 'dano', alvoId: 0, quantidade: 50 },
    { type: 'acao', acao: 'magia', dados: { magia: 'fogo' } },
    { type: 'evento', evento: 'salaLimpa', dados: {} },
    { type: 'drop', drop: { item: 'ouro' } },
    { type: 'inimigoMorto', inimigoId: 0 },
  ]) {
    ana.enviar(tentativa);
    await ana.esperar('erro', m => m.codigo === 'morto');
  }
  assert(true, 'espectadora não manda snapshot/dano/ação/evento/drop/inimigoMorto');
  await bia.naoRecebe('dano', 300, m => m.de === 'ana');

  // Bia (host) também morre: bastão vai pro Enzo, último vivo
  bia.enviar({ type: 'morte', dados: { cena: 'arena', sala: 0, espectando: true } });
  await enzo.esperar('morte', m => m.de === 'bia');
  msg = await enzo.esperar('host');
  assert(msg.hostToken === 'enzo' && msg.voceHost === true,
    'segundo host morto: bastão vai pro último vivo (Enzo)');
  enzo.enviar({ type: 'snapshot', tick: 3, inimigos: [], boss: null });
  await ana.esperar('snapshot', m => m.tick === 3);
  await bia.esperar('snapshot', m => m.tick === 3);
  assert(true, 'duas espectadoras recebem o snapshot do último vivo');

  // último vivo morre: ninguém pra assumir, sem erro nem host fantasma
  ana.limparBuffer();
  enzo.enviar({ type: 'morte', dados: { cena: 'arena', sala: 0 } });
  await ana.esperar('morte', m => m.de === 'enzo');
  await ana.naoRecebe('host', 400);
  assert(true, 'time inteiro morto: sem migração de host (não há vivo)');

  // todo mundo volta pro lobby: morto limpa, instância encerra
  for (const c of [ana, bia, enzo]) {
    c.enviar({ type: 'respawn', x: 480, y: 402 });
    c.enviar({ type: 'sairInstancia' });
    await c.esperar('saiuInstancia');
  }
  ana.enviar({ type: 'portal', destino: 'gladiador' });
  const novaIda = await ana.esperar('entrouInstancia');
  assert(novaIda.voceHost && novaIda.instanciaId !== instAna.instanciaId,
    'depois do wipe, portal abre ida nova com host vivo');
  await bia.esperar('entrouInstancia');
  await enzo.esperar('entrouInstancia');

  // sair da instância também prefere vivo: Ana (host) morre -> Bia assume;
  // Bia sai viva -> bastão pula a Ana morta e vai pro Enzo
  ana.enviar({ type: 'morte', dados: { espectando: true } });
  await bia.esperar('host', m => m.hostToken === 'bia');
  enzo.limparBuffer();
  bia.enviar({ type: 'sairInstancia' });
  await bia.esperar('saiuInstancia');
  msg = await enzo.esperar('host', m => m.hostToken === 'enzo');
  assert(msg.voceHost === true,
    'host vivo saiu: bastão pula a espectadora morta e vai pro vivo');
  for (const c of [ana, enzo]) { c.enviar({ type: 'sairInstancia' }); await c.esperar('saiuInstancia'); }

  // solo morto: nada de host/espectador, morte só marca presença
  solo.enviar({ type: 'portal', destino: 'dragao' });
  const instSolo = await solo.esperar('entrouInstancia');
  assert(instSolo.voceHost, 'solo é host da própria instância');
  solo.enviar({ type: 'morte', dados: { cena: 'dragao', sala: 0 } });
  await sleep(350);
  assert(!solo.buffer.some(m => m.type === 'host'), 'solo morto: nenhuma migração de host');
  solo.enviar({ type: 'snapshot', tick: 9, inimigos: [], boss: null });
  await solo.esperar('erro', m => m.codigo === 'morto');
  assert(true, 'solo morto também não transmite snapshot');
  solo.enviar({ type: 'sairInstancia' });
  await solo.esperar('saiuInstancia');

  for (const c of Object.values(clientes)) c.fechar();
  await sleep(200);
  await srv.parar();
  srv.limpar();
  console.log('\nEspectador (servidor): OK');
})().catch(async e => { console.error(e); await srv.parar('SIGKILL').catch(() => {}); srv.limpar(); process.exit(1); });
