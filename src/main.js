// Ghetto Blaster — app state machine: title (cinematic) -> modes -> lobby -> match -> results.
import * as THREE from 'three';
import '@fontsource/anton/400.css';
import { Engine } from './core/engine.js';
import { Input, splitAssignment } from './core/input.js';
import { RNG, hashString, damp } from './core/rng.js';
import { initAudio, setVolume, setMuted, sfx } from './audio/sfx.js';
import { MAPS, loadMap } from './maps/index.js';
import { Match } from './game/match.js';
import { MODES } from './game/modes.js';
import { getSave, persist, allLoadouts, resolveLoadout } from './game/loadouts.js';
import { findStreak, streaksForMap } from './game/streaks.js';
import { HUD } from './ui/hud.js';
import * as UI from './ui/menu.js';
import { PadNav } from './ui/padnav.js';
import { loadModels } from './game/models.js';
import { btn, padLabel } from './ui/padglyphs.js';
import { SplitPause, SplitLoadout, NavRepeat, padNav as padMenuEv } from './ui/splitpause.js';
import { bank, engineFor, startEngine } from './net/rollerz.js';
import { buildPurse, purseNow, purseFinal, purseRanges, multText } from './game/purse.js';

const $ = (id) => document.getElementById(id);
const canvas = $('gl');
const engine = new Engine(canvas);
const input = new Input(canvas);
const HUD_TEMPLATE = $('hud').cloneNode(true); // pristine copy for player 2's HUD in split screen
const hud = new HUD();
let hud2 = null;
/** Player 2's HUD: a copy of the HUD over the right half of the screen. */
function makeHud2() {
  const c = HUD_TEMPLATE.cloneNode(true); c.id = 'hud2'; c.classList.add('hidden');
  c.querySelectorAll('#mobile-controls').forEach((e) => e.remove());
  $('hud').parentNode.insertBefore(c, $('hud').nextSibling); return new HUD(c, false);
}
UI.setEngine(engine);
const padNav = new PadNav(input);
const save = getSave();
let settings = save.settings;
// player 2's own look settings in split screen (audio and graphics stay shared)
if (!save.settings2) save.settings2 = { sensitivity: 1, padSensitivity: settings.padSensitivity ?? 1, aimAssist: true, vibration: true, invertY: false, adsHold: true, fov: settings.fov || 75 };
const params = new URLSearchParams(location.search);
const DEBUG_TIME = params.has('t') ? Math.max(20, +params.get('t')) : 0; // ?t=60 shortens matches for testing
const FORCE_MAP = MAPS.some((m) => m.id === params.get('map')) ? params.get('map') : null; // ?map=kowloon
// ?gbmode=tdm: the page was reloaded to play that mode on its own math engine (see switchTo); straight to its lobby
const RELOAD_MODE = MODES[params.get('gbmode')] || null;
bank.useEngine(startEngine(RELOAD_MODE ? engineFor(RELOAD_MODE) : null));
const app = { state: 'boot', mapData: null, mapId: null, match: null, cin: null, mode: null, stake: null, lobby: null, pick: null, lobbyTimers: [] };
// 2-player split screen (desktop only), remembered between sessions
const splitOn = () => !input.mobile && !!save.split && !!splitAssignment(); // needs at least one controller
if (input.mobile) document.body.classList.add('mobile');

// ---------------- money: the Rollerz session ----------------
// Every match is one Single Shot round: the stake goes in at the lobby, the round decides what the match pays, the
// Director plays it out, and the win is collected on the results screen. See net/rollerz.js and game/purse.js.
let platformMuted = false;
const fmt = (a) => bank.format(a);
const walletText = () => (bank.ready ? `BALANCE ${fmt(bank.balance)}` : bank.status === 'error' ? (bank.error && bank.error.stop ? 'OFFLINE' : 'OFFLINE · TAP TO RETRY') : 'CONNECTING…');
function connectBank() {
  return bank.connect({ onMute: (m) => { platformMuted = m; setMuted(m || app.state === 'settling'); }, onClose: () => setMuted(true) })
    .then(() => { if (bank.recovered) { toast(bank.recovered.amount ? `LAST MATCH SETTLED · +${fmt(bank.recovered.amount)}` : 'LAST MATCH SETTLED'); bank.recovered = null; } })
    .catch((e) => { if (e && e.stop) showStop(e); });
}
bank.on(() => { UI.setWallet(walletText()); if (app.state === 'lobby') renderStake(); });
/** The session is over (or can't go on): say why, and offer the way back to the platform's lobby. */
function showStop(info) {
  const lobby = !!(info.lobbyUrl || (bank.sdk && bank.ready && bank.sdk.getSessionContext().lobbyUrl));
  UI.openDialog('CAN\'T CONTINUE', `<p class="stop-msg">${info.message}</p>${lobby ? '<button class="menu-btn primary" id="stop-lobby">BACK TO LOBBY</button>' : ''}`, () => showStop(info));
  const b = $('stop-lobby'); if (b) b.onclick = () => bank.exitToLobby(info);
}

