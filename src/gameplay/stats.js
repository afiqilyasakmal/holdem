// Per-person session statistics, keyed by name (case-insensitive). Names are unique at the table and travel
// with the person through seat swaps, and someone who leaves and comes back under the same name keeps one record.
const blank = (name, order) => ({
  name,
  order,
  buyIn: 0, // chips brought to the table: starting stacks, rebuys, stacks taken over
  cashout: 0, // chips taken away: leaving the table, handing over a stack
  rebuys: 0,
  hands: 0,
  won: 0,
  biggestPot: 0,
  allIns: 0,
  folds: 0,
  foldWins: 0, // pots won without a showdown (everyone else folded)
  best: null, // { score, desc } best showdown hand
});

const keyOf = (name) => String(name || '').trim().toLowerCase();
const SUM = ['buyIn', 'cashout', 'rebuys', 'hands', 'won', 'allIns', 'folds', 'foldWins'];

function merge(into, s) {
  for (const k of SUM) into[k] += s[k] || 0;
  into.biggestPot = Math.max(into.biggestPot, s.biggestPot || 0);
  if (s.best && (!into.best || cmp(s.best.score, into.best.score) > 0)) into.best = s.best;
  into.order = Math.min(into.order, s.order ?? into.order);
}

/** Older rooms stored one record per token: fold them into one record per name. */
function migrate(room) {
  if (room.statsV === 2) return;
  const out = {};
  for (const s of Object.values(room.stats || {})) {
    const k = keyOf(s.name);
    if (!out[k]) out[k] = { ...blank(s.name, s.order ?? 0), best: null };
    merge(out[k], s);
    out[k].name = s.name;
  }
  room.stats = out;
  room.statsV = 2;
}

// eslint-disable-next-line no-unused-vars
export function stat(room, _token, name) {
  migrate(room);
  const k = keyOf(name);
  let s = room.stats[k];
  if (!s) s = room.stats[k] = blank(name, Object.keys(room.stats).length);
  if (name) s.name = name;
  return s;
}

const holder = (room, id) => room.players.find((x) => x.id === id) || (room.spectators || []).find((x) => x.id === id);
export function statOf(room, id) {
  const p = holder(room, id);
  return p ? stat(room, p.token, p.name) : null;
}

const byName = (list, k) => (list || []).find((x) => keyOf(x.name) === k);
/** Current chip value of a person: seated stack or saved stack, plus anything already cashed out. */
function value(room, k, s) {
  const seated = byName(room.players, k);
  const watching = byName(room.spectators, k);
  // during a hand, count chips already in the pot as still theirs: standings reflect the start of the hand
  const h = room.hand;
  const inPot = seated && h && h.street !== 'showdown' && h.street !== 'done' ? h.ps[seated.id]?.contrib || 0 : 0;
  return s.cashout + (seated ? seated.chips + inPot : watching?.savedChips || 0);
}

export function standings(room) {
  migrate(room);
  return Object.entries(room.stats || {})
    .filter(([, s]) => s.buyIn > 0)
    .map(([k, s]) => {
      const v = value(room, k, s);
      return {
        name: s.name,
        buyIn: s.buyIn,
        value: v,
        net: v - s.buyIn,
        rebuys: s.rebuys,
        hands: s.hands,
        won: s.won,
        biggestPot: s.biggestPot,
        allIns: s.allIns,
        folds: s.folds,
        foldWins: s.foldWins,
        best: s.best?.desc || null,
        bestScore: s.best?.score || null,
        here: !!byName(room.players, k) || !!byName(room.spectators, k),
        order: s.order,
      };
    })
    .filter((x) => x.here || x.hands > 0 || x.net !== 0) // joined and left without playing: not worth a row
    .sort((a, b) => b.net - a.net || a.order - b.order);
}

const cmp = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
};

/** Fun awards for the end screen. Each needs a clear single holder (ties go to whoever joined first). */
export function awards(list) {
  const out = [];
  const top = (key, min = 1) => {
    const c = list.filter((x) => x[key] >= min).sort((a, b) => b[key] - a[key] || a.order - b.order)[0];
    return c || null;
  };
  let w;
  if ((w = top('biggestPot'))) out.push({ icon: '💰', title: 'Pot Terbesar', name: w.name, detail: w.biggestPot });
  if ((w = top('allIns'))) out.push({ icon: '🔥', title: 'Raja All-in', name: w.name, detail: `${w.allIns}× all-in` });
  if ((w = top('foldWins'))) out.push({ icon: '😏', title: 'Raja Gertak', name: w.name, detail: `${w.foldWins}× menang tanpa buka kartu` });
  if ((w = top('rebuys'))) out.push({ icon: '🔁', title: 'Raja Rebuy', name: w.name, detail: `${w.rebuys}× rebuy` });
  const best = list.filter((x) => x.bestScore).sort((a, b) => cmp(b.bestScore, a.bestScore) || a.order - b.order)[0];
  if (best) out.push({ icon: '🃏', title: 'Kartu Terbaik', name: best.name, detail: best.best });
  if ((w = top('folds', 3))) out.push({ icon: '🐢', title: 'Paling Sering Fold', name: w.name, detail: `${w.folds}× fold` });
  return out;
}
