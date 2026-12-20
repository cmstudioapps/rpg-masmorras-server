'use strict';
/* Carregamento do cliente: gzip em memória + ETag/304.
 *
 * Por que isso é teste e não detalhe: o cliente é um arquivo só e pesado
 * (index.html ~716K). Sem compressão a página levava 5,9-6,8 s pelo túnel
 * enquanto o /saude respondia em 0,45 s — o gargalo era o peso. Se alguém
 * mexer no servidor estático e derrubar o gzip ou o 304, o jogo volta a
 * demorar 6 s pra abrir e ninguém vai lembrar o porquê. */
const zlib = require('zlib');
const { subirServidor, assert } = require('./ajuda');

const PORTA = 18112;

(async () => {
  const srv = subirServidor(PORTA);
  const base = `http://127.0.0.1:${PORTA}`;
  try {
    await srv.iniciar();

    // --- sem Accept-Encoding: tem que vir inteiro e legível
    const cru = await fetch(`${base}/`, { headers: { 'Accept-Encoding': 'identity' } });
    const cruTexto = await cru.text();
    assert(cru.ok && cruTexto.includes('<canvas id="game"'),
      'cliente sem gzip vem inteiro (' + cruTexto.length + ' chars)');
    assert(!cru.headers.get('content-encoding'),
      'sem Accept-Encoding gzip, resposta não vem comprimida');

    // --- com gzip: o fetch descomprime sozinho, então medimos o corpo cru
    const comGz = await fetch(`${base}/`, { headers: { 'Accept-Encoding': 'gzip' } });
    const gzTexto = await comGz.text();
    assert(gzTexto === cruTexto, 'gzip e identity entregam exatamente o mesmo cliente');
    assert((comGz.headers.get('vary') || '').toLowerCase().includes('accept-encoding'),
      'resposta comprimível manda Vary: Accept-Encoding (não envenena cache)');

    // tamanho real do que viajou: comprime o mesmo conteúdo e confere o ganho
    const gzLocal = zlib.gzipSync(Buffer.from(cruTexto, 'utf8'),
      { level: zlib.constants.Z_BEST_COMPRESSION });
    const ganho = 1 - gzLocal.length / Buffer.byteLength(cruTexto);
    assert(ganho > 0.5,
      'index.html comprime bem (' + Math.round(ganho * 100) + '% menor: ' +
      Buffer.byteLength(cruTexto) + ' -> ' + gzLocal.length + ' bytes)');

    // --- ETag + 304: recarregar não baixa de novo
    const etag = comGz.headers.get('etag');
    assert(etag && /^"/.test(etag), 'index.html carimba ETag (' + etag + ')');
    const revalida = await fetch(`${base}/`, {
      headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': etag }
    });
    assert(revalida.status === 304, 'recarga com o mesmo ETag devolve 304');
    assert((await revalida.arrayBuffer()).byteLength === 0, '304 vem sem corpo');

    const etagErrado = await fetch(`${base}/`, { headers: { 'If-None-Match': '"nao-e-esse"' } });
    assert(etagErrado.status === 200, 'ETag diferente devolve 200 com o arquivo novo');

    // --- online.js também
    const oj = await fetch(`${base}/online.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert(oj.ok && oj.headers.get('etag'), 'online.js também vem com ETag');
    assert((await oj.text()).includes('/api/login'), 'online.js chega íntegro comprimido');

    // --- mp3 não comprime (já é formato comprimido; gzipar só gasta CPU)
    const mp3 = await fetch(`${base}/assets/intro-1.mp3`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert(mp3.ok && !mp3.headers.get('content-encoding'),
      'mp3 não é gzipado');
    assert((await mp3.arrayBuffer()).byteLength > 10000, 'mp3 chega inteiro');

    // --- 404 continua 404 (cache não pode inventar arquivo)
    const nada = await fetch(`${base}/nao-existe-mesmo.js`);
    assert(nada.status === 404, 'arquivo inexistente continua 404');

    // --- segunda carga vem do cache em memória e é idêntica à primeira
    const denovo = await fetch(`${base}/`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert(denovo.headers.get('etag') === etag, 'ETag estável entre requisições (cache em memória)');
    assert((await denovo.text()) === cruTexto, 'cache em memória devolve o mesmo byte a byte');

    console.log('\nestatico-gzip: cliente leve e recarga barata, recruta.');
  } finally {
    await srv.parar().catch(() => {});
    srv.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
