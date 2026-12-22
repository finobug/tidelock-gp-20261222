// TIDELOCK GP — a top-down kart racer around a harbour circuit where the tide
// itself is the shortcut. Every 48 seconds the sea rises and floods a sluice
// channel that cuts the eastern hairpin: ride the current through it for a
// free boost, or mistime it and wallow in harbour mud while the pack sails by.
// Eight karts, three laps, item pickups, mouse-aimed wave shots, drift boosts.
//
// Controls: WASD / arrows drive · Shift drift · mouse aim, click or Space use
// item · P pause · R restart · M mute. Everything is drawn with canvas paths;
// sound is synthesised with WebAudio. No assets, no network.

const W = 1280, H = 720;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
canvas.width = W; canvas.height = H;

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot'); // start | play | end — staged screenshot scenes
let seed = (parseInt(params.get('seed') || '7', 10) || 7) >>> 0;
function rng() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
function angDiff(a, b) { let d = a - b; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; }
const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };

// ---------- track: a closed Catmull-Rom harbour loop ----------
const CTRL = [
  [250, 555], [450, 600], [650, 568], [835, 605], [1025, 555], [1105, 425],
  [1005, 325], [1085, 195], [925, 118], [725, 162], [558, 92], [378, 140],
  [212, 108], [128, 242], [212, 362], [128, 472],
];
const ROAD_HALF = 47;
const SAMPLES = [];
(function buildTrack() {
  const n = CTRL.length, per = 42;
  for (let i = 0; i < n; i++) {
    const p0 = CTRL[(i - 1 + n) % n], p1 = CTRL[i], p2 = CTRL[(i + 1) % n], p3 = CTRL[(i + 2) % n];
    for (let j = 0; j < per; j++) {
      const t = j / per, t2 = t * t, t3 = t2 * t;
      SAMPLES.push({
        x: 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        y: 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      });
    }
  }
  for (let i = 0; i < SAMPLES.length; i++) {
    const a = SAMPLES[i], b = SAMPLES[(i + 1) % SAMPLES.length];
    a.ang = Math.atan2(b.y - a.y, b.x - a.x);
    a.nx = -Math.sin(a.ang); a.ny = Math.cos(a.ang);
  }
})();
const N = SAMPLES.length;
function nearestIdx(x, y, around) {
  let best = 0, bd = Infinity;
  if (around === undefined) {
    for (let i = 0; i < N; i++) { const d = dist2(x, y, SAMPLES[i].x, SAMPLES[i].y); if (d < bd) { bd = d; best = i; } }
  } else {
    for (let o = -46; o <= 46; o++) {
      const i = ((around + o) % N + N) % N;
      const d = dist2(x, y, SAMPLES[i].x, SAMPLES[i].y);
      if (d < bd) { bd = d; best = i; }
    }
  }
  return { idx: best, dist: Math.sqrt(bd) };
}
// The sluice channel: a straight cut across the eastern hairpin.
const GATE_A = SAMPLES[nearestIdx(1010, 360).idx];
const GATE_B = SAMPLES[nearestIdx(1062, 215).idx];
function gateDist(x, y) {
  const vx = GATE_B.x - GATE_A.x, vy = GATE_B.y - GATE_A.y;
  const tRaw = ((x - GATE_A.x) * vx + (y - GATE_A.y) * vy) / (vx * vx + vy * vy);
  const t = clamp(tRaw, 0, 1);
  return { d: Math.hypot(x - (GATE_A.x + vx * t), y - (GATE_A.y + vy * t)), t, tRaw };
}
const GATE_ANG = Math.atan2(GATE_B.y - GATE_A.y, GATE_B.x - GATE_A.x);

// ---------- racers ----------
const RACERS = [
  { name: 'YOU', body: '#ffcf3f', trim: '#1d4ed8', helmet: '#f8fafc' },
  { name: 'MIRA', body: '#ef4444', trim: '#7f1d1d', helmet: '#fde68a' },
  { name: 'BOAT', body: '#22c55e', trim: '#14532d', helmet: '#ecfccb' },
  { name: 'NIX', body: '#a855f7', trim: '#581c87', helmet: '#fae8ff' },
  { name: 'SOL', body: '#f97316', trim: '#7c2d12', helmet: '#ffedd5' },
  { name: 'REEF', body: '#06b6d4', trim: '#164e63', helmet: '#cffafe' },
  { name: 'PIP', body: '#ec4899', trim: '#831843', helmet: '#fce7f3' },
  { name: 'OTTO', body: '#e2e8f0', trim: '#334155', helmet: '#fda4af' },
];
const ITEMS = ['BOOST', 'WAVE', 'ANCHOR', 'BUBBLE'];
const ITEM_ICON = { BOOST: '▲', WAVE: '≈', ANCHOR: '⚓', BUBBLE: '◯' };
const TOTAL_LAPS = 3;

let state; // 'title' | 'count' | 'race' | 'finish'
let karts, pickups, anchors, waves, particles, skids;
let raceTime, countT, tidePhase, paused, muted, finishOrder, banner, bannerT;
let mouse = { x: W / 2, y: H / 2, down: false };
const keys = {};