// ---------------- PWA ----------------
if ('serviceWorker' in navigator && location.protocol !== 'file:') { window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {})); }
function updateRotateHint() { const portrait = window.innerHeight > window.innerWidth; $('rotate-hint').classList.toggle('hidden', !(input.mobile && portrait)); }
window.addEventListener('resize', updateRotateHint); updateRotateHint();

function applySettings(s) {
  settings = s; save.settings = s; persist();
  input.sensitivity = s.sensitivity; input.touchSensitivity = s.touchSensitivity; input.invertY = s.invertY; input.adsHold = s.adsHold;
  input.padSensitivity = s.padSensitivity ?? 1; input.vibration = s.vibration !== false;
  setVolume(s.volume); engine.setQuality(s.quality);
  if (app.match && app.match.player) { app.match.player.fov = s.fov; app.match.player.sensitivity = 1; app.match.player.settings = s; }
}
function applySettings2(s) {
  save.settings2 = s; persist();
  if (input.second) input.second.opts = s;
  const p2 = app.match && app.match.player2; if (p2) { p2.settings = s; p2.fov = s.fov; }
}
applySettings(settings);

// ---------------- app state ----------------
const mapCache = new Map();
async function getMap(id) {
  if (mapCache.has(id)) return mapCache.get(id);
  const { def, build } = await loadMap(id); const data = build(); data.def = def; mapCache.set(id, data); return data;
}
function clearSceneMatch() { if (app.match) { app.match.dispose(); app.match = null; } }

// ---------------- title / cinematic ----------------
let cinIndex = 0, cinT = 0, cinFrom = null, cinTo = null;
async function enterTitle(mapId = null) {
  app.state = 'title'; input.setEnabled(false); input.releaseLock(); hud.hide(); engine.start();
  clearSceneMatch();
  const rng = new RNG(Date.now() & 0xffff);
  app.mapId = FORCE_MAP || mapId || rng.pick(MAPS).id;
  app.mapData = await getMap(app.mapId);
  engine.setEnvironment(app.mapData.def.env); engine.setMapLights(app.mapData.lights);
  app.match = new Match({ engine, input, map: app.mapData, mode: MODES.tdm, settings, seed: rng.int(1, 1e9), loadout: null, mapId: app.mapId, cinematic: true });
  app.match.goLive();
  engine.warmup();
  cinIndex = 0; cinT = 0; setupCinematicShot();
  UI.showTitle(app.mapData.def.name, walletText());
  engine.start();
}
function setupCinematicShot() {
  const pts = app.mapData.cinematicPoints.length ? app.mapData.cinematicPoints : [{ x: 40, y: 20, z: 40, lookX: 0, lookZ: 0 }];
  const p = pts[cinIndex % pts.length]; cinFrom = p; cinTo = pts[(cinIndex + 1) % pts.length]; cinT = 0;
}
function updateCinematic(dt) {
  const cam = engine.camera; cinT += dt; const dur = 9;
  const k = Math.min(1, cinT / dur); const e = k * k * (3 - 2 * k);
  const ang = cinT * 0.12;
  // orbit around the look-at point, drifting between shots
  const lx = cinFrom.lookX + (cinTo.lookX - cinFrom.lookX) * e, lz = cinFrom.lookZ + (cinTo.lookZ - cinFrom.lookZ) * e;
  const r = Math.hypot(cinFrom.x - cinFrom.lookX, cinFrom.z - cinFrom.lookZ); const a0 = Math.atan2(cinFrom.x - cinFrom.lookX, cinFrom.z - cinFrom.lookZ);
  const y = cinFrom.y + (cinTo.y - cinFrom.y) * e;
  cam.position.set(lx + Math.sin(a0 + ang) * r, y, lz + Math.cos(a0 + ang) * r);
  cam.lookAt(lx, 2, lz); if (cam.fov !== 55) { cam.fov = 55; cam.updateProjectionMatrix(); }
  engine.updateSunTarget(new THREE.Vector3(lx, 0, lz));
  if (cinT >= dur) { cinIndex++; setupCinematicShot(); }
}
// illustrated 2D card art for the mode panels (public/ui), in MODES order: TDM, FFA, Gun Game
const MODE_ARTS = ['./ui/mode-tdm.jpg', './ui/mode-ffa.jpg', './ui/mode-gungame.jpg'];
for (const src of MODE_ARTS) { const im = new Image(); im.src = src; } // warm the cache so the cards don't pop in

// ---------------- modes ----------------
function enterModes() {
  app.state = 'modes'; initAudio(); sfx('ui');
  UI.showModes(MODE_ARTS, walletText(), (mode) => chooseMode(mode));
  if (!input.mobile) UI.playersToggle(save.split ? 2 : 1, (n) => { save.split = n === 2; persist(); sfx('click'); }, splitAssignment);
}

/** Team Deathmatch plays on Pick One, the other modes on Single Shot, and the SDK runs one engine per page load:
 *  a mode on the other engine reloads the page into it (launch parameters kept) and opens straight in its lobby. */
