// The game's only door to money: the Rollerz SDK (window.RollerzSDK) and the Ragency engine (window.ragency), both
// loaded by script tags in index.html from the environment set at build time (VITE_ROLLERZ_URL).
//
// Every match is one round of a math engine, picked by the mode:
//   Free For All, Gun Game: Single Shot on the "ragency" preset (the round lands in one band of a payout ladder)
//   Team Deathmatch:        Pick One on the "coin" preset (the player backs their crew: it wins, paying the odds, or not)
// The SDK plays one engine per page load (init can't be called twice), so moving between the two reloads the page.
//   connect()  init -> openGame -> setPreset(...)                  (once per page load)
//   play(stake, choice) -> the decided round and its exact win (the stake leaves the balance here)
//   show(...)    -> ragency.updateWin whenever what the game shows of the payout changes
//   report(...)  -> ragency.reportResult once the result has been played out on screen
//   collect()    -> pays the win and closes the round (safe to retry)
// Nothing here decides an outcome: the server does. The game only plays the decided round out.
import { formatAmount, createDevPanel } from '@rollerz/framework';

/** The engines this game plays. choice: what a round is played with by default (Pick One: the crew backed). */
export const ENGINES = {
  single: { id: 'SINGLE_SHOT', preset: 'ragency', choice: 'shot', choices: ['shot'] },
  pick: { id: 'PICK_ONE', preset: 'coin', choice: 'option1', choices: ['option1', 'option2'] },
};
/** The engine a mode's matches are played with. */
export const engineFor = (mode) => (mode && mode.teams ? 'pick' : 'single');
const ENGINE_KEY = 'gb.rollerz.engine'; // the engine of the last session, so a plain reload opens the same one
const PENDING_KEY = 'gb.rollerz.pending'; // a round played but not yet collected (page reloaded mid-match)
export const SESSION_END_CODES = ['SESSION_EXPIRED', 'PLAYER_UNAUTHORIZED', 'SERVER_UNAUTHORIZED', 'LAUNCH_CREDENTIAL_MISSING'];
const STOP_CODES = [...SESSION_END_CODES, 'BLOCKED_TERRITORY', 'LAUNCH_KEY_IN_USE', 'RECOVER_REQUIRED'];

