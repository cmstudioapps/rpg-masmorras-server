'use strict';
/* Smoke do cliente online: arquivos servidos pelo servidor de verdade,
 * online.js sem erro de sintaxe e ligado no index, áudios da abertura
 * presentes. O comportamento (2 clientes jogando) é testado em Chromium
 * real fora do npm test — aqui é só o contrato de arquivos. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { subirServidor, assert } = require('./ajuda');

const PORTA = 18105;
const PUBLIC = path.join(__dirname, '..', 'public');

(async () => {
  const srv = subirServidor(PORTA);
  try {
    await srv.iniciar();

    const index = await (await fetch(`http://127.0.0.1:${PORTA}/`)).text();
    assert(/<script src="online\.js(\?v=[^"]+)?"><\/script>/.test(index),
      'index.html carrega online.js');
    assert(index.includes('id="startBtn"') || index.includes('startBtn'),
      'index.html é o jogo (menu com ENTRAR NO LOBBY)');

    const respOnline = await fetch(`http://127.0.0.1:${PORTA}/online.js`);
    assert(respOnline.ok, 'online.js servido (HTTP ' + respOnline.status + ')');
    const online = await respOnline.text();
    new vm.Script(online, { filename: 'online.js' }); // lança se sintaxe quebrada
    assert(true, 'online.js compila sem erro de sintaxe');
    assert(online.includes('/api/login') && online.includes('/api/cadastro') &&
           online.includes('/api/perfil') && online.includes('/ws?session='),
      'online.js fala o protocolo (conta, perfil, presença WS)');
    assert(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(online),
      'online.js sem emoji na UI');

    for (let i = 1; i <= 6; i++) {
      const r = await fetch(`http://127.0.0.1:${PORTA}/assets/intro-${i}.mp3`);
      const buf = Buffer.from(await r.arrayBuffer());
      assert(r.ok && buf.length > 10000,
        `assets/intro-${i}.mp3 servido (${buf.length} bytes)`);
    }

    const local = fs.readFileSync(path.join(PUBLIC, 'online.js'), 'utf8');
    assert(local === online, 'online.js servido é o do disco');
    console.log('\ncliente-smoke: tudo certo, recruta.');
  } finally {
    await srv.parar().catch(() => {});
    srv.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
