'use strict';
/* Login lembrado (Caio, 2026-12-20): "a rota lembrar do login sempre
 * se o usuario for pra mesma rede com os amigos". A sessão mora no
 * banco (só o hash), sobrevive a restart do servidor, renova com o
 * uso e "Sair" revoga de verdade. */
const { subirServidor, assert, pedir, sleep } = require('./ajuda');
const Database = require('better-sqlite3');
const path = require('path');
const P = 18161;

(async () => {
  const srv = subirServidor(P, { SERVIDOR_GLOBAL: '0', DESCOBERTA: '0',
    RPG_SESSAO_MS: '4000' }); // validade curta só pro teste da janela
  try {
    await srv.iniciar();
    const cad = await pedir(P, 'POST', '/api/cadastro',
      { corpo: { username: 'LembraTeste', password: 'senha-lembra' } });
    assert(cad.status === 201 && cad.dados.session, 'conta criada, sessão emitida');
    assert(cad.dados.expiraEm > Date.now(), 'resposta traz a validade da sessão');
    const sessao = cad.dados.session;

    const eu1 = await pedir(P, 'GET', '/api/eu', { session: sessao });
    assert(eu1.status === 200 && eu1.dados.username === 'LembraTeste',
      'sessão vale logo depois do cadastro');

    // no banco fica só o hash, nunca o token puro
    const db = new Database(path.join(srv.dir, 'rpg.db'), { readonly: true });
    const linhas = db.prepare('SELECT * FROM sessoes').all();
    db.close();
    assert(linhas.length === 1 && linhas[0].token_hash !== sessao &&
      !JSON.stringify(linhas).includes(sessao),
      'banco guarda só o hash da sessão, não o token');

    // restart do servidor NÃO desloga (era o bug: sessão em memória)
    await srv.parar();
    await srv.iniciar();
    const eu2 = await pedir(P, 'GET', '/api/eu', { session: sessao });
    assert(eu2.status === 200, 'depois do restart continua logado, sem senha');

    // janela deslizante: usar perto do fim renova a validade
    await sleep(2900); // faltam ~1,1s dos 4s; renova quando falta < 1/3
    const eu3 = await pedir(P, 'GET', '/api/eu', { session: sessao });
    assert(eu3.status === 200 && eu3.dados.expiraEm > eu1.dados.expiraEm,
      'usar a sessão renova a validade (janela deslizante)');
    await sleep(1600); // passaria da validade original, mas renovou
    const eu4 = await pedir(P, 'GET', '/api/eu', { session: sessao });
    assert(eu4.status === 200, 'sessão renovada segue viva além do prazo original');

    // token inventado não entra
    const falso = await pedir(P, 'GET', '/api/eu', { session: 'f'.repeat(64) });
    assert(falso.status === 401, 'token inventado toma 401');

    // sair revoga de verdade: mesmo token não vale mais, nem após restart
    const sair = await pedir(P, 'POST', '/api/logout',
      { session: sessao, corpo: {} });
    assert(sair.status === 200, 'logout responde ok');
    const eu5 = await pedir(P, 'GET', '/api/eu', { session: sessao });
    assert(eu5.status === 401, 'depois de sair, o token não vale mais');
    await srv.parar();
    await srv.iniciar();
    const eu6 = await pedir(P, 'GET', '/api/eu', { session: sessao });
    assert(eu6.status === 401, 'revogação sobrevive ao restart');

    // login de novo emite sessão nova e válida
    const login = await pedir(P, 'POST', '/api/login',
      { corpo: { username: 'LembraTeste', password: 'senha-lembra' } });
    assert(login.status === 200 && login.dados.session &&
      login.dados.session !== sessao, 'login novo emite sessão nova');
    const eu7 = await pedir(P, 'GET', '/api/eu',
      { session: login.dados.session });
    assert(eu7.status === 200, 'sessão nova vale');

    console.log('sessao-lembrada: tudo verde');
  } finally {
    await srv.parar().catch(() => {});
    srv.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
