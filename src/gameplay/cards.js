// Deck + hand evaluator. Cards are 2-char strings: rank + suit, e.g. "As", "Td", "9h".
import { randomInt } from 'node:crypto';

export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc';

export function newDeck() {
  const d = [];
  for (const r of RANKS) for (const s of SUITS) d.push(r + s);
  return d;
}

/** Fisher–Yates with a cryptographic RNG (rng injectable for tests). */
export function shuffle(deck, rng = (n) => randomInt(n)) {
  const d = deck.slice();
  for (let i = d.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

const rv = (c) => RANKS.indexOf(c[0]) + 2; // 2..14

export const HAND_NAMES = [
  'High Card',
  'One Pair',
  'Two Pair',
  'Three of a Kind',
  'Straight',
  'Flush',
  'Full House',
  'Four of a Kind',
  'Straight Flush',
];

/** Score a 5-card hand. Returns array [category, tiebreakers...]; compare lexicographically. */
export function score5(cards) {
  const vals = cards.map(rv).sort((a, b) => b - a);
  const flush = cards.every((c) => c[1] === cards[0][1]);
  const uniq = [...new Set(vals)];
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (vals[0] - vals[4] === 4) straightHigh = vals[0];
    else if (vals[0] === 14 && vals[1] === 5) straightHigh = 5; // wheel A-2-3-4-5
  }
  if (flush && straightHigh) return [8, straightHigh];
  const counts = {};
  for (const v of vals) counts[v] = (counts[v] || 0) + 1;
  // groups sorted by count desc, then value desc
  const groups = Object.entries(counts)
    .map(([v, c]) => [Number(v), c])
    .sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const gv = groups.map((g) => g[0]);
  if (groups[0][1] === 4) return [7, ...gv];
  if (groups[0][1] === 3 && groups[1][1] === 2) return [6, ...gv];
  if (flush) return [5, ...vals];
  if (straightHigh) return [4, straightHigh];
  if (groups[0][1] === 3) return [3, ...gv];
  if (groups[0][1] === 2 && groups[1][1] === 2) return [2, ...gv];
  if (groups[0][1] === 2) return [1, ...gv];
  return [0, ...vals];
}

export function compareScores(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Best 5 of up to 7 cards. */
export function bestHand(cards) {
  let best = null;
  const n = cards.length;
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) {
            const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
            const s = score5(five);
            if (!best || compareScores(s, best.score) > 0) best = { score: s, cards: five };
          }
  let name = HAND_NAMES[best.score[0]];
  if (best.score[0] === 8 && best.score[1] === 14) name = 'Royal Flush';
  return { ...best, name };
}
