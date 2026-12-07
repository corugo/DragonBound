#!/usr/bin/env node
// Simulador de tiros com as regras do GunBound original (.gme), a partir de um
// replay do servidor. Reconstroi o mapa (crateras dos tiros anteriores), as
// posicoes dos jogadores e o vento, refaz o disparo e compara com o que o
// servidor gravou. Gera uma pagina HTML com o mapa, as duas trajetorias, os
// quiques, os danos por tick e a explosao (sem efeitos visuais).
//
// Uso:
//   node tools/sim-gme/simular.js <replay> [msg] [tiro] [opcoes]
//     replay  codigo (replays/<codigo>.json) ou caminho do .json
//     msg     indice da mensagem "play" no replay (padrao: a 1a com SS)
//     tiro    indice do projetil dentro dela (padrao: 0)
//   opcoes:
//     --pos N=x,y   posicao do jogador de numero N (pode repetir)
//     --listar      so lista as mensagens/tiros do replay
//     --sem-html    nao gera a pagina
//   Saida: tools/sim-gme/saida/<replay>_<msg>_<tiro>.html
//
// O que e' do .gme (ver lib/gbPhysics.js e lib/gbQuique.js):
//   - voo: GBFlight (fisica por tick do original, tornado, espelho)
//   - Grub S2/SS: quique 0x49acf0; SS atravessa mobile, fere por tick
//     (0x458430) e explode no fim da janela (40 ticks; S2 44)
//   - dano de explosao 0x464ab0 (GBPhysics.danoExplosao), sem bonus de avatar
//   - corpo do mobile 0x4647a0 (GBPhysics.acertaCorpo)
"use strict";
const fs = require("fs");
const path = require("path");
const RAIZ = path.resolve(__dirname, "../..");
const G = path.join(RAIZ, "src/game");
process.chdir(G); // map.js le os PNG por caminho relativo
const MapC = require(path.join(G, "lib/map.js"));
const GBPhysics = require(path.join(G, "lib/gbPhysics.js"));
const Types = require(path.join(G, "gametypes.js"));
const PNG = require("pngjs").PNG;

// ---------------------------------------------------------------- argumentos
const args = process.argv.slice(2);
const opc = { pos: {}, listar: false, html: true };
const pos = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--pos") {
    const m = /^(\d+)=(-?\d+),(-?\d+)$/.exec(args[++i] || "");
    if (!m) throw new Error("--pos N=x,y");
    opc.pos[+m[1]] = { x: +m[2], y: +m[3] };
  } else if (a === "--listar") opc.listar = true;
  else if (a === "--sem-html") opc.html = false;
  else pos.push(a);
}
if (!pos[0]) {
  console.log(fs.readFileSync(__filename, "utf8").split("\n").slice(1, 20).join("\n"));
  process.exit(1);
}
const arqReplay = fs.existsSync(pos[0]) ? path.resolve(pos[0]) : path.join(RAIZ, "replays", pos[0] + ".json");
const codigo = path.basename(arqReplay, ".json");
const rep = JSON.parse(fs.readFileSync(arqReplay, "utf8")).map((e) => JSON.parse(e));

// ---------------------------------------------------------------- replay
const OP_START = 7, OP_PLAY = 6;
const ini = rep.find((m) => m[0] === OP_START);
if (!ini) throw new Error("replay sem game_start");
const S = ini[1];
const mapaId = S[9];
const jogadores = S[0].map((p) => ({
  n: p[0], id: p[1], nome: p[2], x: p[5], y: p[6], hp: p[7], shield: p[8], mobile: p[13],
  mob: (Types.MOBILES[p[13]] || {}).name, is_alive: 1, body: 0,
}));
// tiros de uma mensagem play: lista de objetos com s/hole/damages
const tirosDe = (m) => {
  for (const x of m[1]) if (Array.isArray(x) && x.length && x[0] && typeof x[0] === "object" && x[0].s) return x;
  return [];
};
const plays = rep.map((m, i) => ({ m, i })).filter((o) => o.m[0] === OP_PLAY);

