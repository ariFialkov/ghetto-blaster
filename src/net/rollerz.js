// The game's only door to money: the Rollerz SDK (window.RollerzSDK) and the Ragency engine (window.ragency), both
// loaded by script tags in index.html from the environment set at build time (VITE_ROLLERZ_URL).
//
// Every match is one Single Shot round on the "ragency" preset:
//   connect()  init -> openGame -> setPreset('ragency')            (once per page load)
//   play(stake)  -> the round: its exact win and the band it landed in (the stake leaves the balance here)
//   show(...)    -> ragency.updateWin whenever what the game shows of the payout changes
//   report(...)  -> ragency.reportResult once the result has been played out on screen
//   collect()    -> pays the win and closes the round (safe to retry)
// Nothing here decides an outcome: the server does. The game only plays the decided round out.
import { formatAmount, createDevPanel } from '@rollerz/framework';

const PRESET = 'ragency';
const CHOICE = 'shot';
const PENDING_KEY = 'gb.rollerz.pending'; // a round played but not yet collected (page reloaded mid-match)
export const SESSION_END_CODES = ['SESSION_EXPIRED', 'PLAYER_UNAUTHORIZED', 'SERVER_UNAUTHORIZED', 'LAUNCH_CREDENTIAL_MISSING'];
const STOP_CODES = [...SESSION_END_CODES, 'BLOCKED_TERRITORY', 'LAUNCH_KEY_IN_USE', 'RECOVER_REQUIRED'];

const store = {
  get() { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null'); } catch (e) { return null; } },
  set(v) { try { if (v) localStorage.setItem(PENDING_KEY, JSON.stringify(v)); else localStorage.removeItem(PENDING_KEY); } catch (e) { /* storage off: nothing to recover later */ } },
};

class Bank {
  constructor() {
    this.status = 'idle'; // idle | connecting | ready | error
    this.session = null; this.currency = null; this.balance = null; this.error = null;
    this.round = null; this.devPanel = null; this.listeners = new Set(); this._inited = false; this._connecting = null; this.roundIndex = 0;
  }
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
      if (!this._inited) {
        await sdk.init({
          engineId: sdk.Engines.SINGLE_SHOT,
          enableLogging: !!import.meta.env.DEV,
          platformEvents: {
            MUTE_CHANGED: (msg) => hooks.onMute && hooks.onMute(!!(msg && msg.payload && msg.payload.muted)),
            GAME_CLOSE_REQUESTED: () => hooks.onClose && hooks.onClose(), // the SDK closes the session itself
          },
        });
        this._inited = true;
        if (this.ragency && import.meta.env.DEV) this.ragency.setLogging(true);
      }
      const session = await sdk.openGame();
      if (!session.presets || !session.presets[PRESET]) return this._fail({ code: 'PRESET_MISSING', message: 'This game server does not offer the match odds this game plays. Please report it.' });
      await this._recover(session); // a round left open (page reloaded mid-match): pay it first, nothing else plays until it is
      if ((sdk.getSession() || session).preset !== PRESET) await sdk.setPreset(PRESET);
      if (!sdk.getChoices().includes(CHOICE)) return this._fail({ code: 'CHOICE_MISSING', message: 'This game server does not offer the match this game plays. Please report it.' });
      this.session = sdk.getSession() || session; this.currency = this.session.currency;
      if (this.balance === null || !this.recovered) this.balance = this.session.balance;
      // test outcomes: only where the server allows them (testing, demo launches); never in production
      if (!this.devPanel) { try { const { cheats } = await sdk.getCheats(); this.devPanel = createDevPanel({ cheats, position: 'bottom-left' }); } catch (e) { this.devPanel = null; } }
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
    const pending = store.get();
    const roundId = (session.resume && session.resume.roundId) || (pending && pending.roundId);
    if (!roundId) return;
    try {
      const c = await this.sdk.collect(roundId);
      this.balance = c.balance; this.recovered = { amount: c.result ? c.result.totalWinAmount : null };
      this.sdk.log('info', 'round_recovered', { round_id: roundId });
    } catch (e) {
      if (session.resume && session.resume.roundId) throw e; // the server still has it open: say so rather than play on
    }
    store.set(null);
  }

  // ---------------- amounts ----------------
  format(amount) { return this.currency && Number.isFinite(amount) ? formatAmount(amount, this.currency) : '—'; }
  stakes() { return this.ready ? this.sdk.getPlayAmounts({ choice: CHOICE }) : []; }
  defaultStake() { const c = this.session && this.session.choices && this.session.choices.find((x) => x.choice === CHOICE); return c ? c.defaultPlayAmount : this.stakes()[0]; }
  /** The ladder of the preset in force (multiples, lowest band first). */
  ladder() { const p = this.session && this.session.presets && this.session.presets[PRESET]; return p && p.payouts ? p.payouts.slice() : null; }

  // ---------------- a round ----------------
  /** Place the stake: one Single Shot round. Resolves with the decided round. */
  async play(stake) {
    if (!this.ready) throw Object.assign(new Error('Not connected to the game server.'), { code: 'NOT_READY' });
    if (this.round && !this.round.collected) throw Object.assign(new Error('Finish the current match first.'), { code: 'ROUND_OPEN' });
    const cheat = this.devPanel ? this.devPanel.getCheat(CHOICE) : undefined;
    const r = await this.sdk.play(stake, cheat ? { choice: CHOICE, cheat } : { choice: CHOICE });
    const d = r.data || {};
    const round = {
      roundId: r.roundId, stake: r.playAmount, win: r.totalWinAmount, band: d.band, payout: d.payout, multiple: d.multiple,
      ladder: d.params && d.params.payouts, probs: d.params && d.params.probabilities, cheat: cheat || null, collected: false, shown: null,
    };
    if (!Number.isInteger(round.band) || !Number.isFinite(round.win)) throw Object.assign(new Error('The game server sent a round this game cannot play.'), { code: 'BAD_ROUND' });
    this.round = round; this.roundIndex++; this.balance = r.balance;
    store.set({ roundId: round.roundId });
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