function chooseMode(mode) {
  if (bank.plays(mode) || bank.useEngine(engineFor(mode))) { enterLobby(mode); return; }
  if (bank.unsettled) { enterLobby(mode); return; } // the last match is still being settled here: its lobby says so
  switchTo(mode);
}
function switchTo(mode) {
  app.state = 'switching'; UI.hideModes(); document.body.classList.remove('in-lobby');
  if (app.lobby) UI.lobbyStatus('OPENING THE TABLE…');
  toast(`OPENING ${mode.name}…`);
  const url = new URL(location.href); url.searchParams.set('gbmode', mode.id);
  setTimeout(() => location.replace(url.toString()), 150);
}

// ---------------- lobby ----------------
async function enterLobby(mode) {
  app.state = 'lobby'; app.mode = mode; UI.hideModes();
  const rng = new RNG(Date.now() & 0xfffff);
  const mapId = FORCE_MAP || rng.pick(MAPS).id; app.mapId = mapId;
  const { def } = await loadMap(mapId);
  const L = app.lobby = { ready: false, round: null, placing: false, error: null, starting: false };
  UI.showLobby(mode, def); document.body.classList.add('in-lobby');
  $('lobby-cancel').onclick = () => { if (L.placing || L.round) return; app.lobbyTimers.forEach(clearTimeout); app.lobbyTimers = []; document.body.classList.remove('in-lobby'); sfx('click'); enterTitle(app.mapId); };
  if (!bank.ready && bank.status !== 'connecting') connectBank();
  renderStake();
  const seed = rng.int(1, 1e9); app.seed = seed;
  // pre-build the map and the match (bots) now so the player list is real
  const mapData = await getMap(mapId);
  const loadout = allLoadouts().find((l) => l.id === (save.lastLoadout || 'runner') && !l.empty) || allLoadouts()[0];
  app.pick = { loadoutId: loadout.id, streaks: null };
  engine.setEnvironment(def.env); engine.setMapLights(mapData.lights);
  clearSceneMatch();
  const name = (settings.name || 'YOU').toUpperCase();
  const modeDef = DEBUG_TIME ? { ...mode, timeLimit: DEBUG_TIME } : mode;
  // split screen: who plays with what is decided now (two controllers = one each, one = player 2's, none = keyboard)
  const split = splitOn() ? splitAssignment() : null; const input2 = input.setSplit(split, save.settings2);
  app.match = new Match({ engine, input, map: mapData, mode: modeDef, settings, seed, loadout, mapId, playerName: name, split: input2 ? { input: input2 } : null });
  const m = app.match; engine.warmup();
  if (m.player2) { // player 2: own settings and own saved loadout / streak picks
    m.player.settings = settings; m.player2.settings = save.settings2; m.player2.fov = save.settings2.fov;
    const sv = save.pick2 || {}, lo = allLoadouts().find((l) => l.id === sv.loadoutId && !l.empty), ids = sv.streaks && sv.streaks[mapId];
    app.pick2 = { loadoutId: lo ? lo.id : null, streaks: ids || null };
    m.p2Pick = { loadout: lo ? resolveLoadout(lo) : null, streaks: ids ? ids.map((id) => findStreak(mapId, id)) : null };
  }
  const total = m.actors.length; const list = m.actors.slice();
  const t = (ms, fn) => app.lobbyTimers.push(setTimeout(fn, ms));
  const t1 = 1600 + rng.int(0, 1200), t2 = t1 + 1800 + rng.int(0, 1200);
  const humans = m.players.length;
  if (m.player2) UI.lobbyStatus(`2 PLAYERS · P2 ON ${m.player2.input.label}`);
  t(t1, () => { UI.lobbyStatus(m.player2 ? `FINDING PLAYERS · P2 ON ${m.player2.input.label}` : 'FINDING PLAYERS'); UI.lobbySlots(mode, list.slice(0, humans), total); sfx('beep', { freq: 660 }); });
  for (let i = humans; i < total; i++) t(t1 + 250 + ((t2 - t1 - 400) * i) / total, () => { UI.lobbySlots(mode, list.slice(0, i + 1), total); sfx('click', { vol: 0.5 }); });
  t(t2 + 300, () => { L.ready = true; maybeStartLobby(); });
  renderStake();
}
/** The stake panel, from the bank's state and the lobby's. */
function renderStake() {
  const L = app.lobby; if (app.state !== 'lobby' || !L) return;
  if (L.round) { UI.lobbyStake({ state: 'placed', stake: L.round.stake, purse: app.match && app.match.purse, balance: bank.balance, format: fmt }); return; }
  if (bank.status === 'error') { UI.lobbyStake({ state: 'error', error: bank.error.message, onRetry: bank.error.stop ? null : () => connectBank() }); return; }
  if (!bank.ready) { UI.lobbyStake({ state: 'connecting' }); return; }
  if (!bank.plays(app.mode)) { if (!L.placing && !L.round) switchTo(app.mode); return; } // a match settled on the other engine first
  const stakes = bank.stakes(); if (!stakes.includes(app.stake)) app.stake = stakes.includes(save.lastStake) ? save.lastStake : bank.defaultStake();
  UI.lobbyStake({ state: L.placing ? 'placing' : 'pick', stakes, stake: app.stake, balance: bank.balance, format: fmt, ranges: purseRanges(app.mode, { ladder: bank.ladder() || undefined, odds: bank.odds() }), mode: app.mode, error: L.error,
    onPick: (a) => { app.stake = a; save.lastStake = a; persist(); renderStake(); }, onBet: () => placeStake() });
}
/** BET: the round is played now (the stake leaves the balance), its purse is drawn and the Director planned to land it. */
async function placeStake() {
  const L = app.lobby, m = app.match; if (!L || L.placing || L.round || !m || !bank.ready || !bank.plays(m.mode)) return;
  L.placing = true; L.error = null; UI.lobbyCancelable(false); renderStake();
  try {
    // Team Deathmatch: the player backs their own crew (option1 = team 0, option2 = team 1)
    const round = await bank.play(app.stake, m.mode.teams ? `option${m.player.team + 1}` : undefined);
    try {
      const purse = buildPurse({ round, mode: m.mode, n: m.actors.length, humans: m.players.length, rng: new RNG(app.seed ^ 0x51ed) });
      m.setOutcome(purse); m.round = round;
    } catch (err) { // can't happen with this game's lobbies; never leave a round open if it does
      console.error(err); bank.log('error', 'purse_failed', { round_id: round.roundId, message: String(err.message) });
      L.placing = false; L.error = 'This match could not be set up, so its round was settled straight away. Check your balance and try again.';
      await bank.collect(round).catch(() => {}); UI.lobbyCancelable(true); renderStake(); return;
    }
    L.round = round; save.stats.bets++; persist(); sfx('streak');
    UI.lobbyStatus(L.ready ? 'STARTING MATCH' : 'FINDING PLAYERS'); maybeStartLobby();
  } catch (e) {
    const info = bank.errorInfo(e); L.error = info.message; UI.lobbyCancelable(true);
    if (info.stop) showStop(info);
  } finally { L.placing = false; renderStake(); }
}
function maybeStartLobby() {
  const L = app.lobby; if (!L || L.starting || app.state !== 'lobby') return;
  if (!L.ready) return;
  if (!L.round) { UI.lobbyStatus('LOBBY FULL · WAITING ON YOUR STAKE'); return; }
  L.starting = true; UI.lobbyStatus('STARTING MATCH'); sfx('beep', { freq: 880 });
  app.lobbyTimers.push(setTimeout(() => startMatch(), 2600)); // a moment to read tonight's purse
}