if (opc.listar) {
  console.log(`replay ${codigo}  mapa ${mapaId}`);
  jogadores.forEach((j) => console.log(`  jogador ${j.n} ${j.nome} (${j.mob}) em ${j.x},${j.y}`));
  for (const { m, i } of plays) {
    const h = m[1];
    const t = tirosDe(m);
    console.log(`msg ${i}: jogador ${h[1]} em ${h[2]},${h[3]}  ${t.length} tiro(s)` +
      t.map((s, k) => `\n    [${k}] img ${s.img} ss ${!!s.ss} ang ${Math.round(s.s[2])} t ${s.time} hole ${JSON.stringify(s.hole)}`).join(""));
  }
  process.exit(0);
}

let msgIdx = pos[1] != null ? +pos[1] : (plays.find((o) => tirosDe(o.m).some((s) => s.ss)) || plays[0]).i;
const tiroIdx = pos[2] != null ? +pos[2] : 0;
const msg = rep[msgIdx];
if (!msg || msg[0] !== OP_PLAY) throw new Error(`mensagem ${msgIdx} nao e' play`);
const gravado = tirosDe(msg)[tiroIdx];
if (!gravado) throw new Error(`tiro ${tiroIdx} nao existe na mensagem ${msgIdx}`);
const atirador = jogadores.find((j) => j.n === msg[1][1]);

// vento e clima vigentes: os da mensagem anterior (game_start ou play)
let vento = { pot: S[7], ang: S[8] - 180 }, climaAtivo = S[17] || [];
for (const { m, i } of plays) {
  if (i >= msgIdx) break;
  vento = { pot: m[1][13], ang: m[1][14] - 180 };
  climaAtivo = m[1][17] || [];
  const j = jogadores.find((p) => p.n === m[1][1]);
  if (j) { j.x = m[1][2]; j.y = m[1][3]; }
  // HP do momento: ultimo valor gravado nos danos
  for (const t of tirosDe(m))
    for (const d of t.damages || []) {
      const a = jogadores.find((p) => p.n === d.n);
      if (a && d.hp != null) a.hp = d.hp;
    }
}
atirador.x = msg[1][2];
atirador.y = msg[1][3];
for (const n in opc.pos) {
  const j = jogadores.find((p) => p.n === +n);
  if (j) Object.assign(j, opc.pos[n]);
}

// ---------------------------------------------------------------- mapa
const mapa = new MapC(mapaId);
mapa.loadMap(() => {
  // crateras de todos os tiros anteriores, na ordem do tempo
  for (const { m, i } of plays) {
    if (i >= msgIdx) break;
    tirosDe(m)
      .slice()
      .sort((a, b) => a.s[6] + a.time - (b.s[6] + b.time))
      .forEach((sh) => {
        const h = sh.hole || [];
        for (let k = 0; k + 3 < h.length; k += 4) if (h[k + 2] > 0 && h[k + 3] > 0) mapa.AddGroundHole(h[k], h[k + 1], h[k + 2], h[k + 3]);
      });
  }
  // jogadores assentam no chao (como a queda do mobile)
  for (const j of jogadores) {
    if (opc.pos[j.n]) continue;
    let y = Math.max(0, j.y);
    while (y < mapa.h && !mapa.IsPixel(j.x, y + 1)) y++;
    while (y > 0 && mapa.IsPixel(j.x, y)) y--;
    j.y = y;
    if (mapa.GetAngle) { try { j.body = mapa.GetAngle(j.x, j.y) || 0; } catch (e) { j.body = 0; } }
  }
  const r = simula();
  imprime(r);
  if (opc.html) {
    const dir = path.join(__dirname, "saida");
    fs.mkdirSync(dir, { recursive: true });
    const arq = path.join(dir, `${codigo}_${msgIdx}_${tiroIdx}.html`);
    fs.writeFileSync(arq, pagina(r));
    console.log(`\npagina: ${arq}`);
  }
});

