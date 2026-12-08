//Player fall and die
var Types = require("./gametypes");
var GBPhysics = require("./lib/gbPhysics");
// Raio de detonacao da mina do Raon: campo 9 do bloco do S2 no
// characterdata (8 px), lido pela ORayonMine [2] 0x495850. Na pratica so
// detona quem passa por cima. Os 90 px do cliente (RAON_MINE_WALK_DIST) sao so
// a distancia em que ela "acorda" na animacao.
const MINE_RADIUS = 8;
// Modo Jewel (OJewel, vtable 0x575888; criacao 0x43feb0, passo 0x47d870).
// Por tipo 0..3: HP, pontos do jogador e valor no medidor do time (a moeda
// que a criatura segura: 25 / 10 / 5 / -5). Ate 8 joias no mapa.
const JOIA_HP = [300, 200, 100, 100];
const JOIA_PONTOS = [100, 10, 5, 0];
const JOIA_MEDIDOR = [25, 10, 5, -5];
const JOIA_MAX = 8;
// Corpo da joia no teste de "corpo no ponto" (0x458380 -> 0x47d0c0):
// |x - jx| <= 0x5cf168 (10) e jy - 0x5cf178 (20) <= y <= jy (pe).
const JOIA_MEIA_L = 10, JOIA_ALT = 20;
// Centro do dano de explosao (0x47d1b0): (jx, jy - 0x5cf168).
const JOIA_CENTRO = 10;
var Logger = require("./lib/logger");
var GP = require("./lib/gpOriginal");
var Message = require("./lib/message");
var Shoot = require("./lib/shoot");
/*============[BUNGE]*============*/
/*============[BUNGE]*============*/

/*============[BUNGE]*============*/
var Box = require("./lib/box");
var Vector = require("./lib/vect");
const { json } = require("body-parser");
const { isArray } = require("underscore");
/*============[BUNGE]*============*/
require("setimmediate");

// World
// Niveis do Thor: mesma tabela do cliente (THOR_LEVEL). O thor.damage acumula
// durante a partida e define o nivel 1..6.
var BotChat = require("./lib/botChat");
const THOR_LEVEL = [0, 300, 900, 1800, 3200, 6000];

// Choque da bala eletrica (characterdata, bloco do tiro): [raio P (campo 9),
// campo 11, campo 12] por tipo de tiro (0 = S1, 1 = S2); o SS usa outra
// classe. Aduka S1: 70 / 40 + 20; J.D S1: 70 / 45 + 15. S2 de ambos: P = 0.
const CHOQUE_ELETRICO = {
  Aduka: [[70, 40, 20], null, null],
  "J.D": [[70, 45, 15], null, null],
};

// Dano do raio invocado por MOBILE, por nivel do Thor (valores de referencia do
// jogo original). O raio do CLIMA Thor NAO usa isto - ele continua com
// thor.damage / 2.
//   s2: dano POR RAIO (a Aduka S2 solta 3) -> total ~160 no nivel 1 a ~330 no 6
//   ss: dano do raio unico do SS
// O nivel 1 do ss e' estimado: a referencia nao tinha um valor confiavel e um
// replay do jogo original mostrou 123 com o Thor em 123.
const RAY_DAMAGE_BY_THOR = {
  s2: [53, 62, 67, 84, 94, 110],
  ss: [120, 150, 165, 187, 205, 225],
};

// Interpola entre os niveis em vez de dar saltos: dentro de um mesmo nivel o
// dano cresce junto com o thor.damage (no jogo original dois SS de nivel 3
// deram 174 e 198, conforme o Thor carregava).
function rayDamageByThor(tabela, thorDamage) {
  const d = typeof thorDamage === "number" && thorDamage > 0 ? thorDamage : 0;
  let i = 0;
  while (i + 1 < THOR_LEVEL.length && d >= THOR_LEVEL[i + 1]) i++;
  const base = tabela[i];
  const prox = tabela[i + 1];
  if (prox === undefined) return base; // nivel 6: teto
  const ini = THOR_LEVEL[i];
  const fim = THOR_LEVEL[i + 1];
  const t = fim > ini ? (d - ini) / (fim - ini) : 0;
  return Math.round(base + (prox - base) * t);
}

