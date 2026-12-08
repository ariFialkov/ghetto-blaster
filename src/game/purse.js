// The purse: what each finish of a match pays, drawn fresh for every match from the round the SDK played.
//
// The Rollerz engine decides the round before the match starts, and the purse is built around it so the
// predetermined win is what one finish pays; the Director then steers the match to that finish:
//   - Free For All / Gun Game (Single Shot): the round lands in one band of the preset's ladder and pays an exact win
//     (stake x multiple). By placing: 1st pays big (2x and up), 2nd 1.2-1.5x, 3rd 1x, a few places below the podium
//     get something back (under 1x), the rest nothing.
//   - Team Deathmatch (Pick One): the player backs their crew at fixed odds and the round says whether it is drawn.
//     A WIN pays stake x odds, a LOSS (a draw counts as one, and the Director never lets it come to one) pays nothing.
// Every amount is a whole number in minor units, like every SDK amount. The finish the round landed on pays exactly
// the round's win; the other finishes pay their band's multiple with the same small spread the engine uses.

/** The ragency preset's ladder, lowest band first (the SDK's own copy, from the round's params, wins over this). */
export const RAGENCY_LADDER = [0, 0.25, 0.5, 0.8, 1, 1.2, 1.5, 2, 5, 10, 25, 49.98];
const RAGENCY_PROBS = [0.0622, 0.05, 0.12, 0.2356, 0.25, 0.17, 0.07, 0.03, 0.008, 0.003, 0.0008, 0.0004];

/** Which finish a band pays for, by the band's payout. */
export const tierOf = (payout) => (payout >= 2 ? 'first' : payout > 1 ? 'second' : payout === 1 ? 'third' : payout > 0 ? 'cons' : 'zero');

/** The ranges the lobby shows before the stake is placed (from the ladder the session plays). */
export function purseRanges(mode, { ladder = RAGENCY_LADDER, odds = null } = {}) {
  const x = (v) => `${+v.toFixed(2)}x`, of = (t) => ladder.filter((p) => tierOf(p) === t);
  const span = (a) => (!a.length ? '-' : a.length === 1 ? x(a[0]) : `${x(Math.min(...a))}-${x(Math.max(...a))}`);
  if (mode.teams) return [['WIN', odds ? x(odds) : '-'], ['LOSS', '0x']];
  return [['1ST', span(of('first'))], ['2ND', span(of('second'))], ['3RD', span(of('third'))], ['4TH+', span(of('cons').concat(of('zero')))]];
}

/**
 * Build the purse for a match.
 * round: the SDK's round, win = its totalWinAmount
 *   Single Shot (ranked modes): { stake, win, band, ladder?, probs? } (band = result.data.band)
 *   Pick One (Team Deathmatch): { stake, win, hit, odds }
 * n: everyone in the match, humans: 1 or 2 (split screen: the result is the better-placed player's)
 * rng: the match's RNG (anything with next())
 */
