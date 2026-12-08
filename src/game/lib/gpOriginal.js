// Recompensas de GP e gold do GunBound original, calculadas SO no servidor.
//
// No original quem fazia a conta era o cliente do master (GunBound.gme) e o
// GunBoundServ3.exe so gravava o que chegava no 0x4412 (com tetos anti-fraude).
// Aqui o servidor e' a autoridade: o cliente nunca informa GP/gold, so recebe.
//
// Fontes (enderecos do GunBound.gme; G = [0x8701cc]):
//   kills .................. FUN_004d0ff0 @004d29fa..004d2fc9
//   bonus de tiro/dano ..... FUN_004d84d0 @004da236..004db968
//   double kill ............ FUN_004e5490 @004e57cc
//   vitoria + fator final .. FUN_0040e7d0 @004107be..00410d95 (tabela 00411c50)
//   ScoreFactor/GoldFactor . vem do servidor no 0x1012 (GunBoundServ3 @0042d879)

// Fator de recompensa do servidor (GoldFactor/ScoreFactor do setting.txt do GBB1).
const SCORE_FACTOR = parseInt(process.env.GB_SCORE_FACTOR || "185", 10);
const GOLD_FACTOR = parseInt(process.env.GB_GOLD_FACTOR || "185", 10);

// Valores base [gp, gold] de cada fonte.
const BONUS = {
  kill: [1, 100], //            "Ending Bonus" (613): inimigo morto por dano
  bunge: [1, 100], //           "Bunge Shot Bonus" (610): inimigo derrubado
  team_kill: [-2, -50], //      "Team Kill Penalty" (611/614)
  suicide_bunge: [-1, -50], //  "Suicide Penalty" (612): cair sozinho
  double_kill: [4, 500], //     2+ inimigos no mesmo turno (628)
  team_damage: [-1, -25], //    dano em aliado > 50 no turno (621)
  ultra_high_angle: [0, 30], // (616)
  high_angle: [0, 15], //       (617)
  excellent_shot: [0, 50], //   > 500 de dano no turno (622)
  good_shot: [0, 20], //        > 250 (623)
  shot_bonus: [0, 10], //       > 150 (624)
  hurricane: [0, 20], //        tiro passou por tornado (618)
  boomer_shot: [0, 20], //      acertou voltando no sentido contrario (619)
  back_shot: [0, 25], //        tiro para tras, mira > 90 graus (620)
  damage_1000: [1, 100], //     dano acumulado na partida (625)
  damage_2000: [2, 100], //     (626)
  damage_3000: [4, 100], //     (627)
  // Jewel (FUN_0047d870 @0047e27b..0047e470): quem quebra a joia de 25 pts
  // ganha +2 GP e 100 de gold; a de 10 pts, +1 GP. As de 5 e -5 nada.
  jewel_25: [2, 100],
  jewel_10: [1, 0],
};

const TEAM_DAMAGE_MIN = 50;
const TIRO_ESPECIAL_MIN = 50; // Hurricane/Boomer/Back Shot: dano do turno >= 50
const SHOT_TIERS = [
  [500, "excellent_shot"],
  [250, "good_shot"],
  [150, "shot_bonus"],
];
const DAMAGE_TIERS = [
  [1000, "damage_1000"],
  [2000, "damage_2000"],
  [3000, "damage_3000"],
];

// Bonus de vitoria por quantidade de jogadores no inicio da partida
// (PlayStartMen): 1-2, 3-4, 5-6, 7-8.  [gp, gold]
function winBonus(playStartMen) {
  if (playStartMen >= 7) return [12, 300];
  if (playStartMen >= 5) return [9, 200];
  if (playStartMen >= 3) return [6, 150];
  if (playStartMen >= 1) return [3, 100];
  return [0, 0];
}

// Divisao inteira truncando para zero (idiv do x86).
function idiv(a, b) {
  return Math.trunc(a / b);
}

// Conta final de um valor acumulado (GP ou gold) do jogador:
//   se > 0: += v*evento%/100 ; se > 0: v = v*fator/100
//   Power User: += v*pu%/100 e nunca fica negativo.
function finalizar(v, eventoPct, fator, powerUser, puPct) {
  if (v > 0 && eventoPct) v += idiv(v * eventoPct, 100);
  if (v > 0) v = idiv(v * fator, 100);
  if (powerUser) {
    v += idiv(v * puPct, 100);
    if (v < 0) v = 0;
  }
  return v;
}

function finalizarGp(gp, eventoPct, powerUser) {
  return finalizar(gp, eventoPct, SCORE_FACTOR, powerUser, 20);
}

function finalizarGold(gold, eventoPct, powerUser) {
  return finalizar(gold, eventoPct, GOLD_FACTOR, powerUser, 10);
}

module.exports = {
  SCORE_FACTOR,
  GOLD_FACTOR,
  BONUS,
  TEAM_DAMAGE_MIN,
  TIRO_ESPECIAL_MIN,
  SHOT_TIERS,
  DAMAGE_TIERS,
  winBonus,
  finalizar,
  finalizarGp,
  finalizarGold,
};
