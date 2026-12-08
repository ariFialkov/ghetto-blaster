// All non-HUD screens. Pure DOM; the game state machine in main.js drives these.
import { P2_KEY_ROWS } from '../core/input.js';
import { Podium } from './podium.js';
import { STOCK_LOADOUTS, allLoadouts, getSave, persist, resolveLoadout } from '../game/loadouts.js';
import { WEAPONS, PRIMARIES, SECONDARIES, weaponStats, GUN_GAME_ORDER } from '../game/weapons.js';
import { TACTICALS, LETHALS } from '../game/equipment.js';
import { streaksForMap } from '../game/streaks.js';
import { MODES } from '../game/modes.js';
import { sfx } from '../audio/sfx.js';
import { weaponIcon, equipmentIcon, streakIcon } from './icons.js';
import { btn } from './padglyphs.js';
import { ordinal, multText } from '../game/purse.js';

let engineRef = null;
export function setEngine(e) { engineRef = e; }
const wIcon = (w) => engineRef ? weaponIcon(engineRef, w) : '';
const eIcon = (e) => engineRef ? equipmentIcon(engineRef, e) : '';

const $ = (id) => document.getElementById(id);
const show = (id) => $(id).classList.remove('hidden');
const hide = (id) => $(id).classList.add('hidden');
export const SCREENS = ['screen-title', 'screen-modes', 'screen-lobby', 'screen-loadout', 'screen-scoreboard', 'screen-results', 'screen-dialog'];
export function hideAll() { for (const s of SCREENS) hide(s); }

// ---------------- title ----------------
export function showTitle(mapName, wallet) { hideAll(); show('screen-title'); $('title-map-name').textContent = mapName.toUpperCase(); setWallet(wallet); }
/** The balance line on the title and mode screens (text from the bank: the balance, or the connection state). */
export function setWallet(text) { $('title-wallet').textContent = text; $('modes-wallet').textContent = text; }

// ---------------- modes ----------------
export function showModes(arts, wallet, onPick) {
  hide('screen-title'); show('screen-modes'); requestAnimationFrame(() => $('screen-modes').classList.add('show'));
  setWallet(wallet);
  const grid = $('modes-grid'); grid.innerHTML = '';
  Object.values(MODES).forEach((mode, i) => {
    const d = document.createElement('div'); d.className = 'mode-panel';
    d.innerHTML = `<div class="mode-art" style="background-image:url(${arts[i % arts.length] || ''})"></div><div class="mode-shade"></div><div class="mode-text"><h2>${mode.name}</h2><p>${mode.desc}</p><span class="mode-tag">${mode.tag}</span></div>`;
    d.onclick = () => { sfx('ui'); onPick(mode); };
    grid.appendChild(d);
  });
}
/** Desktop: 1 or 2 players (split screen). Shows how player 2 will play with what's plugged in right now. */
export function playersToggle(n, onChange, getAssign) {
  let el = $('players-toggle');
  if (!el) { el = document.createElement('div'); el.id = 'players-toggle'; el.className = 'players-toggle'; document.querySelector('#screen-modes .modes-header').appendChild(el); }
  const how = (a) => (a.mode === 'pad2' ? 'P1 + P2 ON CONTROLLERS' : 'P1 KEYBOARD & MOUSE · P2 CONTROLLER');
  // 2 players needs at least one controller (one keyboard and mouse can't run two full sets of controls)
  const render = () => {
    const a = getAssign(), two = n === 2 && !!a;
    el.innerHTML = `<button class="pt ${!two ? 'on' : ''}" data-n="1">1 PLAYER</button><button class="pt ${two ? 'on' : ''} ${a ? '' : 'off'}" data-n="2" ${a ? '' : 'disabled'}>2 PLAYERS</button><span class="pt-note">${two ? 'SPLIT SCREEN · ' + how(a) : a ? '' : 'CONNECT A CONTROLLER FOR 2 PLAYERS'}</span>`;
    el.querySelectorAll('.pt').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); if (b.disabled) return; n = +b.dataset.n; onChange(n); render(); }; });
  };
  el._render = render; render();
  if (!el.dataset.bound) { el.dataset.bound = '1'; for (const ev of ['gamepadconnected', 'gamepaddisconnected']) window.addEventListener(ev, () => setTimeout(() => el._render && el._render(), 50)); }
}
export function hideModes() { $('screen-modes').classList.remove('show'); hide('screen-modes'); }