// ---------------------------------------------------------------- simulacao
function tipoDoGravado() {
  // tipo pelo sprite: o servidor grava a imagem do tiro; S1/S2/SS = 3 imagens
  // seguidas do mobile no gametypes (shoots[t][0].image)
  const mb = Types.MOBILES[atirador.mobile];
  for (let t = 0; t < 3; t++) {
    const l = (mb.shoots && mb.shoots[t]) || [];
    if (l.some((c) => c.image === gravado.img)) return t;
  }
  return gravado.ss ? 2 : 0;
}

function voo(nome, tipo, idx, qtd, ang, barra) {
  const pj = GBPhysics.projetilOriginal(nome, tipo, idx, qtd);
  const terreno = { W: mapa.w, H: mapa.h, solido: (x, y) => mapa.IsPixel(x, y) };
  const tornados = climaAtivo.filter((f) => f && f[0] === 8).map((f) => ({ px: f[1], size: f[2] }));
  const espelhos = climaAtivo.filter((f) => f && f[0] === 7).map((f) => ({ px: f[1] }));
  return new GBPhysics.GBFlight({
    nome, tipo, pj, x0: gravado.s[0], y0: gravado.s[1], ang, barra,
    windAng: vento.ang, windPower: vento.pot, espelhos, tornados, terreno,
  });
}

// acha (ang, barra) que reproduz o angulo/forca equivalentes gravados
function achaDisparo(nome, tipo, qtd) {
  const angI = Math.round(gravado.s[2]);
  let melhor = null;
  for (let da = -6; da <= 6; da++) {
    for (let barra = 0; barra <= 400; barra++) {
      const f = voo(nome, tipo, tiroIdx % qtd, qtd, angI + da, barra);
      if (f.angI !== ((angI % 360) + 360) % 360) continue;
      const d = Math.abs(f.equivalente().power - gravado.s[3]);
      if (!melhor || d < melhor.d) melhor = { ang: angI + da, barra, d };
    }
  }
  return melhor;
}