// ---------------- match ----------------
function startMatch() {
  app.state = 'match'; const m = app.match; document.body.classList.remove('in-lobby'); app.purseKey = ''; app.lobby = null;
  UI.hideAll();
  $('loadout-purse').innerHTML = UI.purseHtml(m.purse, fmt, null, true);
  hud.bind(m, { onOpenLoadout: () => openLoadout(), onScoreboard: (on) => (on ? UI.showScoreboard(m, quitMatch) : UI.hideScoreboard()), onPause: () => pauseMatch() });
  document.body.classList.toggle('split', !!m.player2);
  if (m.player2) { hud2 = hud2 || makeHud2(); hud2.bind(m, {}, m.player2); }
  m.events.live = () => { UI.hideLoadoutSelector(); if (sp.open && sp.kind === 'loadout') closeSplitPanels(); if (!input.mobile && !input.locked && !(input.split && input.split.mode === 'pad2')) input.requestLock(); };
  m.events.end = (res) => endMatch(res);
  input.setEnabled(true);
  if (m.player2) openSplitLoadout(); else openLoadout();
  // pointer lock loss during a live desktop match = pause
  document.addEventListener('pointerlockchange', onLockChange);
}
function onLockChange() { if (sp.open) return; if (app.state === 'match' && !document.pointerLockElement && !input.mobile && app.match && app.match.state === 'live' && $('screen-loadout').classList.contains('hidden') && $('screen-dialog').classList.contains('hidden')) pauseMatch(); }
function openLoadout(midMatch = false) {
  const m = app.match; if (!m || m.state === 'ended' || (m.player2 && sp.open)) return; // split screen: each player has their own panel
  input.releaseLock();
  const gunGame = m.mode.id === 'gungame';
  const before = { loadout: m.player.nextLoadout?.id || m.player.loadout.id, streaks: (m.player.nextStreaks || m.streakState.picks).map((d) => d && d.id).join() };
  app.midLoadout = midMatch;
  UI.showLoadoutSelector(app.mapId, app.pick, (pick) => { app.pick = pick; applyPick(); }, () => {
    if (midMatch) {
      app.midLoadout = false; input.setEnabled(true);
      const changed = (!gunGame && app.pick.loadoutId !== before.loadout) || (app.pick.streaks || []).join() !== before.streaks;
      if (changed && m.player.alive) hud.message('CHANGES APPLY ON NEXT SPAWN', 2.2);
    }
    if (!input.mobile) input.requestLock();
  }, { gunGame });
  if (midMatch) $('loadout-timer').textContent = m.player.alive ? 'APPLIES ON NEXT SPAWN' : 'APPLIES ON RESPAWN';
}
function applyPick() {
  const m = app.match; if (!m) return;
  const pregame = m.state === 'pregame';
  if (m.mode.id !== 'gungame') { // gun game never takes a loadout
    const lo = allLoadouts().find((l) => l.id === app.pick.loadoutId) || allLoadouts()[0];
    const r = resolveLoadout(lo);
    if (pregame) m.player.setLoadout(r); else m.player.nextLoadout = r.id === m.player.loadout.id ? null : r;
  }
  const streaks = (app.pick.streaks || []).map((id) => findStreak(app.mapId, id));
  if (pregame) { m.streakState.picks = streaks; hud.renderStreaks(true); }
  else m.player.nextStreaks = streaks.every((d, i) => d === m.streakState.picks[i]) ? null : streaks;
}
function pauseMatch() {
  if (app.state !== 'match' || !app.match || app.match.state === 'ended') return;
  if (app.match.player2) { openSplitPause(); return; }
  if (!$('screen-dialog').classList.contains('hidden')) return;
  input.setEnabled(false); input.releaseLock(); // free the mouse so the pause menu can be clicked however the pause was triggered
  const resume = () => { UI.closeDialog(); input.setEnabled(true); if (!input.mobile) input.requestLock(); };
  const openPause = () => {
    UI.openDialog('PAUSED', `<div class="pause-menu"><button class="menu-btn primary" id="p-resume">RESUME</button>${app.match.mode.id === 'gungame' ? '' : '<button class="menu-btn" id="p-loadout">LOADOUT</button>'}<button class="menu-btn" id="p-controls">CONTROLS</button><button class="menu-btn" id="p-settings">SETTINGS</button><button class="menu-btn danger" id="p-quit">QUIT MATCH</button></div>`, resume);
    $('p-resume').onclick = resume;
    if ($('p-loadout')) $('p-loadout').onclick = () => { sfx('click'); UI.closeDialog(); openLoadout(true); };
    $('p-controls').onclick = () => { sfx('click'); UI.openControls(input.mobile, openPause, input); };
    $('p-settings').onclick = () => { sfx('click'); UI.openSettings(settings, (s2) => { applySettings(s2); }); $('dialog-close').onclick = () => { sfx('click'); applySettings(settings); openPause(); }; };
    $('p-quit').onclick = () => { UI.closeDialog(); quitMatch(); };
  };
  openPause();
}
// ---------------- split-screen pause: the match freezes, each player gets their own panel ----------------
const sp = { open: false, kind: null, panels: [], reps: [new NavRepeat(), new NavRepeat()] };
const splitDevice = (slot) => { const mode = input.split ? input.split.mode : 'kbd'; return slot === 1 ? (mode === 'pad2' ? 'pad' : 'kbm') : (mode === 'kbd' ? 'keys' : 'pad'); };
const pickIds = (st) => st.picks.map((d) => d && d.id);
function openSplitPause() {
  const m = app.match; if (sp.open || !m || m.state !== 'live') return; // pre-game: the loadout screen is up
  sp.open = true; sp.kind = 'pause'; input.setEnabled(false); input.releaseLock(); input.menuKeys.length = 0; UI.hideScoreboard();
  const gunGame = m.mode.id === 'gungame';
  const p1 = { slot: 1, settings: () => settings, onSettings: (s) => applySettings(s), pick: pick1, onPick: onPick1 };
  const p2 = { slot: 2, settings: () => save.settings2, onSettings: (s) => applySettings2(s),
    pick: () => ({ loadoutId: app.pick2.loadoutId || (m.player2.nextLoadout || m.player2.loadout).id, streaks: app.pick2.streaks || pickIds(m.player2.streakState || m.streakState) }),
    onPick: (p) => applyPick2(p) };
  const mk = (o, h) => new SplitPause(h.el, { ...o, device: splitDevice(o.slot), padType: () => (o.slot === 1 ? input.padType : input.second.padType), mapId: app.mapId, gunGame, onQuit: () => { closeSplitPause(false); quitMatch(); } });
  sp.panels = [mk(p1, hud), mk(p2, hud2)];
  sfx('click');
}
const pick1 = () => ({ loadoutId: app.pick.loadoutId, streaks: app.pick.streaks || pickIds(app.match.streakState) });
function onPick1(p) { app.pick = p; save.lastLoadout = p.loadoutId; save.lastStreaks = save.lastStreaks || {}; save.lastStreaks[app.mapId] = p.streaks.slice(); persist(); applyPick(); }
/** Split screen pre-game: a loadout panel per player instead of the one full-screen selector. The countdown runs a
 *  little longer for two players and cuts short once both are ready. */
