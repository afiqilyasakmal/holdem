// Per-person session statistics. Keyed by the person's secret token (server-only), because the token is
// what follows a person when seats are swapped. Only names leave the server.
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

export function stat(room, token, name) {
  room.stats ||= {};
  let s = room.stats[token];
  if (!s) s = room.stats[token] = blank(name, Object.keys(room.stats).length);
  if (name) s.name = name;
  return s;
}

const holder = (room, id) => room.players.find((x) => x.id === id) || (room.spectators || []).find((x) => x.id === id);
export function statOf(room, id) {
  const p = holder(room, id);
  return p ? stat(room, p.token, p.name) : null;
}

/** Current chip value of a person: seated stack or saved stack, plus anything already cashed out. */
function value(room, token, s) {
  const seated = room.players.find((p) => p.token === token);
  const watching = (room.spectators || []).find((x) => x.token === token);
  return s.cashout + (seated ? seated.chips : watching?.savedChips || 0);
}

export function standings(room) {
  return Object.entries(room.stats || {})
    .filter(([, s]) => s.buyIn > 0)
    .map(([token, s]) => {
      const v = value(room, token, s);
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
        here: !!room.players.find((p) => p.token === token) || !!(room.spectators || []).find((x) => x.token === token),
        order: s.order,
      };
    })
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
