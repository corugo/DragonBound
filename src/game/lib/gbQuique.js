// Quique do Grub no GunBound original (S2 OReflectBullet [6] 0x499b50, SS
// OMagePSSBullet [6] 0x4878b0), portado instrucao a instrucao. Usado pelo
// servidor (GBFlight) e pela ferramenta tools/sim-gme.
//
// Tick do original ([6]):
//   1. pos += vel (1/256 px)
//   2. varredura [5] (0x498a60 / 0x486a40) da posicao anterior ate a atual,
//      pixel a pixel no eixo maior: 1o pixel solido = batida. Sair do mapa
//      (x < 0, x > W-1, y < -275, y > H-1) tambem e' batida, no ponto
//      encostado na borda. O S2 tambem bate em mobile (0x458380); o SS NAO.
//   3. bateu (ou contador == janela): contador >= janela ou dentro de
//      tornado -> explode. Senao desencrava (sondas +-8 px), acha o angulo da
//      superficie W (0x49acf0), inverte a velocidade, R = rumo dela (0x45e370,
//      multiplo de 3), A = 2*(W+90) - R (ou A = R sem superficie) e relanca
//      com modulo fixo = c12 do bloco (S2 1800, SS 1600).
//   4. voo normal: tornado; sem tornado vel += acel (vento + gravidade).
// [2] depois do [6]: SS fere quem estiver no raio (0x458430); contador++ se
// ja comecou (comeca em 0 na 1a batida).
"use strict";
const fs = require("fs");
const path = require("path");
const Varre = require("./gbVarre");

// atan do original (0x52b7c0): tabela 257x257 em 0x5b59fe, indice dy*256+dx,
// dx e dy em [-127, 128]; valor = atan2(-dy, dx) em graus inteiros 0..359.
const ATAN_LO = -127 * 256 - 127;
const ATAN = (() => {
  const b = fs.readFileSync(path.join(__dirname, "gbAtan.bin"));
  return new Int16Array(b.buffer, b.byteOffset, b.length / 2);
})();
function atanGB(dx, dy) {
  while (dx < -127 || dx > 128 || dy < -127 || dy > 128) {
    dx = Math.trunc(dx / 2);
    dy = Math.trunc(dy / 2);
  }
  return ATAN[dy * 256 + dx - ATAN_LO];
}
// rumo da velocidade (0x45e370): atan(vx/100, vy/100) arredondado a 3 graus
function rumoGB(vx, vy) {
  const a = atanGB(Math.trunc(vx / 100), Math.trunc(vy / 100));
  return Math.trunc((a + 1) / 3) * 3;
}

const TOPO = -275; // 0xfffffeed: teto da arena do original

// Mapa: solido(x, y) so dentro de [0,W) x [0,H). As sondas leem o vetor do
// terreno linha a linha (passar do fim da linha cai na seguinte), como o .gme.
function criaTerreno(W, H, solido) {
  const sol = (i) => i >= 0 && i < W * H && solido(i % W, Math.floor(i / W));
  return {
    W, H, solido,
    // 0x4479d0: 1o solido descendo a coluna x a partir de y (10000 = nada)
    desce(x, y) {
      if (x < 0 || x >= W) return 10000;
      if (y < 0) y = 0;
      for (; y < H; y++) if (solido(x, y)) return y;
      return 10000;
    },
    // 0x447a20: 1o solido subindo a coluna x a partir de y (-10000 = nada)
    sobe(x, y) {
      if (x < 0 || x >= W) return -10000;
      if (y >= H) y = H - 1;
      for (; y >= 0; y--) if (solido(x, y)) return y;
      return -10000;
    },
    // 0x447aa0: 1o solido indo para a direita na linha y a partir de x
    direita(x, y) {
      if (y < 0 || y >= H) return x;
      if (x < 0) x = 0;
      if (x >= W) return x;
      let i = y * W + x;
      while (i < W * H && !sol(i)) i++;
      return i - y * W;
    },
    // 0x447a60: 1o solido indo para a esquerda na linha y a partir de x
    esquerda(x, y) {
      if (y < 0 || y >= H) return -10000;
      if (x >= W) x = W - 1;
      if (x < 0) return -10000;
      let i = y * W + x;
      while (i >= 0 && !sol(i)) i--;
      return i - y * W;
    },
  };
}