function openSplitLoadout() {
  const m = app.match; if (!m || !m.player2 || sp.open) return;
  sp.open = true; sp.kind = 'loadout'; input.setEnabled(false); input.releaseLock(); input.menuKeys.length = 0;
  m.pregameT = Math.max(m.pregameT, 15);
  const gunGame = m.mode.id === 'gungame', all = streaksForMap(app.mapId);
  // player 1 starts on their last picks; player 2 on theirs (or player 1's until they choose)
  onPick1({ loadoutId: app.pick.loadoutId, streaks: (save.lastStreaks && save.lastStreaks[app.mapId]) || [all.starter[0].id, all.medium[0].id, all.powerful[0].id] });
  const pick2 = () => ({ loadoutId: app.pick2.loadoutId || app.pick.loadoutId, streaks: app.pick2.streaks || app.pick.streaks });
  const onReady = () => { if (sp.panels.length === 2 && sp.panels.every((p) => p.ready)) m.pregameT = Math.min(m.pregameT, 0.8); };
  const mk = (slot, h, pick, onPick) => new SplitLoadout(h.el, { slot, device: splitDevice(slot), padType: () => (slot === 1 ? input.padType : input.second.padType), mapId: app.mapId, gunGame, pick, onPick, onReady });
  sp.panels = [
    mk(1, hud, pick1, (p) => { onPick1(p); if (!app.pick2.loadoutId && sp.panels[1]) sp.panels[1].render(); }),
    mk(2, hud2, pick2, (p) => applyPick2(p)),
  ];
}
function applyPick2(p) {
  const m = app.match, p2 = m && m.player2; if (!p2) return;
  app.pick2 = { loadoutId: p.loadoutId, streaks: p.streaks.slice() };
  save.pick2 = { loadoutId: p.loadoutId, streaks: { ...((save.pick2 && save.pick2.streaks) || {}), [app.mapId]: p.streaks.slice() } }; persist();
  if (m.state === 'pregame') { // before the start: what player 2 goes in with (see Match.goLive)
    const lo = allLoadouts().find((l) => l.id === p.loadoutId && !l.empty), r = lo ? resolveLoadout(lo) : null;
    m.p2Pick = { loadout: r, streaks: p.streaks.map((id) => findStreak(app.mapId, id)) };
    if (r && m.mode.id !== 'gungame') p2.setLoadout(r);
    return;
  }
  if (m.mode.id !== 'gungame') {
    const lo = allLoadouts().find((l) => l.id === p.loadoutId && !l.empty);
    if (lo) { const r = resolveLoadout(lo); p2.nextLoadout = r.id === p2.loadout.id ? null : r; }
  }
  const st = p2.streakState || m.streakState, defs = p.streaks.map((id) => findStreak(app.mapId, id));
  p2.nextStreaks = defs.every((d, i) => d === st.picks[i]) ? null : defs;
}
function closeSplitPanels() {
  sp.panels.forEach((p) => p.dispose()); sp.panels = []; sp.open = false; sp.kind = null; input.menuKeys.length = 0; input.setEnabled(true);
}
function closeSplitPause(resume = true) {
  if (!sp.open) return;
  const kind = sp.kind, changed = sp.panels.map((p) => p.changed); sp.panels.forEach((p) => p.dispose()); sp.panels = []; sp.open = false; sp.kind = null; input.menuKeys.length = 0;
  if (!resume || kind !== 'pause') return;
  input.setEnabled(true); if (input.split && input.split.mode !== 'pad2') input.requestLock();
  const m = app.match; [m.player, m.player2].forEach((p, i) => { if (changed[i] && p && p.alive) (i ? hud2 : hud).message('CHANGES APPLY ON NEXT SPAWN', 2.2); });
  sfx('beep', { freq: 990 });
}
/** Each player drives their own panel: player 1 on W/S/A/D, Space, Esc (or their controller with two pads), player 2 on
 *  the arrows, Enter, Backspace (or their controller). Both can use the mouse. */