function makeKart(i) {
  const back = 30 + Math.floor(i / 2) * 17;
  const s = SAMPLES[(N - back) % N];
  const lat = (i % 2 === 0 ? -1 : 1) * 20;
  return {
    i, name: RACERS[i].name, isPlayer: i === 0,
    x: s.x + s.nx * lat, y: s.y + s.ny * lat, ang: s.ang,
    vx: 0, vy: 0, idx: nearestIdx(s.x, s.y).idx, total: -back, lap: 1,
    skill: i === 0 ? 1 : 0.9 + rng() * 0.13,
    lane: (rng() - 0.5) * 44, laneT: rng() * 6,
    item: null, shield: 0, spin: 0, boost: 0, drift: 0, driftDir: 0,
    finished: 0, offroad: false, inGate: false, itemCd: 2 + rng() * 4,
    stuckT: 0, offT: 0, progTotal: -back,
  };
}
function reset(shotMode) {
  seed = (parseInt(params.get('seed') || '7', 10) || 7) >>> 0;
  karts = RACERS.map((_, i) => makeKart(i));
  pickups = [];
  for (const at of [60, 150, 235, 330, 420, 505, 590]) {
    for (const lat of [-24, 0, 24]) {
      const s = SAMPLES[at % N];
      pickups.push({ x: s.x + s.nx * lat, y: s.y + s.ny * lat, live: true, respawn: 0, spin: rng() * 6 });
    }
  }
  anchors = []; waves = []; particles = []; skids = [];
  raceTime = 0; countT = 3; tidePhase = 0.12; paused = false; muted = false;
  finishOrder = []; banner = ''; bannerT = 0;
  state = shotMode ? 'race' : 'title';
  if (shotMode === 'start') state = 'title';
  if (shotMode === 'play') stagePlay();
  if (shotMode === 'end') stageEnd();
  announce(state === 'title' ? 'TIDELOCK GP. Press Enter to race.' : 'Race running.');
}
function stagePlay() {
  // Mid-race tableau from the real simulation state: lap 2, tide flooding the
  // sluice, player boosting through the pack with a wave item ready.
  tidePhase = 0.34; raceTime = 34.2;
  const spots = [352, 338, 366, 324, 310, 380, 296, 394];
  karts.forEach((k, i) => {
    const s = SAMPLES[spots[i] % N], lat = [-16, 14, -26, 24, 4, -8, 30, -32][i];
    k.x = s.x + s.nx * lat; k.y = s.y + s.ny * lat; k.ang = s.ang;
    k.idx = spots[i]; k.total = N + spots[i]; k.lap = 2;
    k.vx = Math.cos(s.ang) * 215; k.vy = Math.sin(s.ang) * 215;
  });
  karts[0].item = 'WAVE'; karts[0].boost = 0.9; karts[2].shield = 5;
  mouse.x = karts[0].x - 138; mouse.y = karts[0].y - 34;
  anchors.push({ x: karts[0].x + 64, y: karts[0].y + 26, live: true, owner: 3, age: 9, life: 25 });
  for (let i = 0; i < 26; i++) spawnParticle(karts[0].x - Math.cos(karts[0].ang) * 18, karts[0].y - Math.sin(karts[0].ang) * 18, '#7dd3fc');
}
function stageEnd() {
  tidePhase = 0.62; raceTime = 97.8;
  const order = [0, 3, 1, 5, 2, 6, 4, 7];
  order.forEach((ki, pos) => {
    const k = karts[ki], s = SAMPLES[(N - 10 - pos * 21 + N) % N], lat = (pos % 2 ? 18 : -18);
    k.x = s.x + s.nx * lat; k.y = s.y + s.ny * lat; k.ang = s.ang;
    k.idx = (N - 10 - pos * 21 + N) % N; k.total = TOTAL_LAPS * N - pos * 21; k.lap = TOTAL_LAPS;
    k.finished = 88.2 + pos * 1.37;
  });
  finishOrder = order.slice();
  karts[0].item = null;
  state = 'finish';
}
function announce(t) { statusEl.textContent = t; }
function tideLevel() { return 0.5 - 0.5 * Math.cos(tidePhase * Math.PI * 2); }
function gateOpen() { return tideLevel() > 0.55; }

// ---------- sound: tiny synth, started on first gesture ----------
let AC = null;
function audio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
  if (AC && AC.state === 'suspended') AC.resume();
  return AC;
}
function beep(freq, dur, type, vol, slideTo) {
  if (muted || !audio()) return;
  const t = AC.currentTime, o = AC.createOscillator(), g = AC.createGain();
  o.type = type || 'square'; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(vol || 0.05, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur);
}
const sfx = {
  count: () => beep(440, 0.14, 'square', 0.05),
  go: () => beep(880, 0.4, 'square', 0.07),
  pickup: () => { beep(990, 0.09, 'sine', 0.06); setTimeout(() => beep(1320, 0.12, 'sine', 0.06), 70); },
  boost: () => beep(220, 0.45, 'sawtooth', 0.045, 720),
  wave: () => beep(600, 0.3, 'sine', 0.06, 180),
  hit: () => beep(140, 0.3, 'triangle', 0.09, 60),
  lap: () => { beep(784, 0.12, 'square', 0.05); setTimeout(() => beep(1046, 0.18, 'square', 0.05), 110); },
  finish: () => [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => beep(f, 0.28, 'square', 0.06), i * 150)),
};

// ---------- input ----------
addEventListener('keydown', e => {
  keys[e.key.toLowerCase()] = true;
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) e.preventDefault();
  audio();
  if (e.key === 'Enter' && state === 'title') startCount();
  if (e.key === 'Enter' && state === 'finish' && !SHOT) { reset(null); startCount(); }
  if (e.key === ' ' && state === 'race') useItem(karts[0]);
  if (e.key.toLowerCase() === 'p' && state === 'race') paused = !paused;
  if (e.key.toLowerCase() === 'm') muted = !muted;
  if (e.key.toLowerCase() === 'r') { reset(SHOT); if (!SHOT) startCount(); }
});
addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
function toLogical(e) {
  const r = canvas.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) / r.width * W;
  mouse.y = (e.clientY - r.top) / r.height * H;
}
canvas.addEventListener('mousemove', toLogical);
canvas.addEventListener('mousedown', e => {
  toLogical(e); mouse.down = true; audio();
  if (state === 'title') startCount();
  else if (state === 'finish' && !SHOT) { reset(null); startCount(); }
  else if (state === 'race' && !paused) useItem(karts[0]);
});
addEventListener('mouseup', () => { mouse.down = false; });
function startCount() { state = 'count'; countT = 3; announce('Countdown. Three laps. Watch the tide gauge.'); }

// ---------- items & particles ----------
function spawnParticle(x, y, color, spread, life) {
  particles.push({
    x, y, vx: (rng() - 0.5) * (spread || 90), vy: (rng() - 0.5) * (spread || 90) - 24,
    life: life || (0.4 + rng() * 0.5), max: 0.9, color, r: 2 + rng() * 3.4,
  });
  if (particles.length > 420) particles.splice(0, particles.length - 420);
}
function useItem(k) {
  if (!k.item || k.spin > 0 || state !== 'race') return;
  const item = k.item; k.item = null;
  if (item === 'BOOST') { k.boost = Math.max(k.boost, 1.15); if (k.isPlayer) sfx.boost(); }
  if (item === 'BUBBLE') { k.shield = 8; if (k.isPlayer) sfx.pickup(); }
  if (item === 'ANCHOR') {
    anchors.push({ x: k.x - Math.cos(k.ang) * 30, y: k.y - Math.sin(k.ang) * 30, live: true, owner: k.i, age: 0, life: 25 });
    if (k.isPlayer) sfx.wave();
  }
  if (item === 'WAVE') {
    const aim = k.isPlayer ? Math.atan2(mouse.y - k.y, mouse.x - k.x) : k.ang;
    waves.push({ x: k.x + Math.cos(aim) * 24, y: k.y + Math.sin(aim) * 24, ang: aim, life: 1.5, owner: k.i });
    if (k.isPlayer) sfx.wave();
  }
}
function hurtKart(k, byWave) {
  if (k.shield > 0) { k.shield = 0; for (let i = 0; i < 14; i++) spawnParticle(k.x, k.y, '#a5f3fc'); return; }
  k.spin = byWave ? 0.85 : 1.15; k.boost = 0;
  for (let i = 0; i < 16; i++) spawnParticle(k.x, k.y, '#fbbf24');
  if (k.isPlayer) { sfx.hit(); banner = byWave ? 'WAVE HIT!' : 'ANCHOR!'; bannerT = 1.1; }
}

