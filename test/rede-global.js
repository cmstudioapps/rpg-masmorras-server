'use strict';
/* Descoberta pelo servidor global (jogador só de celular, Caio
 * 2026-12-20): servidor da casa se anuncia no global; quem está
 * logado e sai pelo mesmo IP público vê e entra com um toque.
 * Endereço da casa não vaza pra outra rede nem pra deslogado,
 * anúncio expira e ninguém sequestra o anúncio dos outros. */
const { subirServidor, pedir, cadastrar, assert, sleep } = require('./ajuda');
const G = 18181, L = 18182;
(async () => {
  const global = subirServidor(G, { SERVIDOR_GLOBAL: '0', DESCOBERTA: '0',
    RPG_REDE_TTL_MS: '2500' });
  const local = subirServidor(L, { DESCOBERTA: '0', ANUNCIAR_REDE: '1',
    MASMORRAS_IP: '192.168.9.9',
    SERVIDOR_GLOBAL: 'http://127.0.0.1:' + G });
  try {
    await global.iniciar(); await local.iniciar();
    const sessao = await cadastrar(G, 'CelularSolo');

    // deslogado não vê endereço de casa de ninguém
    let r = await pedir(G, 'GET', '/api/rede/procurar');
    assert(r.status === 401, 'procurar sem login: 401');

    // endereço público não pode ser anunciado (só rede de casa)
    r = await pedir(G, 'POST', '/api/rede/registrar', { corpo: {
      id: 'servidor-falso-1', segredo: 'x'.repeat(40),
      enderecos: ['http://8.8.8.8:8090/'], jogadores: 1 } });
    assert(r.status === 400, 'anúncio com endereço público: recusado');

    // o servidor local se anuncia sozinho no global (heartbeat 1s)
    let achados = [];
    for (let i = 0; i < 40 && !achados.length; i++) {
      r = await pedir(G, 'GET', '/api/rede/procurar', { session: sessao });
      achados = (r.dados && r.dados.servidores) || [];
      if (!achados.length) await sleep(250);
    }
    assert(achados.some(v => v.endereco === 'http://192.168.9.9:' + L + '/'),
      'mesma rede: jogador logado acha o servidor da casa sem digitar nada');

    // outra rede (IP público diferente) não vê nada
    const outra = await fetch('http://127.0.0.1:' + G + '/api/rede/procurar', {
      headers: { Authorization: 'Bearer ' + sessao,
        'cf-connecting-ip': '203.0.113.77' } });
    const dadosOutra = await outra.json();
    assert(dadosOutra.ok && dadosOutra.servidores.length === 0,
      'outra rede: endereço da casa não vaza');

    // sequestro: mesmo id, segredo errado
    const idReal = 'anuncio-da-vitima';
    r = await pedir(G, 'POST', '/api/rede/registrar', { corpo: {
      id: idReal, segredo: 'a'.repeat(40),
      enderecos: ['http://192.168.1.50:8090/'], jogadores: 2 } });
    assert(r.status === 200, 'anúncio legítimo registrado');
    r = await pedir(G, 'POST', '/api/rede/registrar', { corpo: {
      id: idReal, segredo: 'b'.repeat(40),
      enderecos: ['http://192.168.1.99:8090/'], jogadores: 9 } });
    assert(r.status === 403, 'sequestro de anúncio com segredo errado: 403');

    // expiração: sem renovar, some (TTL de teste 2,5s)
    await sleep(2800);
    r = await pedir(G, 'GET', '/api/rede/procurar', { session: sessao });
    const restantes = (r.dados.servidores || [])
      .filter(v => v.endereco === 'http://192.168.1.50:8090/');
    assert(restantes.length === 0, 'anúncio sem renovar expira e some');
    console.log('rede-global: tudo verde');
  } finally {
    await global.parar().catch(() => {}); await local.parar().catch(() => {});
    global.limpar(); local.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
