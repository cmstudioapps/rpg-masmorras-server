'use strict';
/* Jogo se adapta à rede onde o jogador está (Caio, 2026-12-20):
 * saiu da Wi-Fi de casa e o endereço local velho virou página morta.
 * - sem servidor nesta rede: nenhum convite pro endereço velho;
 * - servidor local some no meio: resgate num toque pro mundo lá fora;
 * - descoberta recheca ao voltar pra aba / rede voltar. */
const fs = require('fs'); const path = require('path');
const { assert } = require('./ajuda');
const cliente = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'online.js'), 'utf8');

assert(!/Você já jogou num servidor local/.test(cliente),
  'sem convite pro servidor velho de outra rede');
assert(/Não achei servidor nesta/.test(cliente) &&
       /CRIAR E IR PRO SERVIDOR DESTA REDE/.test(cliente),
  'sem servidor nesta rede: modal oferece criar e ir pra ele num toque');
/* entrar na sala não muda de página: a placa leva o jogador pra
 * dentro (ida) e de volta pro global (volta), modal fecha ao chegar */
assert(/function onlIniciarTransicaoSala/.test(cliente) &&
       /Indo pra mesma rede que seus amigos/.test(cliente) &&
       /onlIniciarTransicaoSala\(true\)/.test(cliente),
  'criar/entrar na sala mostra a transição pra rede dos amigos');
assert(/VOLTAR PRO SERVIDOR DO JOGO \(GLOBAL\)/.test(cliente) &&
       /onlIniciarTransicaoSala\(false\)/.test(cliente),
  'voltar pro global visível no modal, um toque, com transição');
assert(/FICAR NO SERVIDOR DO JOGO \(GLOBAL\)/.test(cliente) &&
       /FICAR NESTE SERVIDOR/.test(cliente),
  'modal mostra os dois caminhos nos dois estados (ficar ou trocar)');
assert(/function onlChegouTransicaoSala/.test(cliente) &&
       /onlModalServEl\.hidden = true/.test(cliente),
  'chegou na sala/global: placa sai e modal fecha, cai no lobby');
assert(/function onlCancelarTransicaoSala/.test(cliente),
  'servidor recusou: placa sai com o motivo, nunca presa');
assert(!/ABRIR O SERVIDOR LOCAL/.test(cliente) &&
       !/onlServidorAbrirSalvo/.test(cliente),
  'botão do endereço velho não existe mais no caminho principal');
assert(!/DA ÚLTIMA VEZ \(/.test(cliente),
  'botão principal não mostra endereço técnico pro jogador');
assert(/Perdi o servidor desta rede/.test(cliente) &&
       /VOLTAR PRO MUNDO LÁ FORA/.test(cliente) &&
       /FICAR TENTANDO AQUI/.test(cliente),
  'resgate oferece voltar pro mundo lá fora ou ficar tentando');
assert(/onlAgendarResgate\(\); \/\* servidor local sumiu/.test(cliente),
  'queda da conexão agenda o resgate');
assert(/onlEsconderResgate\(\);\s*\n\s*onlResgateDispensado = false;/.test(cliente),
  'reconectou: cartão de resgate some sozinho');
assert(/function onlVoltarProGlobalResgate/.test(cliente) &&
       /setTimeout\(function\(\)\{ ir\(destino\); \}, 2500\)/.test(cliente),
  'resgate navega mesmo se o passe não sair (login lembrado assume)');
assert(/visibilitychange/.test(cliente) &&
       /addEventListener\("online"/.test(cliente),
  'voltou pra aba ou a rede voltou: descoberta recheca na hora');
assert(/onlUltimaBuscaVizinhos < 10000/.test(cliente),
  'amigo ligou servidor depois: convite em até ~10s');
console.log('rede-adaptativa: ok');

/* Ligação direta honesta (Caio, 2026-12-20: ping 142-155ms na mesma
 * Wi-Fi, modal prometendo ping local, nenhum aviso): estado real,
 * aviso em português simples, tentar de novo sem sair, watchdog. */
assert(/onlRedeLigacao = "reserva"/.test(cliente) &&
       /A ligação direta não fechou nesta Wi-Fi, recruta/.test(cliente) &&
       /o ping segue o do mundo lá fora/.test(cliente),
  'caiu na reserva: avisa em português simples, ping honesto');
assert(!/Ping de rede local;/.test(cliente) &&
       !/progresso junto, ping/.test(cliente),
  'modal e chegada não prometem ping local antes de fechar');
assert(/TENTAR A LIGAÇÃO DIRETA DE NOVO/.test(cliente) &&
       /function onlRedeTentarDireto/.test(cliente),
  'tentar a ligação direta de novo sem sair da sala');
assert(/iceRestart:true/.test(cliente) && /iceCandidatePoolSize:4/.test(cliente) &&
       /stun\.cloudflare\.com/.test(cliente),
  'negociação robusta: ICE restart, pool de candidatos, vários STUN');
assert(/idade > 16000/.test(cliente) && /negociação jovem/.test(cliente),
  'watchdog destrava par preso sem matar negociação em andamento');