// ---------------- lobby ----------------
export function showLobby(mode, mapDef) {
  hideAll(); show('screen-lobby');
  $('lobby-status').textContent = 'SEARCHING FOR LOBBY'; $('lobby-mode').textContent = mode.name; $('lobby-map').textContent = `${mapDef.name.toUpperCase()} — ${mapDef.city.toUpperCase()}`;
  const slots = $('lobby-slots'); slots.innerHTML = ''; slots.className = 'lobby-slots' + (mode.teams ? '' : ' ffa');
  $('lobby-cancel').classList.remove('hidden');
}
/**
 * The stake panel of the lobby. o: { state: 'connecting' | 'error' | 'pick' | 'placing' | 'placed', stakes, stake, balance,
 * format(amount), ranges: [[label, text]], purse, mode, error, onPick(stake), onBet(), onRetry() }
 */
export function lobbyStake(o) {
  const el = $('lobby-bet'), f = o.format;
  const ranges = `<div class="purse-ranges">${(o.ranges || []).map(([k, v]) => `<span><b>${k}</b> ${v}</span>`).join('')}</div>`;
  if (o.state === 'connecting') { el.innerHTML = `<div class="bet-title">CONNECTING TO THE GAME SERVER…</div>`; return; }
  if (o.state === 'error') {
    el.innerHTML = `<div class="bet-title">CAN'T PLACE A STAKE</div><div class="bet-err">${o.error || ''}</div>${o.onRetry ? '<button class="menu-btn primary" id="lobby-retry">TRY AGAIN</button>' : ''}`;
    if (o.onRetry) $('lobby-retry').onclick = () => { sfx('click'); o.onRetry(); };
    return;
  }
  if (o.state === 'placed') {
    el.innerHTML = `<div class="bet-title">STAKE ${f(o.stake)} · TONIGHT'S PURSE</div>${purseHtml(o.purse, f)}<div class="bet-odds">BALANCE ${f(o.balance)}</div>`;
    return;
  }
  const placing = o.state === 'placing';
  el.innerHTML = `<div class="bet-title">PLACE YOUR STAKE</div>${ranges}
    <div class="bet-chips">${o.stakes.map((a) => `<button class="chip ${a === o.stake ? 'on' : ''}" data-a="${a}" ${placing || a > o.balance ? 'disabled' : ''}>${f(a)}</button>`).join('')}</div>
    <button class="big-btn bet-go" id="lobby-bet-go" ${placing || !(o.stake <= o.balance) ? 'disabled' : ''}>${placing ? 'PLACING STAKE…' : `BET ${f(o.stake)}`}</button>
    <div class="bet-odds">${o.stake > o.balance ? 'NOT ENOUGH BALANCE FOR THIS STAKE · ' : ''}BALANCE ${f(o.balance)} · ${o.mode.teams ? 'YOUR CREW\'S RESULT PAYS' : 'YOUR PLACING PAYS'} A MULTIPLE OF YOUR STAKE${o.error ? `<div class="bet-err">${o.error}</div>` : ''}</div>`;
  el.querySelectorAll('.chip').forEach((c) => { c.onclick = () => { if (c.disabled) return; sfx('click'); o.onPick(+c.dataset.a); }; });
  $('lobby-bet-go').onclick = () => { if ($('lobby-bet-go').disabled) return; sfx('ui'); o.onBet(); };
}
export function lobbyCancelable(on) { $('lobby-cancel').classList.toggle('hidden', !on); }
/** The purse of a match: every finish that pays, and what it pays. you: the finish paying right now (highlighted). */
export function purseHtml(purse, f, you = null, compact = false) {
  if (!purse) return '';
  const cell = (label, amount, on, cls = '') => `<span class="pp ${cls} ${on ? 'you' : ''}"><b>${label}</b>${compact ? '' : `<i>${f(amount)}</i>`}<em>${multText(amount, purse.stake)}</em></span>`;
  if (purse.kind === 'team') return `<div class="purse ${compact ? 'compact' : ''}">${cell('WIN', purse.prices.win.amount, you === 'WIN', 'p1')}${cell('LOSS', purse.prices.loss.amount, you === 'LOSS', 'p4')}</div>`;
  const paying = purse.places.filter((p) => p.amount > 0).length;
  const cells = purse.places.slice(0, paying).map((p, i) => cell(ordinal(i + 1), p.amount, you === i + 1, i < 3 ? 'p' + (i + 1) : 'p4'));
  if (paying < purse.places.length) cells.push(`<span class="pp p0 ${you > paying ? 'you' : ''}"><b>${ordinal(paying + 1)}${paying + 1 < purse.places.length ? '+' : ''}</b>${compact ? '' : '<i>—</i>'}<em>0x</em></span>`);
  return `<div class="purse ${compact ? 'compact' : ''}">${cells.join('')}</div>`;
}
export function lobbyStatus(text) { $('lobby-status').textContent = text; }
export function lobbySlots(mode, players, total) {
  const slots = $('lobby-slots'); slots.innerHTML = '';
  const mine = (players.find((x) => x && x.isPlayer) || {}).team; const crew = (t) => (mine === null || mine === undefined ? t : t === mine ? 0 : 1); // your side is always blue
  for (let i = 0; i < total; i++) {
    const p = players[i]; const d = document.createElement('div');
    if (!p) { d.className = 'lobby-slot empty'; d.textContent = 'searching...'; }
    else { d.className = `lobby-slot ${mode.teams ? 't' + crew(p.team) : ''} ${p.isPlayer ? 'you' : ''}`; d.innerHTML = `<span>${p.name}</span><span class="lvl">LVL ${p.level ?? '-'}</span><span class="ping">${p.ping ?? 0}ms</span>`; }
    slots.appendChild(d);
  }
}