function updateSplitPause(dt) {
  const mode = input.split ? input.split.mode : 'kbd', shared = mode === 'kbd';
  // keyboard: every press in order (a slow frame can hold several)
  const P1K = { KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right', Space: 'select', Escape: 'back' };
  const P2K = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'select', NumpadEnter: 'select', ShiftRight: 'select', Backspace: 'back', Slash: 'back' };
  if (!shared) Object.assign(P1K, { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'select', NumpadEnter: 'select', Backspace: 'back' });
  const toEv = (a) => (a === 'select' || a === 'back' ? { [a]: true } : { dir: a });
  const keys = input.menuKeys.splice(0);
  for (const code of keys) {
    if (!sp.open) break;
    if (P1K[code]) sp.panels[0].handle(toEv(P1K[code])); else if (shared && P2K[code]) sp.panels[1].handle(toEv(P2K[code]));
  }
  // controllers
  if (sp.open && mode === 'pad2' && input.pad) sp.panels[0].handle(padMenuEv(sp.reps[0], input.padJust, input.padPrev, input.padAxes, dt));
  if (sp.open && !shared && input.second && input.second.padState.gp) { const ps = input.second.padState; sp.panels[1].handle(padMenuEv(sp.reps[1], ps.just, ps.prev, ps.axes, dt)); }
  if (sp.open && sp.kind === 'pause' && sp.panels.every((p) => p.ready)) closeSplitPause(true);
  if (sp.open && sp.kind === 'loadout') for (const p of sp.panels) p.setTimer(app.match.pregameT);
}
function leaveSplit() { closeSplitPause(false); if (hud2) hud2.hide(); document.body.classList.remove('split'); input.setSplit(null); }
function quitMatch() {
  const m = app.match;
  if (m && m.round && !m.round.collected && !m.ended) { confirmSettle(); return; } // the stake is in play: the match has to finish
  document.removeEventListener('pointerlockchange', onLockChange); UI.hideScoreboard(); hud.hide(); leaveSplit(); input.setEnabled(false); enterTitle(app.mapId);
}
function confirmSettle() {
  const m = app.match; input.setEnabled(false); input.releaseLock(); UI.hideScoreboard();
  const back = () => { UI.closeDialog(); if (m.player2) openSplitPause(); else pauseMatch(); };
  UI.openDialog('LEAVE THE MATCH?', `<p class="stop-msg">Your stake is in play. If you leave, the match is played out without you and pays what it pays.</p><div class="pause-menu"><button class="menu-btn primary" id="q-stay">KEEP PLAYING</button><button class="menu-btn danger" id="q-leave">LEAVE AND SETTLE</button></div>`, back);
  $('q-stay').onclick = () => { sfx('click'); back(); };
  $('q-leave').onclick = () => { sfx('click'); UI.closeDialog(); settleMatch(); };
}
/** The rest of the match runs fast with the players standing idle; the Director still lands the round's finish. */
function settleMatch() {
  const m = app.match;
  document.removeEventListener('pointerlockchange', onLockChange); UI.hideScoreboard(); UI.hideLoadoutSelector(); app.midLoadout = false;
  hud.hide(); leaveSplit(); input.setEnabled(false); input.releaseLock();
  const idle = { mobile: false, crouchHold: false, label: '', poll: () => ({ move: { x: 0, y: 0 }, look: { dx: 0, dy: 0 }, fire: false, ads: false, sprint: false, peek: 0, jumpHeld: false, pressed: new Set() }), rumble: () => {} };
  m.input = idle; m.input2 = idle; for (const h of m.players) h.input = idle;
  if (m.state === 'pregame') m.pregameT = 0;
  app.state = 'settling'; setMuted(true); settleOverlay(0);
}
function settleOverlay(k) {
  let el = $('settle-overlay');
  if (k === null) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'settle-overlay'; el.className = 'settle-overlay'; el.innerHTML = '<div class="settle-card"><b>SETTLING THE MATCH</b><div class="settle-bar"><i></i></div><span>The rest of the match plays out without you.</span></div>'; document.body.appendChild(el); }
  el.querySelector('i').style.width = `${Math.round(Math.min(1, k) * 100)}%`;
}
function endMatch(res) {
  document.removeEventListener('pointerlockchange', onLockChange);
  if (app.state === 'settling') { settleOverlay(null); setMuted(platformMuted); }
  app.state = 'results'; input.setEnabled(false); input.releaseLock(); UI.hideScoreboard(); hud.hide(); leaveSplit();
  const m = app.match; const p = m.player; const mode = m.mode;
  save.stats.matches++; if (res.win) save.stats.wins++; save.stats.kills += p.kills; save.stats.deaths += p.deaths; save.stats.bestStreak = Math.max(save.stats.bestStreak, p.bestStreak); persist();
  sfx(res.win ? 'streak' : 'bass');
  UI.showResults(res, m, () => enterLobby(mode), () => enterTitle(app.mapId));
  if (m.round) settleRound(m, res);
}
/** The results card shows what the finish pays; once it is on screen the win is reported to Ragency and collected. */
function settleRound(m, res) {
  const round = m.round, fin = purseFinal(m.purse, res), score = scoreOf(m);
  const prize = `<div class="prize ${fin.amount > 0 ? 'won' : 'lost'}"><span>${fin.label} PAYS</span><b>${fmt(fin.amount)}</b><em>${multText(fin.amount, round.stake)}</em></div>`;
  UI.resultsLock(true); UI.resultsPayout(`${prize}<div class="settle">PAYING OUT…</div>`);
  bank.show(round, fin.amount, score);
  const collect = () => {
    bank.report(round, fin.amount, score);
    bank.collect(round, score).then((paid) => {
      const line = paid > 0 ? `<span class="won">+${fmt(paid)} PAID</span>` : '<span class="lost">NO PAYOUT</span>';
      UI.resultsPayout(`${prize}<div class="settle">${line} · STAKE ${fmt(round.stake)} · BALANCE ${fmt(bank.balance)}</div>`);
      UI.resultsLock(false); save.stats.won = (save.stats.won || 0) + paid; persist();
    }).catch((e) => {
      const info = bank.errorInfo(e); if (info.stop) { showStop(info); return; }
      UI.resultsPayout(`${prize}<div class="settle err">${info.message}</div><button class="pill" id="results-retry">TRY AGAIN</button>`, collect);
    });
  };
  setTimeout(collect, 1200);
}
/** The score the round is reported with: the best human's kills (gun game: their rung on the ladder). */
const scoreOf = (m) => Math.max(0, ...m.players.map((h) => (m.mode.id === 'gungame' ? h.gunGameIndex || 0 : h.kills)));
/** What the match pays right now: the HUD readout, and Ragency's view of it (only changes go out). */
function updatePurse() {
  const m = app.match; if (!m || !m.purse || !m.round || m.ended) return;
  const now = purseNow(m.purse, m); if (!now) return;
  const key = `${now.label}|${now.amount}`;
  if (key !== app.purseKey) {
    app.purseKey = key;
    const html = `<b>${now.label}</b> PAYS <i>${fmt(now.amount)}</i> <em>${multText(now.amount, m.purse.stake)}</em>`;
    for (const h of [hud, m.player2 ? hud2 : null]) if (h) { const e = h.$('hud-purse'); if (e) { e.innerHTML = html; e.classList.remove('hidden'); e.classList.toggle('zero', now.amount === 0); } }
  }
  bank.show(m.round, now.amount, scoreOf(m));
}