// ---------- driving ----------
function driveKart(k, dt, input) {
  const near = nearestIdx(k.x, k.y, k.idx);
  let dIdx = near.idx - k.idx;
  if (dIdx > N / 2) dIdx -= N; if (dIdx < -N / 2) dIdx += N;
  if (state === 'race' && !k.finished) {
    const before = Math.floor(k.total / N);
    k.total += dIdx;
    const after = Math.floor(k.total / N);
    k.lap = clamp(after + 1, 1, TOTAL_LAPS);
    if (after > before && k.total > N * 0.5) {
      if (after >= TOTAL_LAPS) {
        k.finished = raceTime; finishOrder.push(k.i);
        if (k.isPlayer) { sfx.finish(); banner = 'FINISH!'; bannerT = 2.4; }
        if (finishOrder.length >= 8) state = 'finish';
      } else if (k.isPlayer) {
        sfx.lap();
        banner = after === TOTAL_LAPS - 1 ? 'FINAL LAP!' : 'LAP ' + (after + 1);
        bannerT = 1.6; announce(banner);
      }
    }
  }
  k.idx = near.idx;
  const gate = gateDist(k.x, k.y);
  // Only the channel itself, not the road beyond either sluice mouth.
  k.inGate = gate.d < 36 && gate.tRaw > -0.04 && gate.tRaw < 1.04;
  k.offroad = near.dist > ROAD_HALF && !k.inGate;

  const speed = Math.hypot(k.vx, k.vy);
  const fwd = { x: Math.cos(k.ang), y: Math.sin(k.ang) };
  const fSpeed = k.vx * fwd.x + k.vy * fwd.y;

  if (k.spin > 0) {
    k.spin -= dt; k.ang += dt * 9;
    k.vx *= Math.pow(0.12, dt); k.vy *= Math.pow(0.12, dt);
  } else {
    const steerAuthority = clamp(Math.abs(fSpeed) / 130, 0, 1) * (fSpeed < -4 ? -1 : 1);
    const drifting = input.drift && Math.abs(fSpeed) > 120 && input.steer !== 0;
    if (drifting) {
      if (k.driftDir === 0) k.driftDir = input.steer;
      k.drift += dt;
      k.ang += k.driftDir * 2.5 * dt * steerAuthority;
      if (rng() < 0.7) skids.push({ x: k.x - fwd.x * 12, y: k.y - fwd.y * 12, life: 2.6 });
    } else {
      if (k.drift > 0.55 && k.driftDir !== 0) { k.boost = Math.max(k.boost, 0.45 + Math.min(0.6, k.drift * 0.3)); if (k.isPlayer) sfx.boost(); }
      k.drift = 0; k.driftDir = 0;
      k.ang += input.steer * 2.65 * dt * steerAuthority;
    }
    const topSpeed = (k.offroad ? 118 : 262) * (k.isPlayer ? 1 : k.skill);
    let accel = 0;
    if (input.throttle > 0 && fSpeed < topSpeed) accel = 235 * input.throttle;
    if (input.throttle < 0) accel = fSpeed > 12 ? -330 : -130;
    if (k.boost > 0) { accel += 340; k.boost -= dt; }
    k.vx += Math.cos(k.ang) * accel * dt;
    k.vy += Math.sin(k.ang) * accel * dt;
  }
  // Grip: kill lateral slide, less while drifting; water and mud drag hard.
  const lat = { x: -Math.sin(k.ang), y: Math.cos(k.ang) };
  const latSpeed = k.vx * lat.x + k.vy * lat.y;
  const grip = k.drift > 0 ? 2.1 : 7.5;
  k.vx -= lat.x * latSpeed * Math.min(1, grip * dt);
  k.vy -= lat.y * latSpeed * Math.min(1, grip * dt);
  let drag = k.offroad ? 1.5 : 0.32;
  if (k.inGate) {
    if (gateOpen()) {
      // The flooding sluice carries you toward the far gate mouth.
      k.vx += Math.cos(GATE_ANG) * 265 * dt;
      k.vy += Math.sin(GATE_ANG) * 265 * dt;
      if (rng() < 0.55) spawnParticle(k.x, k.y, '#bae6fd', 60, 0.5);
    } else {
      drag = 2.3; // exposed mud
      if (rng() < 0.4) spawnParticle(k.x, k.y, '#92700c', 46, 0.5);
    }
  }
  const damp = Math.pow(Math.E, -drag * dt);
  k.vx *= damp; k.vy *= damp;
  const cap = k.boost > 0 ? 392 : 318;
  const sp = Math.hypot(k.vx, k.vy);
  if (sp > cap) { k.vx *= cap / sp; k.vy *= cap / sp; }
  k.x = clamp(k.x + k.vx * dt, 26, W - 26);
  k.y = clamp(k.y + k.vy * dt, 26, H - 26);
  if (k.shield > 0) k.shield -= dt;
  if ((k.offroad || k.inGate) && sp > 90 && rng() < 0.5) {
    spawnParticle(k.x - fwd.x * 14, k.y - fwd.y * 14, k.inGate && gateOpen() ? '#e0f2fe' : '#7dd3fc', 70, 0.55);
  }
  if (k.boost > 0 && rng() < 0.85) {
    spawnParticle(k.x - Math.cos(k.ang) * 20, k.y - Math.sin(k.ang) * 20, rng() < 0.5 ? '#fb923c' : '#facc15', 36, 0.34);
  }
}
function aiInput(k, dt) {
  k.laneT -= dt;
  if (k.laneT <= 0) { k.laneT = 2.5 + rng() * 4; k.lane = (rng() - 0.5) * 46; }
  // Some rivals gamble on the sluice when the tide is up.
  let tx, ty;
  const gateIdxA = nearestIdx(GATE_A.x, GATE_A.y).idx;
  const toGate = ((gateIdxA - k.idx) % N + N) % N;
  if (gateOpen() && toGate < 130 && toGate > 4 && (k.i % 2 === 1)) {
    const g = gateDist(k.x, k.y);
    const ahead = clamp(g.t + 0.22, 0, 1);
    tx = lerp(GATE_A.x, GATE_B.x, ahead); ty = lerp(GATE_A.y, GATE_B.y, ahead);
    if (g.d > 90) { const s = SAMPLES[(k.idx + 16) % N]; tx = s.x; ty = s.y; }
  } else {
    const look = 15 + Math.hypot(k.vx, k.vy) * 0.055;
    const s = SAMPLES[(k.idx + Math.round(look)) % N];
    tx = s.x + s.nx * k.lane; ty = s.y + s.ny * k.lane;
  }
  const want = Math.atan2(ty - k.y, tx - k.x);
  const diff = angDiff(want, k.ang);
  const curve = Math.abs(angDiff(SAMPLES[(k.idx + 34) % N].ang, SAMPLES[k.idx].ang));
  const rubber = clamp(1 + (karts[0].total - k.total) * 0.00022, 0.94, 1.07);
  const targetSpeed = (262 - curve * 118) * k.skill * rubber;
  const speed = Math.hypot(k.vx, k.vy);
  k.itemCd -= dt;
  if (k.item && k.itemCd <= 0) { useItem(k); k.itemCd = 3 + rng() * 5; }
  return {
    steer: clamp(diff * 2.4, -1, 1),
    throttle: speed < targetSpeed ? 1 : (speed > targetSpeed + 42 ? -0.55 : 0.25),
    drift: Math.abs(diff) > 0.62 && speed > 175,
  };
}
function playerInput() {
  return {
    steer: (keys['a'] || keys['arrowleft'] ? -1 : 0) + (keys['d'] || keys['arrowright'] ? 1 : 0),
    throttle: (keys['w'] || keys['arrowup'] ? 1 : 0) + (keys['s'] || keys['arrowdown'] ? -1 : 0),
    drift: !!(keys['shift'] || keys['control']),
  };
}
function standings() {
  return karts.slice().sort((a, b) => {
    if (a.finished && b.finished) return a.finished - b.finished;
    if (a.finished) return -1; if (b.finished) return 1;
    return b.total - a.total;
  });
}
function update(dt) {
  if (paused) return; // pause freezes the tide, banner and particles too
  if (state === 'race') tidePhase = (tidePhase + dt / 48) % 1; // a full tide every 48 seconds
  if (bannerT > 0) bannerT -= dt;
  for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt; }
  particles = particles.filter(p => p.life > 0);
  for (const s of skids) s.life -= dt;
  skids = skids.filter(s => s.life > 0);
  if (state === 'count') {
    const prev = Math.ceil(countT);
    countT -= dt;
    if (countT > 0 && Math.ceil(countT) !== prev) sfx.count();
    if (countT <= 0) { state = 'race'; banner = 'GO!'; bannerT = 0.9; sfx.go(); announce('Go! Three laps.'); }
    return;
  }
  if (state !== 'race') return;
  raceTime += dt;
  // Once you finish, stragglers get 15 more seconds before results (DNF).
  if (karts[0].finished && raceTime - karts[0].finished > 15) state = 'finish';
  for (const k of karts) {
    if (k.finished) { // victory cruise
      k.vx *= Math.pow(0.4, dt); k.vy *= Math.pow(0.4, dt);
      k.x += k.vx * dt; k.y += k.vy * dt; continue;
    }
    driveKart(k, dt, k.isPlayer ? playerInput() : aiInput(k, dt));
    // AI recovery: a rival wedged off-track or making no progress for
    // several seconds is put back on the centreline instead of soft-locking
    // the results table. The player always recovers by driving (or R).
    if (!k.isPlayer && !k.finished) {
      k.offT = k.offroad ? k.offT + dt : 0;
      if (k.total > k.progTotal + 3) { k.progTotal = k.total; k.stuckT = 0; }
      else k.stuckT += dt;
      if ((k.offT > 4 || k.stuckT > 4) && raceTime > 5) {
        const s = SAMPLES[k.idx];
        k.x = s.x; k.y = s.y; k.ang = s.ang;
        k.vx = Math.cos(s.ang) * 100; k.vy = Math.sin(s.ang) * 100;
        k.spin = 0; k.offT = 0; k.stuckT = 0; k.progTotal = k.total;
        for (let i = 0; i < 10; i++) spawnParticle(k.x, k.y, '#bae6fd');
      }
    }
  }
  // Soft kart-to-kart bumps: separate positionally and exchange only the
  // velocity component along the line of centres, and only while closing.
  // Swapping whole velocity vectors every frame wedged pairs of karts
  // together at near-zero speed.
  for (let i = 0; i < karts.length; i++) for (let j = i + 1; j < karts.length; j++) {
    const a = karts[i], b = karts[j], d2 = dist2(a.x, a.y, b.x, b.y);
    if (d2 < 30 * 30 && d2 > 0.01) {
      const d = Math.sqrt(d2), nx = (b.x - a.x) / d, ny = (b.y - a.y) / d;
      const push = (30 - d) / 2;
      a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
      const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
      if (closing > 0) {
        const impulse = closing * 0.82;
        a.vx -= nx * impulse; a.vy -= ny * impulse;
        b.vx += nx * impulse; b.vy += ny * impulse;
      }
    }
  }
  for (const p of pickups) {
    p.spin += dt * 3;
    if (!p.live) { p.respawn -= dt; if (p.respawn <= 0) p.live = true; continue; }
    for (const k of karts) {
      if (!k.item && !k.finished && dist2(k.x, k.y, p.x, p.y) < 27 * 27) {
        k.item = ITEMS[Math.floor(rng() * ITEMS.length)];
        p.live = false; p.respawn = 6;
        for (let i = 0; i < 10; i++) spawnParticle(p.x, p.y, '#fde68a');
        if (k.isPlayer) { sfx.pickup(); announce('Item: ' + k.item + '. Click or Space to use.'); }
        break;
      }
    }
  }
  for (const a of anchors) {
    if (!a.live) continue;
    a.age += dt; a.life -= dt;
    if (a.life <= 0) { a.live = false; continue; }
    for (const k of karts) {
      // The owner is only immune while pulling away from their own drop.
      if ((k.i !== a.owner || a.age > 1.5) && !k.finished && dist2(k.x, k.y, a.x, a.y) < 25 * 25) {
        a.live = false; hurtKart(k, false); break;
      }
    }
  }
  anchors = anchors.filter(a => a.live);
  for (const w of waves) {
    w.life -= dt;
    w.x += Math.cos(w.ang) * 430 * dt; w.y += Math.sin(w.ang) * 430 * dt;
    if (rng() < 0.8) spawnParticle(w.x, w.y, '#38bdf8', 30, 0.4);
    for (const k of karts) {
      if (k.i !== w.owner && !k.finished && dist2(k.x, k.y, w.x, w.y) < 26 * 26) {
        w.life = 0; hurtKart(k, true); break;
      }
    }
  }
  waves = waves.filter(w => w.life > 0 && w.x > 0 && w.x < W && w.y > 0 && w.y < H);
}