const store = {
  get() { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null'); } catch (e) { return null; } },
  set(v) { try { if (v) localStorage.setItem(PENDING_KEY, JSON.stringify(v)); else localStorage.removeItem(PENDING_KEY); } catch (e) { /* storage off: nothing to recover later */ } },
};
const remember = { get() { try { return localStorage.getItem(ENGINE_KEY); } catch (e) { return null; } }, set(v) { try { localStorage.setItem(ENGINE_KEY, v); } catch (e) { /* no memory: the default engine */ } } };
/** The engine to open on this page load: the one an unsettled round was played on (it can only be settled there),
 *  else the one the mode asked for (wanted), else the last one used. */
export function startEngine(wanted) {
  const pending = store.get();
  if (pending && pending.roundId) return ENGINES[pending.engine] ? pending.engine : 'single'; // older records: Single Shot
  if (ENGINES[wanted]) return wanted;
  const last = remember.get(); return ENGINES[last] ? last : 'single';
}

class Bank {
  constructor() {
    this.status = 'idle'; // idle | connecting | ready | error
    this.session = null; this.currency = null; this.balance = null; this.error = null;
    this.round = null; this.devPanel = null; this.listeners = new Set(); this._inited = false; this._connecting = null; this.roundIndex = 0;
    this.engine = 'single'; this.locked = false; // locked: init has been called, so this page load keeps its engine
  }
  get cfg() { return ENGINES[this.engine]; }
  /** Pick the engine before the first connect. Returns false once the page load is tied to an engine. */
  useEngine(key) { if (!ENGINES[key]) return false; if (key === this.engine) return true; if (this.locked) return false; this.engine = key; return true; }
  /** Whether a mode can be played on this page load (else it needs a reload into its engine). */
  plays(mode) { return engineFor(mode) === this.engine; }
  /** A round of an earlier page load that is still waiting to be settled. */
  get unsettled() { const p = store.get(); return !!(p && p.roundId); }
  get sdk() { return window.RollerzSDK; }
  get ragency() { return window.ragency; }
  get ready() { return this.status === 'ready'; }
  /** Called with the bank on every change (status, balance, round). Returns an unsubscribe. */
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit() { for (const fn of this.listeners) { try { fn(this); } catch (e) { console.error(e); } } }

  // ---------------- session ----------------
  /** Opens the session (again after a failure). hooks: { onMute(muted), onClose() } */
  connect(hooks = {}) {
    if (this.ready) return Promise.resolve(this.session);
    if (this._connecting) return this._connecting;
    this._connecting = this._connect(hooks).finally(() => { this._connecting = null; });
    return this._connecting;
  }
  async _connect(hooks) {
    const sdk = this.sdk;
    this.status = 'connecting'; this.error = null; this._emit();
    if (!sdk) return this._fail({ code: 'SDK_MISSING', message: "Can't reach the game server. Check your connection and try again." });
    try {
      const cfg = this.cfg;
      if (!this._inited) {
        this.locked = true;
        await sdk.init({
          engineId: sdk.Engines[cfg.id],
          enableLogging: !!import.meta.env.DEV,
          platformEvents: {
            MUTE_CHANGED: (msg) => hooks.onMute && hooks.onMute(!!(msg && msg.payload && msg.payload.muted)),
            GAME_CLOSE_REQUESTED: () => hooks.onClose && hooks.onClose(), // the SDK closes the session itself
          },
        });
        this._inited = true; remember.set(this.engine);
        if (this.ragency && import.meta.env.DEV) this.ragency.setLogging(true);
      }
      const session = await sdk.openGame();
      if (!session.presets || !session.presets[cfg.preset]) return this._fail({ code: 'PRESET_MISSING', message: 'This game server does not offer the match odds this game plays. Please report it.' });
      await this._recover(session); // a round left open (page reloaded mid-match): pay it first, nothing else plays until it is
      if ((sdk.getSession() || session).preset !== cfg.preset) await sdk.setPreset(cfg.preset);
      if (!cfg.choices.every((c) => sdk.getChoices().includes(c))) return this._fail({ code: 'CHOICE_MISSING', message: 'This game server does not offer the match this game plays. Please report it.' });
      this.session = sdk.getSession() || session; this.currency = this.session.currency;
      if (this.balance === null || !this.recovered) this.balance = this.session.balance;
      // test outcomes: only where the server allows them (testing, demo launches); never in production
      // one list for the round's choice (Pick One: WIN / LOSE are for the crew backed, WINNER_n names the crew drawn)
      if (!this.devPanel) {
        try {
          const { cheats } = await sdk.getCheats(); const n = this.options();
          const list = (cheats && cheats[cfg.choice]) || null;
          this.devPanel = list ? createDevPanel({ cheats: { [cfg.choice]: list.filter((c) => !/^WINNER_(\d+)$/.test(c) || +c.slice(7) <= n) }, position: 'bottom-left' }) : null;
        } catch (e) { this.devPanel = null; }
      }
      this.status = 'ready'; this._emit();
      return this.session;
    } catch (err) {
      if (err && err.code === 'ROUND_OPEN') return this._fail({ code: 'ROUND_OPEN', message: 'Your last match is still being settled. Reload the game in a moment.' });
      return this._fail(this.errorInfo(err));
    }
  }
  _fail(info) { this.status = 'error'; this.error = info; this._emit(); throw Object.assign(new Error(info.message), info); }
  /** A round played on an earlier page load and never collected (the session names it in resume, this browser
   *  remembers it too): collect it now so its win is paid. Its match can't be played out any more. */
  async _recover(session) {
    let pending = store.get();
    if (pending && (pending.engine || 'single') !== this.engine) pending = null; // not this engine's: it can't be settled here
    const roundId = (session.resume && session.resume.roundId) || (pending && pending.roundId);
    if (!roundId) return;
    try {
      const c = await this.sdk.collect(roundId);
      this.balance = c.balance; this.recovered = { amount: c.result ? c.result.totalWinAmount : null };
      this.sdk.log('info', 'round_recovered', { round_id: roundId });
    } catch (e) {
      if (session.resume && session.resume.roundId) throw e; // the server still has it open: say so rather than play on
    }
    if (!store.get() || (store.get().engine || 'single') === this.engine) store.set(null);
  }

  // ---------------- amounts ----------------
  format(amount) { return this.currency && Number.isFinite(amount) ? formatAmount(amount, this.currency) : '—'; }
  stakes() { return this.ready ? this.sdk.getPlayAmounts({ choice: this.cfg.choice }) : []; }
  defaultStake() { const c = this.session && this.session.choices && this.session.choices.find((x) => x.choice === this.cfg.choice); return c ? c.defaultPlayAmount : this.stakes()[0]; }
  _preset() { return this.session && this.session.presets && this.session.presets[this.cfg.preset]; }
  /** Single Shot: the ladder of the preset in force (multiples, lowest band first). */
  ladder() { const p = this.engine === 'single' && this._preset(); return p && p.payouts ? p.payouts.slice() : null; }
  /** Pick One: how many options the preset draws from (coin: 2). */
  options() { const p = this.engine === 'pick' && this._preset(); return p && p.n ? p.n : 2; }
  /** Pick One: what a hit pays, as a multiple of the stake (the preset's return over its equally likely options),
   *  until a round has told us exactly. */
  odds() { if (this._odds) return this._odds; const p = this.engine === 'pick' && this._preset(); return p && p.n && p.rtp ? +(p.n * p.rtp).toFixed(4) : null; }

  // ---------------- a round ----------------
  /** Place the stake: one round of the page's engine. choice: Pick One, the option (crew) backed. Resolves with
   *  the decided round: Single Shot { band, payout, multiple, ladder, probs }, Pick One { hit, backed, winner, odds }. */
  async play(stake, choice) {
    if (!this.ready) throw Object.assign(new Error('Not connected to the game server.'), { code: 'NOT_READY' });
    if (this.round && !this.round.collected) throw Object.assign(new Error('Finish the current match first.'), { code: 'ROUND_OPEN' });
    const cfg = this.cfg; choice = cfg.choices.includes(choice) ? choice : cfg.choice;
    const cheat = this.devPanel ? this.devPanel.getCheat(cfg.choice) : undefined;
    const r = await this.sdk.play(stake, cheat ? { choice, cheat } : { choice });
    const d = r.data || {};
    const round = { engine: this.engine, roundId: r.roundId, stake: r.playAmount, win: r.totalWinAmount, choice, cheat: cheat || null, collected: false, shown: null };
    let ok = Number.isFinite(round.win);
    if (this.engine === 'pick') {
      Object.assign(round, { hit: d.hit, backed: d.backed, winner: d.winner, odds: d.odds });
      ok = ok && typeof d.hit === 'boolean' && Number.isInteger(d.winner) && Number.isFinite(d.odds) && (d.hit ? round.win > 0 : round.win === 0);
      if (Number.isFinite(d.odds)) this._odds = d.odds;
    } else {
      Object.assign(round, { band: d.band, payout: d.payout, multiple: d.multiple, ladder: d.params && d.params.payouts, probs: d.params && d.params.probabilities });
      ok = ok && Number.isInteger(d.band);
    }
    this.round = round; this.roundIndex++; this.balance = r.balance;
    store.set({ roundId: round.roundId, engine: this.engine });
    if (!ok) { // never leave it open: settle it as decided, then say so
      this.log('error', 'bad_round', { round_id: round.roundId, engine: this.engine });
      await this.collect(round).catch(() => {});
      throw Object.assign(new Error('The game server sent a round this game cannot play. It was settled straight away: check your balance.'), { code: 'BAD_ROUND' });
    }
    if (this.ragency) this.ragency.updateWin({ winAmount: 0 }); // a fresh payout readout for the new round
    this._emit();
    return round;
  }
  /** What the game shows of the payout right now (calling it every frame is fine: only changes go out). */
  show(round, winAmount, score) {
    if (!round || !this.ragency || round.collected) return;
    const key = `${winAmount}|${score}`; if (round.shown === key) return; round.shown = key;
    this.ragency.updateWin(score === undefined ? { roundId: round.roundId, winAmount } : { roundId: round.roundId, winAmount, score });
  }
  /** The result has been played out on screen: report it before collecting. */
  report(round, winAmount, score) {
    if (!round || round.reported) return null;
    round.reported = true;
    const out = this.ragency ? this.ragency.reportResult(score === undefined ? { roundId: round.roundId, winAmount } : { roundId: round.roundId, winAmount, score }) : null;
    if (out && !out.ok) { console.warn('[ragency] shown payout does not match the round', out); this.sdk.log('error', 'payout_mismatch', { round_id: round.roundId, shown: winAmount, expected: out.expected ? out.expected.winAmount : null }); }
    return out;
  }
  /** Pay the win and close the round. A failed collect leaves the round open: call it again. */
  async collect(round, score) {
    if (!round) return null;
    if (round.collected) return round.paid;
    if (!round._collecting) {
      round._collecting = this.sdk.collect(round.roundId).then((c) => {
        round.collected = true; round.paid = c.result ? c.result.totalWinAmount : round.win; this.balance = c.balance; store.set(null);
        try {
          this.sdk.log.score({ score: score || 0, playAmount: round.stake, winAmount: round.paid, roundId: round.roundId, roundIndex: this.roundIndex });
          this.sdk.log('info', 'round_collected', { round_id: round.roundId });
        } catch (e) { /* telemetry never blocks */ }
        this._emit();
        return round.paid;
      }).finally(() => { round._collecting = null; });
    }
    return round._collecting;
  }
  log(level, event, data) { try { if (this.sdk && this._inited) this.sdk.log(level, event, data); } catch (e) { /* fire and forget */ } }

  // ---------------- errors ----------------
  /** What to tell the player about a failed call, and whether the game can go on. */
  errorInfo(err) {
    const code = (err && err.code) || null;
    const info = { code, message: (err && err.message) || 'Something went wrong.', stop: STOP_CODES.includes(code), lobbyUrl: err && err.lobbyUrl, exitTarget: err && err.exitTarget };
    if (SESSION_END_CODES.includes(code)) info.message = 'Your session has ended. Relaunch the game from the lobby.';
    else if (code === 'LAUNCH_KEY_IN_USE') info.message = 'The game is already open in another window. Keep playing there.';
    else if (code === 'RECOVER_REQUIRED' || code === 'CLIENT_TIMEOUT') { info.message = 'The game server took too long to answer. Reload the game to continue.'; info.stop = true; }
    else if (code === 'BRIDGE_READY_TIMEOUT' || code === 'BRIDGE_NOT_READY' || code === 'OPEN_TIMEOUT') info.message = "Can't reach the game server. Check your connection and try again.";
    else if (code === 'PLAY_IN_PROGRESS') info.message = 'Still working on your last move. Try again in a moment.';
    else if (code === 'ENGINE_NOT_AVAILABLE') info.message = 'This game is not available on this server right now.';
    return info;
  }
  /** Back to the platform's lobby (session over), when the launch gave one. */
  exitToLobby(info) {
    const url = (info && info.lobbyUrl) || (this.sdk && this._inited && this.sdk.getSessionContext().lobbyUrl);
    if (!url) return false;
    const target = (info && info.exitTarget) || (this.sdk && this._inited && this.sdk.getSessionContext().exitTarget);
    window.open(url, target === 'parent' ? '_parent' : '_self'); return true;
  }
}

export const bank = new Bank();