// ---------------- frame ----------------
engine.onFrame = (dt) => {
  input.updatePad(dt); padNav.update(dt);
  if (app.state === 'title' || app.state === 'modes') { if (app.match) { app.match.update(dt); updateCinematic(dt); } return; }
  if (app.state === 'lobby') { if (app.match) { updateCinematicLobby(dt); } return; }
  if (app.state === 'settling') { // fast-forward: as many sim steps as fit in a frame
    const m = app.match; if (!m) return; const t0 = performance.now();
    while (!m.ended && performance.now() - t0 < 14) m.update(1 / 30);
    if (app.state === 'settling') settleOverlay(m.elapsed / m.mode.timeLimit);
    return;
  }
  if (app.state === 'match' || app.state === 'results') {
    const m = app.match; if (!m) return;
    if (app.state === 'match' && sp.open) { updateSplitPause(dt); if (sp.kind === 'pause') return; }
    if (app.state === 'match' && (!$('screen-dialog').classList.contains('hidden') || app.midLoadout)) { /* paused (menu or mid-match loadout): freeze */ return; }
    m.update(dt);
    if (app.state === 'match') { hud.update(dt); if (m.player2 && hud2) hud2.update(dt); if (m.state === 'pregame') UI.loadoutTimer(m.pregameT); updatePurse(); }
  }
};
function updateCinematicLobby(dt) { const cam = engine.camera; const pts = app.match.map.cinematicPoints; const p = pts[0] || { x: 40, y: 20, z: 40, lookX: 0, lookZ: 0 }; const t = performance.now() / 1000; const r = Math.hypot(p.x - p.lookX, p.z - p.lookZ); cam.position.set(p.lookX + Math.sin(t * 0.1) * r, p.y, p.lookZ + Math.cos(t * 0.1) * r); cam.lookAt(p.lookX, 2, p.lookZ); }

