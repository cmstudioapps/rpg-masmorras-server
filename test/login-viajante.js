'use strict';
/* Login que viaja junto (Caio, 2026-12-20): trocar de servidor já
 * entra logado, sem digitar senha. Passe de uso único emitido pelo
 * global (ou registrado nele pelo local), resgatado do outro lado. */
const { subirServidor, assert, pedir } = require('./ajuda');
const G = 18151, L = 18152;
const perfil = ouro => ({ 'rpg-masmorras-conta-v1': JSON.stringify({ ouro }) });

(async () => {
  const global = subirServidor(G, { SERVIDOR_GLOBAL: '0', DESCOBERTA: '0' });
  const local = subirServidor(L, {
    SERVIDOR_GLOBAL: 'http://127.0.0.1:' + G,
    SYNC_DEBOUNCE_MS: '200', DESCOBERTA: '0' });
  try {
    await global.iniciar(); await local.iniciar();
    const cad = await pedir(G, 'POST', '/api/cadastro',
      { corpo: { username: 'ViajaTeste', password: 'senha-viaja' } });
    assert(cad.status === 201, 'conta criada no global');
    await pedir(G, 'PUT', '/api/perfil',
      { session: cad.dados.session, corpo: { perfil: perfil(100) } });

    // emitir sem sessão não pode
    const semSessao = await pedir(G, 'POST', '/api/ticket/emitir', { corpo: {} });
    assert(semSessao.status === 401, 'emitir passe sem login toma 401');

    // global -> local: entra sem senha, conta nasce importada
    const emite = await pedir(G, 'POST', '/api/ticket/emitir',
      { session: cad.dados.session, corpo: {} });
    assert(emite.dados.ok && /^[0-9a-f]{64}$/.test(emite.dados.ticket),
      'global emite passe de uso único');
    const entraLocal = await pedir(L, 'POST', '/api/ticket/entrar',
      { corpo: { ticket: emite.dados.ticket, username: 'ViajaTeste' } });
    assert(entraLocal.status === 200 && entraLocal.dados.session &&
      entraLocal.dados.username === 'ViajaTeste',
      'entrou no local sem digitar senha');
    assert(entraLocal.dados.sincronizacao.ligado === true,
      'conta já nasce ligada ao global');
    const perfilLocal = await pedir(L, 'GET', '/api/perfil',
      { session: entraLocal.dados.session });
    assert(JSON.parse(perfilLocal.dados.perfil['rpg-masmorras-conta-v1']).ouro === 100,
      'progresso veio junto no passe');

    // uso único: mesmo passe de novo não entra
    const reuso = await pedir(L, 'POST', '/api/ticket/entrar',
      { corpo: { ticket: emite.dados.ticket, username: 'ViajaTeste' } });
    assert(reuso.status === 401 && /já foi usado ou venceu/.test(reuso.dados.erro),
      'passe reusado toma 401 em português simples');
    const inventado = await pedir(L, 'POST', '/api/ticket/entrar',
      { corpo: { ticket: 'a'.repeat(64), username: 'ViajaTeste' } });
    assert(inventado.status === 401, 'passe inventado não entra');

    // depois do passe, login manual com a senha do global também entra
    const manual = await pedir(L, 'POST', '/api/login',
      { corpo: { username: 'ViajaTeste', password: 'senha-viaja' } });
    assert(manual.status === 200 && manual.dados.session,
      'senha do global entra no local depois do passe');

    // local -> global: local registra o passe, global consome
    const emiteLocal = await pedir(L, 'POST', '/api/ticket/emitir',
      { session: entraLocal.dados.session, corpo: {} });
    assert(emiteLocal.dados.ok && emiteLocal.dados.ticket,
      'local emite passe registrando no global');
    const entraGlobal = await pedir(G, 'POST', '/api/ticket/entrar',
      { corpo: { ticket: emiteLocal.dados.ticket, username: 'ViajaTeste' } });
    assert(entraGlobal.status === 200 && entraGlobal.dados.session,
      'voltou pro global já logado, sem senha');
    const reusoGlobal = await pedir(G, 'POST', '/api/ticket/entrar',
      { corpo: { ticket: emiteLocal.dados.ticket, username: 'ViajaTeste' } });
    assert(reusoGlobal.status === 401, 'passe do local também é uso único');

    // conta local sem ligação com o mesmo nome não é tomada à força,
    // e o passe não queima na recusa
    await pedir(L, 'POST', '/api/cadastro',
      { corpo: { username: 'SoltoTeste', password: 'senha-local' } });
    const cadSolto = await pedir(G, 'POST', '/api/cadastro',
      { corpo: { username: 'SoltoTeste', password: 'senha-global' } });
    const emiteSolto = await pedir(G, 'POST', '/api/ticket/emitir',
      { session: cadSolto.dados.session, corpo: {} });
    const recusado = await pedir(L, 'POST', '/api/ticket/entrar',
      { corpo: { ticket: emiteSolto.dados.ticket, username: 'SoltoTeste' } });
    assert(recusado.status === 409 && /ainda não foi ligada/.test(recusado.dados.erro),
      'conta local sem ligação não é tomada à força');
    const aindaVale = await pedir(G, 'POST', '/api/ticket/entrar',
      { corpo: { ticket: emiteSolto.dados.ticket, username: 'SoltoTeste' } });
    assert(aindaVale.status === 200, 'passe não queimou na recusa');

    console.log('login-viajante: tudo verde');
  } finally {
    await global.parar().catch(() => {}); await local.parar().catch(() => {});
    global.limpar(); local.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