// ---------------- loadout selector (pre-game) ----------------
export const TIER_COLORS = { starter: '#7cd3ff', medium: '#ffd166', powerful: '#ff7a1a' };
export { wIcon, eIcon };
export function showLoadoutSelector(mapId, current, onPick, onReady, opts = {}) {
  show('screen-loadout');
  const list = $('loadout-list'); const detail = $('loadout-detail'); const sp = $('streak-pick');
  const streaks = streaksForMap(mapId); const save = getSave();
  const picks = current.streaks || save.lastStreaks?.[mapId] || [streaks.starter[0].id, streaks.medium[0].id, streaks.powerful[0].id];
  let sel = current.loadoutId || 'runner';
  const render = () => {
    $('loadout-title').textContent = opts.gunGame ? 'GUN GAME' : 'SELECT LOADOUT';
    if (opts.gunGame) {
      // no loadouts in gun game: show the ladder everyone climbs, keep the streak picks
      list.innerHTML = `<div class="gg-intro"><div class="gg-k">NO LOADOUTS</div><div class="gg-t">Everyone starts with the same pistol and no equipment. Every kill hands you the next gun on the ladder.</div><div class="gg-start"><img src="${wIcon(WEAPONS[GUN_GAME_ORDER[0]])}" alt=""><span>YOU START WITH</span><b>${WEAPONS[GUN_GAME_ORDER[0]].name}</b></div></div>`;
      detail.innerHTML = `<div class="lo-head-row"><h3>THE LADDER</h3><div class="desc">${GUN_GAME_ORDER.length} guns. First kill with the last one wins.</div></div><div class="gg-ladder">${GUN_GAME_ORDER.map((id, i) => `<div class="gg-step ${i === 0 ? 'start' : ''} ${i === GUN_GAME_ORDER.length - 1 ? 'final' : ''}"><b>${i + 1}</b><img src="${wIcon(WEAPONS[id])}" alt=""><span>${WEAPONS[id].name}</span></div>`).join('')}</div>`;
      renderStreaks(); return;
    }
    list.innerHTML = '';
    for (const lo of allLoadouts()) {
      const d = document.createElement('div'); d.className = `lo-item ${lo.custom ? 'custom' : ''} ${lo.empty ? 'empty' : ''} ${lo.id === sel ? 'on' : ''}`;
      const r = lo.empty ? null : resolveLoadout(lo);
      d.innerHTML = `${r ? `<img class="lo-ico" src="${wIcon(r.primary)}" alt="">` : '<div class="lo-ico lo-ico-empty">+</div>'}<div><div class="lo-name">${lo.name}</div><div class="lo-sub">${lo.empty ? 'not configured' : `${r.primary.name} · ${r.secondary.name}`}</div></div>`;
      if (!lo.empty) d.onclick = () => { sel = lo.id; sfx('click'); render(); emit(); };
      list.appendChild(d);
    }
    const lo = allLoadouts().find((l) => l.id === sel) || STOCK_LOADOUTS[0]; const r = resolveLoadout(lo);
    const bar = (label, v) => `<div class="stat-bar"><span>${label}</span><div><i style="width:${Math.round(v * 100)}%"></i></div></div>`;
    const st = weaponStats(r.primary), st2 = weaponStats(r.secondary);
    detail.innerHTML = `<div class="lo-head-row"><h3>${lo.name}</h3><div class="desc">${lo.desc || 'Custom loadout.'}</div></div>
      <div class="lo-cards">
        <div class="lo-card primary"><span class="lo-k">PRIMARY</span><img src="${wIcon(r.primary)}" alt=""><div class="lo-card-name">${r.primary.name}</div><div class="lo-card-type">${r.primary.type.toUpperCase()} · ${r.primary.mag} RND</div><div class="stat-bars">${bar('DMG', st.damage)}${bar('RATE', st.rate)}${bar('RANGE', st.range)}${bar('ACC', st.accuracy)}${bar('MOB', st.mobility)}</div></div>
        <div class="lo-card secondary"><span class="lo-k">SECONDARY</span><img src="${wIcon(r.secondary)}" alt=""><div class="lo-card-name">${r.secondary.name}</div><div class="lo-card-type">${r.secondary.type.toUpperCase()} · ${r.secondary.mag} RND</div><div class="stat-bars small">${bar('DMG', st2.damage)}${bar('RATE', st2.rate)}${bar('RANGE', st2.range)}</div></div>
        <div class="lo-card eq"><span class="lo-k">TACTICAL</span><img src="${eIcon(r.tactical)}" alt=""><div class="lo-card-name">${r.tactical.name}</div><div class="lo-card-type">${r.tactical.passive ? 'PASSIVE' : 'x' + r.tactical.count}</div><div class="lo-card-desc">${r.tactical.desc}</div></div>
        <div class="lo-card eq"><span class="lo-k">LETHAL</span><img src="${eIcon(r.lethal)}" alt=""><div class="lo-card-name">${r.lethal.name}</div><div class="lo-card-type">x${r.lethal.count}</div><div class="lo-card-desc">${r.lethal.desc}</div></div>
      </div>`;
    renderStreaks();
  };
  const renderStreaks = () => {
    sp.innerHTML = '';
    [['STARTER', streaks.starter, 0, 'starter'], ['MEDIUM', streaks.medium, 1, 'medium'], ['POWERFUL', streaks.powerful, 2, 'powerful']].forEach(([title, arr, i, tier]) => {
      const t = document.createElement('div'); t.className = 'streak-tier'; t.innerHTML = `<h4>${title}</h4><div class="st-row"></div>`; const row = t.querySelector('.st-row');
      for (const s of arr) { const o = document.createElement('div'); o.className = `st-tile ${picks[i] === s.id ? 'on' : ''}`; o.title = s.desc; o.innerHTML = `<img src="${streakIcon(s.effect, picks[i] === s.id ? TIER_COLORS[tier] : '#d8d8e0')}" alt=""><span class="st-name">${s.name}</span><b class="st-cost">${s.cost}</b>`; o.onclick = () => { picks[i] = s.id; sfx('click'); render(); emit(); }; row.appendChild(o); }
      const cur = arr.find((x) => x.id === picks[i]); const dd = document.createElement('div'); dd.className = 'st-desc'; dd.textContent = cur ? `${cur.name} — ${cur.desc}` : ''; t.appendChild(dd);
      sp.appendChild(t);
    });
  };
  const emit = () => { save.lastStreaks = save.lastStreaks || {}; save.lastStreaks[mapId] = picks.slice(); save.lastLoadout = sel; persist(); onPick({ loadoutId: sel, streaks: picks.slice() }); };
  render(); emit();
  $('loadout-ready').onclick = () => { sfx('ui'); hide('screen-loadout'); onReady(); };
}
export function loadoutTimer(t) { $('loadout-timer').textContent = t > 0 ? `MATCH STARTS IN ${Math.ceil(t)}` : 'MATCH LIVE'; }
export function hideLoadoutSelector() { hide('screen-loadout'); }

