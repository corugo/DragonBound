// Varreduras de colisao do GunBound original (slot [5] de cada projetil),
// chamadas pelo passo [6] logo depois de pos += vel, com passo 8:
//
//   X1 = x >> 8, Y1 = y >> 8, X0 = (x - vx) >> 8, Y0 = (y - vy) >> 8
//   eixo maior: x se |dy| + 1 < |dx| + 1, senao y
//   inc = ((fimMenor - iniMenor) << 16) / (d + 1)   (d = delta do eixo maior)
//   amostras a cada 8 px do eixo maior, de a4 = 0 enquanto a4 < d + 8 (a
//   ultima passa ate 7 px do fim); o eixo menor soma inc * 8 ANTES de testar.
//
// Diferencas por classe:
//   0x45c800 (OBullet e a maioria), 0x4763c0, 0x472760, 0x47a8d0: comeca em
//     X0; terreno e depois corpo; acertou -> refino (0x45e6e0 x-maior /
//     0x45e7c0 y-maior) 1 px por vez desde a amostra anterior, so com o que
//     acertou. 0x47a8d0 nao testa corpo.
//   0x498a60 / 0x486a40 (quique do Grub S2 / SS), 0x491b00 (broca do Nak S2),
//     0x48a8f0 (SS do Nak), 0x4515e0 (SS da Aduka): comecam 1 px adiante
//     (X0 + dir).
"use strict";

const PASSO = 8;

function geo(X0, Y0, X1, Y1, adiante) {
  const dx = Math.abs(X0 - X1), dy = Math.abs(Y0 - Y1);
  const xMaior = dy + 1 < dx + 1;
  const d = xMaior ? dx : dy;
  const dir = (xMaior ? X0 <= X1 : Y0 <= Y1) ? 1 : -1;
  const ini = (xMaior ? X0 : Y0) + (adiante ? dir : 0);
  const iniM = xMaior ? Y0 : X0, fimM = xMaior ? Y1 : X1;
  const inc = Math.trunc(((fimM - iniM) * 0x10000) / (d + 1));
  return { xMaior, d, dir, ini, inc, acc0: iniM * 0x10000 };
}

// cb(x, y, a4, acc) -> resultado (para) ou null (segue)
function amostras(g, cb) {
  let acc = g.acc0;
  for (let a4 = 0, M = g.ini; a4 < g.d + PASSO; a4 += PASSO, M += g.dir * PASSO) {
    acc += g.inc * PASSO;
    const m = acc >> 16;
    const r = cb(g.xMaior ? M : m, g.xMaior ? m : M, a4, acc);
    if (r) return r;
  }
  return null;
}

// Refino 0x45e6e0 / 0x45e7c0: da amostra anterior ate antes da atual.
// testa(x, y) -> valor (acertou) ou falso. Devolve {x, y, v} ou null.
function refino(g, a4, acc, testa) {
  if (a4 === 0) return null;
  let mm = acc - g.inc * PASSO;
  for (let i = a4 - PASSO, M = g.ini + i * g.dir; i < a4; i++, M += g.dir) {
    mm += g.inc;
    const m = mm >> 16;
    const x = g.xMaior ? M : m, y = g.xMaior ? m : M;
    const v = testa(x, y);
    if (v) return { x, y, v };
  }
  return null;
}

// Testa e, se acertou, refina: {x, y, v} do ponto final.
function acertoRefinado(g, x, y, a4, acc, testa) {
  const v = testa(x, y);
  if (!v) return null;
  return refino(g, a4, acc, testa) || { x, y, v };
}

// 0x45c800: terreno(x, y) -> bool; corpo(x, y) -> alvo ou null (null = a
// classe nao testa corpo). Devolve {x, y, corpo} ou null.
function padrao(X0, Y0, X1, Y1, terreno, corpo) {
  const g = geo(X0, Y0, X1, Y1, false);
  return amostras(g, (x, y, a4, acc) => {
    const t = acertoRefinado(g, x, y, a4, acc, terreno);
    if (t) return { x: t.x, y: t.y, corpo: null };
    const c = corpo && acertoRefinado(g, x, y, a4, acc, corpo);
    if (c) return { x: c.x, y: c.y, corpo: c.v };
    return null;
  });
}

// 0x491b00 (OQuakeBullet, Nak S2), sem refino. Voo (broca false): o 1o pixel
// solido vira o ponto de entrada ({entra}); nao testa corpo. Broca: explode no
// 1o pixel vazio/fora do mapa ({sai}) ou, so no eixo x-maior, num corpo.
function quake(X0, Y0, X1, Y1, solido, corpo, broca) {
  const g = geo(X0, Y0, X1, Y1, true);
  return amostras(g, (x, y) => {
    if (!broca) return solido(x, y) ? { x, y, entra: true } : null;
    if (!solido(x, y)) return { x, y, sai: true };
    if (g.xMaior && corpo) {
      const c = corpo(x, y);
      if (c) return { x, y, corpo: c };
    }
    return null;
  });
}

// 0x48a8f0 (ONakPSSBullet): atravessa o terreno. Por amostra: corpo (com
// refino) para na hora. 0x42a780 (mobile perto da posicao do tick ANTERIOR,
// a mesma em todas as amostras) marca a batida no ponto da amostra e a
// varredura segue - fica a ultima. 0x42a940 (mina do Raon perto da mesma
// posicao) bate na amostra e para. perto / mina: alvo / mina ou null.
function nakSS(X0, Y0, X1, Y1, corpo, perto, mina) {
  const g = geo(X0, Y0, X1, Y1, true);
  let ultimo = null;
  const r = amostras(g, (x, y, a4, acc) => {
    const c = corpo && acertoRefinado(g, x, y, a4, acc, corpo);
    if (c) return { x: c.x, y: c.y, corpo: c.v };
    if (perto) ultimo = { x, y, corpo: perto, perto: true };
    if (mina) return { x, y, mina };
    return null;
  });
  return r || ultimo;
}

module.exports = { PASSO, geo, amostras, refino, acertoRefinado, padrao, quake, nakSS };
