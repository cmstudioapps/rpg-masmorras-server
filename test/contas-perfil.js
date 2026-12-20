'use strict';
/* Contas + perfil: validação, cadastro/login/logout, /api/eu, perfil
 * (GET null -> PUT -> GET), isolamento entre contas, limites de tamanho/forma
 * e persistência atravessando restart do servidor. */
const { assert, subirServidor, pedir } = require('./ajuda');

const PORTA = 18101;
const srv = subirServidor(PORTA);

(async () => {
  const saude = await srv.iniciar();
  assert(saude.ok === true && saude.servico === 'rpg-masmorras-online'
    && saude.jogadores === 0 && saude.times === 0 && typeof saude.uptime === 'number',
    '/saude com ok/servico/jogadores/times/uptime');

  const home = await pedir(PORTA, 'GET', '/');
  assert(home.status === 200 && home.texto.includes('RPG de'), 'GET / serve o public/index.html');
  assert((await pedir(PORTA, 'GET', '/nao-existe.txt')).status === 404, 'arquivo inexistente = 404');
  assert((await pedir(PORTA, 'GET', '/../server.js')).status !== 200, 'path traversal não vaza o server.js');

  // validação de credenciais (erros PT-BR claros)
  let r = await pedir(PORTA, 'POST', '/api/cadastro', { corpo: { username: 'ab', password: 'senha-ok' } });
  assert(r.status === 400 && /usuário/i.test(r.dados.erro), 'usuário curto recusado');
  r = await pedir(PORTA, 'POST', '/api/cadastro', { corpo: { username: 'com espaço', password: 'senha-ok' } });
  assert(r.status === 400, 'usuário com espaço recusado');
  r = await pedir(PORTA, 'POST', '/api/cadastro', { corpo: { username: 'Valido_1', password: '123' } });
  assert(r.status === 400 && /[Ss]enha/.test(r.dados.erro), 'senha curta recusada');

  r = await pedir(PORTA, 'POST', '/api/cadastro', { corpo: { username: 'Caio', password: 'senha-do-caio' } });
  assert(r.status === 201 && r.dados.ok && r.dados.username === 'Caio' && r.dados.session, 'cadastro ok com sessão');
  const sessaoCaio = r.dados.session;

  r = await pedir(PORTA, 'POST', '/api/cadastro', { corpo: { username: 'CAIO', password: 'outra-senha' } });
  assert(r.status === 409, 'cadastro duplicado (sem diferenciar caixa) = 409');

  r = await pedir(PORTA, 'POST', '/api/login', { corpo: { username: 'Caio', password: 'senha-errada' } });
  assert(r.status === 401 && /incorretos/.test(r.dados.erro), 'login com senha errada = 401');
  r = await pedir(PORTA, 'POST', '/api/login', { corpo: { username: 'Ninguem', password: 'senha-qualquer' } });
  assert(r.status === 401, 'login de usuário inexistente = 401 (não vaza quem tem conta)');
  r = await pedir(PORTA, 'POST', '/api/login', { corpo: { username: 'cAiO', password: 'senha-do-caio' } });
  assert(r.status === 200 && r.dados.username === 'Caio' && r.dados.session, 'login ok sem diferenciar caixa');
  const sessaoLogin = r.dados.session;

  r = await pedir(PORTA, 'GET', '/api/eu', { session: sessaoLogin });
  assert(r.status === 200 && r.dados.username === 'Caio', '/api/eu com token válido');
  assert((await pedir(PORTA, 'GET', '/api/eu')).status === 401, '/api/eu sem token = 401');
  assert((await pedir(PORTA, 'GET', '/api/eu', { session: 'token-falso' })).status === 401, '/api/eu com token falso = 401');

  // perfil: começa null, PUT guarda as chaves do localStorage, GET devolve igual
  r = await pedir(PORTA, 'GET', '/api/perfil', { session: sessaoCaio });
  assert(r.status === 200 && r.dados.perfil === null, 'perfil novo = null');
  assert((await pedir(PORTA, 'GET', '/api/perfil')).status === 401, 'perfil sem login = 401');

  const perfil = { 'rpg-save': '{"ouro":350,"nivel":7}', 'rpg-config': '{"som":true}', 'rpg-intro': 'vista' };
  r = await pedir(PORTA, 'PUT', '/api/perfil', { session: sessaoCaio, corpo: { perfil } });
  assert(r.status === 200 && r.dados.ok && r.dados.atualizadoEm, 'PUT /api/perfil ok');
  r = await pedir(PORTA, 'GET', '/api/perfil', { session: sessaoCaio });
  assert(JSON.stringify(r.dados.perfil) === JSON.stringify(perfil), 'GET /api/perfil devolve o que foi salvo');

  // validação de forma e tamanho
  r = await pedir(PORTA, 'PUT', '/api/perfil', { session: sessaoCaio, corpo: { perfil: { chave: 42 } } });
  assert(r.status === 400 && /texto/.test(r.dados.erro), 'valor não-string recusado');
  r = await pedir(PORTA, 'PUT', '/api/perfil', { session: sessaoCaio, corpo: { perfil: ['a', 'b'] } });
  assert(r.status === 400, 'perfil como lista recusado');
  r = await pedir(PORTA, 'PUT', '/api/perfil', { session: sessaoCaio, corpo: {} });
  assert(r.status === 400, 'PUT sem campo perfil recusado');
  r = await pedir(PORTA, 'PUT', '/api/perfil',
    { session: sessaoCaio, corpo: { perfil: { gigante: 'x'.repeat(600 * 1024) } } });
  assert(r.status === 413, 'perfil acima de 512 KB = 413');
  r = await pedir(PORTA, 'GET', '/api/perfil', { session: sessaoCaio });
  assert(r.dados.perfil['rpg-save'] === perfil['rpg-save'], 'PUT recusado não apagou o progresso salvo');

  // isolamento: outra conta não vê nem sobrescreve o perfil do Caio
  r = await pedir(PORTA, 'POST', '/api/cadastro', { corpo: { username: 'Bia', password: 'senha-da-bia' } });
  const sessaoBia = r.dados.session;
  r = await pedir(PORTA, 'GET', '/api/perfil', { session: sessaoBia });
  assert(r.dados.perfil === null, 'perfil da Bia começa null (isolado do Caio)');
  await pedir(PORTA, 'PUT', '/api/perfil', { session: sessaoBia, corpo: { perfil: { 'rpg-save': '{"ouro":1}' } } });
  r = await pedir(PORTA, 'GET', '/api/perfil', { session: sessaoCaio });
  assert(r.dados.perfil['rpg-save'] === perfil['rpg-save'], 'PUT da Bia não tocou o perfil do Caio');

  // logout invalida a sessão
  r = await pedir(PORTA, 'POST', '/api/logout', { session: sessaoLogin, corpo: {} });
  assert(r.status === 200 && r.dados.ok, 'logout ok');
  assert((await pedir(PORTA, 'GET', '/api/eu', { session: sessaoLogin })).status === 401,
    'sessão do logout não vale mais');

  // restart: conta, progresso E sessão sobrevivem (login lembrado,
  // Caio 2026-12-20 — sessão mora no banco, não na memória)
  const parada = await srv.parar('SIGTERM');
  assert(parada.code === 0, 'SIGTERM encerra limpo (código 0)');
  await srv.iniciar();
  assert((await pedir(PORTA, 'GET', '/api/eu', { session: sessaoCaio })).status === 200,
    'após restart a sessão continua valendo (login lembrado)');
  assert((await pedir(PORTA, 'GET', '/api/eu', { session: sessaoLogin })).status === 401,
    'sessão encerrada no logout continua revogada após restart');
  r = await pedir(PORTA, 'POST', '/api/login', { corpo: { username: 'Caio', password: 'senha-do-caio' } });
  assert(r.status === 200, 'login continua funcionando após restart');
  r = await pedir(PORTA, 'GET', '/api/perfil', { session: r.dados.session });
  assert(JSON.stringify(r.dados.perfil) === JSON.stringify(perfil), 'progresso persistiu no restart');

  await srv.parar();
  srv.limpar();
  console.log('\nContas + perfil: OK');
})().catch(async e => { console.error(e); await srv.parar('SIGKILL').catch(() => {}); srv.limpar(); process.exit(1); });