// ---------------- scoreboard ----------------
export function renderScoreboard(match, final = false) {
  const sb = $('scoreboard'); const m = match; const p = m.player;
  // ranked modes: what each place pays this match (multiples of your stake)
  const pays = !m.mode.teams && m.purse ? (i) => `<td class="num pays">${multText((m.purse.places[i] || { amount: 0 }).amount, m.purse.stake)}</td>` : () => '';
  const row = (a, i) => `<tr class="${a.isPlayer ? 'me' : ''}"><td>${i + 1}</td><td>${a.name}</td><td class="num">${a.score}</td><td class="num">${m.mode.id === 'gungame' ? a.gunGameIndex : a.kills}</td><td class="num">${a.deaths}</td><td class="num">${a.assists}</td>${pays(i)}</tr>`;
  const head = `<tr><th>#</th><th>PLAYER</th><th>SCORE</th><th>${m.mode.id === 'gungame' ? 'GUN' : 'KILLS'}</th><th>DEATHS</th><th>ASSISTS</th>${!m.mode.teams && m.purse ? '<th>PAYS</th>' : ''}</tr>`;
  const rank = final ? m.ranking() : m.liveRanking();
  const tp = m.mode.teams && m.purse ? ` · WIN PAYS ${multText(m.purse.prices.win.amount, m.purse.stake)} · LOSS PAYS ${multText(m.purse.prices.loss.amount, m.purse.stake)}` : '';
  let html = `<div class="sb-title"><span>${m.mode.name} — ${m.map.def.name.toUpperCase()}${tp}</span><span>${final ? 'FINAL' : ''}</span></div>`;
  if (m.mode.teams) html += `<div class="sb-teams">${[0, 1].map((c) => { const t = p ? (c === 0 ? p.team : 1 - p.team) : c; return `<div class="sb-team t${c}"><h3>${c === 0 ? 'BLUE CREW' : 'RED CREW'} — ${m.teamScore[t]}</h3><table class="sb">${head}${rank.filter((a) => a.team === t).map(row).join('')}</table></div>`; }).join('')}</div>`;
  else html += `<table class="sb">${head}${rank.map(row).join('')}</table>`;
  if (!final) html += `<div style="margin-top:10px;text-align:right"><button class="pill" id="sb-quit">QUIT MATCH</button></div>`;
  sb.innerHTML = html; return sb;
}
export function showScoreboard(match, onQuit) { renderScoreboard(match); show('screen-scoreboard'); const q = $('sb-quit'); if (q) q.onclick = onQuit; }
export function hideScoreboard() { hide('screen-scoreboard'); }