function simula() {
  const nome = atirador.mob;
  if (!GBPhysics.MOBILES[nome]) throw new Error(`${nome} nao e' mobile do original`);
  const tipo = tipoDoGravado();
  const qtd = ((Types.MOBILES[atirador.mobile].shoots || [])[tipo] || [1]).length;
  const disp = achaDisparo(nome, tipo, qtd);
  const f = voo(nome, tipo, tiroIdx % qtd, qtd, disp.ang, disp.barra);
  const M = GBPhysics.MOBILES[nome];
  const dano = (M.dano || [])[tipo] || 0;
  const cr = (M.cratera || [])[tipo] || [0, 0];
  const tb = GBPhysics.tipoTiroDe(nome, tipo);
  const grubSS = !!(f.quica && tipo === 2);
  const corpos = jogadores.map((j) => ({ j, c: GBPhysics.corpoDe(j.mob) }));
  const hp = Object.fromEntries(jogadores.map((j) => [j.n, j.hp]));
  const eventos = [];
  const trilha = [];
  let fim = null;
  const MAX = 600;
  for (let k = 1; k <= MAX && !fim; k++) {
    const p = f.ensure(k);
    const ant = f.pts[k - 1];
    const x = p.x >> 8, y = p.y >> 8;
    trilha.push({ k, x, y, q: !!p.quique });
    if (p.quique) {
      const q = f.quica.quiques[f.quica.quiques.length - 1];
      eventos.push({ k, tipo: "quique", x: q.x, y: q.y, txt: `quique em ${q.bx},${q.by} -> ${q.x},${q.y}  W ${q.W} R ${q.R} A ${q.A}` });
    }
    if (f.quica) {
      if (f.quica.fim === k) { fim = { k, x, y, motivo: "fim da janela / tornado" }; break; }
    } else {
      // tiro comum: bate no terreno (1o pixel do trecho) ou num corpo
      const b = trecho(ant.x >> 8, ant.y >> 8, x, y, (px, py) => mapa.IsPixel(px, py), corpos);
      if (b) { fim = { k, x: b.x, y: b.y, motivo: b.corpo ? `corpo de ${b.corpo.nome}` : "terreno" }; break; }
      if (y > mapa.h + 100 || x < -200 || x > mapa.w + 200) { fim = { k, x, y, motivo: "saiu do mapa", fora: true }; break; }
    }
    // SS do Grub: [2] 0x488900 -> 0x458430 todo tick
    if (grubSS) {
      for (const { j, c } of corpos) {
        const v = GBPhysics.danoExplosao(dano, x, y, cr, j, c, tb);
        if (v > 0) {
          hp[j.n] -= v;
          eventos.push({ k, tipo: "dano", n: j.n, v, x, y, txt: `${j.nome} -${v} (hp ${hp[j.n]})` });
        }
      }
    }
  }
  if (fim && !fim.fora) {
    for (const { j, c } of corpos) {
      const v = GBPhysics.danoExplosao(dano, fim.x, fim.y, cr, j, c, tb);
      if (v > 0) {
        hp[j.n] -= v;
        eventos.push({ k: fim.k, tipo: "explosao", n: j.n, v, x: fim.x, y: fim.y, txt: `${j.nome} -${v} (hp ${hp[j.n]}) na explosao` });
      }
    }
  }
  return { nome, tipo, disp, dano, cr, grubSS, trilha, eventos, fim, hp, janela: f.quica && f.quica.janela, inicioQuique: f.quica && f.quica.inicio };
}

// pixel a pixel de (x0,y0) a (x1,y1): 1o solido ou corpo
function trecho(x0, y0, x1, y1, solido, corpos) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 1; i <= n; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / n), y = Math.round(y0 + ((y1 - y0) * i) / n);
    for (const { j, c } of corpos) if (j !== atirador && GBPhysics.acertaCorpo(x, y, j, c)) return { x, y, corpo: j };
    if (y >= 0 && solido(x, y)) return { x, y };
  }
  return null;
}

// ---------------------------------------------------------------- saida texto
function imprime(r) {
  const T = ["S1", "S2", "SS"][r.tipo];
  console.log(`replay ${codigo} msg ${msgIdx} tiro ${tiroIdx}: ${atirador.nome} (${r.nome}) ${T}`);
  console.log(`  disparo: boca ${gravado.s[0]},${gravado.s[1]} ang ${r.disp.ang} barra ${r.disp.barra} (dif. de forca ${r.disp.d.toFixed(2)})  vento ${vento.pot} @ ${vento.ang}`);
  console.log(`  jogadores: ` + jogadores.map((j) => `${j.n}:${j.nome}(${j.mob}) ${j.x},${j.y}`).join("  "));
  console.log(`  dano base ${r.dano}, cratera ${JSON.stringify(r.cr)}${r.janela ? `, janela ${r.janela} ticks (1o quique no tick ${r.inicioQuique})` : ""}`);
  console.log(`\n  GME (simulado):`);
  for (const e of r.eventos) console.log(`    tick ${String(e.k).padStart(3)}  ${e.txt}`);
  if (r.fim) console.log(`    tick ${String(r.fim.k).padStart(3)}  ${r.fim.fora ? "sumiu" : "explode"} em ${r.fim.x},${r.fim.y} (${r.fim.motivo})  = ${r.fim.k * 48} ms`);
  const tot = {};
  for (const e of r.eventos) if (e.n != null) tot[e.n] = (tot[e.n] || 0) + e.v;
  console.log(`    dano total: ` + (Object.keys(tot).map((n) => `${jogadores.find((j) => j.n == n).nome} ${tot[n]}`).join(", ") || "nenhum"));
  console.log(`\n  SERVIDOR (gravado no replay):`);
  console.log(`    explode em ${gravado.hole && gravado.hole.slice(0, 2)} aos ${gravado.time} ms, cratera ${JSON.stringify(gravado.hole && gravado.hole.slice(2, 4))}`);
  for (const d of gravado.damages || []) console.log(`    ${d.at != null ? `${d.at} ms` : "explosao"}  jogador ${d.n} -${d.damage} (hp ${d.hp})`);
}

