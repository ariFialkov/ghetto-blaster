// Headless match simulation: node scripts/sim-match.mjs [mode] [seeds] [mapId]
// Runs full matches without rendering (player driven by bot AI) and checks the Director lands the planned result.
const noop = () => {};
const ctxProxy = new Proxy({}, { get: (t, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop: noop }) : typeof k === 'string' ? noop : undefined), set: () => true });
globalThis.document = { createElement: (tag) => ({ tag, width: 0, height: 0, getContext: () => ctxProxy, style: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => true } }), getElementById: () => null, addEventListener: noop };
globalThis.window = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener: noop, matchMedia: () => ({ matches: false }), AudioContext: undefined };
try { Object.defineProperty(globalThis, 'navigator', { value: { maxTouchPoints: 0 }, configurable: true }); } catch (e) {}
globalThis.localStorage = { getItem: () => null, setItem: noop };
globalThis.requestAnimationFrame = noop;
const THREE = await import('three');
const { Match } = await import('../src/game/match.js');
const { Bot } = await import('../src/game/bot.js');
const { MODES } = await import('../src/game/modes.js');
const { resolveLoadout, STOCK_LOADOUTS } = await import('../src/game/loadouts.js');
const { loadMap } = await import('../src/maps/index.js');
const { findStreak, streaksForMap } = await import('../src/game/streaks.js');
const { buildPurse, purseFinal, RAGENCY_LADDER } = await import('../src/game/purse.js');
const { RNG } = await import('../src/core/rng.js');

