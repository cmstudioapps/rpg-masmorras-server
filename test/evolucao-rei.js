'use strict';
/* Evolução do Rei Demônio (Caio, 2026-12-20): ele sobe de nível sozinho
 * a cada pessoa que entra no salão dele — time entrando junto conta um
 * passinho por pessoa. Nível persistente no banco (sobrevive a restart,
 * sem tocar nas contas), teto 30, e /api/rei-demonio mostra o nível. */
const path = require('path');
const { assert, sleep, subirServidor, pedir, cadastrar, Cliente } = require('./ajuda');

const PORTA = 18131;
const srv = subirServidor(PORTA);

async function nivelRei() {
  const r = await pedir(PORTA, 'GET', '/api/rei-demonio');
  assert(r.status === 200 && r.dados.ok && r.dados.rei, 'GET /api/rei-demonio responde');
  return r.dados.rei;
}

(async () => {
  await srv.iniciar();
  const ana = new Cliente(PORTA, 'AnaRei', await cadastrar(PORTA, 'AnaRei'));
  const bia = new Cliente(PORTA, 'BiaRei', await cadastrar(PORTA, 'BiaRei'));
  const enzo = new Cliente(PORTA, 'EnzoRei', await cadastrar(PORTA, 'EnzoRei'));
  await ana.conectar(); await bia.conectar(); await enzo.conectar();

  let rei = await nivelRei();
  assert(rei.nivel === 1 && rei.entradas === 0 && rei.nivelMax === 30,
    'Rei começa nível 1, teto 30');

  /* primeira entrada solo: sobe um passinho e a ida já luta contra ele */
  ana.enviar({ type: 'portal', destino: 'demonio' });
  let inst = await ana.esperar('entrouInstancia', m => m.destino === 'demonio');
  assert(inst.reiNivel === 2 && inst.reiSubiu === true,
    'entrar no salão dele evolui o Rei pra nível 2');
  rei = await nivelRei();
  assert(rei.nivel === 2 && rei.entradas === 1, 'banco guardou nível 2 / 1 entrada');

  /* sair e entrar de novo: outro passinho */
  ana.enviar({ type: 'sairInstancia' });
  await sleep(250);
  ana.enviar({ type: 'portal', destino: 'demonio' });
  inst = await ana.esperar('entrouInstancia', m => m.destino === 'demonio');
  assert(inst.reiNivel === 3, 'segunda entrada sobe pra nível 3');
  ana.enviar({ type: 'sairInstancia' });
  await sleep(250);

  /* outra masmorra não evolui o Rei */
  ana.enviar({ type: 'portal', destino: 'gladiador' });
  await ana.esperar('entrouInstancia', m => m.destino === 'gladiador');
  rei = await nivelRei();
  assert(rei.nivel === 3 && rei.entradas === 2, 'gladiador não evolui o Rei');
  ana.enviar({ type: 'sairInstancia' });
  await sleep(250);

  /* time de 3 entrando junto: 3 passinhos (cada pessoa conta) */
  for (const m of [bia, enzo]) {
    ana.enviar({ type: 'convite', alvo: m.nome.toLowerCase() });
    await m.esperar('convite');
    m.enviar({ type: 'conviteResposta', aceito: true });
    await ana.esperar('time', t => t.membros.some(x => x.token === m.nome.toLowerCase()));
  }
  ana.enviar({ type: 'portal', destino: 'demonio' });
  const instAna = await ana.esperar('entrouInstancia', m => m.destino === 'demonio');
  const instBia = await bia.esperar('entrouInstancia', m => m.destino === 'demonio');
  const instEnzo = await enzo.esperar('entrouInstancia', m => m.destino === 'demonio');
  assert(instAna.instanciaId === instBia.instanciaId &&
         instAna.instanciaId === instEnzo.instanciaId,
    'time inteiro na mesma ida do Rei');
  rei = await nivelRei();
  assert(rei.nivel === 6 && rei.entradas === 5,
    `time de 3 subiu 3 passinhos (nível ${rei.nivel}, entradas ${rei.entradas})`);
  assert(instEnzo.reiNivel === 6, 'último a entrar já recebe o nível final 6');
  /* quem entrou primeiro fica sabendo do nível final via membroEntrou */
  const aviso = await ana.esperar('membroEntrou', m => m.reiNivel === 6);
  assert(!!aviso, 'host recebe o nível final quando o time termina de entrar');

  /* restart: nível persiste, contas intactas */
  ana.fechar(); bia.fechar(); enzo.fechar();
  await srv.parar();
  await srv.iniciar();
  rei = await nivelRei();
  assert(rei.nivel === 6 && rei.entradas === 5, 'nível do Rei sobrevive a restart');
  const login = await pedir(PORTA, 'POST', '/api/login',
    { corpo: { username: 'AnaRei', password: 'senha-anarei' } });
  assert(login.status === 200 && login.dados.session, 'contas intactas depois da evolução');

  /* teto: nível 30 não passa, entradas continuam contando */
  await srv.parar();
  const Database = require('better-sqlite3');
  const db = new Database(path.join(srv.dir, 'rpg.db'));
  db.prepare('INSERT INTO meta (chave, valor) VALUES (?, ?) ' +
             'ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor')
    .run('rei_demonio', JSON.stringify({ nivel: 30, entradas: 29 }));
  db.close();
  await srv.iniciar();
  const duda = new Cliente(PORTA, 'DudaRei', await cadastrar(PORTA, 'DudaRei'));
  await duda.conectar();
  duda.enviar({ type: 'portal', destino: 'demonio' });
  inst = await duda.esperar('entrouInstancia', m => m.destino === 'demonio');
  assert(inst.reiNivel === 30 && inst.reiSubiu === false,
    'no teto 30 ele não sobe mais (nunca impossível)');
  rei = await nivelRei();
  assert(rei.nivel === 30 && rei.entradas === 30, 'entradas seguem contando no teto');
  duda.fechar();

  await srv.parar();
  srv.limpar();
  console.log('\nEVOLUÇÃO DO REI OK');
})().catch(async err => {
  console.error(err);
  try { await srv.parar(); } catch {}
  srv.limpar();
  process.exit(1);
});