// ---------- rendering ----------
const decor = [];
(function makeDecor() {
  const saved = seed; seed = 1234567;
  for (let i = 0; i < 90; i++) decor.push({ x: rng() * W, y: rng() * H, r: 6 + rng() * 22, a: rng() * 6.28 });
  seed = saved;
})();
function pathTrack(width, style) {
  ctx.beginPath();
  SAMPLES.forEach((s, i) => i === 0 ? ctx.moveTo(s.x, s.y) : ctx.lineTo(s.x, s.y));
  ctx.closePath();
  ctx.lineWidth = width; ctx.strokeStyle = style; ctx.lineJoin = 'round'; ctx.stroke();
}
function drawWater(t) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#0a4d68'); g.addColorStop(0.55, '#083b57'); g.addColorStop(1, '#062a44');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(125,211,252,0.16)'; ctx.lineWidth = 2;
  for (const d of decor) {
    const wob = Math.sin(t * 0.9 + d.a) * 4;
    ctx.beginPath();
    ctx.arc(d.x + wob, d.y, d.r, d.a, d.a + 1.9);
    ctx.stroke();
  }
  // Buoys bobbing around the harbour.
  for (const [bx, by] of [[92, 96], [640, 330], [640, 452], [1188, 640], [420, 300], [880, 300], [330, 470], [950, 470]]) {
    const bob = Math.sin(t * 2.2 + bx) * 2.4;
    ctx.fillStyle = '#f43f5e';
    ctx.beginPath(); ctx.arc(bx, by + bob, 7, 0, 6.29); ctx.fill();
    ctx.fillStyle = '#fff1f2';
    ctx.fillRect(bx - 7, by + bob - 2, 14, 4);
  }
}
function drawGate(t) {
  const open = gateOpen(), lvl = tideLevel();
  ctx.save();
  ctx.lineCap = 'round';
  // Mud bed always visible; flood water rises over it with the tide.
  ctx.beginPath(); ctx.moveTo(GATE_A.x, GATE_A.y); ctx.lineTo(GATE_B.x, GATE_B.y);
  ctx.lineWidth = 74; ctx.strokeStyle = '#6b5320'; ctx.stroke();
  ctx.lineWidth = 64; ctx.strokeStyle = '#7c6226'; ctx.stroke();
  if (lvl > 0.18) {
    ctx.beginPath(); ctx.moveTo(GATE_A.x, GATE_A.y); ctx.lineTo(GATE_B.x, GATE_B.y);
    ctx.lineWidth = 30 + lvl * 38;
    ctx.strokeStyle = open ? 'rgba(14,165,233,0.92)' : 'rgba(14,116,144,0.75)';
    ctx.stroke();
    // Current arrows racing toward the far mouth when the gate is open.
    if (open) {
      ctx.fillStyle = 'rgba(224,242,254,0.95)';
      for (let i = 0; i < 5; i++) {
        const f = ((t * 0.55 + i / 5) % 1);
        const x = lerp(GATE_A.x, GATE_B.x, f), y = lerp(GATE_A.y, GATE_B.y, f);
        ctx.save(); ctx.translate(x, y); ctx.rotate(GATE_ANG);
        ctx.beginPath(); ctx.moveTo(13, 0); ctx.lineTo(-8, -9); ctx.lineTo(-3, 0); ctx.lineTo(-8, 9);
        ctx.closePath(); ctx.fill(); ctx.restore();
      }
    }
  }
  // Sluice posts at both mouths.
  for (const gpt of [GATE_A, GATE_B]) {
    for (const side of [-1, 1]) {
      const px = gpt.x - Math.sin(GATE_ANG) * 42 * side, py = gpt.y + Math.cos(GATE_ANG) * 42 * side;
      ctx.fillStyle = '#78350f';
      ctx.beginPath(); ctx.arc(px, py, 8, 0, 6.29); ctx.fill();
      ctx.fillStyle = open ? '#4ade80' : '#f87171';
      ctx.beginPath(); ctx.arc(px, py, 4, 0, 6.29); ctx.fill();
    }
  }
  ctx.restore();
}
function drawTrack(t) {
  pathTrack(ROAD_HALF * 2 + 30, '#d6c48f');           // sand bank
  pathTrack(ROAD_HALF * 2 + 14, '#b45309');           // harbour wall edge
  // Red/white kerbs.
  for (let i = 0; i < N; i += 4) {
    const s = SAMPLES[i];
    ctx.fillStyle = (i / 4) % 2 ? '#f8fafc' : '#dc2626';
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(s.x + s.nx * (ROAD_HALF + 3) * side, s.y + s.ny * (ROAD_HALF + 3) * side);
      ctx.rotate(s.ang);
      ctx.fillRect(-7, -4, 14, 8);
      ctx.restore();
    }
  }
  pathTrack(ROAD_HALF * 2, '#334155');                // asphalt
  pathTrack(ROAD_HALF * 2 - 10, '#3b4a5f');
  ctx.setLineDash([16, 20]);
  pathTrack(3, 'rgba(248,250,252,0.55)');             // centre dashes
  ctx.setLineDash([]);
  drawGate(t);
  // Start/finish chequers.
  const s0 = SAMPLES[0];
  ctx.save(); ctx.translate(s0.x, s0.y); ctx.rotate(s0.ang);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 8; c++) {
    ctx.fillStyle = (r + c) % 2 ? '#0f172a' : '#f8fafc';
    ctx.fillRect(-9 + r * 7, -ROAD_HALF + c * (ROAD_HALF * 2 / 8), 7, ROAD_HALF * 2 / 8);
  }
  ctx.restore();
  // Grandstand + lighthouse dressing on the infield.
  ctx.save(); ctx.translate(640, 392);
  ctx.fillStyle = '#7c2d12'; roundRect(-118, -34, 236, 68, 12); ctx.fill();
  ctx.fillStyle = '#9a3412'; roundRect(-118, -34, 236, 20, 10); ctx.fill();
  const crowd = ['#facc15', '#38bdf8', '#f472b6', '#4ade80', '#f8fafc', '#fb923c'];
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = crowd[i % crowd.length];
    ctx.beginPath();
    ctx.arc(-104 + (i % 30) * 7.2, -4 + Math.floor(i / 30) * 13 + Math.sin(t * 5 + i) * 1.4, 2.7, 0, 6.29);
    ctx.fill();
  }
  ctx.fillStyle = '#fff7ed'; ctx.font = 'bold 15px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('TIDELOCK HARBOUR', 0, -20);
  ctx.restore();
  ctx.save(); ctx.translate(452, 300);
  ctx.fillStyle = 'rgba(250,204,21,0.13)';
  ctx.beginPath(); ctx.moveTo(0, -64);
  ctx.arc(0, -64, 150, t * 0.7, t * 0.7 + 0.42); ctx.closePath(); ctx.fill();
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 ? '#f8fafc' : '#dc2626';
    ctx.fillRect(-13 + i * 1.6, -58 + i * 16, 26 - i * 3.2, 16);
  }
  ctx.fillStyle = '#1e293b'; ctx.fillRect(-10, -70, 20, 13);
  ctx.fillStyle = '#fde047'; ctx.beginPath(); ctx.arc(0, -64, 5, 0, 6.29); ctx.fill();
  ctx.restore();
  // Palms on the infield.
  for (const [px, py] of [[330, 300], [820, 360], [560, 470], [760, 250], [250, 420]]) {
    ctx.strokeStyle = '#92400e'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(px, py); ctx.quadraticCurveTo(px + 5, py - 16, px + 11, py - 28); ctx.stroke();
    ctx.strokeStyle = '#16a34a'; ctx.lineWidth = 4;
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * Math.PI * 2 + Math.sin(t + px) * 0.06;
      ctx.beginPath(); ctx.moveTo(px + 11, py - 28);
      ctx.quadraticCurveTo(px + 11 + Math.cos(a) * 17, py - 28 + Math.sin(a) * 10 - 6,
        px + 11 + Math.cos(a) * 27, py - 28 + Math.sin(a) * 15 + 5);
      ctx.stroke();
    }
  }
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawKart(k, t) {
  const c = RACERS[k.i];
  ctx.save(); ctx.translate(k.x, k.y);
  ctx.fillStyle = 'rgba(2,12,24,0.35)';
  ctx.beginPath(); ctx.ellipse(3, 6, 21, 13, k.ang, 0, 6.29); ctx.fill();
  ctx.rotate(k.ang);
  // Wheels.
  ctx.fillStyle = '#111827';
  for (const [wx, wy] of [[11, -13], [11, 13], [-12, -13], [-12, 13]]) {
    roundRect(wx - 6, wy - 4, 12, 8, 3); ctx.fill();
  }
  // Body: nose, cockpit tub, rear wing, side pods.
  ctx.fillStyle = c.body;
  ctx.beginPath();
  ctx.moveTo(24, 0); ctx.quadraticCurveTo(20, -11, 6, -12); ctx.lineTo(-14, -12);
  ctx.quadraticCurveTo(-21, -6, -21, 0); ctx.quadraticCurveTo(-21, 6, -14, 12);
  ctx.lineTo(6, 12); ctx.quadraticCurveTo(20, 11, 24, 0);
  ctx.fill();
  ctx.fillStyle = c.trim;
  roundRect(-24, -15, 7, 30, 3); ctx.fill();                    // rear wing
  roundRect(2, -14, 13, 6, 3); ctx.fill(); roundRect(2, 8, 13, 6, 3); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  roundRect(9, -3.4, 14, 6.8, 3); ctx.fill();                   // nose stripe
  ctx.fillStyle = '#1e293b';
  ctx.beginPath(); ctx.ellipse(-4, 0, 10, 8.4, 0, 0, 6.29); ctx.fill(); // cockpit
  ctx.fillStyle = c.helmet;
  ctx.beginPath(); ctx.arc(-4, 0, 6.4, 0, 6.29); ctx.fill();
  ctx.fillStyle = c.trim;
  ctx.beginPath(); ctx.arc(-4, 0, 6.4, -0.7, 0.7); ctx.fill();  // visor band
  if (k.boost > 0) {
    const fl = 16 + Math.sin(t * 46 + k.i) * 6;
    ctx.fillStyle = 'rgba(251,146,60,0.92)';
    ctx.beginPath(); ctx.moveTo(-22, -6); ctx.lineTo(-22 - fl, 0); ctx.lineTo(-22, 6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(254,240,138,0.95)';
    ctx.beginPath(); ctx.moveTo(-22, -3); ctx.lineTo(-22 - fl * 0.55, 0); ctx.lineTo(-22, 3); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  if (k.shield > 0) {
    ctx.strokeStyle = 'rgba(103,232,249,0.85)'; ctx.lineWidth = 2.5;
    ctx.fillStyle = 'rgba(103,232,249,0.14)';
    ctx.beginPath(); ctx.arc(k.x, k.y, 27 + Math.sin(t * 6 + k.i) * 2, 0, 6.29); ctx.fill(); ctx.stroke();
  }
  if (k.isPlayer) {
    ctx.fillStyle = '#fde047';
    const bob = Math.sin(t * 5) * 3;
    ctx.beginPath();
    ctx.moveTo(k.x, k.y - 34 + bob); ctx.lineTo(k.x - 8, k.y - 46 + bob); ctx.lineTo(k.x + 8, k.y - 46 + bob);
    ctx.closePath(); ctx.fill();
  }
  ctx.font = 'bold 10px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(2,12,24,0.65)';
  const wdt = ctx.measureText(k.name).width + 8;
  roundRect(k.x - wdt / 2, k.y + 17, wdt, 13, 6); ctx.fill();
  ctx.fillStyle = k.isPlayer ? '#fde047' : '#e2e8f0';
  ctx.fillText(k.name, k.x, k.y + 27);
}
function drawPickups(t) {
  for (const p of pickups) {
    if (!p.live) continue;
    const bob = Math.sin(t * 3.4 + p.spin) * 2.6;
    ctx.save(); ctx.translate(p.x, p.y + bob);
    ctx.fillStyle = 'rgba(2,12,24,0.3)';
    ctx.beginPath(); ctx.ellipse(0, 11 - bob, 13, 5, 0, 0, 6.29); ctx.fill();
    const g = ctx.createLinearGradient(-13, -13, 13, 13);
    g.addColorStop(0, '#fef9c3'); g.addColorStop(0.5, '#f59e0b'); g.addColorStop(1, '#b45309');
    ctx.fillStyle = g;
    roundRect(-13, -13, 26, 26, 7); ctx.fill();
    ctx.strokeStyle = '#fff7ed'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#7c2d12'; ctx.font = 'bold 17px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('?', 0, 6.5);
    ctx.restore();
  }
  for (const a of anchors) {
    ctx.save(); ctx.translate(a.x, a.y);
    ctx.fillStyle = '#1f2937'; ctx.strokeStyle = '#9ca3af'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, -8, 5, 0, 6.29); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, -3); ctx.lineTo(0, 12);
    ctx.moveTo(-9, 3); ctx.lineTo(9, 3);
    ctx.moveTo(-11, 6); ctx.quadraticCurveTo(-10, 15, 0, 13);
    ctx.quadraticCurveTo(10, 15, 11, 6); ctx.stroke();
    ctx.restore();
  }
  for (const w of waves) {
    ctx.save(); ctx.translate(w.x, w.y); ctx.rotate(w.ang);
    ctx.strokeStyle = 'rgba(125,211,252,0.95)'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      ctx.beginPath(); ctx.arc(-i * 9, 0, 13 - i * 2.5, -1.15, 1.15); ctx.stroke();
    }
    ctx.restore();
  }
}