// ---------------------------------------------------------------- pagina
function pagina(r) {
  // recorte do mapa em volta do tiro e dos jogadores
  const xs = [...r.trilha.map((p) => p.x), ...jogadores.map((j) => j.x), gravado.s[0]];
  const ys = [...r.trilha.map((p) => p.y), ...jogadores.map((j) => j.y), gravado.s[1]];
  const cam = gravado.path || [];
  for (let i = 0; i + 2 < cam.length; i += 3) { xs.push(cam[i]); ys.push(cam[i + 1]); }
  const x0 = Math.max(-300, Math.min(...xs) - 80), x1 = Math.min(mapa.w + 300, Math.max(...xs) + 80);
  const y0 = Math.max(-300, Math.min(...ys) - 80), y1 = Math.min(mapa.h + 50, Math.max(...ys) + 80);
  const W = x1 - x0, H = y1 - y0;
  const png = new PNG({ width: W, height: H });
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const mx = x + x0, my = y + y0, o = (y * W + x) * 4;
      const sol = mx >= 0 && mx < mapa.w && my >= 0 && my < mapa.h && mapa.IsPixel(mx, my);
      const dentro = mx >= 0 && mx < mapa.w && my < mapa.h;
      png.data[o] = sol ? 139 : dentro ? 22 : 10;
      png.data[o + 1] = sol ? 110 : dentro ? 28 : 12;
      png.data[o + 2] = sol ? 75 : dentro ? 40 : 18;
      png.data[o + 3] = 255;
    }
  const img = PNG.sync.write(png).toString("base64");
  const servidor = [];
  for (let i = 0; i + 2 < cam.length; i += 3) servidor.push([cam[i], cam[i + 1]]);
  const dados = {
    titulo: `${codigo} msg ${msgIdx} tiro ${tiroIdx}: ${atirador.nome} (${r.nome}) ${["S1", "S2", "SS"][r.tipo]}`,
    x0, y0, W, H, img,
    trilha: r.trilha, eventos: r.eventos, fim: r.fim, cr: r.cr,
    servidor, servidorFim: gravado.hole ? { x: gravado.hole[0], y: gravado.hole[1], rx: gravado.hole[2], ry: gravado.hole[3], t: gravado.time } : null,
    servidorDanos: gravado.damages || [],
    jogadores: jogadores.map((j) => ({ n: j.n, nome: j.nome, mob: j.mob, x: j.x, y: j.y, body: j.body, c: GBPhysics.corpoDe(j.mob) })),
    info: {
      disparo: `boca ${gravado.s[0]},${gravado.s[1]} · ang ${r.disp.ang} · barra ${r.disp.barra} · vento ${vento.pot} @ ${vento.ang}`,
      bloco: `dano ${r.dano} · cratera ${r.cr.join("×")}` + (r.janela ? ` · janela ${r.janela} ticks` : ""),
    },
  };
  return HTML.replace("/*DADOS*/", "const D = " + JSON.stringify(dados) + ";");
}