module.exports = class World {
  constructor(game, gameserver) {
    var self = this;
    let my_gold = 0;
    gameserver.forEachAccount(function (account) {
      if (account !== null) {
        if (account.player.check_my_ava === 1) my_gold = account.player.avaGold;
      }
    });
    this.game = game;
    this.gameserver = gameserver;

    this.work = false;
    this.shoots = {};
    this.shoots_count = 0;
    this.shoots_complete = 0;
    this.shoots_data = [];
    this.map = game.map;
    // Minas do Raon S2 (ORayonMine): ficam no mapa entre os turnos.
    this.mines = [];
    this.mineSeq = 0;
    // Joias do modo Jewel: {id, x, y, tipo, hp, dano, ultimo}
    this.joias = [];
    this.joiaSeq = 0;
    this.chat = [];
    this.shoot_complete = null;

    this.chat_complete = false;

    // GP/gold: regras do GunBound original em lib/gpOriginal.js.
    // Dano acumulado na partida por user_id (bonus de 1000/2000/3000).
    this.danoPartida = {};

    this.recetBonos();
  }

  start() {
    this.work = true;
    this.run();
  }
  /*
    shoot(noholea = false) {
        this.chat_complete = false;
        this.nohole = noholea;
        for (var id in this.shoots) {
            this.shoots_data.push({
                s: [],
                tele: [],
                exp: null,
                thor: null,
                img: null,
                time: null,
                /*tr: null,
                change: null,
                hole: [],
                damages: [],
                wave: [],
                orbit:[],
jumps:[],
                is_lightning: [],
                no_rotate: null,
                camera: null,
                /*start : {
                    t: [30],
                    ang: [302],
                    x: [30],
                    y: [30]
                },
                ss: null
            });
        }
    }
*/
  shoot(noholea = false) {
    this.chat_complete = false;
    this.nohole = noholea;
    this.shootTicks = 0;
    // turno atual, para o choque do relampago pegar cada jogador 1x por turno
    this.turnoChoque = (this.turnoChoque || 0) + 1;
    for (var id in this.shoots) {
      this.shootPushData();
    }
    // Quem andou para perto de uma mina durante o turno a detona agora.
    this.checkMines(0);
  }

  // ORayonMine [2] 0x495850: a cada tick a mina mede a distancia ate cada
  // jogador vivo; dentro do raio de ativacao chama [8] 0x494d70 ("rayon
  // bombing"), que explode NO LUGAR com o Draw Impact do tiro. Fora isso ela
  // dorme. Aqui a checagem roda quando a mina nasce, no inicio de cada tiro e
  // depois que os tiros terminam (jogadores empurrados/caidos).
  checkMines(stime) {
    const self = this;
    let explodiu = 0;
    for (const mine of self.mines) {
      if (mine.done) continue;
      let perto = !!mine.triggered; // atropelada durante uma caminhada
      self.game.room.forPlayers(function (acc) {
        const p = acc && acc.player;
        if (perto || !p || p.is_alive !== 1) return;
        const dx = p.x - mine.x, dy = p.y - mine.y;
        if (dx * dx + dy * dy <= MINE_RADIUS * MINE_RADIUS) perto = true;
      });
      if (perto) {
        self.explodeMine(mine, stime);
        explodiu++;
      }
    }
    if (explodiu) self.mines = self.mines.filter((m) => !m.done);
    return explodiu;
  }

  // --- Kalsiddon (OCarriorBullet / OBigFoot2PSSBullet) ----------------------
  // Se o tiro saiu para cima (vel.y < 1), no apice (vel.y > 0) ele se divide:
  // S1 2 teleguiados a +-60, S2 4 a +-40/+-80, SS 4 carregadores a +-30/+-90.
  // Depois disso o pai segue voando, mas ao colidir some sem explodir.
  kalsDivide(shoot) {
    const gf = shoot.gbFlight;
    if (shoot.kalsFeito) return;
    if (gf.vel0.y >= 1) { shoot.kalsFeito = true; return; } // saiu para baixo: tiro comum
    const tickApice = gf.apiceMs() / 48; // ticks do original
    if (tickApice <= 0) return;
    if (shoot.time < tickApice * 24) return;
    shoot.kalsFeito = true;
    const p = gf.ensure(tickApice);
    const d = GBPhysics.atanTab(Math.trunc(p.vx / 100), Math.trunc(p.vy / 100));
    const div = gf.kals;
    const mob = GBPhysics.MOBILES.Kalsiddon;
    const cratera = (mob.cratera || [])[shoot.type] || [35, 35];
    const IMG = Types.BULLETS;
    const filhos = [];
    if (div.ss) {
      for (const a of [30, -30, 90, -90])
        // carregador: antes de separar (tick 30) explode ao bater, como um tiro
        // comum (0x4770d0 so some sem explodir com +0x344 = 1)
        filhos.push({ ang: d + a, vel: 1536, curva: 80, carregador: true, image: IMG.KALSIDDONSS_MED, damage: GBPhysics.danoOriginal("Kalsiddon", 2) || 110 });
    } else {
      const img = shoot.type === 1 ? IMG.KALSIDDON2_TINY : IMG.KALSIDDON1_TINY;
      const dano = GBPhysics.danoOriginal("Kalsiddon", shoot.type) || (shoot.type === 1 ? 110 : 120);
      for (let i = 1; i <= div.pares; i++)
        for (const sg of [1, -1])
          filhos.push({ ang: d + sg * div.abertura * i, vel: div.vel, curva: div.curva, image: img, damage: dano });
    }
    // 0x4365e0: divisor do raio do filho = divisor do pai x numero de filhos
    for (const f of filhos) f.n = filhos.length;
    for (const f of filhos)
      this.kalsFilho(shoot, { x: p.x, y: p.y }, f, cratera, shoot.stime + tickApice * 24 * 2, tickApice * 24);
    // o pai continua so como alvo: nao fere, nao cava, nao explode. Mas a
    // varredura do OCarriorBullet ([5] 0x4763c0) ainda testa os corpos
    // (0x458380): ao tocar um mobile ele "bate" ali (passo 0x45e910 com +0x344
    // = 1 liga a flag de 0x870370 e some), e os filhos passam a perseguir esse
    // ponto. damage null + canPlayerCollide fecha o tiro no corpo sem dano.
    shoot.damage = null;
    shoot.pala_bunge = [0, 0];
    shoot.explode = null;
    shoot.canPlayerCollide = true;
    shoot.kalsSome = true;
  }
  // --- SS do Turtle (OTurtlePSSBullet 0x4a2b60 + 0x438790) ------------------
  // Parado durante a "change" (ticks 44..53, GBFlight); no tick 54 vira 6
  // OBullet a rumo-18..rumo+12 (passo 6), com o modulo da velocidade do pai e
  // gravidade/vento dobrados, e o principal some sem explodir nem cavar.
  turtleDivide(shoot) {
    const gf = shoot.gbFlight;
    if (shoot.turtleFeito || shoot.isComplete) return;
    if (shoot.time < GBPhysics.TURTLE_SS_DIVIDE_T) return;
    shoot.turtleFeito = true;
    const tick = GBPhysics.TURTLE_SS.tick + GBPhysics.TURTLE_SS.pausa;
    const dano = GBPhysics.TURTLE_SS_FILHO_DANO(GBPhysics.danoOriginal("Turtle", 2));
    const cratera = GBPhysics.TURTLE_SS_FILHO_CRATERA;
    const divPai = shoot.thorDiv != null ? shoot.thorDiv : GBPhysics.thorDivDe("Turtle", 2);
    gf.turtleFilhos().forEach((est, k) => {
      const sh = new Shoot({
        x0: Math.floor(est.x / 256),
        y0: Math.floor(est.y / 256),
        ang: 0,
        power: 0,
        type: shoot.type,
        stime: shoot.stime + tick * 24 * 2,
        account: shoot.account,
        shootId: shoot.shootId,
        gbEstado: { ...est, nome: "Turtle" },
        damage: dano,
        pala_bunge: cratera.slice(),
        image: Types.BULLETS.TURTLESS2,
        explode: Types.EXPLODE.TURTLESS2,
        ss: shoot.ss,
        canPlayerCollide: true,
        no_sound: k > 0,
        // O principal some aqui e os filhos sao Shots NOVOS: sem herdar o foco
        // a camera largava o SS na abertura. O filho do meio (k = 3, mesmo rumo do principal) leva o foco quando o
        // principal era o seguido (mesma regra do espelho/tornado).
        camera: k === GBPhysics.TURTLE_SS.filhos >> 1 && (shoot.camera === true || this.shoots_complete === 0),
        espelhos: shoot.espelhos || null,
        tornados: shoot.tornados || null,
      });
      // 0x438790 grava o numero de filhos em +0x328 (divisor do raio do Thor)
      sh.thorDiv = divPai * GBPhysics.TURTLE_SS.filhos;
      this.shoots[this.shoots_count] = sh;
      this.shoots_count++;
      this.shootPushData();
    });
    // o principal some ali: sem dano, cratera, explosao nem efeitos de fim
    shoot.damage = null;
    shoot.pala_bunge = [0, 0];
    shoot.explode = null;
    shoot.canPlayerCollide = false;
    shoot.isComplete = true;
    shoot._outOfBounds = true;
  }

  // offset: tempo do pai (ticks do servidor) em que o filho nasce; o alvo do
  // tick t do filho e' a posicao do pai em offset + t*24 (rastro do pai).
  kalsFilho(pai, pos, f, cratera, stime, offset) {
    const self = this;
    const sh = new Shoot({
      x0: Math.floor(pos.x / 256),
      y0: Math.floor(pos.y / 256),
      ang: 0,
      power: 0,
      type: pai.type,
      stime: stime,
      account: pai.account,
      shootId: pai.shootId,
      is: "homing",
      homing: { x: pos.x, y: pos.y, ang: f.ang, vel: f.vel, curva: f.curva, carregador: !!f.carregador },
      damage: f.damage,
      pala_bunge: [cratera[0], cratera[1]],
      image: f.image,
      explode: Types.EXPLODE.KALSIDDON,
      canPlayerCollide: true,
      no_sound: true,
      cratera: cratera,
      espelhos: pai.espelhos || null,
      tornados: pai.tornados || null,
    });
    // Divisor do raio do Thor (+0x328) herdado: pai x filhos (0x4365e0).
    const _divPai =
      pai.thorDiv != null
        ? pai.thorDiv
        : GBPhysics.thorDivDe("Kalsiddon", pai.type === 0 ? 0 : pai.type === 2 ? 2 : 1);
    sh.thorDiv = _divPai * (f.n || 1);
    sh.homingParent = pai;
    sh.homingOffset = offset || 0;
    sh.homingCarrier = !!f.carregador;
    self.shoots[self.shoots_count] = sh;
    self.shoots_count++;
    self.shootPushData();
  }
  // Teleguiado por tick: o carregador do SS solta 1 par de netos a +-30 do
  // proprio rumo no tick 30 (0x478150) e continua so como alvo; quem alcanca o
  // pai "morre" ali (explode, ou some se for carregador).
  kalsHoming(shoot) {
    if (shoot.isComplete) return;
    const hf = shoot.homingFlight;
    if (shoot.homingCarrier && !shoot.kalsNetos && hf.s.ticks >= 30) {
      shoot.kalsNetos = true;
      // 0x478150: ao separar, o carregador marca +0x344 = 1 e vira um guia
      // (como o principal depois da divisao, mas rosa: estado "open" do
      // kalsiddonSSb). Segue como alvo dos netos e, ao bater (terreno ou corpo:
      // a varredura [5] e' a mesma 0x4763c0 do principal), some sem explodir.
      shoot.kalsGuiaEm = 30 * 24;
      shoot.damage = null;
      shoot.pala_bunge = [0, 0];
      shoot.explode = null;
      shoot.canPlayerCollide = true;
      const p = hf.pts[30] || hf.pts[hf.pts.length - 1];
      const r = hf.rumo();
      for (const a of [30, -30])
        this.kalsFilho(
          shoot,
          { x: p.x, y: p.y },
          { n: 2, ang: r + a, vel: 1536, curva: 80, image: Types.BULLETS.KALSIDDONSS_TINY, damage: GBPhysics.danoOriginal("Kalsiddon", 2) || 110 },
          shoot.cratera || [35, 35],
          shoot.stime + 30 * 24 * 2,
          30 * 24
        );
    }
    if (shoot.homingEnd && shoot.time >= (hf.pts.length - 1) * 24) {
      shoot.isComplete = true;
      if (shoot.homingCarrier || shoot.homingEnd === "tempo") shoot._outOfBounds = true;
      else {
        this.addGroundHole(shoot);
        shoot.groundCollide = true;
      }
    }
  }

  // Caminhada de um jogador (game_move): marca as minas que ficaram no trecho
  // percorrido. Elas detonam no proximo tiro (checkMines).
  trackMove(x0, y0, x1, y1) {
    for (const mine of this.mines) {
      if (mine.done || mine.triggered) continue;
      const lo = Math.min(x0, x1) - MINE_RADIUS, hi = Math.max(x0, x1) + MINE_RADIUS;
      if (mine.x >= lo && mine.x <= hi && Math.abs(mine.y - y1) <= 25) mine.triggered = true;
    }
  }

  // A explosao e' um andador de 0 px: nasce no lugar da mina e explode no
  // primeiro tick, reaproveitando cratera, dano e o path para o cliente.
  explodeMine(mine, stime) {
    const self = this;
    mine.done = true;
    const shootConfig = {
      x0: mine.x,
      y0: mine.y,
      ang: 0,
      power: 0,
      type: mine.type,
      stime: stime || 0,
      account: mine.account,
      shootId: 0,
      is: "mine",
      walk: true,
      map: self.map,
      dir: "RIGHT",
      walk_max: 0,
      damage: mine.damage,
      pala_bunge: mine.pala_bunge,
      image: mine.image,
      explode: mine.explode,
      no_sound: true,
      mineId: mine.id,
    };
    self.shoots[self.shoots_count] = new Shoot(shootConfig);
    self.shoots[self.shoots_count].falseAngle = false;
    self.shoots_count++;
    self.shootPushData();
  }

  run() {
    var self = this;
    setImmediate(function () {
      self.update();
    });
  }

  update() {
    var self = this;
    if (this.shoots_count > 0) {
      // Rede de segurança: se o loop da física rodar demais (projétil que nunca
      // completa), força o fim do disparo para não travar o turno.
      this.updateTicks = (this.updateTicks || 0) + 1;
      if (this.updateTicks > 20000) {
        this.updateTicks = 0;
        var _acc0 = this.shoots[0] ? this.shoots[0].account : null;
        var _sd = this.shoots_data.slice(0);
        var _ch = this.chat;
        this.applyPendingDeaths();
        // Descarta tambem os projeteis: sem isto os que causaram o estouro
        // continuavam vivos e voltavam a ser simulados no turno seguinte.
        this.shoots = {};
        this.shootTicks = 0;
        this.shoots_count = 0;
        this.shoots_complete = 0;
        this.chat = [];
        this.shoots_data = [];
        this.recetBonos();
        if (this.shoot_complete && _acc0) this.shoot_complete(_acc0, _sd, _ch);
        return;
      }
      var good_shot_message = false;
      // Relogio do disparo atual (1 tick por update).
      this.shootTicks = (this.shootTicks || 0) + 1;
      for (var id in this.shoots) {
        var shoot = this.shoots[id];
        if (shoot && !shoot.isComplete) {
          // Respeita o atraso de lancamento. Ate aqui TODOS os projeteis eram
          // simulados em paralelo desde o tick 0 e o stime so escalonava a
          // ANIMACAO no cliente. Por isso os 3 tiros da Aduka colidiam no mesmo
          // tick e no mesmo ponto: nenhum enxergava a cratera aberta pelo
          // anterior. Agora cada projetil so comeca a voar quando o relogio do
          // disparo alcanca o seu stime (stime esta na escala shoot.time * 2).
          if (this.shootTicks * 2 < shoot.stime) continue;
          // Raio do Thor: o cliente ja o desenha como instantaneo (o servidor
          // reporta time = 0 para isthor). No servidor, porem, ele viajava como
          // projetil comum: ~216 ticks do canhao ate o solo, contra apenas 100
          // ticks de intervalo entre os tiros da Aduka. A cratera so abria depois
          // que os carriers seguintes ja tinham caido, e os 3 acabavam no mesmo
          // ponto. Adiantamos o raio ate a beira do impacto; o passo final fica
          // para o fluxo normal abaixo, que cuida da cratera e do dano.
          if (shoot.isthor && !shoot._ff && !shoot.thorAt) {
            shoot._ff = true;
            var _left =
              self.map.field_left != null ? self.map.field_left : 0;
            var _right =
              self.map.field_right != null ? self.map.field_right : self.map.w;
            var _g = 0;
            while (_g++ < 20000) {
              var _n = shoot.getPosAtTime(shoot.time + 1);
              if (
                self.map.IsPixel(_n.x, _n.y) ||
                _n.y > self.map.h ||
                _n.x < _left ||
                _n.x > _right
              )
                break;
              // Para tambem ao chegar perto de um jogador, para nao pular a
              // colisao com quem estiver no caminho do feixe.
              var _near = false;
              self.game.room.forPlayers(function (acc) {
                if (_near || !acc || !acc.player || acc.player.is_alive !== 1)
                  return;
                if (
                  Math.abs(acc.player.x - _n.x) < 45 &&
                  Math.abs(acc.player.y - _n.y) < 45
                )
                  _near = true;
              });
              if (_near) break;
              shoot.time++;
              shoot.a = _n;
            }
          }
          //console.log("Shoot not complete\n");
          // Raio do Thor do original: explode no ponto do impacto, na hora.
          if (shoot.thorAt) {
            if (!shoot._thorAplicado) {
              shoot._thorAplicado = true;
              shoot.a = { x: shoot.thorAt.x, y: shoot.thorAt.y };
              shoot.forceHit = true;
            }
            shoot.time++;
          } else shoot.update();
          // Colisao do .gme: so no fim de cada tick do original, pela varredura
          // [5] (GBPhysics.varreduraGme). Entre os ticks o projetil so anda.
          if (shoot._varreGme === undefined) shoot._varreGme = self.usaVarreduraGme(shoot);
          if (shoot._varreGme) self.varreGme(shoot);
          // SS do Armor: passou da "paradinha" -> 2o estagio (dano x2 e
          // cratera com A x1,2; GBPhysics.ARMOR_SS). Bateu antes, fica no 1o.
          if (
            shoot.gbFlight && shoot.gbFlight.armorSS && !shoot._armorEstagio2 &&
            shoot.time >= GBPhysics.ARMOR_SS_ESTAGIO2_T
          ) {
            shoot._armorEstagio2 = true;
            if (typeof shoot.damage === "number")
              shoot.damage = Math.trunc((shoot.damage * GBPhysics.ARMOR_SS.dano) / 100);
            if (Array.isArray(shoot.pala_bunge) && shoot.pala_bunge[0] > 0)
              shoot.pala_bunge = GBPhysics.ARMOR_SS_CRATERA2.slice();
          }
          // SS do Boomer: acabou a "change" -> dano x2 e cratera com A x1,2
          // (GBPhysics.BOOMER_SS_*). Bateu antes, fica no 1o estagio.
          if (shoot.boomerSS && shoot.gbFlight && !shoot._boomerEstagio2 &&
              shoot.time >= GBPhysics.BOOMER_SS_ESTAGIO2_T) {
            shoot._boomerEstagio2 = true;
            if (typeof shoot.damage === "number") shoot.damage = Math.trunc(shoot.damage * 2);
            if (Array.isArray(shoot.pala_bunge) && shoot.pala_bunge[0] > 0)
              shoot.pala_bunge = GBPhysics.BOOMER_SS_CRATERA2.slice();
          }
          // Grub S2/SS: acabou a janela de quiques -> explode onde estiver.
          if (shoot.gbFlight && shoot.gbFlight.quica && shoot.gbFlight.quica.fim !== null &&
              shoot.time >= shoot.gbFlight.quica.fim * GBPhysics.SRV_TICKS)
            shoot.forceHit = true;
          // ForceController.cast(shoot, self.game.weather.client.active);
          ////console.log(self.shoots[id]);
          //var ang = shoot.GetAngleAtTime();

          /* |<-========================= [Stats Avatars] ===========================->| */
          var scratch_my_ava = shoot.account.player.avaScratch;
          if (shoot.account.player.check_my_ava === 0) scratch_my_ava = 0;
          //Logger.log('Scratch: ' + scratch_my_ava);
          /* |<-========================= [Stats Avatars] ===========================->| */
          shoot.move(shoot.a.x, shoot.a.y, 0);
          // Projetil sem cratera (pala_bunge 0/ausente: Frog, Raon S2/SS, que
          // so cavam quando o andador explode) nao ganha o bonus de "scratch"
          // do avatar: antes abria um buraquinho de 4 px ao tocar o mapa.
          const _pb = shoot.pala_bunge || [];
          const _cava = _pb[0] > 0 && _pb[1] > 0;
          shoot.bunge_jc = _cava
            ? [
                parseInt(Math.round(parseInt(scratch_my_ava / 5) + _pb[0])),
                parseInt(Math.round(parseInt(scratch_my_ava / 5) + _pb[1])),
              ]
            : [0, 0];
          if (shoot.walking) this.checkWalker(shoot);
          if (shoot.gbFlight && shoot.gbFlight.kals) this.kalsDivide(shoot);
          if (shoot.gbFlight && shoot.gbFlight.turtleSS) this.turtleDivide(shoot);
          if (shoot.homingFlight) this.kalsHoming(shoot);
          this.checkCollision(shoot);
          // SS do Grub (OMagePSSBullet [2] 0x488900): todo tick do original
          // chama 0x458430(x, y, this, 1, 0, 0) = dano de explosao (0x464ab0,
          // sem excluir o dono) em quem estiver no raio, com o bloco SS (27,
          // A 36). E' o "tremor" do alvo; so a explosao final (0x48e090) cava,
          // chama o Thor e conta como impacto de tiro.
          if (
            shoot.gbFlight && shoot.gbFlight.quica && shoot.type === 2 &&
            !shoot.isComplete && shoot.time > 0 && shoot.time % GBPhysics.SRV_TICKS === 0
          )
            this.danoContinuo(shoot);
          this.checkWeatersCast(shoot);
          if (!shoot.damageComplete) this.mageSSEscudo(shoot);

          if (!shoot.damageComplete) {
            self.game.room.forPlayers(function (account) {
              let player = account.player;
              // //console.log({id:player.user_id,position:player.position,alive:player.is_alive});
              account.update();
              // console.log(self.game.weather.client.active);
              // Como no .gme, quem zera o HP no meio do turno continua tomando
              // os acertos (0x464ab0 so ignora a flag +0x4d8, que o cliente liga
              // apenas na queda para fora do mapa; a morte por HP vem depois do
              // turno). O HP segue negativo aqui e o cliente mostra o dano de
              // cada acerto pela diferenca do HP real (Player2.ChangeHPShield).
              if (player.is_alive === 1) {
                if (!shoot.canCollide) {
                  /** @WTF is this */
                  var p2 = 20 * 20;
                  var xxdx = shoot.x0 - shoot.a.x;
                  var xxdy = shoot.y0 - shoot.a.y;
                  var p3 = xxdx * xxdx + xxdy * xxdy;
                  if (p2 < p3) {
                    shoot.canCollide = true;
                    //Logger.log('canCollide ' + shoot.canCollide);
                  }
                  /** @end WTF do this */
                } else if (shoot.isComplete) {
                  shoot.canCollide = true;
                }
                var penalty = false;

                let timxx = shoot.time * 2;
                let fullcollide = false;
                let areacollide = false;
                // Corpo do original (0x4647a0): retangulo W x H acima dos pes,
                // deslocado pela inclinacao; o projetil e' um ponto.
                const _mobAlvo = Types.MOBILES[player.mobile];
                const corpo = GBPhysics.corpoDe(_mobAlvo && _mobAlvo.name);
                let x11 = shoot._varreGme
                  ? shoot._gmeHit && shoot._gmeHit.corpo === player ? 0 : 1
                  : GBPhysics.acertaCorpo(shoot.a.x, shoot.a.y, player, corpo) ? 0 : 1;
                // SS do Nak (ONakPSSBullet [5] 0x48a8f0): atravessa o terreno e
                // explode quando 0x42a780 acha um mobile com (x, y - 10) a menos
                // de A / div do projetil (A = 70; div 4 nos 10 primeiros ticks do
                // original, 3 depois - [2] 0x452800 grava +0x34c).
                // Tambem explode ao tocar o corpo (0x458380), como os outros.
                // (World.varreGme "nakSS": o acerto por proximidade chega aqui
                // como _gmeHit.corpo.)
                let distf = {
                  x: Math.sqrt(Math.pow(player.x - shoot.a.x, 2) + 0),
                  y: Math.sqrt(0 + Math.pow(player.y - shoot.a.y, 2)),
                  t: Math.sqrt(
                    Math.pow(player.x - shoot.a.x, 2) +
                      Math.pow(player.y - shoot.a.y, 2)
                  ),
                };
                let dm = shoot.damage;
                // False angle do atirador: dano base reduzido (a mina do Raon
                // explode em outro turno e marca falseAngle = false).
                const anguloFalso =
                  shoot.falseAngle !== undefined
                    ? shoot.falseAngle
                    : !!(shoot.account && shoot.account.player && shoot.account.player._falseAngle);
                if (anguloFalso && typeof dm === "number") dm *= GBPhysics.FALSE_ANGLE_DAMAGE;
                let heal = shoot.heal;
                let shdm = 0;

                // Raio do S2 do Lightning: a diagonal so para no terreno.
                // Sapo do Frog (OAmoeba/OPSSAmoeba) nao explode ao tocar o corpo: so
                // no 32o tick (0x48d400 / 0x453a80).
                if (shoot.canCollide && x11 === 0 && !shoot.atravessaCorpo && !shoot.crawl) fullcollide = true;

                // Varredura do SS da Aduka (OAdukaPSSBullet, 0x4515e0): a cada
                // tick o projetil testa os 8 jogadores com 0x42a780 - distancia
                // de (x, y - 10) do jogador ao projetil < A / div, com A = 160 e
                // div = 4 nos 10 primeiros ticks do original (40 px), 3 depois
                // (~53 px). So inimigo vivo; um raio por passagem: a marca do
                // jogador (0x57c) so e' limpa quando ele sai do raio, e o raio
                // cai NO jogador, nao no projetil.
                const _varre = shoot.addAtCollide && !shoot.canPlayerCollide && !shoot.isthor;
                // So no fim do tick do original, em volta do pixel do tick ANTERIOR
                // (+0xb4/+0xbc ainda nao atualizado quando a varredura roda).
                const _pv = shoot._varreGme ? shoot._gmeTick : { PX: shoot.a.x, PY: shoot.a.y };
                if (_varre && _pv) {
                  const _raio = Math.trunc(160 / (shoot.time < 10 * 24 ? 4 : 3)); // A / div inteiro
                  const _dentro =
                    Math.trunc(Math.hypot(player.x - _pv.PX, player.y - 10 - _pv.PY)) < _raio;
                  if (!shoot._hitPlayers) shoot._hitPlayers = {};
                  if (!_dentro) shoot._hitPlayers[player.user_id] = false;
                  else if (
                    !shoot._hitPlayers[player.user_id] &&
                    player.team !== shoot.account.player.team
                  ) {
                    shoot._hitPlayers[player.user_id] = true;
                    self.addAtCollide(Object.assign(Object.create(Object.getPrototypeOf(shoot)), shoot, { a: { x: player.x, y: player.y }, thorDiv: 0 }));
                  }
                }

                if (shoot.groundCollide || fullcollide || shoot.isComplete) {
                  if (
                    shoot.account.player.TELEPORT == 1 &&
                    (self.map.w < shoot.a.x ||
                      self.map.h < shoot.a.y ||
                      self.map.GetUnder(player.x, player.y, 0) === 0)
                  ) {
                    shoot.cancelTele = true;
                  }
                  /*
									console.log({
										is:"teleport",
										tamañoMapa		: {
											h:self.map.h,
											w:self.map.w,
										},
										pocicionDisparo	: shoot.a,
										condicionA		: self.map.w < shoot.a.x,
										condicionB		: self.map.h < shoot.a.y
									});*/
                  if (
                    shoot.bonos &&
                    shoot.account.player.team === player.team &&
                    self.game.room.event_game_room === 0
                  ) {
                    penalty = true;
                  }

                  if (distf.t <= 60 && shoot.heal) {
                    //distancia
                    heal -= distf.t / 2;
                    areacollide = true;
                  } else if (shoot.damage == null && shoot.canPlayerCollide) {
                    shoot.isComplete = true;
                    shoot.damageComplete = true;
                  } else if (typeof dm === "number") {
                    // Dano do original (0x464ab0): elipse da cratera + 10 px,
                    // queda linear ate o centro do corpo, bonus de ate 20% no
                    // meio do corpo e defesa do mobile atingido. Vale tambem
                    // para o acerto direto (a explosao e' no ponto do acerto).
                    // ATENCAO: o bonus de ataque (Shoot: +avaAttack/2) e a
                    // guarda (Player.disHpShield: -avaGuard/2) sao do
                    // DragonBound; os multiplicadores de ataque do .gme
                    // (tiro+0xd0, +0xc0, +0xc8) nao foram identificados.
                    // Detalhes em GBPhysics.danoExplosao.
                    const _cr =
                      shoot.bunge_jc && shoot.bunge_jc[1] > 0 ? shoot.bunge_jc : [10, 10];
                    const _tb =
                      shoot.tiroBits != null
                        ? shoot.tiroBits
                        : GBPhysics.tipoTiroDe(GBPhysics.nomeOriginalDe(shoot, Types), shoot.type);
                    const _v = GBPhysics.danoExplosao(dm, shoot.a.x, shoot.a.y, _cr, player, corpo, _tb);
                    if (_v > 0) {
                      dm = _v;
                      areacollide = true;
                      // S2 do Ice (OIceBullet 0x4785d0): passa o vetor {0,0,5,0}
                      // ao 0x464ab0 -> +5 de vulnerabilidade a tiros do bit 2.
                      if (shoot.type === 1 && !shoot.isthor && GBPhysics.nomeOriginalDe(shoot, Types) === "Ice")
                        GBPhysics.somaVuln(player, [0, 0, 5, 0]);
                    } else if (fullcollide) dm = 0;
                  }
                  if (fullcollide || areacollide) {
                    /** @Begin add Shoots */
                    if (!shoot.canPlayerCollide && !_varre) {
                      if (!shoot._hitPlayers) shoot._hitPlayers = {};
                      if (!shoot._hitPlayers[player.user_id]) {
                        shoot._hitPlayers[player.user_id] = true;
                        self.addAtCollide(shoot);
                      }
                    }
                    if (areacollide && shoot.area) {
                      shoot.a = {
                        x: player.x,
                        y: player.y,
                      };
                      self.addShootQueue(shoot);
                    }
                    if (
                      !self.map.IsPixel(shoot.a.x, shoot.a.y) &&
                      shoot.is == "digger"
                    )
                      shoot.canPlayerCollide = true;
                    /** @End add Shoots */
                    if (shoot.canPlayerCollide) {
                      if (player.shield > 0 && !shoot.heal) {
                        //Logger.cyan("#1 Shield: "+player.shield+" - DameShot: "+dm+" - User: "+player.game_id);
                        shdm = player.shield - dm;
                        if (shdm === 0) {
                          player.setShield(0);
                          if (shoot.teleport && shoot.image === Types.BULLETS.JD2) {
                            self.shoots_data[self.shoots_complete].damages.push(
                              {
                                n: player.game_position,
                                movex: shoot.a.x,
                                hp: player.hp,
                                damage: 0,
                                shield: player.shield,
                              }
                            );
                          } else {
                            self.shoots_data[self.shoots_complete].damages.push(
                              {
                                n: player.game_position,
                                hp: player.hp,
                                damage: 0,
                                shield: player.shield,
                              }
                            );
                          }
                        } else if (shdm < 0) {
                          player.setShield(0);
                          player.disHpShield(Math.floor(Math.abs(shdm)), 0);
                          if (shoot.teleport && shoot.image === Types.BULLETS.JD2) {
                            self.shoots_data[self.shoots_complete].damages.push(
                              {
                                n: player.game_position,
                                movex: shoot.a.x,
                                hp: player.hp,
                                damage: 0,
                                shield: player.shield,
                              }
                            );
                          } else {
                            self.shoots_data[self.shoots_complete].damages.push(
                              {
                                n: player.game_position,
                                hp: player.hp,
                                damage: 0,
                                shield: player.shield,
                              }
                            );
                          }
                        } else {
                          player.setShield(Math.floor(Math.abs(shdm)));
                          if (shoot.teleport && shoot.image === Types.BULLETS.JD2) {
                            self.shoots_data[self.shoots_complete].damages.push(
                              {
                                n: player.game_position,
                                movex: shoot.a.x,
                                hp: player.hp,
                                damage: +shdm,
                                shield: player.shield,
                              }
                            );
                          } else {
                            self.shoots_data[self.shoots_complete].damages.push(
                              {
                                n: player.game_position,
                                hp: player.hp,
                                damage: +shdm,
                                shield: player.shield,
                              }
                            );
                          }
                        }
                      } else {
                        if (shoot.heal > 0)
                          player.disHpShield(Math.floor(-Math.abs(heal)), 0);
                        else player.disHpShield(Math.floor(Math.abs(dm)), 0);
                        if (shoot.teleport && shoot.type == 1) {
                          player.x = shoot.a.x;
                          self.shoots_data[self.shoots_complete].damages.push({
                            n: player.game_position,
                            movex: shoot.a.x,
                            hp: player.hp,
                            damage: dm,
                            shield: player.shield,
                          });
                        } else if (shoot.teleport && shoot.type == 2) {
                          if (player.x > shoot.a.x) player.x = shoot.a.x + 100;
                          else player.x = shoot.a.x - 100;
                          self.shoots_data[self.shoots_complete].damages.push({
                            n: player.game_position,
                            movex: player.x,
                            hp: player.hp,
                            damage: dm,
                            shield: player.shield,
                          });
                        } else if (heal > 0) {
                          self.shoots_data[self.shoots_complete].damages.push({
                            n: player.game_position,
                            heal: heal,
                            hp: player.hp,
                          });
                        } else {
                          self.shoots_data[self.shoots_complete].damages.push({
                            n: player.game_position,
                            damage: dm,
                            hp: player.hp,
                          });
                        }
                      }

                      // Bonus de tiro/dano (Good/Excellent/Team Damage...) saem
                      // dos danos do turno em procesBonos (lib/gpOriginal.js).

                      // Nao mata na hora: o personagem fica em campo ate o ULTIMO
                      // tiro da rodada terminar, para tomar (e acumular) os demais
                      // hits. Sem isto a Aduka matando no 1o dos 6 raios do dual
                      // fazia o alvo sumir e os outros 5 passavam direto.
                      // O kill entra no placar so uma vez, aqui.
                      if (player.hp <= 0 && !player.pending_death) {
                        player.pending_death = true;
                        BotChat.onKill(shoot.account, player, self.game && self.game.room);
                        self.bonos.kills.push([
                          player.game_position,
                          true,
                          penalty,
                        ]);
                      }
                      if (heal > 0)
                        self.bonos.totaldamage += shdm > 0 ? shdm : dm;

                      shoot.isComplete = true;
                      shoot.damageComplete = true;
                      if (!shoot.groundCollide) {
                        self.addGroundHole(shoot);
                        account.update();
                      }
                    }
                  }

                  /*============[BUNGE]*============*/
                  if (player.is_alive) {
                    player.falling = false;
                    if (typeof player.y === "undefined" || player.y === 2000) {
                      Logger.info("BUNGE CODE #1");
                      //Logger.info("Player ["+player.game_id+"] fall and die");
                      player.falling = true;
                      shoot.chat_complete = true;
                      player.is_alive = 0;
                      player.setAlive(0);
                      player.cause_by = shoot.account.player.game_id;
                      BotChat.onKill(shoot.account, player, self.game && self.game.room);
                      self.chat.push(Types.GAMEMSG.x_bunge_y);
                      self.chat.push(player.game_position);
                      self.bonos.kills.push([
                        player.game_position,
                        false,
                        penalty,
                      ]);
                      self.chat.push(Types.GAMEMSG.bbp_fantastic_shot);
                      //Logger.log("Status: "+player.is_alive+" -  Player: "+player.game_id);
                      account.update();
                    } else {
                      //Logger.info("BUNGE CODE #2");
                      //Logger.debug("Player ["+player.game_id+"] fall and not die");
                      var yf = self.map.GetUnder(player.x, player.y, 0);
                      if (yf === 0 && player.is_alive) {
                        //Logger.data("BUNGE CODE #2.1");
                        var tmp_y = 0;
                        var tmp_c = 1;
                        var tmp_under = 0;
                        do {
                          //Logger.data("BUNGE CODE #2.2");
                          tmp_y = self.map.GetUnder(player.x, player.y + tmp_c);
                          if (player.y + tmp_c > self.map.h) {
                            //Logger.data("BUNGE CODE #2.3");
                            player.falling = true;
                            player.y = self.map.h;
                            tmp_y = -1;
                            self.chat.push(Types.GAMEMSG.bbp_fantastic_shot);
                            //Logger.debug("World player falling 1");
                            self.chat.push(Types.GAMEMSG.x_bunge_y);
                            self.chat.push(shoot.account.player.game_position);
                            self.bonos.kills.push([
                              player.game_position,
                              false,
                              penalty,
                            ]);
                            //Logger.data("BUNGE CODE #2.4");
                          }
                          tmp_c++;
                        } while (tmp_y == 0);
                        if (tmp_y !== 0) {
                          //Logger.data("BUNGE CODE #2.5");
                          player.y = tmp_y;
                          if (player.box === null) {
                            //Logger.data("BUNGE CODE #2.6");
                            player.box = new Box(
                              new Vector(player.x, player.y),
                              36,
                              40,
                              0
                            );
                          } else {
                            //Logger.data("BUNGE CODE #2.7");
                            player.box.setp(new Vector(player.x, player.y));
                          }
                          //Logger.data("BUNGE CODE #2.8");
                        }
                        //Logger.data("BUNGE CODE #2.9");
                      } else {
                        //Logger.data("BUNGE CODE #2.10");
                        player.y = yf;
                        if (player.box === null) {
                          //Logger.data("BUNGE CODE #2.11");
                          player.box = new Box(
                            new Vector(player.x, player.y),
                            36,
                            40,
                            0
                          ); //36, 40
                        } else {
                          //Logger.data("BUNGE CODE #2.12");
                          player.box.setp(new Vector(player.x, player.y));
                          //Logger.cyan("Mis Datos ["+player.game_id+"] de posicion: x: "+player.x+" - y: "+player.y);
                        }
                        //Logger.data("BUNGE CODE #2.13");
                      }
                      //Logger.data("BUNGE CODE #2.14");
                    }
                  }
                  /*============[BUNGE]*============*/
                }
              }
            });
          }
          if (shoot.isComplete) {
            this.shoots_data[this.shoots_complete].s.push(shoot.x0);
            this.shoots_data[this.shoots_complete].s.push(shoot.y0);
            this.shoots_data[this.shoots_complete].s.push(shoot.ang);
            this.shoots_data[this.shoots_complete].s.push(shoot.power);
            this.shoots_data[this.shoots_complete].s.push(
              shoot.ax ? shoot.ax : shoot.friccion
            );
            this.shoots_data[this.shoots_complete].s.push(
              shoot.ay ? shoot.ay : shoot.weight
            );
            this.shoots_data[this.shoots_complete].s.push(shoot.stime);
            // Tiro que saiu da tela nao explode. O cliente chama CreateExplode
            // (que toca AudioPlay do som de impacto) sempre que um tiro completa;
            // sem zerar o exp aqui, a bala perdida na parede da sala fazia o som
            // de impacto - mesma raiz do raio da Aduka disparando fora da tela.
            this.shoots_data[this.shoots_complete].exp = shoot._outOfBounds
              ? null
              : shoot.account.player.TELEPORT == 1
              ? 7
              : shoot.explode; //EXPLODE
            // Som do original (tabelas do .gme por mobile x tiro): disparo so
            // nos projeteis do disparo; explosao em tudo que o mobile cria
            // (filhos inclusive), menos clima/teleporte/itens.
            {
              const sd = this.shoots_data[this.shoots_complete];
              const nm = GBPhysics.nomeOriginalDe(shoot, Types);
              const som = nm && GBPhysics.SONS[nm];
              const t = shoot.type === 1 ? 1 : shoot.type === 2 ? 2 : 0;
              if (som && shoot.gb && !shoot.gb.item) sd.sf = som.disparo[t];
              if (som && sd.exp != null && !(shoot.isthor && shoot.thorClima) &&
                ![Types.EXPLODE.TELEPORT, Types.EXPLODE.ELECTRIC, Types.EXPLODE.SUN, Types.EXPLODE.USEITEM].includes(sd.exp))
                sd.se = som.explosao[t];
            }
            this.shoots_data[this.shoots_complete].thor = shoot.isthor;
            this.shoots_data[this.shoots_complete].img =
              shoot.account.player.TELEPORT == 1 ? 10 : shoot.image; //BULLETS
            if (shoot.account.player.TELEPORT == 1) {
              if (!shoot.cancelTele) {
                const td = this.teleDestino(shoot);
                // [jogador, chegada x, y, final x, y]: o cliente poe o mobile na
                // chegada e anda/cai ate o final; o servidor fica com o final.
                this.shoots_data[this.shoots_complete].tele.push(
                  shoot.account.player.game_position,
                  td.x, td.y, td.x, td.yFim
                );
              }
              shoot.account.player.TELEPORT = 0;
            }
            this.shoots_data[this.shoots_complete].orbit = shoot.orbit;
            this.shoots_data[this.shoots_complete].wave = shoot.wave;
            /*this.shoots_data[ this.shoots_complete ].change.at = shoot.at;
						this.shoots_data[ this.shoots_complete ].change.exp = shoot.explodeC;
						this.shoots_data[ this.shoots_complete ].change.img = shoot.imageC;*/
            this.shoots_data[this.shoots_complete].is_lightning =
              shoot.isLightning;
            this.shoots_data[this.shoots_complete].no_rotate = shoot.no_rotate;
            this.shoots_data[this.shoots_complete].camera = shoot.camera;
            this.shoots_data[this.shoots_complete].behind = shoot.behind;
            this.shoots_data[this.shoots_complete].no_sound = shoot.no_sound;
            // Efeitos visuais de clima (Force/Lightning/Black) sao detectados
            // durante o voo, mas o slot correto so e conhecido AGORA. Antes eram
            // gravados em shoots_data[shoots_complete], que aponta para o proximo
            // projetil a terminar: com mobiles multi-projetil (Aduka S2 = 3,
            // Bigfoot/Dragon SS = 8, Boomer S2 = 4, e Dual dobrando tudo) o efeito
            // caia no slot errado e era sobrescrito pelos projeteis seguintes.
            if (shoot._weatherTr)
              this.shoots_data[this.shoots_complete].tr = shoot._weatherTr;
            if (shoot._weatherBlackAt != null)
              this.shoots_data[this.shoots_complete].black_at =
                shoot._weatherBlackAt;
            this.shoots_data[this.shoots_complete].s.push(shoot.image);
            this.shoots_data[this.shoots_complete].time = shoot.isthor
              ? 0
              : shoot.time * 2;
            this.shoots_data[this.shoots_complete].ss = shoot.ss;
            // Fisica do GunBound original: o cliente so sabe desenhar parabola
            // (x0,y0,ang,power,ax,ay). Manda a trajetoria pronta, que ele le via
            // CShot.GetPosAtPath; orbita e onda do DragonBound ficam de fora
            // (o desvio do original ja esta no path, e e' ele que colide).
            if (shoot.mineId) {
              // a mina sai do mapa no cliente quando explode
              (this.shoots_data[this.shoots_complete].mines_remove =
                this.shoots_data[this.shoots_complete].mines_remove || []).push(shoot.mineId);
            }
            if (shoot.walking && shoot.walkPath) {
              const wp = shoot.walkPath.slice();
              wp.push(shoot.a.x, shoot.a.y, shoot.walkCode());
              this.shoots_data[this.shoots_complete].path = wp;
            } else if (shoot.homingFlight) {
              this.shoots_data[this.shoots_complete].path = shoot.homingPath(shoot.time);
              this.shoots_data[this.shoots_complete].behind_at =
                GBPhysics.intervalosAtras(shoot.homingFlight.pts, shoot.time / 24);
              if (shoot.kalsGuiaEm)
                this.shoots_data[this.shoots_complete].change = {
                  at: shoot.kalsGuiaEm * 2,
                  img: Types.BULLETS.KALSIDDONSS_MED_OPEN,
                  exp: null,
                };
              this.shoots_data[this.shoots_complete].no_camera = true;
            } else if (shoot.gbFlight) {
              this.shoots_data[this.shoots_complete].path =
                shoot.gbFlight.clientPath(shoot.time);
              this.shoots_data[this.shoots_complete].behind_at =
                GBPhysics.intervalosAtras(shoot.gbFlight.pts, shoot.time / 24);
              this.shoots_data[this.shoots_complete].orbit = undefined;
              this.shoots_data[this.shoots_complete].wave = undefined;
              // Projeteis que oscilam em volta do voo (laser do Raon, orbita do
              // Trico, onda da Turtle) nao levam a camera: ela tremia seguindo
              // a oscilacao. O cliente pula estes ao escolher quem seguir.
              // Agora seguem pelo CENTRO do voo (cam_path, sem a oscilacao).
              if (["laser", "orbita", "onda"].includes(shoot.gbFlight.mov))
                this.shoots_data[this.shoots_complete].cam_path =
                  shoot.gbFlight.clientPathCentro(shoot.time);
            }

            // Hurricane / Boomer Shot do original (flags G+0x26d44 / G+0x26d54
            // do .gme, lidas no FUN_004d84d0): passou por tornado / acertou
            // voando no sentido horizontal contrario ao do disparo (vento ou
            // bumerangue o trouxe de volta; espelho e tornado nao contam).
            // Nao enumeravel: fica so no servidor, nao vai no pacote.
            {
              const vf = shoot.gbFlight || shoot.homingFlight;
              if (vf && vf.pts && vf.pts.length && !shoot._outOfBounds) {
                const k = Math.min(vf.pts.length - 1, Math.floor(shoot.time / 24));
                const torn = vf.tickTornado != null && vf.tickTornado <= k;
                const esp = vf.tickEspelho != null && vf.tickEspelho <= k;
                const u = vf.pts[k];
                const sx0 = vf.vel0 ? Math.sign(vf.vel0.x) : 0;
                const sx1 = u && u.vx != null ? Math.sign(u.vx) : 0;
                Object.defineProperty(this.shoots_data[this.shoots_complete], "voo", {
                  value: { tornado: torn, voltou: !torn && !esp && !vf.quica && sx0 !== 0 && sx1 !== 0 && sx0 !== sx1 },
                  enumerable: false, configurable: true, writable: true,
                });
              }
            }

            // Segmento apenas refletido (tornado/espelho) nao dispara os efeitos
            // de fim: eles migraram para o proximo segmento em _carryEndEffects.
            // Tiro que saiu da tela tambem nao dispara: ele se perdeu, nao acertou.
            if (!shoot._continues && !shoot._outOfBounds) {
              self.addAtMaxT(shoot);
              self.addAtEnd(shoot);
              self.addAtTime(shoot);
              if (!shoot.isthor) self.choqueEletrico(shoot);
              if (!shoot.isthor) self.cristalJD(shoot);
              if (!shoot.isthor) self.tricoChamas(shoot);
              if (!shoot.isthor) self.iceSSVuln(shoot);
              if (!shoot.isthor) self.dragonFilhotes(shoot);
              if (!shoot.isthor) self.choqueSlash(shoot);
            }
            // Tiro que saiu da tela (fundo/laterais) some sem invocar nada:
            // nem o raio do Thor nem o raio do clima.
            // Chamas do SS do Trico sao objetos de explosao (0x435da0), nao
            // projeteis: no .gme so a colisao de projetil chama o Thor/clima.
            if (!shoot._outOfBounds && !shoot.tricoChama) self.addWeatherDamage(shoot);

            //	console.log("====================== Final Shoot ============================")
            //	console.log(`Shoot`, this.shoots_data[this.shoots_complete])
            //	console.log("===============================================================")
            this.shoots_complete++;
          }
        }
      }
      // Antes de fechar o turno: alguem foi parar perto de uma mina?
      if (
        this.shoots_count <= this.shoots_complete &&
        this.mines.length &&
        this.checkMines(this.shootTicks * 2)
      ) {
        setImmediate(function () {
          self.update();
        });
        return;
      }
      if (this.shoots_count <= this.shoots_complete) {
        // Todos os tiros terminaram: agora quem ficou sem vida sai de campo.
        this.applyPendingDeaths();
        this.shoots_count = 0;
        this.shoots_complete = 0;
        this.updateTicks = 0;
        this.procesBonos({
          account: self.shoots[0].account,
          shoots_data: self.shoots_data.slice(0),
          chat: this.chat,
          bonos: this.bonos,
          tiroCostas: !!(self.shoots[0].account.player && self.shoots[0].account.player._tiroCostas),
        }).then((data) => {
          //	console.log({is:"world shoot compleate", data:data});
          this.shoot_complete(data.account, data.shoots_data, data.chat);
          this.chat = [];
          this.shoots_data = [];
          this.recetBonos();
        });
        //.catch((error)=>console.log({is:"world shoot compleate",error:error}))
      }
      setImmediate(function () {
        self.update();
      });
    }
  }

  onShootComplete(callback) {
    this.shoot_complete = callback;
  }
  // Mapa posicao -> player (jogadores e bots) da sala.
  jogadoresPorPosicao() {
    const m = {};
    const room = this.game && this.game.room;
    if (!room) return m;
    const pega = function (acc) {
      if (acc && acc.player) m[acc.player.game_position] = acc.player;
    };
    room.forPlayers(pega);
    if (room.forBots) room.forBots(pega);
    return m;
  }

  // Bonus de GP/gold do turno, como o GunBound.gme (ver lib/gpOriginal.js).
  // Tudo calculado aqui no servidor a partir do que o servidor simulou.
  procesBonos(data) {
    const self = this;
    return new Promise(function (resolve) {
      try {
        self.calcularBonosTurno(data);
      } catch (e) {
        Logger.info("procesBonos: " + (e && e.stack ? e.stack : e));
      }
      resolve(data);
    });
  }

  calcularBonosTurno(data) {
    const atirador = data.account && data.account.player;
    if (!atirador) return;
    const room = this.game && this.game.room;
    const semGp = !!(room && room.no_bonus_user);
    const porPos = this.jogadoresPorPosicao();
    const dar = function (nome, msg) {
      const b = GP.BONUS[nome];
      atirador.addWinGoldWinGp(b[1], semGp && b[0] > 0 ? 0 : b[0]);
      if (msg !== undefined) data.chat.push(msg);
    };

    // Danos do turno: em inimigos e em aliados (o proprio atirador nao conta).
    let danoInimigo = 0;
    let danoAliado = 0;
    for (const sd of data.shoots_data || []) {
      for (const d of (sd && sd.damages) || []) {
        if (!d || d.heal || !(d.damage > 0)) continue;
        const alvo = porPos[d.n];
        if (!alvo || alvo === atirador) continue;
        if (alvo.team === atirador.team) danoAliado += d.damage;
        else danoInimigo += d.damage;
      }
    }

    // Mortes do turno: kills[i] = [posicao, porDano, mesmoTime].
    // Jewel (modo 3 do .gme, @004d29a0): mortes nao dao nem tiram GP.
    let killsInimigo = 0;
    const vistos = {};
    const semKill = !!(this.game && this.game.modoJewel && this.game.modoJewel());
    for (const k of semKill ? [] : data.bonos.kills) {
      if (vistos[k[0]]) continue;
      vistos[k[0]] = true;
      const vitima = porPos[k[0]];
      const porDano = !!k[1];
      if (porDano) data.chat.push(Types.GAMEMSG.bbp_great_shot, Types.GAMEMSG.x_killed_y, k[0]);
      if (vitima === atirador) {
        if (!porDano) dar("suicide_bunge", Types.GAMEMSG.suicide_penalty_bunge);
      } else if (vitima && vitima.team === atirador.team) {
        dar("team_kill", Types.GAMEMSG.team_kill_penalty);
      } else {
        killsInimigo++;
        if (porDano) dar("kill", Types.GAMEMSG.ending_bonus);
        else dar("bunge", Types.GAMEMSG.bunge_bonus);
      }
    }
    if (killsInimigo >= 2) dar("double_kill", Types.GAMEMSG.double_kill);

    if (danoAliado > GP.TEAM_DAMAGE_MIN) dar("team_damage", Types.GAMEMSG.team_damage_penalty);

    if (danoInimigo > 0) {
      for (const [min, nome] of GP.SHOT_TIERS)
        if (danoInimigo > min) {
          dar(nome, Types.GAMEMSG[nome]);
          break;
        }
      if (danoAliado === 0 && data.shoots_data[0] && data.shoots_data[0].s) {
        const ang = Math.abs(data.shoots_data[0].s[2]);
        if (ang >= 80 && ang <= 100) dar("ultra_high_angle", Types.GAMEMSG.ultra_high_ang);
        else if ((ang >= 70 && ang < 80) || (ang > 100 && ang <= 110))
          dar("high_angle", Types.GAMEMSG.high_ang);
      }
      // Hurricane (618), Back Shot (620) e Boomer Shot (619): so gold, com
      // dano do turno >= 50 (FUN_004d84d0). Boomer so se nao foi Back Shot.
      if (danoInimigo >= GP.TIRO_ESPECIAL_MIN) {
        const voos = (data.shoots_data || []).map((sd) => sd && sd.voo).filter(Boolean);
        if (voos.some((v) => v.tornado)) dar("hurricane", Types.GAMEMSG.hurricane_bonus);
        if (data.tiroCostas) dar("back_shot", Types.GAMEMSG.backshot_bonus);
        else if (voos.some((v) => v.voltou)) dar("boomer_shot", Types.GAMEMSG.boomer_bonus);
      }
      // 1000/2000/3000 de dano acumulado na partida.
      const id = atirador.user_id;
      const acc = this.danoPartida[id] || (this.danoPartida[id] = { dano: 0, nivel: 0 });
      acc.dano += danoInimigo;
      while (acc.nivel < GP.DAMAGE_TIERS.length && acc.dano > GP.DAMAGE_TIERS[acc.nivel][0]) {
        const nome = GP.DAMAGE_TIERS[acc.nivel][1];
        dar(nome, Types.GAMEMSG[nome]);
        acc.nivel++;
      }
    }
  }

  // Efetiva as mortes que ficaram pendentes durante a rodada.
  applyPendingDeaths() {
    var self = this;
    if (!self.game || !self.game.room) return;
    self.game.room.forPlayers(function (account) {
      if (!account || !account.player) return;
      if (account.player.pending_death) {
        account.player.pending_death = false;
        account.player.setAlive(0);
      }
    });
  }

  // Classe de varredura [5] do .gme de cada tiro (lib/gbVarre.js):
  //  "padrao"  0x45c800 e as que a copiam (0x4763c0 carrier, 0x472760 FireBall,
  //            0x47a8d0 sem corpo); teleguiados (OHommingBullet = 0x45c800)
  //  "quake"   0x491b00 broca do Nak S2 (voo do pai e a broca)
  //  "nakSS"   0x48a8f0  |  "adukaSS" 0x4515e0  |  "quica" 0x498a60/0x486a40
  // Sem varredura de projetil: andadores (objetos que andam no chao) e o raio
  // do Thor (0x441600 traca a reta na hora: tracaRaioThor).
  usaVarreduraGme(shoot) {
    if (shoot.walking || shoot.isthor || shoot.thorAt) return false;
    if (shoot.homingFlight) return "padrao";
    const f = shoot.gbFlight;
    if (!f) return false;
    if (f.quica) return "quica";
    if (shoot.is === "digger") return "quake";
    if (shoot.nakSS) return "nakSS";
    const nome = GBPhysics.nomeOriginalDe(shoot, Types);
    if (nome === "Nak" && shoot.type === 1) return "quake";
    if (nome === "Aduka" && shoot.type === 2) return "adukaSS";
    return "padrao";
  }

  // Mobile cujo corpo (0x4647a0) contem o pixel; com a carencia do
  // DragonBound (so colide a 20 px da boca do cano).
  corpoNoPonto(x, y, shoot) {
    if (shoot && !shoot.canCollide && (x - shoot.x0) ** 2 + (y - shoot.y0) ** 2 <= 400) return null;
    let r = null;
    this.game.room.forPlayers(function (acc) {
      const p = acc && acc.player;
      if (r || !p || p.is_alive !== 1) return;
      const mob = Types.MOBILES[p.mobile];
      if (GBPhysics.acertaCorpo(x, y, p, GBPhysics.corpoDe(mob && mob.name))) r = p;
    });
    return r;
  }

  // Segmento do tick k: (pos - vel) >> 8 -> pos >> 8 (a velocidade e' a do
  // centro, sem onda/orbita/laser) e o pixel do tick anterior (+0xb4/+0xbc,
  // que o passo [6] so atualiza depois da varredura).
  segmentoTick(shoot, k) {
    let a, b;
    if (shoot.homingFlight) {
      shoot.homingAvanca(k);
      const pts = shoot.homingFlight.pts;
      if (pts.length <= k) return null;
      a = pts[k - 1];
      b = pts[k];
    } else {
      const f = shoot.gbFlight;
      b = f.ensure(k);
      a = f.ensure(k - 1);
      if (f.pts.length <= k) return null;
    }
    const vx = (b.cx != null ? b.cx : b.x) - (a.cx != null ? a.cx : a.x);
    const vy = (b.cy != null ? b.cy : b.y) - (a.cy != null ? a.cy : a.y);
    return {
      X0: (b.x - vx) >> 8, Y0: (b.y - vy) >> 8, X1: b.x >> 8, Y1: b.y >> 8,
      PX: a.x >> 8, PY: a.y >> 8, b,
    };
  }

  // Um tick do original terminou (shoot.time multiplo de SRV_TICKS): roda a
  // varredura da classe. Achou: o projetil fica no ponto exato (shoot.a);
  // _gmeHit.corpo = mobile acertado, senao forceHit (terreno, saida da broca,
  // mina). _gmeTick = segmento do tick (o SS da Aduka usa no loop dos jogadores).
  varreGme(shoot) {
    const self = this;
    shoot._gmeHit = null;
    shoot._gmeTick = null;
    const T = GBPhysics.SRV_TICKS;
    if (shoot.isComplete || shoot.time <= 0 || shoot.time % T !== 0) return;
    const k = shoot.time / T;
    const sg = this.segmentoTick(shoot, k);
    if (!sg) return;
    shoot._gmeTick = sg;
    const { X0, Y0, X1, Y1 } = sg;
    // Jewel: no .gme a joia entra no "corpo no ponto" (0x458380), junto com
    // os mobiles: quem varre corpo bate nela; quem so varre terreno (ou
    // atravessa corpos) passa direto. Aqui ela conta como solido nessas
    // varreduras (o projetil explode no ponto, sem acerto direto em mobile).
    const temJoia = self.joias.length > 0;
    const solido = (x, y) => self.map.IsPixel(x, y);
    const comJoia = (f) => (temJoia ? (x, y) => f(x, y) || !!self.joiaNoPonto(x, y) : f);
    const corpo = (x, y) => self.corpoNoPonto(x, y, shoot);
    let hit = null;
    switch (shoot._varreGme) {
      case "padrao": {
        const g = shoot.gb || {};
        const semCorpo =
          shoot.atravessaCorpo ||
          GBPhysics.varreSoTerreno(GBPhysics.nomeOriginalDe(shoot, Types), shoot.type, !!g.item);
        const terreno = shoot.canMapCollide ? solido : () => false;
        hit = GBPhysics.Varre.padrao(X0, Y0, X1, Y1, semCorpo ? terreno : comJoia(terreno), semCorpo ? null : corpo);
        break;
      }
      case "quake":
        hit = GBPhysics.Varre.quake(X0, Y0, X1, Y1, comJoia(solido), corpo, shoot.is === "digger");
        break;
      case "nakSS": {
        // 0x42a780 / 0x42a940: raio A / div (A = 70; div 4 nos 10 primeiros
        // ticks, 3 depois) em volta do pixel do tick anterior; mobile medido
        // em (x, y - 10), mina no centro.
        const r = Math.trunc(70 / (shoot.time > 10 * T ? 3 : 4));
        let perto = null;
        self.game.room.forPlayers(function (acc) {
          const p = acc && acc.player;
          if (perto || !p || p.is_alive !== 1) return;
          if (Math.trunc(Math.hypot(p.x - sg.PX, p.y - sg.PY - 10)) < r) perto = p;
        });
        // 0x48ae70: o mesmo raio vale para as 8 joias (0x42a860)
        const mina = self.mines.find(
          (m) => !m.done && Math.trunc(Math.hypot(m.x - sg.PX, m.y - sg.PY)) < r
        ) || self.joias.find(
          (j) => !j.done && Math.trunc(Math.hypot(j.x - sg.PX, j.y - sg.PY)) < r
        ) || null;
        hit = GBPhysics.Varre.nakSS(X0, Y0, X1, Y1, corpo, perto, mina);
        break;
      }
      case "quica":
        if (sg.b.corpoHit) hit = { x: X1, y: Y1, corpo: sg.b.corpoHit };
        break;
      default:
        return; // adukaSS: so a proximidade, no loop dos jogadores
    }
    if (!hit) return;
    shoot._gmeHit = hit;
    shoot.a = { x: hit.x, y: hit.y };
    if (hit.corpo) shoot.canCollide = true;
    else shoot.forceHit = true;
  }

  checkCollision(shoot) {
    let self = this;
    //	console.log({isCollider:self.map.IsPixel(shoot.a.x, shoot.a.y)})
    if (
      (shoot.forceHit && !shoot.groundCollide) ||
      ((shoot._varreGme
        ? !!(shoot._gmeHit && !shoot._gmeHit.corpo)
        : self.map.IsPixel(shoot.a.x, shoot.a.y)) &&
        !shoot.groundCollide &&
        shoot.canMapCollide &&
        shoot.is != "digger") ||
      (!shoot._varreGme && !self.map.IsPixel(shoot.a.x, shoot.a.y) && shoot.is == "digger")
    ) {
      /*	console.log({
				is:"check collision",
				condicionA	: (self.map.IsPixel(shoot.a.x, shoot.a.y) && !shoot.groundCollide && shoot.canMapCollide && shoot.is != "digger"),
				condicionB	: (!self.map.IsPixel(shoot.a.x, shoot.a.y ) && shoot.is == "digger" ) ,
				condicionC	: (self.map.w < shoot.a.x || self.map.h < shoot.a.y),
				condicionD	: (shoot.time>shoot.killAt),
			})*/
      shoot.isComplete = true;
      self.addGroundHole(shoot);
      shoot.groundCollide = true;
    } else if (
      (self.map.field_right != null ? self.map.field_right : self.map.w) <
        shoot.a.x ||
      self.map.h < shoot.a.y ||
      shoot.a.x <
        (self.map.field_left != null ? self.map.field_left : 0) ||
      shoot.time > shoot.killAt * 2 ||
      shoot.time > 12000
    ) {
      // Destrói ao atingir o LIMITE DA TELA (campo visível): direita
      // (field_right = ground_size - offset_x), esquerda (field_left = -offset_x)
      // ou fundo (a.y > h). O terreno de colisão é menor e fica centralizado no
      // campo, por isso o projétil viaja pela margem até a borda da tela.
      // Mantido um teto de tempo (dobrado) como salvaguarda contra loop.
      shoot.isComplete = true;
      // Sair da tela NAO e' acertar: o tiro se perde. Sem esta marca os efeitos
      // de fim disparavam mesmo assim - o raio da Aduka caia como se ela tivesse
      // atingido alguma coisa.
      shoot._outOfBounds = true;
      /*	console.log({
				is:"check collision",
				condicionA	: (self.map.IsPixel(shoot.a.x, shoot.a.y) && !shoot.groundCollide && shoot.canMapCollide && shoot.is != "digger"),
				condicionB	: (!self.map.IsPixel(shoot.a.x, shoot.a.y ) && shoot.is == "digger" ) ,
				condicionC	: (self.map.w < shoot.a.x || self.map.h < shoot.a.y),
				condicionD	: (shoot.time>shoot.killAt),
			})*/
    }
  }

  //Aqui empieza las balas de weathers

  checkWeatersCast(shoot) {
    // O raio do Thor nao sofre clima nenhum: nem desvio (tornado/espelho) nem
    // dano (Force/Black). Isso vale tanto para o raio do clima Thor quanto para
    // o invocado por mobiles - e o motivo de a Aduka S2 ser imune a Force/Black:
    // seus 3 projeteis tem damage null (nao ferem) e todo o dano vem do raio.
    if (shoot.isthor) return;
    this.game.weather.active.forEach((force) => {
      if (force.isCollide(shoot.a.x)) {
        for (const cast in force.cast) {
          const isArr = Array.isArray(force.cast[cast]);
          const castName = isArr ? force.cast[cast][0] : force.cast[cast];
          if (isArr)
            this["_castWeather" + castName](shoot, force, force.cast[cast][1]);
          else this["_castWeather" + castName](shoot, force);
        }
      }
    });
  }
  _castWeatherTornado(shoot, force, config) {
    // Fisica do original e teleguiados tratam o tornado dentro da trajetoria.
    if (shoot.gbFlight || shoot.homingFlight) return;
    const v = shoot.getVelocityAtTime(shoot.time);
    // 1º contato com ESTE tornado (entrando de fora OU lançado de dentro):
    // captura a velocidade de entrada e já gera uma bala RETA (sem gravidade,
    // mesma direção, sem flip) — o zigzag fica reto desde a entrada.
    if (shoot.lastTornado !== force.px) {
      shoot.lastTornado = force.px;
      shoot.countTornado = 2; // voltas neste tornado
      shoot.tornadoVx = Math.abs(v.x);
      shoot.tornadoVy = v.y;
      shoot.tornadoWeight = shoot.weight;
      shoot.tornadoFriccion = shoot.friccion;
      shoot.countMirror = 0;
      shoot.lastMirror = null;
      const entryVx = v.x >= 0 ? shoot.tornadoVx : -shoot.tornadoVx; // mantém a direção
      const entryConfig = {
        ...config,
        countTornado: shoot.countTornado, // NÃO decrementa (não é quicada, é a entrada)
        lastTornado: shoot.lastTornado,
        tornadoVx: shoot.tornadoVx,
        tornadoVy: shoot.tornadoVy,
        tornadoWeight: shoot.tornadoWeight,
        tornadoFriccion: shoot.tornadoFriccion,
        _nextVx: entryVx,
      };
      this._castWeatherMirrorTornado(shoot, force, entryConfig);
      return;
    }
    if (shoot.countTornado < 0) return; // já saiu

    const movingRight = v.x >= 0;
    const nearEdge = !force.isCollide(shoot.a.x, -6);
    // Toca a borda movendo-se PRA FORA (captura inclusive tiros lançados de dentro):
    const atRightEdge = movingRight && nearEdge && shoot.a.x >= force.px;
    const atLeftEdge = !movingRight && nearEdge && shoot.a.x <= force.px;

    if (atRightEdge || atLeftEdge) {
      shoot.countMirror = 0;
      shoot.lastMirror = null;
      const baseCfg = {
        ...config,
        lastTornado: shoot.lastTornado,
        tornadoVx: shoot.tornadoVx,
        tornadoVy: shoot.tornadoVy,
        tornadoWeight: shoot.tornadoWeight,
        tornadoFriccion: shoot.tornadoFriccion,
      };
      if (shoot.countTornado > 0) {
        // QUICADA: flip horizontal, reta (sem gravidade). O vertical vem da ENTRADA.
        shoot.countTornado--;
        const nextVx = atRightEdge ? -shoot.tornadoVx : shoot.tornadoVx;
        this._castWeatherMirrorTornado(shoot, force, {
          ...baseCfg, countTornado: shoot.countTornado, _exit: false, _nextVx: nextVx,
          // Segmento entre a 1ª e a 2ª reflexão: renderiza ATRÁS do tornado.
          behind: shoot.countTornado === 1,
        });
      } else {
        // SAÍDA (count 0): mantém a direção (pra fora), restaura gravidade e encerra.
        shoot.countTornado = -1;
        const exitVx = atRightEdge ? shoot.tornadoVx : -shoot.tornadoVx;
        this._castWeatherMirrorTornado(shoot, force, {
          ...baseCfg, countTornado: -1, _exit: true, _nextVx: exitVx,
        });
      }
    }
  }
  // Um tiro refletido (tornado/espelho) NAO acabou: ele segue no proximo
  // segmento. Os efeitos de fim (addAtEnd - ex.: o raio invocado por cada
  // projetil da Aduka) precisam viajar junto, senao disparam no ponto de
  // ENTRADA do tornado e o dano cai longe de onde a bala terminou na tela.
  _carryEndEffects(shoot) {
    // Migra os 3 hooks de fim e o que cada um referencia:
    //   addAtEnd  -> thor (Aduka), lightning (Lightning/Electrico),
    //                ion (Asate/Knight/Dragon2), digger (Nak), walk (Raon/Frog)
    //   addAtMaxT -> change/bulets (Armor/Turtle/Boomer SS, Kalsiddon)
    for (const hook of ["addAtEnd", "addAtMaxT", "addAtTime"]) {
      const list = shoot[hook];
      if (Array.isArray(list) && list.length) {
        shoot.config[hook] = list;
        for (const k of list) shoot.config[k] = shoot[k];
      }
    }
    shoot._continues = true;
  }
  _castWeatherMirrorTornado(shoot, force, config) {
    shoot.lastMirror = shoot.lastMirror ? shoot.lastMirror : null;
    shoot.countMirror = shoot.countMirror ? shoot.countMirror : 0;
    if (shoot.lastMirror !== force.px) {
        shoot.isComplete = true;

        // Velocidade da quicada = momentum/ângulo de ENTRADA (constante), não o atual.
        const cur = shoot.getVelocityAtTime(shoot.time);
        const nvx = typeof config._nextVx === "number" ? config._nextVx : -cur.x;
        const nvy = typeof config.tornadoVy === "number" ? config.tornadoVy : cur.y;
        const reflectedAngle = (180 * Math.atan2(-nvy, nvx)) / Math.PI;
        const speed = Math.sqrt(nvx * nvx + nvy * nvy);
        // Entrada e quicadas internas: SEM gravidade (segmentos retos).
        // Só a SAÍDA (_exit) restaura gravidade/vento para retomar o arco lá fora.
        const isExit = config._exit === true;
        const w = typeof config.tornadoWeight === "number" ? config.tornadoWeight : shoot.weight;
        const fr = typeof config.tornadoFriccion === "number" ? config.tornadoFriccion : shoot.friccion;

        shoot.config = {
            ...config,
            ...{
                ang: reflectedAngle,
                power: speed,
                damage: shoot.damage,
                pala_bunge: shoot.pala_bunge,
                image: shoot.image,
                explode: shoot.explode,
                weight: isExit ? w : 0,
                friccion: isExit ? fr : 0,
                // Foco de camera: o cliente segue apenas o PRIMEIRO tiro do turno
                // (slot 0 de shoots_data). Só a cadeia de segmentos dessa bala
                // herda o foco - se todo segmento forçasse camera, com mobiles
                // multi-projetil (Aduka = 3) a camera ficaria pulando entre elas.
                camera: shoot.camera === true || this.shoots_complete === 0,
                // Cada segmento e um Shot novo no cliente e o construtor chama
                // PlaySound() - sem isto o tiro parece ser disparado de novo a
                // cada quicada dentro do tornado.
                no_sound: true,
                lastMirror: force.px,
                countMirror: shoot.countMirror + 1,
                stime: shoot.stime + shoot.time * 2,
            },
        };
        shoot.damage = null;
        shoot.explode = null;
        if (shoot.config.countMirror < 10) {
            this._carryEndEffects(shoot);
            this.addbulets(shoot);
        }
        else {
            this.addGroundHole(shoot);
            shoot.groundCollide = true;
        }
    }
  }
  _castWeatherMirror(shoot, force, config) {
    // Fisica do original e teleguiados refletem dentro da propria trajetoria.
    if (shoot.gbFlight || shoot.homingFlight) return;
    shoot.lastMirror = shoot.lastMirror ? shoot.lastMirror : null;
    shoot.countMirror = shoot.countMirror ? shoot.countMirror : 0;
    if (shoot.lastMirror !== force.px) {
      shoot.isComplete = true;

      const v = shoot.getVelocityAtTime(shoot.time);
      const reflectedAngle = (180 * Math.atan2(-v.y, -v.x)) / Math.PI;
      const reflectedPower = Math.sqrt(v.x * v.x + v.y * v.y);

      shoot.config = {
        ...config,
        ...{
          ang: reflectedAngle,
          power: reflectedPower,
          damage: shoot.damage,
          pala_bunge: shoot.pala_bunge,
          image: shoot.image,
          explode: shoot.explode,
          weight: shoot.weight,
          friccion: shoot.friccion,
          // Cada reflexao vira um Shot novo no cliente, cujo construtor chama
          // PlaySound(). Sem isto o tiro parece ser disparado de novo a cada
          // quicada no espelho (mesmo caso do tornado).
          no_sound: true,
          // O segmento refletido e um Shot NOVO: sem herdar o foco, a camera
          // largava a bala ao bater no espelho. Só a cadeia da bala que o
          // cliente ja seguia (slot 0) propaga o foco.
          camera: shoot.camera === true || this.shoots_complete === 0,
          lastMirror: force.px,
          countMirror: shoot.countMirror + 1,
          stime: shoot.stime + shoot.time * 2,
        },
      };
      shoot.damage = null;
      shoot.explode = null;
      //	console.log("is mirror",{shoot:shoot})
      if (shoot.config.countMirror < 10) {
        this._carryEndEffects(shoot);
        this.addbulets(shoot);
      }
      else {
        this.addGroundHole(shoot);
        shoot.groundCollide = true;
      }
    }
  }
  _castWeatherLightning(shoot, force, config) {
    // Um raio NAO pode invocar outro raio. O raio nasce em x = ponto de impacto
    // e cai vertical sobre ele - ou seja, dentro da propria faixa do clima. Sem
    // este guard ele ganharia "lightning" no addAtEnd, geraria outro raio, e
    // assim indefinidamente (o guard shoot.is nao pega, pois cada raio e um
    // Shoot novo com is indefinido).
    if (shoot.isLightning) return;
    // Marca propria (nao troca shoot.is): a broca do Nak S2 depende de
    // is === "digger" na colisao; trocar o is fazia ela explodir dentro da
    // terra ao cruzar a coluna. No .gme a coluna so liga a flag +0xbf do
    // projetil (0x491b00 / 0x45c800, tambem no modo broca) e o relampago cai
    // onde ele explodir.
    if (!shoot._climaRaio) {
      //	console.log({shoot:shoot,include:shoot.addAtEnd.includes("lightning")})
      shoot._climaRaio = true;
      if (shoot.is !== "digger") shoot.is = "weatherLightning";
      shoot.addAtEnd = shoot.addAtEnd.includes("lightning")
        ? shoot.addAtEnd
        : shoot.addAtEnd.concat(["lightning"]);
      shoot.lightning = [config];
      shoot._weatherTr = [50, 0, shoot.time * 2, 200];
    }
  }
  _castWeatherSun(shoot, force, config) {
    if (!shoot._climaSol) {
      const { time } = shoot;
      shoot._climaSol = true;
      // shoot.addAtEnd	= shoot.addAtEnd.includes("sun")?shoot.addAtEnd:shoot.addAtEnd.concat(["sun"])
      let shot_step = [];
      const max_step = 10;
      let pointer_step = 0;
      for (pointer_step; pointer_step < max_step; pointer_step++) {
        const time_lapse = time * 2;
        const sum_step = pointer_step === 0 ? 0 : pointer_step === 1 ? 40 : 50;
        shot_step.push(time_lapse + sum_step);
      }
      shoot._weatherTr = [
        51,
        3,
        time * 2,
        50,
        shot_step,
      ];

      // Force (+50%). So multiplica dano NUMERICO: damage null identifica o
      // projetil que nao causa dano direto (ex.: os 3 da Aduka S2, que so
      // invocam raios). Como 0 == null e falso, vira-lo 0 quebraria a checagem
      // de checkCollision e o projetil passaria a aplicar dano espurio.
      if (typeof shoot.damage === "number") shoot.damage = shoot.damage * 1.5;
    }
  }
  _castWeatherBlack(shoot, force, config) {
    if (!shoot._climaNegro) {
      const { time } = shoot;
      shoot._climaNegro = true;
      // shoot.addAtEnd	= shoot.addAtEnd.includes("black")?shoot.addAtEnd:shoot.addAtEnd.concat(["black"])
      shoot._weatherBlackAt = time * 2;

      // Black (-50%), mesmo cuidado com damage null do Force acima.
      if (typeof shoot.damage === "number") shoot.damage = shoot.damage * 0.5;
    }
  }

  // Chegada do teleporte (.gme 0x47b390): procura o primeiro pixel de terreno
  // na coluna do impacto a partir de 15 px acima dele (0x4479d0; 0x5cf170 =
  // 15). Se for o proprio ponto do impacto (ha 15 px livres em cima), o mobile
  // chega ali, em pe. Senao (bateu de lado numa parede, no teto ou entrou num
  // vao apertado) ele volta 1 px no x, para o lado de onde o tiro veio, e
  // entra em "drop": cai dali ate o chao.
  teleDestino(shoot) {
    const m = this.map;
    const x = Math.round(shoot.a.x), y = Math.round(shoot.a.y);
    let yt = Math.max(0, y - 15);
    while (yt < m.h && !m.IsPixel(x, yt)) yt++;
    if (yt === y) return { x, y, yFim: y };
    const ant = shoot.getPosAtTime(Math.max(0, shoot.time - 24));
    const dir = shoot.a.x > ant.x ? 1 : shoot.a.x < ant.x ? -1 : 0;
    const x2 = x - dir;
    // "drop": a queda do OCharacter (0x463c70) com o chao de 0x463a60, igual
    // a Player2.Fall do cliente. Antes procurava o 1o pixel a partir de y; no
    // TETO (impacto por baixo de uma saliencia) o proprio y ja e' solido, o bot
    // ficava pendurado la em cima no servidor enquanto o cliente o via cair.
    const pl = shoot.account && shoot.account.player;
    const mob = pl && Types.MOBILES[pl.mobile];
    const H = GBPhysics.corpoDe(mob && mob.name).H || 24;
    const chao = (yy) => {
      const y0 = yy - (H >> 1);
      let r;
      if (!m.IsPixel(x2, y0)) r = m.GetUnder(x2, y0);
      else if (!m.IsPixel(x2, yy - H)) return y0;
      else if (!m.IsPixel(x2, yy + 1)) r = m.GetUnder(x2, yy + 1);
      else return yy;
      return r === undefined || r === 0 ? 1e5 : r;
    };
    let yFim = y, v = 0;
    for (let n = 0; n < 3000; n++) {
      if (yFim > m.h + 500) { yFim = m.h + 100; break; }
      const g = chao(yFim);
      if (yFim + v < g) { v++; yFim += v; continue; }
      if (v < 5) { yFim = g; break; }
      yFim = g - v; // quica
      v = 1;
    }
    return { x: x2, y, yFim };
  }

  addGroundHole(shoot) {
    let self = this;
    self.shoots_data[self.shoots_complete].hole.push(shoot.a.x);
    self.shoots_data[self.shoots_complete].hole.push(shoot.a.y);
    self.shoots_data[self.shoots_complete].hole.push(
      self.nohole ? 0 : shoot.bunge_jc[0]
    );
    self.shoots_data[self.shoots_complete].hole.push(
      self.nohole ? 0 : shoot.bunge_jc[1]
    );
    // Guarda os pixels que esta cratera apagou: o raio do Thor gerado por este
    // projetil e' tracado no terreno de antes dela (ver addthor).
    self.map._logCava = [];
    self.map.AddGroundHole(
      shoot.a.x,
      shoot.a.y,
      shoot.bunge_jc[0],
      shoot.bunge_jc[1]
    );
    shoot._cavou = (shoot._cavou || []).concat(self.map._logCava);
    self.map._logCava = null;
    if (self.mines.length) self.minasNaExplosao(shoot);
    if (self.joias.length) self.joiasNaExplosao(shoot);
  }

  // ---- Modo Jewel ---------------------------------------------------------
  joiaNoPonto(x, y) {
    for (const j of this.joias) {
      if (j.done) continue;
      if (Math.abs(x - j.x) <= JOIA_MEIA_L && y <= j.y && y >= j.y - JOIA_ALT) return j;
    }
    return null;
  }

  // Primeiro pixel solido abaixo de (x, y): onde a joia pousa. null = cai
  // para fora do mapa.
  joiaChao(x, y) {
    const m = this.map;
    if (x < 0 || x >= m.w) return null;
    let yy = Math.max(0, Math.round(y));
    while (yy < m.h && !m.IsPixel(x, yy + 1)) yy++;
    return yy >= m.h ? null : yy;
  }

  // 0x47ce80: inclinacao da joia pelo terreno. Mede o chao (0x4479d0, 1o
  // pixel solido de y-10 para baixo; 10000 se nao ha) em x-10, x e x+10. Um
  // lado mais de 20 px abaixo do centro e espelhado pelo outro (os dois = reta)
  // e o angulo e atan(20, dir - esq) da tabela 0x52b7c0. Devolve graus no
  // sentido horario da tela (o que o cliente gira).
  joiaAngulo(j) {
    const m = this.map;
    const chao = (x, y) => {
      if (x < 0 || x >= m.w) return 10000;
      for (let yy = Math.max(0, y); yy < m.h; yy++) if (m.IsPixel(x, yy)) return yy;
      return 10000;
    };
    const y0 = j.y - JOIA_MEIA_L;
    const c = chao(j.x, y0);
    let e = chao(j.x - JOIA_MEIA_L, y0), d = chao(j.x + JOIA_MEIA_L, y0);
    const lim = c + JOIA_ALT;
    if (lim < e && lim < d) e = d = c;
    else if (lim < e && d < lim) e = 2 * c - d;
    else if (lim < d && e < lim) d = 2 * c - e;
    const a = GBPhysics.atanTab(2 * JOIA_MEIA_L, d - e);
    return a === 0 ? 0 : a > 180 ? 360 - a : -a;
  }

  // 0x43feb0(x, tipo, doCeu): HP pelo tipo; doCeu = cai de y = 0, senao
  // pousa no 1o solido abaixo. Sem chao ela some sem pontuar.
  criaJoia(x, tipo) {
    if (this.joias.filter((j) => !j.done).length >= JOIA_MAX) return null;
    x = Math.round(x);
    // a joia nao pode nascer dentro do terreno: comeca no topo e desce
    const y = this.joiaChao(x, 0);
    if (y == null) return null;
    // turnos: contador +0xc0 (0x4425a0 soma 1 no inicio de cada turno)
    const j = { id: ++this.joiaSeq, x: x, y: y, tipo: tipo, hp: JOIA_HP[tipo], dano: 0, ultimo: null, turnos: 0 };
    j.ang = this.joiaAngulo(j);
    this.joias.push(j);
    return j;
  }

  // Explosao (0x442f20 e afins): joia dentro da elipse da cratera + 10 px
  // (mesmo teste das minas) acumula o dano do tiro e guarda quem bateu.
  // Depois todas caem se o chao sumiu; passou do fundo do mapa ou o dano
  // chegou ao HP = quebra (0x47d870) e pontua para o time de quem bateu.
  joiasNaExplosao(shoot) {
    const self = this;
    const bj = shoot.bunge_jc || [0, 0];
    const slot = self.shoots_data[self.shoots_complete];
    if (bj[1] > 0 && shoot.a && shoot.account) {
      const rx = bj[0] > 0 ? bj[0] : bj[1], ry = bj[1], R = ry + 10;
      const nomeGB = GBPhysics.nomeOriginalDe(shoot, Types);
      let dm = GBPhysics.danoOriginal(nomeGB, shoot.type) || shoot.damage;
      if (typeof dm !== "number" || !(dm > 0)) dm = 0;
      // 0x47d1b0: dx escalado pela cratera, dy ate (jx, jy - 10), raio
      // A/2 + 10 e queda linear ate a borda; sem defesa (multiplicadores de
      // ataque do tiro nao portados, como no dano dos mobiles).
      for (const j of self.joias) {
        if (j.done || !dm) continue;
        const dx = ((j.x - shoot.a.x) * ry) / rx, dy = j.y - JOIA_CENTRO - shoot.a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < R * R) {
          const v = Math.trunc((dm * (R - Math.sqrt(d2))) / R);
          if (!(v > 0)) continue;
          j.dano += v;
          j.ultimo = shoot.account;
          if (slot) (slot.jewels_hit = slot.jewels_hit || []).push([j.id, Math.max(0, j.hp - j.dano)]);
        }
      }
    }
    // Quebra primeiro, onde ela estava (0x47d870 testa o HP antes da queda):
    // senao o chao que a explosao levou faria a joia quebrar la embaixo.
    for (const j of self.joias) {
      if (!j.done && j.dano >= j.hp && j.ultimo) self.quebraJoia(j, slot);
    }
    for (const j of self.joias) {
      if (j.done) continue;
      const y = self.joiaChao(j.x, j.y);
      if (y == null) {
        // caiu do mapa: o ultimo que bateu leva (0x47d870, y > altura)
        if (j.ultimo) self.quebraJoia(j, slot);
        else {
          j.done = true;
          if (slot) (slot.jewels_remove = slot.jewels_remove || []).push(j.id);
        }
        continue;
      }
      const ya = j.y;
      j.y = y;
      const ang = self.joiaAngulo(j);
      if (y !== ya || ang !== j.ang) {
        j.ang = ang;
        if (slot) (slot.jewels_move = slot.jewels_move || []).push([j.id, j.x, y, ang]);
      }
    }
    self.joias = self.joias.filter((j) => !j.done);
  }

  quebraJoia(j, slot) {
    j.done = true;
    const acc = j.ultimo;
    const p = acc && acc.player;
    const team = p && p.team == 1 ? 1 : 0;
    const g = this.game.joiaPontua(team, JOIA_MEDIDOR[j.tipo], JOIA_PONTOS[j.tipo], p);
    const bonus = j.tipo === 0 ? GP.BONUS.jewel_25 : j.tipo === 1 ? GP.BONUS.jewel_10 : null;
    const room = this.game.room;
    if (p && bonus) p.addWinGoldWinGp(bonus[1], room && room.no_bonus_user ? 0 : bonus[0]);
    if (slot)
      (slot.jewels_break = slot.jewels_break || []).push([
        j.id, j.x, j.y, j.tipo, p ? p.game_position : -1, team, g[0], g[1],
      ]);
  }

  // Minas do Raon S2 diante de uma explosao (.gme):
  // - 0x458430 (chamada em toda explosao) passa pela lista 0x186a3 (minas) em
  //   0x496010: dx' = dx*100/B, dy; se dx'^2 + dy^2 < (A/2 + 10)^2 a mina
  //   detona ([8] 0x494d70) e o dono vira quem causou a explosao. A explosao
  //   da propria mina chama 0x458430 com o flag 0: nao encadeia.
  //   Em termos da cratera [rx, ry] (ry = A/2, rx = ry*B/100): dx*ry/rx.
  // - [2] 0x495850: sem chao embaixo ela cai (vel +1 px/tick) ate pousar;
  //   saindo do mapa ela some sem explodir.
  minasNaExplosao(shoot) {
    const self = this;
    const bj = shoot.bunge_jc || [0, 0];
    const t = (shoot.stime || 0) + (shoot.time || 0) * 2;
    if (!shoot.mineId && bj[0] > 0 && bj[1] > 0 && shoot.a) {
      const rx = bj[0], ry = bj[1], R = ry + 10;
      for (const m of self.mines) {
        if (m.done) continue;
        const dx = ((m.x - shoot.a.x) * ry) / rx, dy = m.y - shoot.a.y;
        if (dx * dx + dy * dy < R * R) {
          m.account = shoot.account;
          self.explodeMine(m, t);
        }
      }
    }
    const slot = self.shoots_data[self.shoots_complete];
    for (const m of self.mines) {
      if (m.done) continue;
      let y = m.y;
      while (y < self.map.h && !self.map.IsPixel(m.x, y + 1)) y++;
      if (y === m.y) continue;
      if (y >= self.map.h) {
        m.done = true;
        (slot.mines_remove = slot.mines_remove || []).push(m.id);
        continue;
      }
      m.y = y;
      (slot.mines_move = slot.mines_move || []).push([m.id, m.x, y]);
    }
    self.mines = self.mines.filter((m) => !m.done);
  }
  // Roda fn com os pixels de `cavou` ([indice, alfa antigo]...) restaurados e
  // apaga de novo em seguida.
  comTerrenoAntes(cavou, fn) {
    const d = this.map.data;
    if (!cavou || !cavou.length) return fn();
    for (let i = 0; i < cavou.length; i += 2) d[cavou[i]] = cavou[i + 1];
    try {
      return fn();
    } finally {
      for (let i = 0; i < cavou.length; i += 2) d[cavou[i]] = 0;
    }
  }
  addAtMaxT(data) {
    let self = this;
    if (data.addAtMaxT)
      for (const add of data.addAtMaxT) {
        for (let i = 0; i < data[add].length; i++) {
          //		console.log(`add ${add} id: ${i} at MaxT`)
          data.config = data[add][i];
          data.config.stime = data.stime * 2 + data.getMaxT();
          data.config.iD = i;
          self["add" + add](data);
        }
      }
  }

  addAtTime(data) {
    let self = this;
    if (data.addAtTime)
      for (const add of data.addAtTime) {
        for (let i = 0; i < data[add[0]].length; i++) {
          //		console.log(`add ${add[0]} id: ${i} at time ${add[1]}`)
          data.config = data[add[0]][i];
          data.config.stime = add[1];
          data.config.iD = i;
          self["add" + add[0]](data);
        }
      }
  }

  addAtEnd(data) {
    let self = this;
    if (data.addAtEnd)
      for (const add of data.addAtEnd) {
        // Nak S2: no .gme voo e broca sao o MESMO projetil; o relampago do
        // clima pego no ar cai so na explosao final (adddigger leva junto).
        if (add === "lightning" && data._climaRaio && data.addAtEnd.includes("digger")) continue;
        if (add === "lightning" && self.lightningSS(data)) continue;
        for (let i = 0; i < data[add].length; i++) {
          //		console.log(`add ${add} id: ${i} at End`)
          data.config = data[add][i];
          data.config.stime =
            data.config.addtime == "maxt"
              ? data.stime + data.getMaxT()
              : (data.config.addtime ? (i + 1) * data.config.addtime : 0) +
                data.stime +
                data.time * 2;
          data.config.iD = i;
          self["add" + add](data);
        }
      }
  }

  addAtCollide(data) {
    let self = this;
    if (data.addAtCollide) {
      for (const add of data.addAtCollide) {
        for (let i = 0; i < data[add].length; i++) {
          //		console.log(`add ${add} id: ${i} at collide`)
          data.config = data[add][i];
          data.config.stime =
            (data.config.addtime ? (i + 1) * data.config.addtime : 0) +
            data.stime +
            data.time * 2;
          data.config.iD = i;
          self["add" + add](data);
        }
      }
    }
  }
  addWeatherDamage(data) {
    let self = this;
    if (
      !self.shoots_data[self.shoots_complete].isStage &&
      self.game.thor.active &&
      !data.isthor
    ) {
      data.config = {
        pala_bunge: [25, 25],
        explode: Types.EXPLODE.ADUKA1_THOR,
      };
      // no .gme o raio sai no mesmo tick do impacto (0x441600 e' chamado
      // pela colisao do proprio projetil), sem os 200 ms de antes
      data.config.stime = data.stime + data.time * 2;
      data.config.iD = 0;
      self["addthor"](data);
    }
    if (self.game.weather.current == 4) self._addWeatherLightning(data);
    //console.log("[add Weather]",{current:self.game.weather.current});
  }
  // Traçado do raio do Thor (.gme 0x448780, chamado por 0x441600 com passo 2,
  // terreno e jogadores ligados): parte da posicao do Thor, anda de 2 em 2 px
  // pelo eixo maior da reta ate o alvo e SEGUE alem dele; para no primeiro
  // pixel de terreno ou corpo de jogador (0x458380 = retangulo do corpo).
  // Fora do mapa (x < 0, x > largura, y < -500, y > altura) => null.
  tracaRaioThor(alvoX, alvoY) {
    const self = this;
    const x0 = Math.round(self.game.thor.x), y0 = Math.round(self.game.thor.y);
    const dx = Math.round(alvoX) - x0, dy = Math.round(alvoY) - y0;
    const passos = Math.max(Math.abs(dx), Math.abs(dy)) + 1;
    const corpos = [];
    self.game.room.forPlayers(function (account) {
      const p = account.player;
      if (!p || p.is_alive !== 1) return;
      const mob = Types.MOBILES[p.mobile];
      corpos.push([p, GBPhysics.corpoDe(mob && mob.name)]);
    });
    const W = self.map.w, H = self.map.h;
    for (let k = 2; ; k += 2) {
      const x = Math.trunc(x0 + (dx * k) / passos), y = Math.trunc(y0 + (dy * k) / passos);
      if (x < 0 || x > W || y < -500 || y > H) return null;
      if (y >= 0 && self.map.IsPixel(x, y)) return { x, y };
      for (const [p, c] of corpos) if (GBPhysics.acertaCorpo(x, y, p, c)) return { x, y };
    }
  }

  addthor(data) {
    var self = this;
    // O raio de MOBILE escala com o nivel do Thor, como no jogo original, mas
    // numa escala MUITO menor que a do raio do clima. Antes o S2 fixava 80
    // (damage na config, sem progressao) e o SS usava modifiers, que SOMAM ao
    // thor.damage/2: com o Thor em 2917 isso virou 1658 num unico golpe.
    // Agora ambos vem de RAY_DAMAGE_BY_THOR, interpolado pelo nivel.
    // Dano do .gme: todo raio (clima, Aduka S2/SS) tira o valor do nivel do
    // Thor (100/120/140/160/180/200), com o nivel pelos limiares do original.
    // 0x436180: o dano passa pelo divisor do projetil que gerou o raio (campo
    // +0x328): 0 => x2, senao / divisor (GBPhysics.thorDivDe).
    var _div =
      data.thorDiv != null
        ? data.thorDiv
        : GBPhysics.thorDivDe(
            GBPhysics.nomeOriginalDe(data, Types),
            data.type === 0 ? 0 : data.type === 2 ? 2 : 1
          );
    var rayDamage = GBPhysics.thorDanoRaio(self.game.thor.damage, _div);
    // 0x441600 traca o raio NA HORA do impacto, antes de a explosao do proprio
    // projetil cavar (as explosoes so cavam no update delas). Aqui a cratera do
    // projetil ja foi aberta, entao o tracado desfaz temporariamente os pixels
    // que ela apagou (data._cavou, gravado em addGroundHole).
    var acerto = self.comTerrenoAntes(data._cavou, function () {
      return self.tracaRaioThor(data.a.x, data.a.y);
    });
    // Reta saiu do mapa sem tocar em nada: o original nao cria a explosao.
    if (!acerto) return;
    self.game.thor.angle =
      (-Math.atan2(data.a.y - self.game.thor.y, data.a.x - self.game.thor.x) *
        180) /
      Math.PI;
    if (self.game.thor.angle < 0) self.game.thor.angle += 360;
    let shootConfig = {
      x0: self.game.thor.x,
      y0: self.game.thor.y,
      ang: self.game.thor.angle,
      power: 999,
      type: data.type,
      stime: data.config.stime,
      account: data.account,
      shootId: data.shootId,
      thorId: data.config.iD,
      isthor: true,
      damage: rayDamage,
    };
    // Sem isto o merge devolveria o damage fixo (S2) ou somaria o modifier (SS)
    // por cima do valor que acabamos de calcular. Copia rasa: data.config e' o
    // objeto compartilhado do gametypes e nao pode ser mutado.
    var mergedCfg = { ...data.config };
    delete mergedCfg.damage;
    if (mergedCfg.modifiers) {
      mergedCfg.modifiers = { ...mergedCfg.modifiers };
      delete mergedCfg.modifiers.damage;
    }
    self.shoots[self.shoots_count] = new Shoot({
      ...shootConfig,
      ...mergedCfg,
      // No original (0x441600) o raio do Thor cria o objeto de explosao
      // (0x436180 -> classe 0x57623c, cujo [2] chama o Draw Impact) com
      // A = 46 em todos os niveis do Thor (tabela 0x5cf25c) e B = 150:
      // elipse de raio y 23 e raio x 23*150/100 = 34.
      pala_bunge: [34, 23],
    });
    // 0x441600: a explosao do raio e' criada na hora (sem voo do raio), do
    // tipo Laser, no primeiro obstaculo da reta Thor -> alvo (0x448780).
    self.shoots[self.shoots_count].thorAt = acerto;
    self.shoots[self.shoots_count].tiroBits = 4;
    self.shoots_data[self.shoots_complete].isStage = true;
    self.shoots_count++;
    self.shootPushData();
  }

  addion(data) {
    let self = this;
    let x = self.game.ion.x + data.account.player.x;
    let y = self.game.ion.y0 + data.account.player.y;
    let a = { x: data.a.x, y: data.a.y };
    switch (data.type) {
      case 1:
        y = self.game.ion.y1 + data.account.player.y;
        a.x += data.config.addToObX
          ? data.config.addToObX[data.ang > 90 && data.ang < 270 ? 0 : 1]
          : 0;
        break;
      case 2:
        x = data.config.addToX ? data.a.x + data.config.addToX : data.a.x;
        y = data.config.addToY
          ? self.game.ion.y1 + data.account.player.y + data.config.addToY
          : self.game.ion.y1 + data.account.player.y;
        break;
    }
    self.game.ion.angle = (-Math.atan2(a.y - y, a.x - x) * 180) / Math.PI;
    //console.log({is:"addIon",origin:{x:x,y:y},objetive:{x:a.x,y:a.y}});
    if (self.game.ion.angle < 0) self.game.ion.angle += 360;
    let shootConfig = {
      x0: x,
      y0: y,
      ang: self.game.ion.angle,
      power: 999,
      type: data.type,
      stime: data.config.stime,
      account: data.account,
      shootId: data.shootId,
      ionId: data.config.iD,
    };
    // A.Sate: cada raio do satelite (ORealLaser, criado por 0x4332a0) carrega
    // o bloco do tiro do atirador pelo 0x421ed0 (mobile 9): S1 o bloco S1, S2
    // o bloco S2 e SS o bloco SS. O divisor passado (1/3/8) so divide o bonus
    // de item/avatar, nao o dano base. Cada raio fere com o dano cheio.
    const nomeIon = GBPhysics.nomeOriginalDe(data, Types);
    const ionGB = {};
    // Knight: as espadas do OKnightIon (0x4802e0 -> 0x434420 -> 0x421ed0,
    // mobile 14) carregam o bloco do tiro do mesmo jeito: S1 3 espadas
    // (bloco S1), S2 5 (bloco S2) e SS 8 em leque (bloco SS); todas fecham no
    // ponto do impacto (passo tan(4 graus)*altura e inclinacao de 4 graus).
    if (nomeIon === "A.Sate" || nomeIon === "Knight") {
      const dn = GBPhysics.danoOriginal(nomeIon, data.type);
      const cr = (GBPhysics.MOBILES[nomeIon].cratera || [])[data.type];
      if (dn) ionGB.damage = dn;
      if (cr) ionGB.pala_bunge = [cr[0], cr[1]];
    }
    if (nomeIon === "Knight") Object.assign(ionGB, this.espadaKnight(data));
    if (nomeIon === "A.Sate") {
      Object.assign(ionGB, this.laserASate(data));
      self.game.ion.angle = ionGB.ang;
    }
    self.shoots[self.shoots_count] = new Shoot({
      ...shootConfig,
      ...data.config,
      ...ionGB,
    });
    //	console.log({soy:"addBulet",data:{...shootConfig,...data.config}});
    self.shoots_data[self.shoots_complete].isStage = true;
    self.shoots_count++;
    self.shootPushData();
  }

  // Lasers do satelite do A.Sate (OLaserIon: [2] 0x483270, inicio S1/S2
  // 0x482bb0, inicio SS 0x482f40; laser ORealLaser 0x4332a0). Animacoes do
  // laserion.epa: fire1/fire2/move, todas 1 tick por quadro. Cada laser mira
  // da posicao atual do satelite ao ponto do impacto (0x47fb20).
  // - S1: satelite 200 px acima do atirador; 1 laser no quadro 1 do fire1.
  // - S2: satelite 550 px acima (ja sobe ao escolher o S2); 3 lasers nos
  //   quadros 1/3/5 do fire2, com angulo -1, 0 e +1 grau.
  // - SS: satelite 400 px acima; vai (metade da distancia por tick) ate
  //   impacto -+40 e solta 6 lasers, 2 ticks entre eles, nas colunas
  //   -40, -13, +14, +14, -13, -40 (passo trunc(tan 4 * 400) = 27, espelhado
  //   pelo lado do tiro).
  laserASate(data) {
    const pl = data.account.player;
    const k = data.config.iD || 0;
    const T = { x: data.a.x, y: data.a.y };
    const tick = GBPhysics.SRV_TICKS * 2; // stime por tick do original
    const t0 = data.stime + data.time * 2;
    const bits = (d) => { d = Math.abs(Math.round(d)); let n = 0; while (d > 0) { d >>= 1; n++; } return n; };
    let x, y, dAng = 0, ticks;
    if (data.type === 2) {
      const passo = Math.trunc(Math.tan((4 * Math.PI) / 180) * 400);
      const esquerda = data.ang > 90 && data.ang < 270; // vx < 0
      const x0 = esquerda ? T.x + Math.trunc(passo / 2) + passo : T.x - Math.trunc(passo / 2) - passo;
      const col = [0, 1, 2, 2, 1, 0][k] || 0;
      x = x0 + (esquerda ? -passo : passo) * col;
      y = pl.y - 400;
      const n = Math.max(bits(x0 - pl.x), bits(200), 1);
      ticks = n + 1 + 2 * k;
    } else {
      x = pl.x;
      y = pl.y - (data.type === 1 ? 550 : 200);
      ticks = 2 + 2 * k;
      if (data.type === 1) dAng = [1, 0, -1][k] || 0;
    }
    let ang = (Math.atan2(-(T.y - y), T.x - x) * 180) / Math.PI + dAng;
    if (ang < 0) ang += 360;
    return { x0: Math.round(x), y0: Math.round(y), ang, stime: t0 + ticks * tick };
  }

  // Espadas do Knight (OKnightIon [2] 0x4802e0 -> OKnightBullet 0x434420).
  // Cada espada espera parada +0x344 ticks ([2] 0x47eb90, toca "15s1fire" ao
  // sair) e voa em linha reta ate o impacto:
  // - S1/S2: o ion fica a 200 (S1) / 400 (S2) px acima do atirador; a espada k
  //   nasce na posicao do ion girada em volta do impacto por d_k (S1 0, +4,
  //   -4; S2 0, +2, -2, +4, -4 graus), na mesma distancia, apontada para o
  //   impacto. Esperas S1 3/7/7, S2 3/7/7/11/11 ticks.
  // - SS (0x47fe80): ion 400 px acima do atirador; 4 colunas em x = impacto +
  //   (-40, -13, +14, +41) (passo trunc(tan 4 * 400) = 27, espelhado pelo
  //   lado do tiro) com rumo 276/272/268/264 graus; o laco de 8 desfaz o passo
  //   no 4o, entao cada coluna solta 2 espadas. Esperas 0, 2, ..., 14 ticks.
  espadaKnight(data) {
    const pl = data.account.player;
    const k = data.config.iD || 0;
    const T = { x: data.a.x, y: data.a.y };
    const t0 = data.stime + data.time * 2;
    const tick = GBPhysics.SRV_TICKS * 2; // stime por tick do original
    if (data.type === 2) {
      const yIon = pl.y - 400;
      const passo = Math.trunc(Math.tan((4 * Math.PI) / 180) * 400);
      const esquerda = data.ang > 90 && data.ang < 270; // vx < 0
      let off = esquerda ? Math.trunc(passo / 2) + passo : -passo - Math.trunc(passo / 2);
      let dOff = esquerda ? -passo : passo;
      let ang = esquerda ? 264 : 276, dAng = esquerda ? 4 : -4;
      for (let i = 0; i < k; i++) {
        if (i === 3) { dOff = -dOff; dAng = -dAng; }
        else { off += dOff; ang += dAng; }
      }
      return { x0: T.x + off, y0: yIon, ang: ang, stime: t0 + k * 2 * tick };
    }
    const O = { x: this.game.ion.x + pl.x, y: pl.y + (data.type === 0 ? -200 : -400) };
    const deltas = data.type === 0 ? [0, 4, -4] : [0, 2, -2, 4, -4];
    const esperas = data.type === 0 ? [3, 7, 7] : [3, 7, 7, 11, 11];
    const R = Math.hypot(O.x - T.x, O.y - T.y);
    const fi = Math.atan2(-(O.y - T.y), O.x - T.x) + ((deltas[k] || 0) * Math.PI) / 180;
    const x0 = T.x + Math.cos(fi) * R, y0 = T.y - Math.sin(fi) * R;
    let ang = (Math.atan2(-(T.y - y0), T.x - x0) * 180) / Math.PI;
    if (ang < 0) ang += 360;
    return { x0: Math.round(x0), y0: Math.round(y0), ang, stime: t0 + (esperas[k] || 0) * tick };
  }

  // Choque do raio do S2 do Lightning (OSlashLightningBullet 0x49e5a0): onde
  // a diagonal toca o terreno, 0x442a10(x, y, P*(-+7)/10, P, c11, c12) com o
  // bloco S2 (P = 70, c11 = 60, c12 = 10 no gitz; R_7 70/20): varre de volta pela diagonal do
  // raio (49 px por passo) testando um circulo de 70 px; dano 60 + 10.
  choqueSlash(shoot) {
    if (!shoot.slashLado || !shoot.a || shoot._outOfBounds) return;
    const P = 70;
    this.aplicaChoque(Math.round(shoot.a.x), Math.round(shoot.a.y), P, 60 + 10,
      Math.trunc((P * 7 * shoot.slashLado) / 10));
  }

  // Choque do relampago do clima (.gme 0x442a10 + ProcessLightningShock
  // 0x443320). Na colisao do projetil numa coluna do clima, quem estiver a
  // menos de 25 px do topo do terreno naquele x leva o choque; ele passa em
  // cadeia para quem estiver a menos de 25 px de um chocado. Cada um toma
  // 20 / divisor do projetil (+0x328) + 20 (0x5cf178 = 20) uma vez por turno,
  // contado como dano no placar.
  choqueRelampago(data) {
    const self = this;
    const x = Math.round(data.a.x);
    let yc = 0;
    while (yc < self.map.h && !self.map.IsPixel(x, yc)) yc++;
    const div =
      data.thorDiv != null
        ? data.thorDiv
        : GBPhysics.thorDivDe(
            GBPhysics.nomeOriginalDe(data, Types),
            data.type === 0 ? 0 : data.type === 2 ? 2 : 1
          );
    const dano = Math.trunc(20 / (div > 0 ? div : 1)) + 20;
    self.aplicaChoque(x, yc, 25, dano, 0);
  }

  // Choque do .gme (0x442a10/0x442f20 marcam, ProcessLightningShock 0x443320
  // propaga): quem estiver a menos de R px de (x, y) fica chocado e, em
  // cadeia, quem estiver a menos de R px de um chocado. Cada um toma o dano
  // UMA vez por turno (flag +0x108 do personagem = world.turnoChoque) e toca
  // a animacao "shock".
  // passo (0x442a10, 3o argumento): com numero, o choque VARRE a partir de
  // (x, y): testa o circulo, anda passo em x e sobe trunc(R*7/10) (R se passo
  // = 0) e repete ate sair do mapa por cima ou pelos lados. Sem passo
  // (undefined) testa so o ponto (0x442f20, bala eletrica).
  aplicaChoque(x, y, R, dano, passo) {
    const self = this;
    const vivos = [];
    self.game.room.forPlayers(function (account) {
      const p = account.player;
      if (p && p.is_alive === 1) vivos.push(p);
    });
    const R2 = R * R;
    const chocados = [];
    const marca = (p) => {
      if (p._choque === self.turnoChoque) return;
      p._choque = self.turnoChoque;
      chocados.push(p);
    };
    const pontos = [];
    if (typeof passo === "number" && R > 0) {
      const sobe = passo !== 0 ? Math.trunc((R * 7) / 10) : R;
      let px = x, py = Math.min(y, self.map.h);
      for (let n = 0; py >= 0 && px >= 0 && px < self.map.w && n < 1000; n++) {
        pontos.push([px, py]);
        px += passo;
        py -= sobe;
      }
    } else pontos.push([x, y]);
    for (const [cx, cy] of pontos)
      for (const p of vivos)
        if ((p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy) < R2) marca(p);
    for (let i = 0; i < chocados.length; i++)
      for (const p of vivos) {
        const c = chocados[i];
        if ((p.x - c.x) * (p.x - c.x) + (p.y - c.y) * (p.y - c.y) < R2) marca(p);
      }
    const sd = self.shoots_data[self.shoots_complete];
    for (const p of chocados) {
      p.disHpShield(dano, 0);
      if (sd) sd.damages.push({ n: p.game_position, damage: dano, hp: p.hp, shield: p.shield, shock: 1 });
      if (p.hp <= 0 && !p.pending_death && self.bonos) {
        p.pending_death = true;
        self.bonos.kills.push([p.game_position, true, false]);
      }
    }
  }

  // Bala eletrica do .gme (OElectricBullet, vtable 0x57564c, criada pela
  // fabrica 0x42f2e0 para os tiros nao-SS dos tipos 8/9/15): ao explodir,
  // 0x4716f0 chama 0x442f20 no ponto do impacto com raio = campo 9 do bloco
  // do tiro (P) e dano = campos 11 + 12. So' tem efeito onde P > 0.
  choqueEletrico(shoot) {
    const nome = GBPhysics.nomeOriginalDe(shoot, Types);
    const tab = CHOQUE_ELETRICO[nome];
    const c = tab && tab[shoot.type];
    if (!c || !shoot.a) return;
    this.aplicaChoque(Math.round(shoot.a.x), Math.round(shoot.a.y), c[0], c[1] + c[2]);
  }

  // Cristal do J.D (.gme): o S2 (OCrystalBullet, 0x43ec60 -> OCrystal) e o SS
  // (OPSSCrystalBullet, 0x43ef20 -> OPSSCrystal) deixam no impacto um cristal
  // que age 1x por quadro (48 ms) em todo mobile vivo a menos de R px
  // (R = campo 11 do bloco: S2 60, SS 120) com |dx| >= 3:
  //  - move como o andar (S2 PUXA para o cristal, SS EMPURRA para longe):
  //    incl relativa ao sentido do movimento; se incl <= 80,
  //    acc += 200 - 3*incl e, passando de 100, x += acc/100 (resto fica).
  //    S2 (0x46aa90) nao olha parede; SS (0x48efb0) nao sobe parede de mais
  //    de 30 px nem desce mais de 20 (nao derruba de penhasco).
  //  - SS: dano por quadro = campo 12 (15) x defesa%/100 (+-4 de afinidade),
  //    mesmo sem puxar.
  // Para no 1o quadro em que ninguem foi puxado, ou depois de 19 (S2) / 21 (SS).
  cristalJD(shoot) {
    const self = this;
    if (!shoot.a || shoot.isthor) return;
    if (GBPhysics.nomeOriginalDe(shoot, Types) !== "J.D") return;
    if (shoot.type !== 1 && shoot.type !== 2) return;
    const ss = shoot.type === 2;
    const R = ss ? 120 : 60, quadros = ss ? 21 : 19, danoQ = ss ? 15 : 0;
    const cx = Math.round(shoot.a.x), cy = Math.round(shoot.a.y);
    const m = self.map;
    const alvos = [];
    self.game.room.forPlayers(function (account) {
      const p = account.player;
      if (!p || p.is_alive !== 1) return;
      const mob = Types.MOBILES[p.mobile];
      const corpo = GBPhysics.corpoDe(mob && mob.name);
      let def = corpo.defesa;
      const vt = corpo.tipo || 0, tb = GBPhysics.tipoTiroDe("J.D", shoot.type);
      if (vt & 8) { if (tb & 2) def -= 4; if (tb & 1) def += 4; }
      if (vt & 4) { if (tb & 4) def -= 4; if (tb & 2) def += 4; }
      if (vt & 2) { if (tb & 4) def += 4; if (tb & 1) def -= 4; }
      alvos.push({ p, H: corpo.H || 24, W: corpo.W || 28, acc: 0, dano: 0, mexeu: false, def });
    });
    const chaoEm = (x, y, H) => {
      const y0 = y - (H >> 1);
      let r;
      if (!m.IsPixel(x, y0)) r = m.GetUnder(x, y0);
      else if (!m.IsPixel(x, y - H)) return y0;
      else if (!m.IsPixel(x, y + 1)) r = m.GetUnder(x, y + 1);
      else return y;
      return r === undefined || r === 0 ? null : r;
    };
    for (let q = 0; q < quadros; q++) {
      let algum = false;
      for (const a of alvos) {
        const p = a.p;
        if (p.is_alive !== 1) continue;
        const dx = cx - p.x, dy = cy - p.y;
        if (Math.trunc(Math.sqrt(dx * dx + dy * dy)) >= R || Math.abs(dx) < 3) continue;
        if (danoQ) a.dano += Math.trunc((danoQ * a.def) / 100);
        // S2 puxa para o cristal; SS empurra para longe (no 0x48efb0 os itens
        // e o mobile andam no sentido oposto ao cristal).
        const dir = (dx > 0 ? 1 : -1) * (ss ? -1 : 1);
        const body = m.GetAngle(p.x, p.y, a.W, a.H);
        const incl = dir === 1 ? -body : body;
        if (incl > 80) continue;
        algum = true;
        a.acc += 200 - 3 * incl;
        if (a.acc <= 100) continue;
        const passo = Math.trunc(a.acc / 100);
        a.acc %= 100;
        const nx = p.x + dir * passo;
        if (nx < 0 || nx >= m.w) continue;
        if (ss) {
          // 0x48f722..: borda do lado do empurrao, 30 px acima do pe, tem que
          // estar livre (nao sobe parede); depois do passo, se o chao ficou
          // mais de 20 px abaixo (ou sumiu), desfaz: nao derruba de penhasco.
          if (m.IsPixel(p.x + dir * (a.W >> 1), p.y - 30)) continue;
          const g = chaoEm(nx, p.y, a.H);
          if (g === null || g > p.y + 20) continue;
          p.x = nx;
          p.y = g;
          a.mexeu = true;
          continue;
        }
        p.x = nx;
        const g = chaoEm(p.x, p.y, a.H);
        if (g === null) { p.y = m.h + 100; } else p.y = g;
        a.mexeu = true;
      }
      if (!algum) break;
    }
    const sd = self.shoots_data[self.shoots_complete];
    for (const a of alvos) {
      const p = a.p;
      if (!a.mexeu && !a.dano) continue;
      if (a.dano) p.disHpShield(a.dano, 0);
      if (p.move) p.move();
      // so puxado (S2): sem hp, para o cliente nao mostrar um "0" de dano
      if (sd)
        sd.damages.push(
          a.dano
            ? { n: p.game_position, damage: a.dano, hp: p.hp, shield: p.shield, movex: p.x, movey: p.y }
            : { n: p.game_position, movex: p.x, movey: p.y }
        );
      const caiu = p.y > m.h;
      if ((caiu || p.hp <= 0) && !p.pending_death && self.bonos) {
        p.pending_death = true;
        if (caiu) { p.is_alive = 0; p.setAlive(0); }
        self.bonos.kills.push([p.game_position, !caiu, false]);
      }
    }
  }

  // --- SS do Trico (OTricoPSSBullet, vtable 0x5762dc) ----------------------
  // Ao explodir ([8] 0x4a2050) cria a chama "ssflame4" e zera um contador; a
  // cada tick seguinte ([2] 0x4a28b0 -> 0x4a1c40) o contador sobe ate 20 e,
  // nos ticks pares 2..16, solta uma explosao 0x435da0(dono, Trico, .., 2, SS):
  // o bloco SS do Trico (dano 256, A 120, B 120) em meia escala (0x4446d0
  // divide dano e A por 2) -> dano 128, cratera [36, 30]. Posicao (0x4a1f27):
  // impacto + (r % P) - P/2 em x E em y (dois sorteios), P = campo 79 (50),
  // r de um gerador linear semeado com x + y do impacto.
  tricoChamas(shoot) {
    if (!shoot.a || shoot.isthor || shoot.tricoChama) return;
    if (shoot.type !== 2) return;
    if (GBPhysics.nomeOriginalDe(shoot, Types) !== "Trico") return;
    const P = 50, base = GBPhysics.danoOriginal("Trico", 2) || 256;
    const cr = (GBPhysics.MOBILES.Trico.cratera || [])[2] || [72, 60];
    const dano = Math.trunc(base / 2);
    // A/2 -> ry; B fica (rx = ry * B / 100)
    const ry = Math.trunc(cr[1] / 2), rx = Math.trunc((ry * cr[0]) / cr[1]);
    const ix = Math.trunc(shoot.a.x), iy = Math.trunc(shoot.a.y);
    let seed = (ix + iy) | 0;
    const t0 = shoot.stime + shoot.time * 2; // ms do cliente no impacto
    for (let q = 2; q <= 16; q += 2) {
      const a = Math.imul(seed, 0x343fd);
      const off = ((a + 0x5809315) >>> 0) % P - (P >> 1);
      const i4 = ((Math.imul((a + 0x5809316) | 0, 0x61) >>> 0) % 1000001 + seed) | 0;
      const a3 = Math.imul(i4, 0x343fd);
      const offY = ((a3 + 0x5809315) >>> 0) % P - (P >> 1);
      seed = ((Math.imul((a3 + 0x5809316) | 0, 0x61) >>> 0) % 1000001 + i4) | 0;
      const fx = ix + off, fy = iy + offY;
      // 0x435da0 descarta fora do mapa (x fora da largura, y < -200 ou >= altura)
      if (fx < 0 || fx >= this.map.w || fy < -200 || fy >= this.map.h) continue;
      const sh = new Shoot({
        x0: fx,
        y0: fy,
        ang: 0,
        power: 0,
        type: shoot.type,
        stime: t0 + q * 48,
        account: shoot.account,
        shootId: shoot.shootId,
        gbEstado: { x: fx * 256, y: fy * 256, vx: 0, vy: 0, ax: 0, ay: 0, nome: "Trico" },
        damage: dano,
        pala_bunge: [rx, ry],
        image: Types.BULLETS.TRICO1,
        explode: Types.EXPLODE.TRICO1,
        ss: shoot.ss,
        canPlayerCollide: true,
        no_sound: q > 2,
      });
      sh.tricoChama = true;
      sh.thorAt = { x: fx, y: fy }; // explode na hora, no ponto
      this.shoots[this.shoots_count] = sh;
      this.shoots_count++;
      this.shootPushData();
    }
  }

  // --- SS do Mage (ONewMagePSSBullet [8] 0x48c180) ------------------------
  // ANTES da explosao normal (0x48e090), todo mobile vivo com 0x42a780
  // (distancia de (x, y - 10) ao impacto < campo 81 = 150), aliado ou nao,
  // perde o escudo inteiro: o .gme mostra o escudo perdido como dano, zera
  // o escudo (+0x238) e escreve "shield" no mobile.
  mageSSEscudo(shoot) {
    if (shoot._mageSSFeito || !shoot.a || shoot.isthor || shoot.type !== 2) return;
    if (GBPhysics.nomeOriginalDe(shoot, Types) !== "Mage") return;
    const self = this;
    let bate = shoot.isComplete || shoot.groundCollide;
    if (!bate)
      self.game.room.forPlayers(function (account) {
        const p = account.player;
        if (!p || p.is_alive !== 1 || bate) return;
        const mb = Types.MOBILES[p.mobile];
        if (GBPhysics.acertaCorpo(shoot.a.x, shoot.a.y, p, GBPhysics.corpoDe(mb && mb.name))) bate = true;
      });
    if (!bate) return;
    shoot._mageSSFeito = true;
    const R = 150, ix = shoot.a.x, iy = shoot.a.y;
    const sd = self.shoots_data[self.shoots_complete];
    self.game.room.forPlayers(function (account) {
      const p = account.player;
      if (!p || p.is_alive !== 1) return;
      if (Math.hypot(p.x - ix, p.y - 10 - iy) >= R) return;
      const perdeu = p.shield || 0;
      if (!perdeu) return;
      p.shield = 0;
      if (sd) sd.damages.push({ n: p.game_position, damage: perdeu, hp: p.hp, shield: 0 });
    });
  }

  // --- SS do Lightning (OLightningPSSBullet [8] 0x485c90) -----------------
  // O projetil NAO explode (o [8] nao chama 0x48e090). Para cada INIMIGO vivo
  // com 0x42a780 (distancia de (x, y - 10) ao impacto < P = campo 79 = 120):
  // choque 0x442a10 no topo do terreno da coluna dele (raio P = 120, dano
  // c11 + c12 = 60 + 60 no gitz; R_7 26 + 20) e explosao 0x435da0(Lightning, escala 1) ali = o
  // relampago (bloco SS: 300, cratera [28, 20]). Sem inimigo perto, nada.
  lightningSS(data) {
    if (data.type !== 2 || data.isthor) return false;
    if (GBPhysics.nomeOriginalDe(data, Types) !== "Lightning") return false;
    const self = this;
    const ix = data.a.x, iy = data.a.y;
    const meuTime = data.account && data.account.player ? data.account.player.team : null;
    const alvos = [];
    self.game.room.forPlayers(function (account) {
      const p = account.player;
      if (!p || p.is_alive !== 1 || p.team === meuTime) return;
      if (Math.hypot(p.x - ix, p.y - 10 - iy) < 120) alvos.push(p);
    });
    const cfg = (data.lightning && data.lightning[0]) || {};
    const a0 = data.a;
    alvos.forEach((p, i) => {
      const x = Math.round(p.x);
      let yc = 0;
      while (yc < self.map.h && !self.map.IsPixel(x, yc)) yc++;
      self.aplicaChoque(x, yc, 120, 60 + 60, 0);
      data.config = { ...cfg, stime: data.stime + data.time * 2, iD: i };
      data.a = { x: x, y: yc };
      self.addlightning(data);
    });
    data.a = a0;
    return true;
  }

  // --- SS do Ice (OIcePSSBullet [8] 0x479340) -----------------------------
  // Depois da explosao normal (0x48e090), cada mobile vivo com 0x42a780
  // (distancia de (x, y - 10) ao impacto < campo 81 = 130) ganha +5 nos 4
  // slots de vulnerabilidade (+0x444..+0x45c), ate 50 (0x5cf190). Dura a
  // partida; o dano dos acertos seguintes sobe (GBPhysics.danoExplosao).
  // --- SS do Dragon (ODragonPSSBullet) ----------------------------------
  // O projetil nao explode nem fere (0x48e4e0 nao chama 0x43e040): na
  // colisao ele chama o slot [8] 0x4702f0, que solta 5 ODragonBaby por
  // 0x440350. Filhote i: angulo a = (45 - c11)*2 + i*c11 = 30, 60 ... 150
  // (c11 = 30), nasce em (x + cos(a)*c12, y - sin(a)*c12) com c12 = 200 e voa
  // em linha reta para o centro (angulo a + 180) a 2560/256 = 10 px por tick,
  // sem aceleracao. Cada um carrega o bloco SS (0x421ed0 com CL=1, mobile
  // 13): dano 160, cratera [35, 27].
  dragonFilhotes(shoot) {
    if (!shoot.a || shoot.dragonFilhote || shoot.type !== 2) return;
    if (GBPhysics.nomeOriginalDe(shoot, Types) !== "Dragon") return;
    const dano = GBPhysics.danoOriginal("Dragon", 2) || 160;
    const cr = (GBPhysics.MOBILES.Dragon.cratera || [])[2] || [35, 27];
    const ix = Math.trunc(shoot.a.x), iy = Math.trunc(shoot.a.y);
    const t0 = shoot.stime + shoot.time * 2;
    const c11 = 30, c12 = 200, V = 2560;
    for (let i = 0; i < 5; i++) {
      const a = (45 - c11) * 2 + i * c11;
      const rad = (a * Math.PI) / 180;
      const fx = ix + Math.trunc(Math.cos(rad) * c12);
      const fy = iy - Math.trunc(Math.sin(rad) * c12);
      const vx = Math.trunc(Math.cos(rad + Math.PI) * V);
      const vy = Math.trunc(-Math.sin(rad + Math.PI) * V);
      const sh = new Shoot({
        x0: fx,
        y0: fy,
        ang: (a + 180) % 360,
        power: 0,
        type: shoot.type,
        stime: t0,
        account: shoot.account,
        shootId: shoot.shootId,
        gbEstado: { x: fx * 256, y: fy * 256, vx, vy, ax: 0, ay: 0, nome: "Dragon" },
        damage: dano,
        pala_bunge: [cr[0], cr[1]],
        image: Types.BULLETS.DRAGON2_SS_ION,
        explode: Types.EXPLODE.DRAGON2_2,
        ss: shoot.ss,
        canPlayerCollide: true,
        no_sound: i > 0,
      });
      sh.dragonFilhote = true;
      this.shoots[this.shoots_count] = sh;
      this.shoots_count++;
      this.shootPushData();
    }
  }

  iceSSVuln(shoot) {
    if (!shoot.a || shoot.isthor || shoot.type !== 2) return;
    if (GBPhysics.nomeOriginalDe(shoot, Types) !== "Ice") return;
    const R = 130;
    const ix = shoot.a.x, iy = shoot.a.y;
    this.game.room.forPlayers(function (account) {
      const p = account.player;
      if (!p || p.is_alive !== 1) return;
      if (Math.hypot(p.x - ix, p.y - 10 - iy) >= R) return;
      GBPhysics.somaVuln(p, [5, 5, 5, 5]);
    });
  }

  addlightning(data) {
    var self = this;
    if (data._climaRaio) self.choqueRelampago(data);
    var x = data.config.addx0 ? data.a.x + data.config.addx0 : data.a.x;
    var y = -1000;
    let slash = 0;
    // Lightning S2 (OSlashLightningBullet [6] 0x49e5a0): os dois raios descem
    // em diagonal de 45 graus passando pelo impacto (coluna x - y + t e
    // x + y - t, linha t a partir do topo) e caem no primeiro pixel de
    // terreno da diagonal. O projetil nao explode (nao chama 0x43e040).
    if (
      data.type === 1 && data.config.addx0 && !data._climaRaio &&
      GBPhysics.nomeOriginalDe(data, Types) === "Lightning"
    )
    {
      // primeiro ponto da diagonal dentro do mapa (o laco do .gme pula as
      // colunas fora da largura e comeca na linha 0)
      const lado = Math.sign(data.config.addx0);
      const folga = lado < 0 ? data.a.x : self.map.w - 1 - data.a.x;
      y = Math.max(0, Math.trunc(data.a.y - folga));
      x = data.a.x + lado * (data.a.y - y);
      slash = lado;
    }
    self.game.Lightning.angle =
      (-Math.atan2(data.a.y - y, data.a.x - x) * 180) / Math.PI;
    if (self.game.Lightning.angle < 0) self.game.Lightning.angle += 360;
    let shootConfig = {
      x0: x,
      y0: y,
      ang: self.game.Lightning.angle,
      power: 9999,
      type: data.type,
      stime: data.config.stime,
      account: data.account,
      shootId: data.shootId,
      lightningId: data.config.iD,
      isLightning: 1,
    };
    self.shoots[self.shoots_count] = new Shoot({
      ...shootConfig,
      ...data.config,
      // No original o relampago (0x484fb0 -> 0x435da0) cria o mesmo objeto
      // de explosao com os dados do bloco SS do Lightning no characterdata
      // (A = 40, B = 143): elipse de raio y 20 e raio x 20*143/100 = 28.
      // O relampago do CLIMA e' o mesmo objeto com escala 1/2 (0x45d5d0 e
      // 0x484fb0 chamam 0x435da0(.., 2) quando o impacto cai numa coluna do
      // clima, objetos 0x1f6 testados em 0x458680): raio 14 x 10.
      pala_bunge: data._climaRaio ? [14, 10] : [28, 20],
      // Dano do relampago no original: bloco SS do Lightning (0x435da0 usa
      // sempre ele); o do clima e' a metade (escala 2).
      ...(data._climaRaio
        ? {}
        : GBPhysics.nomeOriginalDe(data, Types) === "Lightning"
        ? { damage: GBPhysics.danoOriginal("Lightning", 2) }
        : {}),
      ...(slash ? { atravessaCorpo: true, slashLado: slash } : {}),
    });
    //	console.log({soy:"ligt",data:{...shootConfig,...data.config}});
    self.shoots_data[self.shoots_complete].isStage = true;
    self.shoots_count++;
    self.shootPushData();
  }

  adddigger(data) {
    let self = this;
    data.a0 = { x: data.a.x, y: data.a.y }; // pixel do contato (original)
    data.a = data.getPosAtTime(data.time + 5);
    let shootConfig = {
      x0: data.a.x,
      y0: data.a.y,
      ang: -data.GetAngleAtTime(data.time),
      type: data.type,
      stime: data.config.stime,
      account: data.account,
      shootId: data.shootId,
      is: "digger",
    };
    shootConfig = { ...shootConfig, ...data.config };
    // Broca do Nak S2: o dano do tiro no original fica com ela.
    {
      const nome = GBPhysics.nomeOriginalDe(data, Types);
      const v = nome && GBPhysics.danoOriginal(nome, data.type);
      if (v && typeof shootConfig.damage === "number") shootConfig.damage = v;
    }
    if ((shootConfig.power = "parent")) shootConfig.power = data.power;
    // Clima pego no voo segue com a broca (no .gme e' o mesmo objeto): o
    // relampago cai onde ela explodir e o Force/Black vale pro dano dela (o
    // projetil do voo tem damage null). As marcas evitam aplicar de novo.
    if (data._climaRaio) {
      shootConfig._climaRaio = true;
      shootConfig.addAtEnd = (shootConfig.addAtEnd || []).filter((k) => k !== "lightning").concat(["lightning"]);
      shootConfig.lightning = data.lightning;
    }
    if (typeof shootConfig.damage === "number") {
      if (data._climaSol && !shootConfig._climaSol) { shootConfig._climaSol = true; shootConfig.damage *= 1.5; }
      if (data._climaNegro && !shootConfig._climaNegro) { shootConfig._climaNegro = true; shootConfig.damage *= 0.5; }
    }
    // Nak S2 do original (OQuakeBullet [5] 0x491b00 / [6] 0x4928d0): ao tocar o
    // terreno entra no modo "special" no pixel do contato com vel.y / 2 e segue
    // DENTRO da terra; cada tick troca a aceleracao (gravidade/vento) por
    // vel.y -= 0xc400 / 100 (501), curvando para cima, e explode ao sair para
    // o ar (ou o mapa). Antes: o DragonBound espelhava o angulo e invertia o peso.
    if (data.gbFlight && data.gbFlight.pts && data.gbFlight.pts.length) {
      const pts = data.gbFlight.pts;
      // Entrou no tick k (data.time = k * 24): a varredura do tick k usa a
      // velocidade de ANTES da aceleracao do tick (pts[k - 1]); vel.y / 2 e,
      // ainda no mesmo tick, o passo 0x4928d0 ja tira 0xc400 / 100 (501).
      const k = Math.max(0, Math.min(pts.length - 1, Math.ceil(data.time / 24) - 1));
      const c = { x: Math.round(data.a0 ? data.a0.x : data.a.x), y: Math.round(data.a0 ? data.a0.y : data.a.y) };
      shootConfig.x0 = c.x;
      shootConfig.y0 = c.y;
      shootConfig.gbEstado = {
        x: c.x * 256, y: c.y * 256,
        vx: pts[k].vx, vy: Math.trunc(pts[k].vy / 2) - 501,
        ax: 0, ay: -501, nome: GBPhysics.nomeOriginalDe(data, Types) || "Nak",
      };
      const cr = (GBPhysics.MOBILES.Nak.cratera || [])[data.type];
      if (cr && cr[1] > 0) shootConfig.pala_bunge = [cr[0], cr[1]];
    }
    self.shoots[self.shoots_count] = new Shoot(shootConfig);
    self.shoots_count++;
    self.shootPushData();
    shootConfig.account = "";

    self.shoots_data[self.shoots_complete].isStage = true;
    //		console.log({soy:" digger",data:{...shootConfig,...data.config}});
  }

  addbulets(data) {
    let self = this;
    let pos;
    switch (data.config.position) {
      case "parent":
        pos = data.a;
        break;
      case "time":
        pos = data.getPosAtTime(data.config.stime / 2);
        break;
      default:
        pos = data.config.position;
        break;
    }
    //	const ftime = (data.time+data.stime)-data.config.stime> 200?(data.time+data.stime)-data.config.stime:200;
    const fang = data.GetAngleAtTime(data.config.stime / 2);
    const power = data.power;
    data.config.objetive = data.objetive ? data.objetive : data.a;
    //	console.log({ftime:ftime,fang:fang,power:power});
    //	data.config.finalTime = data.config.stime? data.config.stime : ((data.config.id+1)*data.config.time*100) + data.stime + data.time*2;
    //	let shootConfig = {x0:pos.x, y0:pos.y, ang:fang, power:power, type:data.type, account:data.account, shootId:data.shootId,isUnderGround:true,is:"addBulet"};
    let shootConfig = {
      x0: pos.x,
      y0: pos.y,
      x1: data.config.objetive.x,
      y1: data.config.objetive.y,
      power: power,
      ang: fang,
      stime: data.config.stime,
      type: data.type,
      account: data.account,
      shootId: data.shootId,
      is: "addBulet",
    };

    shootConfig = { ...shootConfig, ...data.config };
    if (Array.isArray(shootConfig.ang)) {
      shootConfig.ang =
        shootConfig.ang[data.ang > 90 && data.ang < 270 ? 0 : 1];
    }
    if (
      Array.isArray(shootConfig.orbit) &&
      Array.isArray(shootConfig.orbit[1])
    ) {
      shootConfig.orbit = [
        shootConfig.addOrbit[0],
        shootConfig.addOrbit[1][data.ang > 90 && data.ang < 270 ? 0 : 1],
        shootConfig.addOrbit[2],
        shootConfig.addOrbit[3],
      ];
    }
    if (data.config.power == "parent") {
      //	shootConfig.v = {x:data.v.x,y:0};
      shootConfig.ang -=
        shootConfig.addAng[data.ang > 90 && data.ang < 270 ? 0 : 1];
      shootConfig.power =
        data.v.x / Math.cos((shootConfig.ang * Math.PI) / 180);
      //	console.log({is:"shoot",ang:shootConfig.ang});
      //	shootConfig.power = Math.sqrt((data.v.x*data.v.x + 0),2)
    }

    self.shoots[self.shoots_count] = new Shoot(shootConfig);
    /*	console.log("===============================================================================");
		console.log({is:"addbulets",data:shootConfig})
		console.log("===============================================================================");*/

    self.shoots_data[self.shoots_complete].isStage = true;
    self.shoots_count++;
    self.shootPushData();
  }

  addchange(shoot) {
    let self = this;
    if (shoot.config) {
      self.shoots_data[self.shoots_complete].change = {
        at: shoot.config.stime || null,
        exp: shoot.config.explode || null,
        img: shoot.config.image || null,
      };
      //		console.log({is:"change",time:shoot.time,print:self.shoots_data[self.shoots_complete].change,data:shoot.config});
    }
  }

  addset(shoot) {
    let self = this;
    if (shoot.time > shoot.config.stime) {
      for (let key in shoot.config) {
        self.shoots_data[self.shoots_complete][key] = shoot.config[key];
      }
    }
  }

  // Andadores (addAtEnd "walk"): Raon S2 (mina), Raon SS (robo) e Frog. Nascem
  // no ponto de impacto, assentados no chao, e andam ate encostar num inimigo,
  // completar walk_max px ou travar; ai explodem como um tiro que bateu no chao.
  addwalk(data) {
    // Cratera do andador: a do tiro no original (o andador e' a continuacao do
    // projetil), senao a da config do DragonBound.
    // Dano do andador: o do tiro no original (o andador e' quem fere).
    function danoAndador(d, c) {
      const nome = GBPhysics.nomeOriginalDe(d, Types);
      const v = nome && GBPhysics.danoOriginal(nome, d.type);
      return v || (c.damage != null ? c.damage : d.damage);
    }
    function craterAndador(d, c) {
      const GB = require("./lib/gbPhysics");
      // Segmentos refletidos (tornado/espelho) nao carregam o gb: cai no
      // mobile de quem atirou.
      let nome = d.gb && d.gb.nome;
      if (!nome && d.account && d.account.player) {
        const mb = Types.MOBILES[d.account.player.mobile];
        nome = mb && mb.name;
      }
      const cr = nome && GB.MOBILES[nome] && (GB.MOBILES[nome].cratera || [])[d.type];
      if (cr && cr[0] > 0 && cr[1] > 0) return [cr[0], cr[1]];
      return c.pala_bunge && c.pala_bunge.length === 2 && c.pala_bunge[0] > 0 ? c.pala_bunge : [38, 38];
    }
    const self = this;
    const cfg = data.config || {};
    const me = data.account.player;
    let x = Math.round(data.a.x), y = Math.round(data.a.y);
    // assenta no chao: sobe ate sair do terreno, depois desce ate encostar
    let g = 0;
    while (self.map.IsPixel(x, y) && g++ < 60) y--;
    g = 0;
    while (!self.map.IsPixel(x, y + 1) && y < self.map.h && g++ < 400) y++;
    let dir;
    if (cfg.dir === 1) dir = "RIGHT";
    else if (cfg.dir === -1) dir = "LEFT";
    else {
      // "auto" (ou sem direcao): vai para o inimigo vivo mais perto
      let best = null;
      self.game.room.forPlayers(function (acc) {
        const p = acc && acc.player;
        if (!p || p.is_alive !== 1 || p.team === me.team) return;
        const d = Math.abs(p.x - x);
        if (!best || d < best.d) best = { d: d, x: p.x };
      });
      dir = best ? (best.x < x ? "LEFT" : "RIGHT") : data.ang > 90 && data.ang < 270 ? "LEFT" : "RIGHT";
    }
    const EXPLODE_PADRAO = { 62: Types.EXPLODE.RAONSS, 63: Types.EXPLODE.RAON2, 65: 31, 67: 43 };
    // Mina do Raon S2 (`is_alive`): nao anda; dorme onde caiu ate alguem
    // chegar perto (ver checkMines).
    if (cfg.is_alive) {
      const mine = {
        id: ++self.mineSeq,
        x: x,
        y: y,
        dir: dir,
        type: data.type,
        account: data.account,
        damage: danoAndador(data, cfg),
        pala_bunge: craterAndador(data, cfg),
        image: cfg.image,
        explode: cfg.explode != null ? cfg.explode : EXPLODE_PADRAO[cfg.image] != null ? EXPLODE_PADRAO[cfg.image] : Types.EXPLODE.RAON2,
      };
      self.mines.push(mine);
      const slot = self.shoots_data[self.shoots_complete];
      (slot.mines_add = slot.mines_add || []).push([mine.id, x, y, dir === "LEFT" ? 0 : 1]);
      return;
    }
    const shootConfig = {
      x0: x,
      y0: y,
      ang: 0,
      power: 0,
      type: data.type,
      stime: cfg.stime,
      account: data.account,
      shootId: data.shootId,
      is: "walker",
      walk: true,
      map: self.map,
      dir: dir,
      walk_max: cfg.walk_max || 150,
      damage: danoAndador(data, cfg),
      pala_bunge: craterAndador(data, cfg),
      image: cfg.image,
      explode: cfg.explode != null ? cfg.explode : EXPLODE_PADRAO[cfg.image] != null ? EXPLODE_PADRAO[cfg.image] : Types.EXPLODE.RAON2,
      no_sound: true,
      // Frog (sprites 65 e 67): o sapo rola grudado no terreno. T1 sempre
      // anti-horario, T2 sempre horario, SS para a frente de quem atirou.
      rolar: cfg.image === 65 || cfg.image === 67,
      crawl:
        cfg.image === 65 || cfg.image === 67
          ? data.type === 0
            ? "ccw"
            : data.type === 1
            ? "cw"
            : data.ang > 90 && data.ang < 270
            ? "ccw"
            : "cw"
          : undefined,
    };
    self.shoots[self.shoots_count] = new Shoot(shootConfig);
    self.shoots_count++;
    self.shootPushData();
    self.shoots_data[self.shoots_complete].isStage = true;
  }

  // Fim do andador: caiu do mapa (some), travou, andou o maximo ou encostou
  // num inimigo (explode no lugar).
  checkWalker(shoot) {
    const self = this;
    if (shoot.isComplete) return;
    if (shoot.walkEnd === "fall") {
      shoot.isComplete = true;
      shoot._outOfBounds = true;
      return;
    }
    // Frog (OAmoeba [2] 0x453a80): nao explode ao encostar. Com alguem a
    // 24 px ela so desacelera; explode no 32o tick (31 passos).
    if (shoot.crawl) {
      let perto = false;
      self.game.room.forPlayers(function (acc) {
        const p = acc && acc.player;
        if (perto || !p || p.is_alive !== 1) return;
        // 0x42a780(x, y, 24): isqrt da distancia ao (x, y - 10) do jogador < 24
        if (Math.trunc(Math.hypot(p.x - shoot.a.x, p.y - 10 - shoot.a.y)) < 24) perto = true;
      });
      shoot.nearPlayer = perto;
      // SS (OPSSAmoeba [2] 0x48d400): a cada tick do original chama
      // 0x458430(x, y, this, 1, 0, 0) = dano de explosao (0x464ab0) em quem
      // estiver no raio e aciona minas, com o bloco SS (27, cratera 17x17).
      if (shoot.type === 2 && !shoot.walkEnd && shoot.time % GBPhysics.SRV_TICKS === 0)
        self.danoContinuo(shoot);
      if (shoot.walkEnd === "tempo") {
        shoot.isComplete = true;
        self.addGroundHole(shoot);
        shoot.groundCollide = true;
      }
      return;
    }
    let explode = shoot.walkEnd === "stuck" || shoot.walk_dist >= shoot.walk_max;
    if (!explode) {
      const me = shoot.account.player;
      self.game.room.forPlayers(function (acc) {
        const p = acc && acc.player;
        if (explode || !p || p.is_alive !== 1 || p.team === me.team) return;
        if (Math.abs(p.x - shoot.a.x) <= 14 && Math.abs(p.y - shoot.a.y) <= 30) explode = true;
      });
    }
    if (explode) {
      shoot.isComplete = true;
      self.addGroundHole(shoot);
      shoot.groundCollide = true;
    }
  }

  // Explosao sem cratera no ponto do andador (0x458430 do sapo do SS do Frog):
  // dano de explosao do original (GBPhysics.danoExplosao) em cada jogador vivo
  // no raio e minas do Raon dentro do raio detonam.
  danoContinuo(shoot) {
    const self = this;
    // Bloco puro do .gme: o +ataque do avatar do DragonBound (Shoot: soma ate
    // +50 por projetil) e o "scratch" na cratera se repetiriam a cada tick
    // (replay bw1q7e7y: 1181 de dano onde o .gme da' ~580).
    const nomeGB = GBPhysics.nomeOriginalDe(shoot, Types);
    const dm = GBPhysics.danoOriginal(nomeGB, shoot.type) || shoot.damage;
    const cr = shoot.pala_bunge && shoot.pala_bunge[1] > 0 ? shoot.pala_bunge : shoot.bunge_jc;
    if (!(dm > 0) || !cr || !(cr[1] > 0) || !shoot.a) return;
    const tb = GBPhysics.tipoTiroDe(nomeGB, shoot.type);
    const sd = self.shoots_data[self.shoots_complete];
    self.game.room.forPlayers(function (acc) {
      const p = acc && acc.player;
      if (!p || p.is_alive !== 1) return;
      const mob = Types.MOBILES[p.mobile];
      const corpo = GBPhysics.corpoDe(mob && mob.name);
      const v = GBPhysics.danoExplosao(dm, shoot.a.x, shoot.a.y, cr, p, corpo, tb);
      if (!(v > 0)) return;
      p.disHpShield(v, 0);
      if (sd) sd.damages.push({ n: p.game_position, damage: v, hp: p.hp, shield: p.shield, at: shoot.time * 2, bx: Math.round(shoot.a.x) });
      if (p.hp <= 0 && !p.pending_death && self.bonos) {
        p.pending_death = true;
        self.bonos.kills.push([p.game_position, true, false]);
      }
    });
    if (self.mines.length) {
      const rx = cr[0] > 0 ? cr[0] : cr[1], ry = cr[1], R = ry + 10;
      const t = (shoot.stime || 0) + shoot.time * 2;
      for (const m of self.mines) {
        if (m.done) continue;
        const dx = ((m.x - shoot.a.x) * ry) / rx, dy = m.y - shoot.a.y;
        if (dx * dx + dy * dy < R * R) {
          m.account = shoot.account;
          self.explodeMine(m, t);
        }
      }
      self.mines = self.mines.filter((m) => !m.done);
    }
  }

  addwalker() {
    let self = this;
    //	self.shoots_data[self.shoots_complete].walker = 1;
    self.shoots_data[self.shoots_complete].path = [600, 800, 0, 1000, -1000, 0];
  }

  addmine() {
    let self = this;
    let shootConfig = {
      x0: data.a.x,
      y0: data.a.y,
      x1: data.a.x,
      y1: data.a.y,
      ang: 180,
      type: data.type,
      account: data.account,
      shootId: data.shootId,
      isUnderGround: true,
      is: "addmine",
    };

    self.shoots[self.shoots_count] = new Shoot({
      ...shootConfig,
      ...data.config,
    });
    self.shoots_count++;
    self.shootPushData();
    //	console.log({soy:"addBulet",data:{...shootConfig,...data.config}});
  }

  shootPushData() {
    this.shoots_data.push({
      s: [],
      tele: [],
      exp: null,
      thor: null,
      img: null,
      time: null,
      change: null,
      hole: [],
      damages: [],
      wave: [],
      orbit: [],
      jumps: [],
      is_lightning: [],
      no_rotate: null,
      camera: null,
      show: null,
      ss: null,
    });
  }

  recetBonos() {
    this.bonos = {
      kills: [],
      totaldamage: 0,
    };
  }
};
