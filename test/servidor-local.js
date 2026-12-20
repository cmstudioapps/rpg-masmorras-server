'use strict';
/* Servidor local sem adivinhar IP (Caio, 2026-12-20): quem já está na
 * rede recebe os endereços pra compartilhar; pedido com Host público
 * (como vem pelo túnel) NÃO recebe o IP da rede de casa. */
const http = require('http');
const { subirServidor, assert } = require('./ajuda');

const PORTA = 18113;

(async () => {
  const srv = subirServidor(PORTA);
  const base = `http://127.0.0.1:${PORTA}`;
  try {
    await srv.iniciar();

    const local = await fetch(`${base}/api/rede-local`);
    const dados = await local.json();
    assert(local.ok && dados.ok === true && dados.porta === PORTA &&
      Array.isArray(dados.enderecos),
      'pedido da rede local recebe a lista de endereços');
    assert(dados.enderecos.every(e =>
      /^http:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)\d+\.\d+:\d+\/$/.test(e)),
      'só endereços privados da rede são anunciados: ' +
      (dados.enderecos.join(', ') || '(nenhum nesta máquina)'));

    // fetch não deixa trocar o Host: pedido cru, como o túnel entrega
    const tunel = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: PORTA,
        path: '/api/rede-local',
        headers: { Host: 'rpg.caiomultiversando.com.br' } }, res => {
        let corpo = '';
        res.on('data', c => { corpo += c; });
        res.on('end', () => resolve({ status: res.statusCode,
          dados: JSON.parse(corpo) }));
      });
      req.on('error', reject); req.end();
    });
    const dadosTunel = tunel.dados;
    assert(tunel.status === 403 && dadosTunel.ok === false &&
      !dadosTunel.enderecos,
      'Host público (túnel) não recebe o IP da rede de casa');

    console.log('servidor-local: tudo verde');
  } finally {
    await srv.parar().catch(() => {});
    srv.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