const HTML = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Simulação gme</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font: 13px/1.45 system-ui, sans-serif; background: #111418; color: #d7dde5; }
  header { padding: 10px 16px; border-bottom: 1px solid #2a3038; }
  h1 { font-size: 15px; margin: 0 0 4px; font-weight: 600; }
  .info { color: #9aa6b2; }
  main { display: flex; gap: 0; height: calc(100vh - 62px); }
  #palco { flex: 1; overflow: auto; position: relative; }
  canvas { image-rendering: pixelated; display: block; }
  aside { width: 360px; border-left: 1px solid #2a3038; overflow: auto; padding: 10px 14px; }
  .ctl { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  input[type=range] { flex: 1; }
  .leg span { display: inline-flex; align-items: center; gap: 5px; margin-right: 12px; }
  .leg i { width: 14px; height: 3px; display: inline-block; }
  table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
  td, th { padding: 2px 6px; text-align: left; border-bottom: 1px solid #222830; }
  th { color: #9aa6b2; font-weight: 500; }
  tr.atual { background: #2a3442; }
  h2 { font-size: 13px; margin: 14px 0 6px; color: #9aa6b2; font-weight: 600; }
  label { user-select: none; }
</style></head><body>
<header><h1 id="tit"></h1><div class="info" id="inf"></div></header>
<main>
  <div id="palco"><canvas id="cv"></canvas></div>
  <aside>
    <div class="ctl"><button id="play">▶</button><input type="range" id="tk" min="0" value="0"><span id="tkl"></span></div>
    <div class="ctl"><label>zoom <select id="zm"><option>1</option><option selected>2</option><option>3</option><option>4</option></select></label>
      <label><input type="checkbox" id="vs" checked> servidor</label></div>
    <div class="leg"><span><i style="background:#4fc3f7"></i>gme</span><span><i style="background:#ff8a65"></i>servidor</span><span><i style="background:#ffd54f"></i>quique</span></div>
    <h2>gme (simulado)</h2><table id="ev"></table>
    <h2>servidor (replay)</h2><table id="sv"></table>
  </aside>
</main>
<script>
/*DADOS*/
const cv = document.getElementById('cv'), cx = cv.getContext('2d');
const fundo = new Image(); fundo.src = 'data:image/png;base64,' + D.img;
document.getElementById('tit').textContent = D.titulo;
document.getElementById('inf').textContent = D.info.disparo + '  ·  ' + D.info.bloco;
const tk = document.getElementById('tk'), tkl = document.getElementById('tkl'), zm = document.getElementById('zm'), vs = document.getElementById('vs');
const ultimo = D.fim ? D.fim.k : D.trilha.length;
tk.max = ultimo;
const ev = document.getElementById('ev');
ev.innerHTML = '<tr><th>tick</th><th>ms</th><th>evento</th></tr>' + D.eventos.map(e => '<tr data-k="'+e.k+'"><td>'+e.k+'</td><td>'+e.k*48+'</td><td>'+e.txt+'</td></tr>').join('')
  + (D.fim ? '<tr data-k="'+D.fim.k+'"><td>'+D.fim.k+'</td><td>'+D.fim.k*48+'</td><td>'+(D.fim.fora?'sumiu':'explode')+' em '+D.fim.x+','+D.fim.y+' ('+D.fim.motivo+')</td></tr>' : '');
ev.onclick = (e) => { const tr = e.target.closest('tr[data-k]'); if (tr) { tk.value = tr.dataset.k; desenha(); } };
document.getElementById('sv').innerHTML = '<tr><th>ms</th><th>evento</th></tr>' + D.servidorDanos.map(d => '<tr><td>'+(d.at!=null?d.at:'fim')+'</td><td>jogador '+d.n+' −'+d.damage+' (hp '+d.hp+')</td></tr>').join('')
  + (D.servidorFim ? '<tr><td>'+D.servidorFim.t+'</td><td>explode em '+D.servidorFim.x+','+D.servidorFim.y+'</td></tr>' : '');
function desenha() {
  const z = +zm.value, k = +tk.value;
  cv.width = D.W * z; cv.height = D.H * z;
  cx.imageSmoothingEnabled = false;
  cx.drawImage(fundo, 0, 0, D.W * z, D.H * z);
  const P = (x, y) => [(x - D.x0 + 0.5) * z, (y - D.y0 + 0.5) * z];
  // jogadores: retangulo do corpo (0x4647a0) e pes
  for (const j of D.jogadores) {
    const c = j.c, [px, py] = P(j.x - c.W / 2, j.y - c.H - c.c2);
    cx.strokeStyle = '#a5d6a7'; cx.lineWidth = 1; cx.strokeRect(px, py, c.W * z, c.H * z);
    const [fx, fy] = P(j.x, j.y); cx.fillStyle = '#a5d6a7'; cx.fillRect(fx - 2, fy - 2, 4, 4);
    cx.font = (10 + z) + 'px system-ui'; cx.fillText(j.n + ' ' + j.nome, px, py - 4);
  }
  // servidor
  if (vs.checked && D.servidor.length) {
    cx.strokeStyle = '#ff8a65'; cx.lineWidth = 1.5; cx.beginPath();
    D.servidor.forEach(([x, y], i) => { const [a, b] = P(x, y); i ? cx.lineTo(a, b) : cx.moveTo(a, b); }); cx.stroke();
    if (D.servidorFim) { const [a, b] = P(D.servidorFim.x, D.servidorFim.y); cx.beginPath(); cx.ellipse(a, b, D.servidorFim.rx * z, D.servidorFim.ry * z, 0, 0, 7); cx.stroke(); }
  }
  // gme ate o tick k
  cx.strokeStyle = '#4fc3f7'; cx.lineWidth = 1.5; cx.beginPath();
  const tr = D.trilha.filter(p => p.k <= k);
  tr.forEach((p, i) => { const [a, b] = P(p.x, p.y); i ? cx.lineTo(a, b) : cx.moveTo(a, b); }); cx.stroke();
  for (const p of tr) { const [a, b] = P(p.x, p.y); cx.fillStyle = p.q ? '#ffd54f' : '#4fc3f7'; const s = p.q ? 6 : 3; cx.fillRect(a - s / 2, b - s / 2, s, s); }
  const atual = tr[tr.length - 1];
  if (atual) {
    const [a, b] = P(atual.x, atual.y);
    cx.strokeStyle = 'rgba(79,195,247,.5)'; cx.beginPath(); cx.arc(a, b, (D.cr[1] + 10) * z, 0, 7); cx.stroke();
  }
  if (D.fim && k >= D.fim.k && !D.fim.fora) {
    const [a, b] = P(D.fim.x, D.fim.y); cx.strokeStyle = '#4fc3f7'; cx.lineWidth = 2;
    cx.beginPath(); cx.ellipse(a, b, D.cr[0] * z, D.cr[1] * z, 0, 0, 7); cx.stroke();
  }
  // danos do tick
  for (const e of D.eventos.filter(e => e.k === k && e.n != null)) {
    const j = D.jogadores.find(j => j.n === e.n); const [a, b] = P(j.x, j.y - j.c.H - 14);
    cx.fillStyle = e.tipo === 'explosao' ? '#ff5252' : '#ffcc80'; cx.font = 'bold ' + (11 + z) + 'px system-ui'; cx.fillText('−' + e.v, a, b);
  }
  tkl.textContent = 'tick ' + k + ' · ' + k * 48 + ' ms';
  for (const tr of ev.querySelectorAll('tr[data-k]')) tr.classList.toggle('atual', +tr.dataset.k === k);
}
let anim = null;
document.getElementById('play').onclick = () => {
  if (anim) { clearInterval(anim); anim = null; return; }
  if (+tk.value >= ultimo) tk.value = 0;
  anim = setInterval(() => { tk.value = +tk.value + 1; desenha(); if (+tk.value >= ultimo) { clearInterval(anim); anim = null; } }, 48);
};
tk.oninput = zm.onchange = vs.onchange = desenha;
fundo.onload = () => { tk.value = ultimo; desenha(); };
</script></body></html>`;