// --split: two human players (split screen), both driven by bot brains; the bet result is the better of the two
// --purse: every match plays a round and must pay exactly its win: Single Shot (bands cycled over the ragency ladder)
//          in the ranked modes, Pick One (hit / miss alternating, coin odds) in team deathmatch
// --idle: the player(s) stand still and never fire (what settling a quit match does)
const SPLIT = process.argv.includes('--split'), PURSE = process.argv.includes('--purse'), IDLE = process.argv.includes('--idle');
const argv = process.argv.filter((a) => !a.startsWith('--'));
const modeId = argv[2] || 'tdm', seeds = +(argv[3] || 5), mapArg = argv[4] || null;
const mapIds = mapArg ? [mapArg] : ['skidrow', 'projects', 'tenements', 'ward', 'barrio', 'kowloon', 'banlieue'];
const fxStub = { tracer: noop, impact: noop, muzzle: noop, explosion: noop, smoke: noop, sparkTrail: noop, blood: noop, casing: noop, inSmoke: () => false, clear: noop, update: noop, light: () => ({ life: 0, l: { intensity: 0 } }), spot: { intensity: 0, position: { copy: noop }, target: { position: { set: noop }, updateMatrixWorld: noop } } };
const maps = new Map();
async function getMap(id) { if (!maps.has(id)) { const { def, build } = await loadMap(id); const d = build(); d.def = def; maps.set(id, d); } return maps.get(id); }
let fails = 0;
const ONLY = process.env.ONLY ? +process.env.ONLY : -1;
for (let s = 0; s < seeds; s++) { if (ONLY >= 0 && s !== ONLY) continue;
  const mapId = mapIds[s % mapIds.length]; const map = await getMap(mapId);
  const scene = new THREE.Scene(); const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 500);
  const engine = { scene, camera, fx: fxStub, updateSunTarget: noop, vmCamera: new THREE.PerspectiveCamera(), vmScene: new THREE.Scene() };
  const input = { poll: () => ({ move: { x: 0, y: 0 }, look: { dx: 0, dy: 0 }, fire: false, ads: false, sprint: false, peek: 0, pressed: new Set() }), mobile: false, crouchHold: false };
  const seed = 1000 + s * 7919;
  const m = new Match({ engine, input, map, mode: MODES[modeId], settings: { fov: 75 }, seed, loadout: STOCK_LOADOUTS[s % 5], mapId, bet: 0, playerName: 'SIM', split: SPLIT ? { input } : null });
  // drive the player(s) with a strong bot brain (a "rampaging" player)
  const p = m.player;
  let round = null, purse = null;
  if (PURSE) {
    const stake = [100, 200, 500, 1000][s % 4];
    if (MODES[modeId].teams) { const hit = s % 2 === 0; round = { stake, hit, odds: 1.9, win: hit ? Math.round(stake * 1.9) : 0, band: hit ? 'hit' : 'miss' }; }
    else { const band = s % RAGENCY_LADDER.length; round = { stake, band, win: Math.round(stake * RAGENCY_LADDER[band] * (1 + ((s * 37) % 40 - 18) / 1000)), ladder: RAGENCY_LADDER }; }
    purse = buildPurse({ round, mode: m.mode, n: m.actors.length, humans: m.players.length, rng: new RNG(seed ^ 0x51ed) });
    m.setOutcome(purse);
  }
  for (const h of IDLE ? [] : m.players) {
    for (const k of Object.getOwnPropertyNames(Bot.prototype)) if (!['constructor', 'update'].includes(k)) h[k] = Bot.prototype[k]; Bot.prototype.initBrain.call(h, { skill: 0.95, persona: 'rusher' }); h.reaction = 0.15; h.aggro = 1;
    h.update = function (dt) { this.frozen = false; Bot.prototype.update.call(this, dt); };
    h.computeAim = function () { this.aimPoint = this.pos.clone().addScaledVector(this.forward(new THREE.Vector3()), 10); return this.aimPoint; };
  }
  const st = streaksForMap(mapId); m.streakState.picks = [st.starter[0], st.medium[0], st.powerful[0]];
  m.events.end = noop;
  const plan = m.director.plan; const planStr = modeId === 'tdm' ? `playerWins=${plan.playerWins} loserFinal=${plan.loserFinal}` : `placement=${plan.placement}/${plan.n} winner=${plan.winner.name}`;
  const dt = 1 / 30; let steps = 0; const t0 = Date.now(); let streakUses = 0;
  while (!m.ended && steps < (MODES[modeId].timeLimit + 20) / dt) { m.update(dt); steps++; if (!IDLE && p.alive && m.state === 'live' && steps % 30 === 0) { for (let i = 0; i < 3; i++) if (!m.streakState.used[i] && m.streakState.picks[i] && p.streakScore >= m.streakState.picks[i].cost) { m.useStreak(p, i); streakUses++; } } }
  const r = m.endResult; if (!r) { console.log(`seed ${seed} ${mapId}: DID NOT END`); fails++; continue; }
  let ok = modeId === 'tdm' ? (r.win === plan.playerWins && !r.draw) : (r.place === plan.placement);
  let paid = '';
  if (purse) { const f = purseFinal(purse, r); if (f.amount !== round.win) ok = false; paid = ` | ${MODES[modeId].teams ? round.band : `band ${round.band}`} pays ${f.label} ${f.amount}/${round.win}`; }
  if (!ok) fails++;
  const rank = r.rank.map((a) => `${a.name}:${modeId === 'gungame' ? a.gunGameIndex : a.kills}/${a.deaths}`).slice(0, 6).join(' ');
  console.log(`${ok ? 'OK  ' : 'FAIL'} seed=${seed} ${mapId.padEnd(9)} ${planStr.padEnd(38)} -> ${modeId === 'tdm' ? `score ${m.teamScore[p.team]}-${m.teamScore[1 - p.team]} (${r.win ? 'WIN' : r.draw ? 'DRAW' : 'LOSS'})` : `place ${r.place}${r.places && r.places.length > 1 ? ` (P1 #${r.places[0]}, P2 #${r.places[1]})` : ""}`} | player K/D ${p.kills}/${p.deaths} | elapsed ${m.elapsed.toFixed(0)}s | streaks ${streakUses} | fate ${m.director.log.filter((l) => l.startsWith('fate')).length} rig ${m.director.log.filter((l) => l.startsWith('rig')).length} | ${(Date.now() - t0)}ms${paid}`);
  if (!ok) console.log('   top:', rank);
}
console.log(fails ? `FAILURES: ${fails}` : 'ALL OK');
process.exit(fails ? 1 : 0);
