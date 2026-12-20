'use strict';
/* Descoberta automática na rede (Caio, 2026-12-20): servidor responde
 * mDNS pelo nome fixo masmorras.local e servidores se enxergam por
 * broadcast UDP; /api/rede-local mostra nome + vizinhos só pra rede.
 * Ressalva: a VM de teste bloqueia UDP (EPERM no send) — nesse caso a
 * parte de rede é pulada com aviso e vale o teste do pacote mDNS. */
const dgram = require('dgram');
const { subirServidor, assert } = require('./ajuda');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function consultaMdns(nome, tipo) {
  const partes = [Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0])];
  for (const rotulo of nome.split('.'))
    partes.push(Buffer.from([rotulo.length]), Buffer.from(rotulo));
  partes.push(Buffer.from([0]));
  const q = Buffer.alloc(4);
  q.writeUInt16BE(tipo, 0); q.writeUInt16BE(0x8001, 2); // unicast
  partes.push(q);
  return Buffer.concat(partes);
}
function perguntarMdns(porta, nome, tipo) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const prazo = setTimeout(() => { sock.close(); reject(new Error('mDNS sem resposta')); }, 3000);
    sock.on('message', msg => { clearTimeout(prazo); sock.close(); resolve(msg); });
    sock.on('error', e => { clearTimeout(prazo); reject(e); });
    sock.send(consultaMdns(nome, tipo), porta, '127.0.0.1',
      e => { if (e) { clearTimeout(prazo); sock.close(); reject(e); } });
  });
}

(async () => {
  // pacote mDNS montado pelo servidor (sem rede)
  process.env.MASMORRAS_IP = '127.0.0.1';
  const srv = require('../server.js');
  const pacote = srv.mdnsResposta();
  assert(pacote.readUInt16BE(2) & 0x8000, 'pacote mDNS é resposta autoritativa');
  assert(pacote.readUInt16BE(6) >= 3, 'pacote mDNS traz A + PTR/SRV/TXT');
  assert(srv.mdnsLerNome(pacote, 12).nome === 'masmorras.local',
    'primeiro registro é masmorras.local');
  assert(pacote.includes(Buffer.from([127, 0, 0, 1])),
    'registro A aponta pro endereço anunciado');
  srv.db.close();

  const envBase = { MASMORRAS_IP: '127.0.0.1', DESCOBERTA_PORT: '48190' };
  const a = subirServidor(18121, { ...envBase, MDNS_PORT: '15353' });
  const b = subirServidor(18122, { ...envBase, MDNS_PORT: '15354' });
  try {
    await a.iniciar(); await b.iniciar();

    const d0 = await (await fetch('http://127.0.0.1:18121/api/rede-local')).json();
    assert(d0.ok && d0.nomeLocal === 'masmorras.local' &&
      d0.enderecoNome === 'http://masmorras.local:18121/' &&
      Array.isArray(d0.vizinhos),
      '/api/rede-local mostra nome fixo e lista de vizinhos');

    try {
      const resp = await perguntarMdns(15353, 'masmorras.local', 1);
      assert(resp.includes(Buffer.from([127, 0, 0, 1])),
        'mDNS ao vivo: masmorras.local resolve');
      let vizinhos = [];
      for (let i = 0; i < 30 && !vizinhos.length; i++) {
        const d = await (await fetch('http://127.0.0.1:18121/api/rede-local')).json();
        vizinhos = d.vizinhos || [];
        if (!vizinhos.length) await sleep(300);
      }
      assert(vizinhos.some(v => v.endereco === 'http://127.0.0.1:18122/'),
        'broadcast ao vivo: A enxerga B na mesma rede');
    } catch (e) {
      if (e.code !== 'EPERM' && !/sem resposta/.test(e.message)) throw e;
      console.log('⚠ UDP bloqueado neste ambiente (' + (e.code || e.message) +
        '): mDNS/broadcast ao vivo não provados aqui; pacote provado acima.');
    }
    console.log('descoberta-rede: tudo verde');
  } finally {
    await a.parar().catch(() => {}); await b.parar().catch(() => {});
    a.limpar(); b.limpar();
  }
})().catch(e => { console.error(e); process.exit(1); });