// 0x49acf0: angulo da superficie no ponto (x, y). null = nao achou.
function anguloSuperficie(t, x, y) {
  if (x === 0 || x === t.W - 1) return 90;
  if (y === TOPO) return 180;
  if (y === t.H - 1) return 0;
  // chao: colunas x, x-4, x+4 descendo de y-6
  let a = t.desce(x, y - 6), b = t.desce(x - 4, y - 6), c = t.desce(x + 4, y - 6);
  if (!(a === y - 6 || b > y + 10 || c > y + 10 || b === y - 6 || c === y - 6))
    return b === c ? 0 : atanGB(8, c - b);
  // teto: subindo de y+6
  a = t.sobe(x, y + 6); b = t.sobe(x - 4, y + 6); c = t.sobe(x + 4, y + 6);
  if (!(a === y + 6 || b < y - 10 || c < y - 10 || b === y + 6 || c === y + 6))
    return b === c ? 180 : atanGB(8, c - b);
  // parede a direita: linhas y, y-4, y+4 indo para a direita de x-6
  a = t.direita(x - 6, y); b = t.direita(x - 6, y - 4); c = t.direita(x - 6, y + 4);
  if (!(a === x - 6 || b > x + 10 || c > x + 10 || b === x - 6 || c === x - 6))
    return b === c ? 90 : atanGB(b - c, 8);
  // parede a esquerda: indo para a esquerda de x+6
  a = t.esquerda(x + 6, y); b = t.esquerda(x + 6, y - 4); c = t.esquerda(x + 6, y + 4);
  if (!(a === x + 6 || b < x - 10 || c < x - 10 || b === x + 6 || c === x + 6))
    return b === c ? 90 : atanGB(b - c, 8);
  return null;
}

// Varredura [5] (0x498a60 S2 / 0x486a40 SS), passo 8: de (pos - vel) a pos,
// amostras a cada 8 px do eixo maior a partir de 1 px adiante (lib/gbVarre.js).
// Ordem por amostra: terreno (refina 1 px desde a amostra anterior), corpo
// (so S2; refina) e borda (x fora de 0..W-1, y fora de TOPO..H-1: bate no
// ponto encostado na borda, sem refino). Devolve {x, y, solo|corpo|borda}.
//   corpo(x, y) -> alvo ou null.
function varre(t, x0, y0, x1, y1, corpo) {
  const g = Varre.geo(x0, y0, x1, y1, true);
  const solido = (x, y) => x >= 0 && x < t.W && y >= 0 && y < t.H && t.solido(x, y);
  return Varre.amostras(g, (x, y, a4, acc) => {
    const s = Varre.acertoRefinado(g, x, y, a4, acc, solido);
    if (s) return { x: s.x, y: s.y, solo: true };
    const c = corpo && Varre.acertoRefinado(g, x, y, a4, acc, corpo);
    if (c) return { x: c.x, y: c.y, corpo: c.v };
    if (x < 0 || x > t.W - 1 || y < TOPO || y > t.H - 1)
      return {
        x: Math.min(t.W - 1, Math.max(0, x)),
        y: Math.min(t.H - 1, Math.max(TOPO, y)),
        borda: true,
      };
    return null;
  });
}

// Desencravar (inicio do bloco de batida do [6], 0x4879eb..0x487bc2)
function desencrava(t, X, Y) {
  if (X === 0 || X === t.W - 1 || Y === TOPO || Y === t.H - 1) return { X, Y };
  let r = t.esquerda(X + 8, Y);
  if (r !== X + 8 && r !== -10000) X = r + 1;
  r = t.direita(X - 8, Y);
  if (r !== X - 8 && r !== 10000) X = r - 1;
  if (t.desce(X, Y) === 10000) return { X, Y };
  r = t.desce(X, Y - 8);
  if (r !== Y - 8 && r !== 10000) Y = r - 1;
  r = t.sobe(X, Y + 8);
  if (r !== Y + 8 && r !== -10000) Y = r + 1;
  return { X, Y };
}

// Relancamento (0x487c2b..0x487d93). s = {vx, vy}; vel = c12 do bloco.
function reflete(t, s, X, Y, vel, cos, sen) {
  const W = anguloSuperficie(t, X, Y);
  s.vx = -s.vx;
  s.vy = -s.vy;
  const R = rumoGB(s.vx, s.vy);
  let A = W === null ? R : 2 * (W + 90) - R;
  A = ((A % 360) + 360) % 360;
  s.vx = Math.trunc(cos(A) * vel);
  s.vy = Math.trunc(-(sen(A) * vel));
  return { W, R, A };
}

module.exports = { atanGB, rumoGB, criaTerreno, anguloSuperficie, varre, desencrava, reflete, TOPO };
