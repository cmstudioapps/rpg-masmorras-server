'use strict';
/* Tropa guardável + cinema replicado (Caio, 2026-12-20): guardar/
 * chamar a tropa é momento de todo mundo. No servidor, a acao 'tropa'
 * atravessa no lobby (como visual/magia, só desenho) e na instância
 * pelo relay normal; fora disso continua recusada. */
const { assert, sleep, subirServidor, cadastrar, Cliente } = require('./ajuda');

const PORTA = 18115;
const srv = subirServidor(PORTA);

(async () => {
  await srv.iniciar();
  const sessoes = {};
  for (const nome of ['Ana', 'Bia', 'Caio']) sessoes[nome] = await cadastrar(PORTA, nome);

  const ana = new Cliente(PORTA, 'Ana', sessoes.Ana);
  await ana.conectar({ x: 100, y: 200, ambiente: 'lobby' });
  const bia = new Cliente(PORTA, 'Bia', sessoes.Bia);
  await bia.conectar({ x: 300, y: 250, ambiente: 'lobby' });
  const caio = new Cliente(PORTA, 'Caio', sessoes.Caio);
  await caio.conectar({ x: 100, y: 200, ambiente: 'lobby' });
  caio.enviar({ type: 'portal', destino: 'gladiador' });
  await caio.esperar('entrouInstancia');
  await sleep(300);
  ana.limparBuffer(); bia.limparBuffer(); caio.limparBuffer();

  // chamar a tropa no lobby chega pra quem tá no lobby, carimbado
  ana.enviar({ type: 'acao', acao: 'tropa',
    dados: { cena: 'lobby', sala: 0, x: 100, y: 200, chamando: true } });
  let msg = await bia.esperar('acao', m => m.acao === 'tropa');
  assert(msg.de === 'ana' && msg.nome === 'Ana' && !msg.instanciaId &&
    msg.dados.chamando === true && msg.dados.x === 100,
    'momento da tropa no lobby chega carimbado pra quem tá no lobby');
  await caio.naoRecebe('acao', 350); // não vaza pra masmorra
  await ana.naoRecebe('acao', 100); // quem fez não recebe a própria cópia

  // guardar idem, com chamando:false
  ana.enviar({ type: 'acao', acao: 'tropa',
    dados: { cena: 'lobby', sala: 0, x: 100, y: 200, chamando: false } });
  msg = await bia.esperar('acao', m => m.acao === 'tropa');
  assert(msg.dados.chamando === false, 'guardar a tropa também atravessa no lobby');

  // cena de masmorra disfarçada fora de instância continua recusada
  bia.limparBuffer();
  ana.enviar({ type: 'acao', acao: 'tropa',
    dados: { cena: 'arena', sala: 0, x: 100, y: 200, chamando: true } });
  msg = await ana.esperar('erro', m => m.codigo === 'sem_instancia');
  assert(!!msg, 'tropa com cena de masmorra fora de instância é recusada');
  await bia.naoRecebe('acao', 300);

  ana.fechar(); bia.fechar(); caio.fechar();
  await srv.parar();
  srv.limpar();
  console.log('tropa-guardada: tudo verde');
})().catch(async e => {
  console.error(e);
  try { await srv.parar(); } catch {}
  process.exit(1);
});