// ---------------- results ----------------
let podium = null;
export function showResults(result, match, onAgain, onMenu) {
  hideAll(); show('screen-results');
  const t = $('results-title'); t.className = 'results-title ' + (result.win ? 'win' : result.draw ? 'draw' : 'lose');
  t.textContent = match.mode.teams ? (result.win ? 'VICTORY' : result.draw ? 'DRAW' : 'DEFEAT') : (result.place === 1 ? 'WINNER' : `#${result.place} PLACE`);
  const p = match.player, p2 = match.player2;
  $('results-sub').textContent = p2 ? `${match.mode.name} · ${match.map.def.name.toUpperCase()} · P1 ${p.kills}/${p.deaths}${result.places ? ` (#${result.places[0]})` : ''} · P2 ${p2.kills}/${p2.deaths}${result.places ? ` (#${result.places[1]})` : ''}`
    : `${match.mode.name} · ${match.map.def.name.toUpperCase()} · ${p.kills} KILLS / ${p.deaths} DEATHS · BEST STREAK ${p.bestStreak}`;
  $('results-board').innerHTML = renderScoreboard(match, true).innerHTML;
  $('results-bet').innerHTML = '';
  podium = podium || new Podium($('results-podium')); podium.show(match);
  $('results-again').onclick = () => { if ($('results-again').disabled) return; podium.hide(); sfx('ui'); onAgain(); };
  $('results-menu').onclick = () => { if ($('results-menu').disabled) return; podium.hide(); sfx('ui'); onMenu(); };
}
/** The payout block of the results card (the prize, then whether it has been paid). */
export function resultsPayout(html, onRetry = null) {
  $('results-bet').innerHTML = html;
  const r = $('results-retry'); if (r && onRetry) r.onclick = () => { sfx('click'); onRetry(); };
}
/** Leaving the results waits for the win to be paid. */
export function resultsLock(locked) { $('results-again').disabled = locked; $('results-menu').disabled = locked; }

// ---------------- dialogs ----------------
export function closeDialog() { hide('screen-dialog'); }
export function openDialog(title, bodyHtml, onClose) { show('screen-dialog'); $('dialog-title').textContent = title; $('dialog-body').innerHTML = bodyHtml; $('dialog-close').onclick = () => { sfx('click'); closeDialog(); onClose && onClose(); }; }

/** Control reference rows: 'kb' (keyboard & mouse), 'pad' (controller, glyphs for padType), 'p2' (player 2 keys). */
export function controlRows(kind, padType = 'xbox') {
  const kbRows = [['Move', '<kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd>'], ['Look / Fire / ADS', 'Mouse · <kbd>LMB</kbd> · <kbd>RMB</kbd>'], ['Sprint', '<kbd>SHIFT</kbd>'], ['Jump', '<kbd>SPACE</kbd>'], ['Duck', '<kbd>C</kbd> or <kbd>CTRL</kbd>'], ['Prone', 'Double-tap <kbd>C</kbd>'], ['Slide', '<kbd>C</kbd> while sprinting'], ['Peek left / right', '<kbd>Q</kbd> / <kbd>E</kbd>'], ['Switch weapon', '<kbd>1</kbd> <kbd>2</kbd> or scroll / <kbd>V</kbd>'], ['Reload', '<kbd>R</kbd>'], ['Lethal / Tactical', '<kbd>G</kbd> / <kbd>F</kbd>'], ['Score streaks', '<kbd>3</kbd> <kbd>4</kbd> <kbd>5</kbd>'], ['Scoreboard', 'hold <kbd>TAB</kbd>'], ['Loadout (pre-game)', '<kbd>L</kbd>'], ['Pause / release mouse', '<kbd>ESC</kbd>']];
  const t = padType; const g = (n) => btn(t, n);
  const padRows = [['Move', 'Left stick'], ['Look', 'Right stick'], ['Fire', g('RT')], ['Aim down sights', g('LT')], ['Sprint', `Click ${g('LS')}`], ['Jump', g('A')], ['Duck', g('B')], ['Prone', `Double-tap ${g('B')}`], ['Slide', `${g('B')} while sprinting`], ['Reload', g('X')], ['Switch weapon', g('Y')], ['Lethal / Tactical', `${g('RB')} / ${g('LB')}`], ['Peek', `Hold ${g('RS')} (left stick picks the side)`], ['Score streaks', 'D-pad ◀ ▲ ▶'], ['Loadout (pre-game)', 'D-pad ▼'], ['Scoreboard', `Hold ${g('BACK')}`], ['Pause', g('START')], ['Menus', `D-pad or left stick, ${g('A')} select, ${g('B')} back`]];
  return kind === 'pad' ? padRows : kind === 'p2' ? P2_KEY_ROWS : kbRows;
}
export function openControls(mobile, onClose, input = null) {
  const touchRows = [['Move', 'Left joystick (push to the edge to sprint)'], ['Look', 'Drag anywhere on the right half'], ['Fire', 'Red button (drag it to aim while firing)'], ['ADS', 'ADS button (toggle)'], ['Jump / Duck / Peek', 'Buttons above fire'], ['Prone / Slide', 'Double-tap DUCK to go prone · DUCK while running to slide'], ['Swap / Reload', 'Small buttons'], ['Lethal / Tactical', 'LETHAL and TAC buttons'], ['Score streaks', 'Tap the streak icons bottom-left'], ['Scoreboard', 'SCORE button at the top']];
  const kbRows = controlRows('kb'), padRows = controlRows('pad', input ? input.padType : 'xbox');
  const tabs = [[mobile ? 'TOUCH' : 'KEYBOARD & MOUSE', mobile ? touchRows : kbRows], ['CONTROLLER', padRows]];
  let cur = input && input.padActive ? 1 : 0;
  const render = () => {
    $('dialog-body').innerHTML = `<div class="ctl-tabs">${tabs.map((tb, i) => `<button class="ctl-tab ${i === cur ? 'on' : ''}" data-i="${i}">${tb[0]}</button>`).join('')}</div>${cur === 1 ? '<div class="ctl-note">PS5 DualSense and Xbox controllers supported. Plug in or pair, then press any button.</div>' : ''}<table class="controls-table">${tabs[cur][1].map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>`;
    $('dialog-body').querySelectorAll('.ctl-tab').forEach((b) => { b.onclick = () => { cur = +b.dataset.i; sfx('click'); render(); }; });
  };
  openDialog('CONTROLS', '', onClose); render();
}
export function openSettings(settings, apply) {
  const s = settings;
  const html = `
    <div class="setting"><label>Player name<small>Shown on the scoreboard</small></label><input type="text" id="st-name" maxlength="14" value="${s.name || ''}" placeholder="YOU"></div>
    <div class="setting"><label>Mouse sensitivity<small>${s.sensitivity.toFixed(2)}</small></label><input type="range" id="st-sens" min="0.2" max="3" step="0.05" value="${s.sensitivity}"></div>
    <div class="setting"><label>Touch sensitivity<small>${s.touchSensitivity.toFixed(2)}</small></label><input type="range" id="st-tsens" min="0.3" max="3" step="0.05" value="${s.touchSensitivity}"></div>
    <div class="setting"><label>Controller sensitivity<small>${(s.padSensitivity ?? 1).toFixed(2)}</small></label><input type="range" id="st-psens" min="0.3" max="2.5" step="0.05" value="${s.padSensitivity ?? 1}"></div>
    <div class="setting"><label>Aim assist<small>Controller only</small></label><div class="toggle" id="st-aa"><button class="${s.aimAssist !== false ? 'on' : ''}" data-v="1">ON</button><button class="${s.aimAssist === false ? 'on' : ''}" data-v="0">OFF</button></div></div>
    <div class="setting"><label>Controller vibration</label><div class="toggle" id="st-vib"><button class="${s.vibration !== false ? 'on' : ''}" data-v="1">ON</button><button class="${s.vibration === false ? 'on' : ''}" data-v="0">OFF</button></div></div>
    <div class="setting"><label>Field of view<small>${s.fov}</small></label><input type="range" id="st-fov" min="60" max="100" step="1" value="${s.fov}"></div>
    <div class="setting"><label>Volume</label><input type="range" id="st-vol" min="0" max="1" step="0.05" value="${s.volume}"></div>
    <div class="setting"><label>Invert look</label><div class="toggle" id="st-inv"><button class="${!s.invertY ? 'on' : ''}" data-v="0">OFF</button><button class="${s.invertY ? 'on' : ''}" data-v="1">ON</button></div></div>
    <div class="setting"><label>ADS</label><div class="toggle" id="st-ads"><button class="${s.adsHold ? 'on' : ''}" data-v="1">HOLD</button><button class="${!s.adsHold ? 'on' : ''}" data-v="0">TOGGLE</button></div></div>
    <div class="setting"><label>Graphics quality<small>Lower this if the game stutters</small></label><select id="st-q"><option value="low" ${s.quality === 'low' ? 'selected' : ''}>LOW</option><option value="medium" ${s.quality === 'medium' ? 'selected' : ''}>MEDIUM</option><option value="high" ${s.quality === 'high' ? 'selected' : ''}>HIGH</option></select></div>`;
  openDialog('SETTINGS', html, () => apply(s));
  const b = $('dialog-body');
  b.querySelector('#st-name').oninput = (e) => { s.name = e.target.value.trim().slice(0, 14) || null; };
  b.querySelector('#st-sens').oninput = (e) => { s.sensitivity = +e.target.value; e.target.previousElementSibling.querySelector('small').textContent = s.sensitivity.toFixed(2); };
  b.querySelector('#st-tsens').oninput = (e) => { s.touchSensitivity = +e.target.value; e.target.previousElementSibling.querySelector('small').textContent = s.touchSensitivity.toFixed(2); };
  b.querySelector('#st-psens').oninput = (e) => { s.padSensitivity = +e.target.value; e.target.previousElementSibling.querySelector('small').textContent = s.padSensitivity.toFixed(2); apply(s); };
  b.querySelector('#st-fov').oninput = (e) => { s.fov = +e.target.value; e.target.previousElementSibling.querySelector('small').textContent = s.fov; };
  b.querySelector('#st-vol').oninput = (e) => { s.volume = +e.target.value; apply(s); };
  b.querySelector('#st-q').onchange = (e) => { s.quality = e.target.value; apply(s); };
  for (const [id, key] of [['st-inv', 'invertY'], ['st-ads', 'adsHold'], ['st-aa', 'aimAssist'], ['st-vib', 'vibration']]) b.querySelector('#' + id).querySelectorAll('button').forEach((btn) => { btn.onclick = () => { s[key] = btn.dataset.v === '1'; btn.parentElement.querySelectorAll('button').forEach((x) => x.classList.remove('on')); btn.classList.add('on'); apply(s); }; });
}
export function openLoadoutEditor() {
  const save = getSave(); let slot = 0;
  const render = () => {
    const c = save.custom[slot] || { name: `CUSTOM ${slot + 1}`, primary: 'stick', secondary: 'nine', tactical: 'flashbang', lethal: 'frag' };
    const opts = (arr, cur, label) => arr.map((w) => `<option value="${w.id}" ${w.id === cur ? 'selected' : ''}>${w.name} — ${w.desc}</option>`).join('');
    $('dialog-body').innerHTML = `<div class="editor"><div class="ed-list">${[0, 1, 2].map((i) => `<div class="lo-item ${i === slot ? 'on' : ''} ${!save.custom[i] ? 'empty' : ''}" data-i="${i}"><div class="lo-name">${save.custom[i]?.name || 'CUSTOM ' + (i + 1)}</div><div class="lo-sub">${save.custom[i] ? WEAPONS[save.custom[i].primary].name + ' · ' + WEAPONS[save.custom[i].secondary].name : 'empty'}</div></div>`).join('')}</div>
      <div class="ed-form">
        <div class="slot-row"><span class="slot-k">NAME</span><input type="text" id="ed-name" maxlength="14" value="${c.name}"></div>
        <div class="slot-row"><span class="slot-k">PRIMARY</span><select id="ed-primary">${opts(PRIMARIES, c.primary)}</select></div>
        <div class="slot-row"><span class="slot-k">SECONDARY</span><select id="ed-secondary">${opts(SECONDARIES, c.secondary)}</select></div>
        <div class="slot-row"><span class="slot-k">TACTICAL</span><select id="ed-tactical">${opts(Object.values(TACTICALS), c.tactical)}</select></div>
        <div class="slot-row"><span class="slot-k">LETHAL</span><select id="ed-lethal">${opts(Object.values(LETHALS), c.lethal)}</select></div>
        <div class="ed-preview"><img id="ed-pv-primary" src="${wIcon(WEAPONS[c.primary])}" alt=""><img id="ed-pv-secondary" src="${wIcon(WEAPONS[c.secondary])}" alt=""><img id="ed-pv-tactical" class="sm" src="${eIcon(TACTICALS[c.tactical])}" alt=""><img id="ed-pv-lethal" class="sm" src="${eIcon(LETHALS[c.lethal])}" alt=""></div>
        <div class="ed-actions"><button class="big-btn" id="ed-save" style="padding:10px 24px;font-size:18px">SAVE</button><button class="pill" id="ed-clear">CLEAR</button></div></div></div>`;
    const b = $('dialog-body');
    b.querySelectorAll('.ed-list .lo-item').forEach((d) => { d.onclick = () => { slot = +d.dataset.i; sfx('click'); render(); }; });
    b.querySelector('#ed-primary').onchange = (e) => { b.querySelector('#ed-pv-primary').src = wIcon(WEAPONS[e.target.value]); };
    b.querySelector('#ed-secondary').onchange = (e) => { b.querySelector('#ed-pv-secondary').src = wIcon(WEAPONS[e.target.value]); };
    b.querySelector('#ed-tactical').onchange = (e) => { b.querySelector('#ed-pv-tactical').src = eIcon(TACTICALS[e.target.value]); };
    b.querySelector('#ed-lethal').onchange = (e) => { b.querySelector('#ed-pv-lethal').src = eIcon(LETHALS[e.target.value]); };
    b.querySelector('#ed-save').onclick = () => { save.custom[slot] = { name: (b.querySelector('#ed-name').value.trim() || `CUSTOM ${slot + 1}`).toUpperCase().slice(0, 14), primary: b.querySelector('#ed-primary').value, secondary: b.querySelector('#ed-secondary').value, tactical: b.querySelector('#ed-tactical').value, lethal: b.querySelector('#ed-lethal').value, desc: 'Custom loadout.' }; persist(); sfx('ui'); render(); };
    b.querySelector('#ed-clear').onclick = () => { save.custom[slot] = null; persist(); sfx('click'); render(); };
  };
  openDialog('CUSTOM LOADOUTS', ''); render();
}
