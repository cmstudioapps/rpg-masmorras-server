'use strict';
/* Magia/golpe no lobby (Caio, 2026-12-20): o visual lançado no lobby
 * aparece pra quem tá no lobby, sem dano nem colisão. No servidor isso
 * é a exceção do relay: fora de instância/duelo, só acao visual/magia
 * com cena lobby atravessa — e só pra quem está no lobby. Dano e
 * qualquer outro relay continuam recusados fora da masmorra. */
const { assert, sleep, subirServidor, cadastrar, Cliente } = require('./ajuda');

const PORTA = 18114;
const srv = subirServidor(PORTA);

(async () => {
  await srv.iniciar();
  const sessoes = {};
  for (const nome of ['Ana', 'Bia', 'Caio']) sessoes[nome] = await cadastrar(PORTA, nome);

  const ana = new Cliente(PORTA, 'Ana', sessoes.Ana);
  await ana.conectar({ x: 100, y: 200, ambiente: 'lobby' });
  const bia = new Cliente(PORTA, 'Bia', sessoes.Bia);
  await bia.conectar({ x: 300, y: 250, ambiente: 'lobby' });
  // Caio entra numa masmorra: visual do lobby não pode vazar pra lá
  const caio = new Cliente(PORTA, 'Caio', sessoes.Caio);
  await caio.conectar({ x: 100, y: 200, ambiente: 'lobby' });
  caio.enviar({ type: 'portal', destino: 'gladiador' });
  await caio.esperar('entrouInstancia');
  await sleep(300);
  ana.limparBuffer(); bia.limparBuffer(); caio.limparBuffer();

  // magia no lobby chega pra Bia carimbada, sem instanciaId
  ana.enviar({ type: 'acao', acao: 'magia',
    dados: { magia: 'fogo', x: 100, y: 200, cena: 'lobby', sala: 0,
      visuais: { projeteis: [{ kind: 'fogo', x: 128, y: 200, vx: 480, vy: 0 }],
        efeitos: [], meteoros: [] } } });
  let msg = await bia.esperar('acao', m => m.acao === 'magia');
  assert(msg.de === 'ana' && msg.nome === 'Ana' && !msg.instanciaId &&
    msg.dados.cena === 'lobby' && msg.dados.visuais.projeteis[0].kind === 'fogo',
    'magia do lobby chega pra quem tá no lobby, carimbada');
  await caio.naoRecebe('acao', 350);
  await ana.naoRecebe('acao', 100); // quem atirou não recebe a própria cópia

  // visual solto (arco do golpe de arma) idem
  ana.enviar({ type: 'acao', acao: 'visual',
    dados: { cena: 'lobby', sala: 0,
      visuais: { projeteis: [], meteoros: [],
        efeitos: [{ kind: 'slash', x: 100, y: 192, dir: 0 }] } } });
  msg = await bia.esperar('acao', m => m.acao === 'visual');
  assert(msg.dados.visuais.efeitos[0].kind === 'slash',
    'arco do golpe no lobby chega pra quem tá no lobby');

  // dano no lobby continua recusado (visual não vira canal de dano)
  bia.limparBuffer();
  ana.enviar({ type: 'dano', alvoId: 'bia', quantidade: 50, dados: { cena: 'lobby' } });
  msg = await ana.esperar('erro', m => m.codigo === 'sem_instancia');
  assert(!!msg, 'dano fora de instância continua recusado');
  await bia.naoRecebe('dano', 300);

  // ação de masmorra disfarçada (cena errada) não atravessa no lobby
  ana.enviar({ type: 'acao', acao: 'magia',
    dados: { magia: 'fogo', x: 100, y: 200, cena: 'arena', sala: 0 } });
  msg = await ana.esperar('erro', m => m.codigo === 'sem_instancia');
  assert(!!msg, 'magia com cena de masmorra fora de instância é recusada');
  await bia.naoRecebe('acao', 300);

  ana.fechar(); bia.fechar(); caio.fechar();
  await srv.parar();
  srv.limpar();
  console.log('magia-lobby: tudo verde');
})().catch(async e => {
  console.error(e);
  try { await srv.parar(); } catch {}
  process.exit(1);
});