export function buildPurse({ round, mode, n, humans = 1, rng }) {
  if (mode.teams) {
    if (typeof round.hit !== 'boolean' || !(round.odds > 0)) throw new Error('purse: a team match needs a Pick One round');
    const playerWins = round.hit;
    // a hit pays the round's own win; a miss shows what the hit would have paid (the engine pays amount x odds)
    const win = { amount: playerWins ? round.win : Math.round(round.stake * round.odds) }, loss = { amount: playerWins ? 0 : round.win };
    return { kind: 'team', stake: round.stake, odds: round.odds, win: round.win, playerWins, prices: { win, loss }, force: { playerWins } };
  }
  const ladder = round.ladder && round.ladder.length ? round.ladder : RAGENCY_LADDER;
  const probs = round.probs && round.probs.length === ladder.length ? round.probs : ladder === RAGENCY_LADDER ? RAGENCY_PROBS : ladder.map(() => 1);
  const stake = round.stake, b = round.band, target = ladder[b];
  if (target === undefined) throw new Error(`band ${b} is not on the ladder`);
  const rand = () => rng.next();
  const pick = (idx) => { let tot = 0; for (const i of idx) tot += probs[i]; let x = rand() * tot; for (const i of idx) { x -= probs[i]; if (x <= 0) return i; } return idx[idx.length - 1]; };
  // a band's amount: the round's own win for the band it landed in, the band's payout with the engine's small spread otherwise
  const amountFor = (i, isTarget) => (isTarget ? round.win : ladder[i] === 0 ? 0 : Math.round(stake * ladder[i] * (1 + (rand() * 0.038 - 0.018))));
  const bandsOf = (t) => ladder.map((p, i) => [p, i]).filter(([p]) => tierOf(p) === t).map(([, i]) => i);


  // ranked: places 1..n
  const top = n - humans + 1; // split screen: the better-placed player can finish no lower than this
  const t = tierOf(target);
  const firstB = t === 'first' ? b : pick(bandsOf('first'));
  const secondB = t === 'second' ? b : pick(bandsOf('second'));
  const thirdB = t === 'third' ? b : pick(bandsOf('third'));
  // the places just under the podium that still get something back, highest first; at least the last place pays nothing
  const cons = bandsOf('cons').sort((x, y) => ladder[y] - ladder[x]);
  const maxC = Math.min(cons.length, n - 4, t === 'zero' ? top - 4 : Infinity);
  let L;
  if (t === 'cons') {
    const others = cons.filter((i) => i !== b); const c = Math.max(1, Math.min(maxC, 1 + Math.floor(rand() * maxC)));
    L = [b]; while (L.length < c && others.length) L.push(others.splice(Math.floor(rand() * others.length), 1)[0]);
    L.sort((x, y) => ladder[y] - ladder[x]);
  } else {
    const c = maxC <= 0 ? 0 : Math.max(1, Math.min(maxC, 1 + Math.floor(rand() * maxC)));
    const pool = cons.slice(); L = []; while (L.length < c && pool.length) L.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
    L.sort((x, y) => ladder[y] - ladder[x]);
  }
  const zeroB = bandsOf('zero')[0];
  const bands = [firstB, secondB, thirdB, ...L]; while (bands.length < n) bands.push(zeroB === undefined ? L[L.length - 1] ?? thirdB : zeroB);
  bands.length = n;
  let place;
  if (t === 'first') place = 1; else if (t === 'second') place = 2; else if (t === 'third') place = 3;
  else if (t === 'cons') place = 4 + L.indexOf(b);
  else { const lo = 4 + L.length; place = lo + Math.floor(rand() * (top - lo + 1)); }
  if (!(place >= 1 && place <= top) || bands[place - 1] !== b) throw new Error(`purse: band ${b} cannot be placed in a field of ${n} (${humans} players)`);
  const places = bands.map((bi, i) => ({ band: bi, amount: amountFor(bi, i === place - 1) }));
  // never let the spread put a lower place above a higher one
  for (let i = 1; i < places.length; i++) if (places[i].amount > places[i - 1].amount) {
    if (i === place - 1) for (let j = i - 1; j >= 0 && places[j].amount < places[j + 1].amount; j--) places[j].amount = places[j + 1].amount;
    else places[i].amount = places[i - 1].amount;
  }
  return { kind: 'rank', stake, band: b, win: round.win, place, places, force: { placement: place } };
}

/** What the match pays right now, from the standings (split screen: the better of the two players). */
export function purseNow(purse, match) {
  if (!purse || !match.player) return null;
  if (purse.kind === 'team') {
    const p = match.player, mine = match.teamScore[p.team], theirs = match.teamScore[1 - p.team];
    const ahead = mine > theirs; return { ahead, label: ahead ? 'WINNING' : mine === theirs ? 'TIED' : 'LOSING', amount: (ahead ? purse.prices.win : purse.prices.loss).amount };
  }
  const rank = match.liveRanking ? match.liveRanking() : match.ranking(); const place = Math.min(...match.players.map((h) => rank.indexOf(h) + 1));
  return { place, label: ordinal(place), amount: (purse.places[place - 1] || { amount: 0 }).amount };
}
/** What the finished match pays, from its end result. */
export function purseFinal(purse, res) {
  if (!purse || !res) return null;
  if (purse.kind === 'team') return { label: res.win ? 'WIN' : 'LOSS', amount: (res.win ? purse.prices.win : purse.prices.loss).amount };
  return { label: ordinal(res.place), amount: (purse.places[res.place - 1] || { amount: 0 }).amount };
}
export const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'TH' : ['TH', 'ST', 'ND', 'RD'][n % 10] || 'TH'}`;
/** A multiple of the stake for display: 10.02x, 0.5x, 0x. */
export const multText = (amount, stake) => `${+(amount / stake).toFixed(2)}x`;
