'use strict';
/* Sincronização global <-> local (Caio, 2026-12-20): mesma conta entra
 * no local e o progresso vem; ganhar no local volta pro global; mudou
 * nos dois = conflito sem duplicar (vale o global, local arquivado). */
const path = require('path');
const Database = require('better-sqlite3');
const { subirServidor, assert, pedir } = require('./ajuda');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const G = 18141, L = 18142;
const perfil = ouro => ({ 'rpg-masmorras-conta-v1': JSON.stringify({ ouro }) });

(async () => {
  const global = subirServidor(G, { SERVIDOR_GLOBAL: '0', DESCOBERTA: '0' });
  const local = subirServidor(L, {
    SERVIDOR_GLOBAL: 'http://127.0.0.1:' + G,
    SYNC_DEBOUNCE_MS: '200', DESCOBERTA: '0' });
  try {
    await global.iniciar(); await local.iniciar();
    const cad = await pedir(G, 'POST', '/api/cadastro',
      { corpo: { username: 'SyncTeste', password: 'senha-sync' } });
    assert(cad.status === 201, 'conta criada no global');
    await pedir(G, 'PUT', '/api/perfil',
      { session: cad.dados.session, corpo: { perfil: perfil(100) } });

    // entra no local com a mesma conta: importa sozinho
    const loginLocal = await pedir(L, 'POST', '/api/login',
      { corpo: { username: 'SyncTeste', password: 'senha-sync' } });
    assert(loginLocal.status === 200 && loginLocal.dados.session,
      'mesma conta entra no local sem cadastro novo');
    assert(loginLocal.dados.sincronizacao.ligado === true,
      'conta ligada ao global');
    const perfilLocal = await pedir(L, 'GET', '/api/perfil',
      { session: loginLocal.dados.session });
    assert(JSON.parse(perfilLocal.dados.perfil['rpg-masmorras-conta-v1']).ouro === 100,
      'progresso do global veio pro local');

    // senha errada no local não importa nem entra
    const errado = await pedir(L, 'POST', '/api/login',
      { corpo: { username: 'OutroSync', password: 'senha-errada' } });
    assert(errado.status === 401, 'conta inexistente nos dois não entra');

    // ganhou no local: volta pro global sozinho
    await pedir(L, 'PUT', '/api/perfil',
      { session: loginLocal.dados.session, corpo: { perfil: perfil(250) } });
    await sleep(1200);
    const perfilGlobal = await pedir(G, 'GET', '/api/perfil',
      { session: cad.dados.session });
    assert(JSON.parse(perfilGlobal.dados.perfil['rpg-masmorras-conta-v1']).ouro === 250,
      'ganho no local voltou pro global');

    // mudou nos dois desde a base: conflito, vale o global, sem duplicar
    await pedir(G, 'PUT', '/api/perfil',
      { session: cad.dados.session, corpo: { perfil: perfil(300) } });
    await pedir(L, 'PUT', '/api/perfil',
      { session: loginLocal.dados.session, corpo: { perfil: perfil(999) } });
    await sleep(1200);
    const depoisGlobal = await pedir(G, 'GET', '/api/perfil',
      { session: cad.dados.session });
    assert(JSON.parse(depoisGlobal.dados.perfil['rpg-masmorras-conta-v1']).ouro === 300,
      'conflito não sobrescreve o global (nada de duplicar)');
    const depoisLocal = await pedir(L, 'GET', '/api/perfil',
      { session: loginLocal.dados.session });
    assert(JSON.parse(depoisLocal.dados.perfil['rpg-masmorras-conta-v1']).ouro === 300,
      'local adota o global no conflito');
    const relogin = await pedir(L, 'POST', '/api/login',
      { corpo: { username: 'SyncTeste', password: 'senha-sync' } });
    assert(/mudou no servidor do jogo/.test(
      relogin.dados.sincronizacao.aviso || ''),
      'jogador é avisado do conflito no login');

    // token de sync: CAS direto e escopo da própria conta
    const autorizar = await pedir(G, 'POST', '/api/sync/autorizar',
      { session: cad.dados.session, corpo: {} });
    assert(autorizar.dados.token, 'global emite token de sync');
    const cas = await pedir(G, 'PUT', '/api/sync/perfil',
      { session: autorizar.dados.token,
        corpo: { perfil: perfil(1), baseHash: 'hash-velho' } });
    assert(cas.status === 409, 'PUT sync com base velha toma 409');
    const semToken = await pedir(G, 'GET', '/api/sync/perfil',
      { session: 'token-inventado' });
    assert(semToken.status === 401, 'token inventado não lê perfil');

    // regressão catastrófica (Caio, 2026-12-22): perfil grande de verdade
    // não cai pra um minúsculo mesmo com o CAS batendo — bug real que
    // derrubou uma conta de nível 448 pra nível 1 sem deixar rastro
    const perfilGrande = ouro => ({ 'rpg-masmorras-conta-v1':
      JSON.stringify({ ouro, recheio: 'x'.repeat(1200) }) });
    await pedir(G, 'PUT', '/api/perfil',
      { session: cad.dados.session, corpo: { perfil: perfilGrande(500) } });
    const antesRegressao = await pedir(G, 'GET', '/api/sync/perfil',
      { session: autorizar.dados.token });
    const regressao = await pedir(G, 'PUT', '/api/sync/perfil',
      { session: autorizar.dados.token,
        corpo: { perfil: perfil(1), baseHash: antesRegressao.dados.hash } });
    assert(regressao.status === 409 && regressao.dados.erro === 'regressao-suspeita',
      'PUT com regressão catastrófica é recusado mesmo com CAS batendo');
    const depoisRegressao = await pedir(G, 'GET', '/api/sync/perfil',
      { session: autorizar.dados.token });
    assert(JSON.parse(depoisRegressao.dados.perfil['rpg-masmorras-conta-v1']).ouro === 500,
      'perfil grande continua intacto depois da recusa');

    // buraco no arquivamento (achado 2026-12-22): PUT /api/sync/perfil só
    // arquivava em `legados` quando o perfil ATUAL já estava no formato
    // novo (perfilDaConta devolve null pro formato antigo do servidor) —
    // conta que ainda guardava progresso em formato antigo perdia esse
    // save pra sempre na primeira sincronização, sem nenhuma cópia.
    const dbArquivo = path.join(global.dir, 'rpg.db');
    const dbDireto = new Database(dbArquivo);
    try {
      dbDireto.prepare('UPDATE contas SET progresso = ? WHERE username_key = ?')
        .run(JSON.stringify({ nivel: 7, ouro: 777 }), 'syncteste');
    } finally { dbDireto.close(); }
    const antesFormatoAntigo = await pedir(G, 'GET', '/api/sync/perfil',
      { session: autorizar.dados.token });
    assert(antesFormatoAntigo.dados.perfil === null,
      'formato antigo não normaliza (perfilDaConta devolve null pra ele)');
    const putSobreFormatoAntigo = await pedir(G, 'PUT', '/api/sync/perfil',
      { session: autorizar.dados.token,
        corpo: { perfil: perfil(42), baseHash: antesFormatoAntigo.dados.hash } });
    assert(putSobreFormatoAntigo.status === 200,
      'PUT sync aceita sobrescrever o formato antigo');
    const dbConfere = new Database(dbArquivo, { readonly: true });
    let legadoFormatoAntigo;
    try {
      legadoFormatoAntigo = dbConfere.prepare(
        "SELECT perfil FROM legados WHERE token LIKE 'sync-perfil-sobrescrito:syncteste:%' " +
        'ORDER BY token DESC LIMIT 1').get();
    } finally { dbConfere.close(); }
    assert(legadoFormatoAntigo, 'formato antigo foi arquivado em legados antes da sobrescrita');
    assert(JSON.parse(legadoFormatoAntigo.perfil).ouro === 777,
      'cópia arquivada é o progresso antigo de verdade (não um objeto vazio)');

    console.log('sincronizacao: tudo verde');
  } finally {
    await global.parar().catch(() => {}); await local.parar().catch(() => {});
    global.limpar(); local.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