// ---------------- title interactions ----------------
$('title-wallet').addEventListener('click', (e) => { if (bank.status !== 'error' || (bank.error && bank.error.stop)) return; e.stopPropagation(); sfx('click'); connectBank(); });
$('screen-title').addEventListener('click', (e) => { if (e.target.closest('button')) return; if (app.state !== 'title') return; enterModes(); });
$('screen-title').querySelectorAll('[data-open]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); initAudio(); sfx('click'); const k = b.dataset.open; if (k === 'controls') UI.openControls(input.mobile, null, input); else if (k === 'settings') UI.openSettings(settings, applySettings); else UI.openLoadoutEditor(); }; });
document.querySelectorAll('[data-back]').forEach((b) => { b.onclick = () => { sfx('click'); UI.hideModes(); UI.showTitle(app.mapData.def.name, walletText()); app.state = 'title'; }; });
window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && app.state === 'modes') { UI.hideModes(); UI.showTitle(app.mapData.def.name, walletText()); app.state = 'title'; } });
// controller prompts and connection toast
function updatePadPrompts() { $('title-cta').innerHTML = input.padActive ? `PRESS ${btn(input.padType, 'A')} TO PLAY` : (input.mobile ? 'TAP ANYWHERE TO PLAY' : 'CLICK ANYWHERE TO PLAY'); }
window.addEventListener('padchange', () => { updatePadPrompts(); if (input.padActive) initAudio(); });
let toastT = null;
function toast(text) { const t = $('pad-toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2200); }
window.addEventListener('gamepadconnected', (e) => { const ps = /054c|dualsense|dualshock|playstation|ps5|ps4/i.test(e.gamepad.id); toast(`${padLabel(ps ? 'ps' : 'xbox')} CONTROLLER CONNECTED`); });
window.addEventListener('gamepaddisconnected', () => { toast('CONTROLLER DISCONNECTED'); if (app.state === 'match' && app.match && app.match.state === 'live') pauseMatch(); });
// the play prompt is set once the models have loaded (see the loadModels call below)
// first touch anywhere unlocks audio
window.addEventListener('pointerdown', () => initAudio(), { once: true });

window.__gb = { app, engine, input, hud, save, padNav, sp, bank, get hud2() { return hud2; } };
// generated 3D models load before the first scene is built; on failure the procedural box models are used
connectBank();
loadModels('./', { lowTextures: settings.quality === 'low' }).catch((e) => console.warn('models unavailable, using procedural models', e)).finally(async () => {
  await enterTitle(); updatePadPrompts();
  if (RELOAD_MODE) { // reloaded for this mode's engine: drop the marker (a later reload opens the title) and go on to its lobby
    const url = new URL(location.href); url.searchParams.delete('gbmode'); history.replaceState(history.state, '', url.toString());
    enterLobby(RELOAD_MODE);
  }
});