function fmtTime(s) {
  const m = Math.floor(s / 60), sec = s - m * 60;
  return m + ':' + (sec < 10 ? '0' : '') + sec.toFixed(1);
}
function panel(x, y, w, h) {
  ctx.fillStyle = 'rgba(4,24,40,0.78)';
  roundRect(x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(125,211,252,0.5)'; ctx.lineWidth = 1.6; ctx.stroke();
}
function drawHUD(t) {
  const me = karts[0], order = standings();
  const pos = order.indexOf(me) + 1;
  // Position + lap + clock, top-left.
  panel(16, 14, 252, 92);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#fde047'; ctx.font = '900 46px system-ui, sans-serif';
  ctx.fillText(pos + (pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'), 30, 66);
  ctx.fillStyle = '#e0f2fe'; ctx.font = 'bold 19px system-ui, sans-serif';
  ctx.fillText('LAP ' + me.lap + ' / ' + TOTAL_LAPS, 128, 46);
  ctx.font = '600 16px system-ui, sans-serif'; ctx.fillStyle = '#bae6fd';
  ctx.fillText(fmtTime(raceTime), 128, 72);
  ctx.fillText(Math.round(Math.hypot(me.vx, me.vy) * 0.62) + ' km/h', 196, 72);
  // Standings, top-right.
  panel(W - 196, 14, 180, 34 + order.length * 21);
  ctx.font = 'bold 13px system-ui, sans-serif'; ctx.fillStyle = '#7dd3fc';
  ctx.fillText('STANDINGS', W - 182, 38);
  order.forEach((k, i) => {
    const y = 60 + i * 21;
    ctx.fillStyle = RACERS[k.i].body;
    roundRect(W - 182, y - 11, 15, 13, 4); ctx.fill();
    ctx.fillStyle = k.isPlayer ? '#fde047' : '#e2e8f0';
    ctx.font = (k.isPlayer ? 'bold ' : '') + '14px system-ui, sans-serif';
    ctx.fillText((i + 1) + '. ' + k.name + (k.finished ? '  ' + fmtTime(k.finished) : '  L' + k.lap), W - 160, y);
  });
  // Tide gauge, left edge: the whole game in one bar.
  const lvl = tideLevel(), open = gateOpen();
  panel(16, 250, 74, 238);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#7dd3fc'; ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.fillText('TIDE', 53, 274);
  ctx.fillStyle = 'rgba(15,42,64,0.95)';
  roundRect(36, 286, 34, 138, 8); ctx.fill();
  const fillH = lvl * 138;
  const g = ctx.createLinearGradient(0, 424, 0, 286);
  g.addColorStop(0, '#0369a1'); g.addColorStop(1, '#38bdf8');
  ctx.fillStyle = g;
  if (fillH > 6) { roundRect(36, 424 - fillH, 34, fillH, 8); ctx.fill(); }
  const gateY = 424 - 0.55 * 138;
  ctx.strokeStyle = '#fde047'; ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.moveTo(30, gateY); ctx.lineTo(76, gateY); ctx.stroke();
  ctx.fillStyle = open ? '#4ade80' : '#f87171';
  ctx.font = '900 14px system-ui, sans-serif';
  ctx.fillText(open ? 'GATE' : 'GATE', 53, 448);
  ctx.fillText(open ? 'OPEN!' : 'SHUT', 53, 466);
  // Item slot, bottom-left.
  panel(16, H - 104, 190, 88);
  ctx.textAlign = 'left'; ctx.fillStyle = '#7dd3fc'; ctx.font = 'bold 12px system-ui, sans-serif';
  ctx.fillText('ITEM — CLICK / SPACE', 30, H - 80);
  if (me.item) {
    ctx.fillStyle = '#f59e0b'; roundRect(30, H - 70, 44, 44, 10); ctx.fill();
    ctx.fillStyle = '#451a03'; ctx.font = 'bold 26px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(ITEM_ICON[me.item], 52, H - 39);
    ctx.textAlign = 'left'; ctx.fillStyle = '#fef3c7'; ctx.font = '900 19px system-ui, sans-serif';
    ctx.fillText(me.item, 86, H - 48);
    ctx.font = '600 12px system-ui, sans-serif'; ctx.fillStyle = '#bae6fd';
    ctx.fillText(me.item === 'WAVE' ? 'aim with mouse' : me.item === 'ANCHOR' ? 'dropped behind you' : me.item === 'BUBBLE' ? 'blocks one hit' : 'instant surge', 86, H - 30);
  } else {
    ctx.fillStyle = '#64748b'; ctx.font = '600 15px system-ui, sans-serif';
    ctx.fillText('drive over a ? crate', 30, H - 42);
  }
  if (me.shield > 0) {
    ctx.fillStyle = '#67e8f9'; ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.fillText('BUBBLE ' + me.shield.toFixed(0) + 's', 30, H - 112);
  }
  // Controls footer.
  ctx.textAlign = 'center'; ctx.font = '600 14px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(4,24,40,0.72)';
  roundRect(W / 2 - 330, H - 40, 660, 28, 14); ctx.fill();
  ctx.fillStyle = '#dbeafe';
  ctx.fillText('WASD / arrows drive · SHIFT drift-boost · mouse aim + click item · P pause · R restart · M mute' + (muted ? ' (muted)' : ''), W / 2, H - 21);
  // Mouse aim reticle when a wave is loaded.
  if (me.item === 'WAVE' && state === 'race') {
    ctx.strokeStyle = '#fde047'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 13 + Math.sin(t * 7) * 2, 0, 6.29); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(mouse.x - 20, mouse.y); ctx.lineTo(mouse.x - 7, mouse.y);
    ctx.moveTo(mouse.x + 7, mouse.y); ctx.lineTo(mouse.x + 20, mouse.y);
    ctx.moveTo(mouse.x, mouse.y - 20); ctx.lineTo(mouse.x, mouse.y - 7);
    ctx.moveTo(mouse.x, mouse.y + 7); ctx.lineTo(mouse.x, mouse.y + 20);
    ctx.stroke();
    ctx.setLineDash([4, 7]); ctx.strokeStyle = 'rgba(253,224,71,0.55)';
    ctx.beginPath(); ctx.moveTo(me.x, me.y); ctx.lineTo(mouse.x, mouse.y); ctx.stroke();
    ctx.setLineDash([]);
  }
  if (bannerT > 0 && banner) {
    ctx.textAlign = 'center';
    ctx.font = '900 58px system-ui, sans-serif';
    ctx.lineWidth = 9; ctx.strokeStyle = 'rgba(4,24,40,0.85)';
    ctx.strokeText(banner, W / 2, 150);
    ctx.fillStyle = '#fde047'; ctx.fillText(banner, W / 2, 150);
  }
  if (paused) {
    ctx.fillStyle = 'rgba(2,16,30,0.55)'; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.fillStyle = '#f8fafc';
    ctx.font = '900 52px system-ui, sans-serif'; ctx.fillText('PAUSED', W / 2, H / 2);
    ctx.font = '600 18px system-ui, sans-serif'; ctx.fillText('P to resume · R to restart', W / 2, H / 2 + 38);
  }
}
function drawTitle(t) {
  ctx.fillStyle = 'rgba(2,16,30,0.42)'; ctx.fillRect(0, 0, W, H);
  panel(W / 2 - 360, 92, 720, 330);
  ctx.textAlign = 'center';
  ctx.font = '900 76px system-ui, sans-serif';
  ctx.lineWidth = 12; ctx.strokeStyle = '#082f49';
  ctx.strokeText('TIDELOCK GP', W / 2, 188);
  const g = ctx.createLinearGradient(0, 120, 0, 195);
  g.addColorStop(0, '#fef08a'); g.addColorStop(1, '#f59e0b');
  ctx.fillStyle = g; ctx.fillText('TIDELOCK GP', W / 2, 188);
  ctx.fillStyle = '#e0f2fe'; ctx.font = '700 21px system-ui, sans-serif';
  ctx.fillText('Eight karts. Three laps. One harbour that floods its own shortcut.', W / 2, 230);
  ctx.font = '600 16px system-ui, sans-serif'; ctx.fillStyle = '#bae6fd';
  ctx.fillText('When the tide gauge crosses the yellow line, the sluice channel east of the', W / 2, 268);
  ctx.fillText('hairpin fills and the current carries you through. Mistime it: harbour mud.', W / 2, 292);
  ctx.fillText('Grab ? crates: BOOST, mouse-aimed WAVE, ANCHOR drops, BUBBLE shields.', W / 2, 324);
  const pulse = 1 + Math.sin(t * 4.4) * 0.035;
  ctx.save(); ctx.translate(W / 2, 378); ctx.scale(pulse, pulse);
  ctx.fillStyle = '#16a34a'; roundRect(-170, -27, 340, 54, 27); ctx.fill();
  ctx.strokeStyle = '#bbf7d0'; ctx.lineWidth = 2.4; ctx.stroke();
  ctx.fillStyle = '#f0fdf4'; ctx.font = '900 24px system-ui, sans-serif';
  ctx.fillText('CLICK OR PRESS ENTER', 0, 8);
  ctx.restore();
}
function drawCount() {
  const n = clamp(Math.ceil(countT), 1, 3);
  ctx.textAlign = 'center';
  ctx.font = '900 130px system-ui, sans-serif';
  ctx.lineWidth = 16; ctx.strokeStyle = 'rgba(4,24,40,0.88)';
  const label = String(n);
  ctx.strokeText(label, W / 2, H / 2 + 20);
  ctx.fillStyle = n >= 1 ? '#f8fafc' : '#4ade80';
  ctx.fillText(label, W / 2, H / 2 + 20);
  ctx.font = '700 20px system-ui, sans-serif'; ctx.fillStyle = '#e0f2fe';
  ctx.fillText('3 laps · watch the tide gauge · sluice opens at the yellow line', W / 2, H / 2 + 66);
}
function drawFinish(t) {
  const order = standings();
  const pos = order.indexOf(karts[0]) + 1;
  ctx.fillStyle = 'rgba(2,16,30,0.45)'; ctx.fillRect(0, 0, W, H);
  panel(W / 2 - 300, 84, 600, 470);
  ctx.textAlign = 'center';
  ctx.font = '900 56px system-ui, sans-serif';
  ctx.fillStyle = pos === 1 ? '#fde047' : '#f8fafc';
  ctx.fillText(pos === 1 ? '🏆 YOU WIN!' : 'FINISHED ' + pos + (pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'), W / 2, 156);
  ctx.font = '700 18px system-ui, sans-serif'; ctx.fillStyle = '#bae6fd';
  ctx.fillText('TIDELOCK GP · 3 laps · ' + fmtTime(karts[0].finished || raceTime), W / 2, 188);
  order.forEach((k, i) => {
    const y = 232 + i * 36;
    if (k.isPlayer) { ctx.fillStyle = 'rgba(253,224,71,0.18)'; roundRect(W / 2 - 262, y - 25, 524, 33, 10); ctx.fill(); }
    ctx.fillStyle = RACERS[k.i].body;
    roundRect(W / 2 - 246, y - 20, 30, 24, 6); ctx.fill();
    ctx.textAlign = 'left';
    ctx.fillStyle = k.isPlayer ? '#fde047' : '#e2e8f0';
    ctx.font = (k.isPlayer ? '900 ' : '700 ') + '21px system-ui, sans-serif';
    ctx.fillText((i + 1) + '.  ' + k.name, W / 2 - 198, y);
    ctx.textAlign = 'right';
    ctx.fillText(k.finished ? fmtTime(k.finished) : 'DNF', W / 2 + 246, y);
    ctx.textAlign = 'center';
  });
  const pulse = 1 + Math.sin(t * 4.4) * 0.03;
  ctx.save(); ctx.translate(W / 2, 516); ctx.scale(pulse, pulse);
  ctx.fillStyle = '#0369a1'; roundRect(-150, -23, 300, 46, 23); ctx.fill();
  ctx.strokeStyle = '#7dd3fc'; ctx.lineWidth = 2.2; ctx.stroke();
  ctx.fillStyle = '#f0f9ff'; ctx.font = '900 20px system-ui, sans-serif';
  ctx.fillText('PRESS R TO RACE AGAIN', 0, 7);
  ctx.restore();
  // Confetti over the podium panel.
  for (let i = 0; i < 46; i++) {
    const x = (i * 173 + Math.sin(t * 1.7 + i) * 26) % W;
    const y = ((i * 97 + t * (46 + (i % 5) * 13)) % 560);
    ctx.fillStyle = ['#facc15', '#38bdf8', '#f472b6', '#4ade80'][i % 4];
    ctx.save(); ctx.translate(x, y); ctx.rotate(t * 3 + i);
    ctx.fillRect(-4, -2, 8, 4); ctx.restore();
  }
}
function render(now) {
  const t = now / 1000;
  drawWater(t);
  drawTrack(t);
  for (const s of skids) {
    ctx.fillStyle = 'rgba(15,23,42,' + Math.min(0.5, s.life * 0.22) + ')';
    ctx.beginPath(); ctx.arc(s.x, s.y, 4.4, 0, 6.29); ctx.fill();
  }
  drawPickups(t);
  for (const k of karts.slice().sort((a, b) => a.y - b.y)) drawKart(k, t);
  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.29); ctx.fill();
  }
  ctx.globalAlpha = 1;
  if (state === 'title') { drawHUD(t); drawTitle(t); }
  else if (state === 'count') { drawHUD(t); drawCount(); }
  else if (state === 'finish') { drawHUD(t); drawFinish(t); }
  else drawHUD(t);
}
let last = performance.now();
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  if (!SHOT) update(dt);
  else { // screenshot scenes: keep water/particles alive, freeze the race
    for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt; }
    particles = particles.filter(p => p.life > 0);
    if (SHOT === 'play' && rng() < 0.9) {
      const me = karts[0];
      spawnParticle(me.x - Math.cos(me.ang) * 22, me.y - Math.sin(me.ang) * 22, rng() < 0.5 ? '#fb923c' : '#facc15', 30, 0.4);
    }
  }
  render(now);
  requestAnimationFrame(frame);
}
reset(SHOT);
requestAnimationFrame(frame);
