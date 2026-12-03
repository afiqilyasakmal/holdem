import test from 'node:test';
import assert from 'node:assert/strict';
import { bestHand, compareScores } from '../src/gameplay/cards.js';
import {
  createRoom,
  addPlayer,
  startGame,
  applyAction,
  legalActions,
  tick,
  buildPots,
  removePlayer,
  rebuy,
} from '../src/gameplay/engine.js';

const T0 = 1_000_000;
function room(n, opts = {}) {
  const r = createRoom({ code: 'TEST', settings: opts, now: T0 });
  for (let i = 0; i < n; i++) addPlayer(r, { id: 'p' + i, token: 't' + i, name: 'P' + i, now: T0 });
  return r;
}
const total = (r) =>
  r.players.reduce((s, p) => s + p.chips, 0) +
  (r.hand ? Object.values(r.hand.ps).reduce((s, x) => s + (r.hand.result ? 0 : x.contrib), 0) : 0);
const name = (r, id) => r.players.find((p) => p.id === id).name;
const act = (r, a, amt) => applyAction(r, r.hand.toAct, a, amt, T0);

// ------------------------------------------------------------ evaluator
test('hand ranking order', () => {
  const h = (s) => bestHand(s.split(' '));
  const order = [
    'As Ks Qs Js Ts 2d 3c', // royal
    '9h 8h 7h 6h 5h Ac Kd', // straight flush
    'Ac Ad Ah As Kd 2c 3c', // quads
    'Kc Kd Kh 2s 2d 9c 8c', // full house
    'Ah Jh 8h 4h 2h Kc Qd', // flush
    '5c 4d 3h 2s Ad Kc 9h', // wheel straight
    'Qc Qd Qh 7s 2d 9c 8h', // trips
    'Jc Jd 4h 4s 2d 9c 8h', // two pair
    'Tc Td 4h 3s 2d 9c 8h', // pair
    'Ac Qd 9h 7s 4d 3c 2h', // high card
  ].map(h);
  assert.equal(order[0].name, 'Royal Flush');
  assert.equal(order[5].name, 'Straight');
  for (let i = 0; i < order.length - 1; i++)
    assert.ok(compareScores(order[i].score, order[i + 1].score) > 0, `index ${i}`);
});

test('kickers and wheel vs six-high straight', () => {
  const a = bestHand('Ah Ad Kc 9s 4d 3c 2h'.split(' '));
  const b = bestHand('As Ac Qc 9h 4c 3d 2s'.split(' '));
  assert.ok(compareScores(a.score, b.score) > 0);
  const wheel = bestHand('Ah 2d 3c 4s 5d Kc 9h'.split(' '));
  const six = bestHand('6h 2d 3c 4s 5d Kc 9h'.split(' '));
  assert.ok(compareScores(six.score, wheel.score) > 0);
  const tie1 = bestHand('Ah Kd 2c 3s 9d 9c 9h'.split(' '));
  const tie2 = bestHand('As Kc 4c 5s 9d 9c 9h'.split(' '));
  assert.equal(compareScores(tie1.score, tie2.score), 0);
});

// ------------------------------------------------------------ flow
test('heads-up: button posts SB and acts first preflop, last postflop', () => {
  const r = room(2);
  startGame(r, 'p0', T0);
  const h = r.hand;
  const btnId = r.players.find((p) => p.seat === h.button).id;
  assert.equal(h.sbId, btnId);
  assert.equal(h.toAct, btnId);
  act(r, 'call');
  assert.equal(h.toAct, h.bbId); // BB option
  act(r, 'check');
  assert.equal(h.street, 'flop');
  assert.equal(h.board.length, 3);
  assert.equal(h.toAct, h.bbId); // BB first postflop
  assert.equal(total(r), 2000);
});

test('3 players check down to showdown conserves chips', () => {
  const r = room(3);
  startGame(r, 'p0', T0);
  act(r, 'call');
  act(r, 'call');
  act(r, 'check');
  for (let s = 0; s < 3; s++) for (let i = 0; i < 3; i++) act(r, 'check');
  assert.equal(r.hand.street, 'showdown');
  assert.equal(r.players.reduce((s, p) => s + p.chips, 0), 3000);
  assert.ok(Object.keys(r.hand.result.hands).length === 3);
});

test('everyone folds to the big blind', () => {
  const r = room(4);
  startGame(r, 'p0', T0);
  const bb = r.hand.bbId;
  act(r, 'fold');
  act(r, 'fold');
  act(r, 'fold');
  assert.equal(r.hand.street, 'done');
  assert.equal(r.players.find((p) => p.id === bb).chips, 1010);
  assert.equal(r.hand.result.showdown, false);
});

test('min raise and raise validation', () => {
  const r = room(3);
  startGame(r, 'p0', T0);
  const la = legalActions(r, r.hand.toAct);
  assert.equal(la.minRaiseTo, 40);
  assert.throws(() => act(r, 'raise', 30), /Minimal raise/);
  act(r, 'raise', 100); // raise by 80
  const la2 = legalActions(r, r.hand.toAct);
  assert.equal(la2.minRaiseTo, 180);
  assert.equal(la2.toCall, 100 - r.hand.ps[r.hand.toAct].bet);
});

test('short all-in does not re-open raising', () => {
  const r = room(3);
  startGame(r, 'p0', T0);
  const h = r.hand;
  // make the player after the first actor short-stacked
  const order = [h.toAct];
  const first = h.toAct;
  act(r, 'raise', 100); // first raises to 100
  const second = h.toAct;
  order.push(second);
  // give second exactly 130 total (bet so far + chips)
  const sp = r.players.find((p) => p.id === second);
  sp.chips = 130 - h.ps[second].bet;
  act(r, 'raise', 130); // all-in for 130: increment 30 < 80 → short
  assert.equal(h.ps[second].allIn, true);
  const third = h.toAct;
  assert.ok(legalActions(r, third).canRaise, 'third has not acted, can raise');
  act(r, 'call');
  assert.equal(h.toAct, first);
  const la = legalActions(r, first);
  assert.equal(la.canRaise, false, 'first already acted on full raise → call/fold only');
  assert.equal(la.toCall, 30);
});

test('side pots', () => {
  const pots = buildPots({
    a: { contrib: 100, folded: false },
    b: { contrib: 500, folded: false },
    c: { contrib: 500, folded: false },
    d: { contrib: 50, folded: true },
  });
  assert.deepEqual(pots, [
    { amount: 350, eligible: ['a', 'b', 'c'] },
    { amount: 800, eligible: ['b', 'c'] },
  ]);
});

test('all-in runout pays main and side pot correctly', () => {
  const r = room(3);
  startGame(r, 'p0', T0);
  const h = r.hand;
  // stack the hole cards: whoever acts first gets aces
  const ids = Object.keys(h.ps);
  const [x, y, z] = ids;
  h.ps[x].hole = ['As', 'Ah'];
  h.ps[y].hole = ['Ks', 'Kh'];
  h.ps[z].hole = ['7c', '2d'];
  h.deck = ['3c', '9d', '8s', '4c', 'Jd', '2h', 'Qc', '5s'].reverse(); // burn,flop x3,burn,turn,burn,river
  r.players.find((p) => p.id === x).chips = 300 - h.ps[x].bet;
  // everyone shoves
  while (h.street !== 'showdown') {
    const la = legalActions(r, h.toAct);
    if (la.canRaise) act(r, 'raise', la.maxRaiseTo);
    else act(r, 'call');
  }
  const chips = Object.fromEntries(r.players.map((p) => [p.id, p.chips]));
  assert.equal(chips[x], 900); // main pot 300*3
  assert.equal(chips[y], 1400); // side pot 700*2
  assert.equal(chips[z], 0);
  assert.equal(Object.values(chips).reduce((a, b) => a + b), 2300 + 0);
});

test('turn timeout auto-checks/folds and marks away; next hand starts after pause', () => {
  const r = room(3);
  startGame(r, 'p0', T0);
  const id = r.hand.toAct;
  assert.equal(tick(r, T0 + 31_000), true);
  assert.equal(r.hand.ps[id].folded, true);
  assert.equal(r.players.find((p) => p.id === id).away, true);
  // finish the hand: remaining two
  act(r, 'fold');
  assert.equal(r.hand.street, 'done');
  const no = r.hand.no;
  assert.equal(tick(r, T0 + 1000), false);
  tick(r, r.nextHandAt + 1);
  assert.equal(r.hand.no, no + 1);
  assert.equal(r.hand.ps[id], undefined, 'away player is not dealt in');
});

test('player leaving on their turn folds and game continues', () => {
  const r = room(3);
  startGame(r, 'p0', T0);
  const id = r.hand.toAct;
  removePlayer(r, id, T0);
  assert.equal(r.players.length, 2);
  assert.ok(r.hand.toAct && r.hand.toAct !== id);
  assert.equal(r.hostId === id ? 'bad' : 'ok', 'ok');
});

test('back to lobby when only one player remains; rebuy rules', () => {
  const r = room(2);
  startGame(r, 'p0', T0);
  removePlayer(r, 'p1', T0);
  assert.equal(r.phase, 'lobby');
  r.players[0].chips = 0;
  rebuy(r, 'p0', T0);
  assert.equal(r.players[0].chips, 1000);
});

// ------------------------------------------------------------ fuzz
test('fuzz: 3000 random hands keep chips conserved and never crash', () => {
  let seed = 42;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (let game = 0; game < 60; game++) {
    const n = 2 + (game % 5);
    const r = room(n);
    const start = n * 1000;
    startGame(r, 'p0', T0, rnd);
    let now = T0;
    for (let hands = 0; hands < 50 && r.phase === 'playing'; hands++) {
      let guard = 0;
      while (r.hand && !['showdown', 'done'].includes(r.hand.street)) {
        if (++guard > 200) throw new Error('stuck');
        const id = r.hand.toAct;
        assert.ok(id, 'someone must act');
        const la = legalActions(r, id);
        const k = rnd(10);
        if (k === 0) applyAction(r, id, 'fold', 0, now);
        else if (k < 3 && la.canRaise)
          applyAction(r, id, 'raise', la.minRaiseTo + rnd(Math.max(1, la.maxRaiseTo - la.minRaiseTo + 1)), now);
        else if (la.canCheck) applyAction(r, id, 'check', 0, now);
        else applyAction(r, id, 'call', 0, now);
      }
      const sum = r.players.reduce((s, p) => s + p.chips, 0);
      assert.equal(sum, start, `chips conserved (game ${game}, hand ${hands})`);
      assert.ok(r.players.every((p) => p.chips >= 0));
      now = r.nextHandAt + 1;
      tick(r, now, rnd);
    }
  }
});

// ------------------------------------------------------------ hand descriptions
import { describeHand } from '../src/gameplay/cards.js';
const d = (hole, board) => {
  const h = hole.split(' '), b = board.split(' ');
  return describeHand(bestHand([...h, ...b]), h);
};
test('describeHand: details, board marker and playing the board', () => {
  assert.equal(d('Ah 4c', 'Kd Ks 7c 7h 2d'), 'Two Pair, K & 7 (di kartu meja) · kicker A');
  assert.equal(d('5h 4c', 'Kd Ks 7c 7h Qd'), 'Two Pair, K & 7 · main pakai kartu meja');
  assert.equal(d('Kh 4c', 'Kd 9s 7c 7h 2d'), 'Two Pair, K & 7 · kicker 9');
  assert.equal(d('Ah Kc', 'Ad 9s 7c 3h 2d'), 'One Pair, A · kicker K');
  assert.equal(d('Th Jc', 'Qd Ks Ac 3h 2d'), 'Straight, 10–A');
  assert.equal(d('Ah 2c', '3d 4s 5c 9h Kd'), 'Straight, A–5');
  assert.equal(d('Ah 2h', '9h 4h 5h Kc Kd'), 'Flush ♥, high A');
  assert.equal(d('9h 9c', '9d 4s 4c Kh 2d'), 'Full House, 9 & 4');
  assert.equal(d('Ah 3c', '9d 9s 9c 9h 2d'), 'Four of a Kind, 9 (di kartu meja) · kicker A');
  assert.equal(d('Ah Kh', 'Qh Jh Th 3c 2d'), 'Royal Flush');
});

test('event stream covers a full hand in order', () => {
  const r = room(2);
  startGame(r, 'p0', T0);
  act(r, 'call');
  act(r, 'check');
  for (let s = 0; s < 3; s++) for (let i = 0; i < 2; i++) act(r, 'check');
  const types = r.events.map((e) => e.type + (e.street ? ':' + e.street : '') + (e.action ? ':' + e.action : ''));
  assert.equal(
    types.join(' '),
    'join join start hand act:Call act:Check collect street:flop act:Check act:Check street:turn act:Check act:Check street:river act:Check act:Check showdown win',
  );
  assert.deepEqual(r.events.slice(-2).map((e) => e.type), ['showdown', 'win']);
  assert.ok(r.events.every((e, i, a) => i === 0 || e.seq > a[i - 1].seq));
  const collect = r.events.find((e) => e.type === 'collect');
  assert.deepEqual(Object.values(collect.bets), [20, 20], 'collect carries each bet');
  const win = r.events.at(-1);
  assert.equal(Object.values(win.payouts).reduce((a, b) => a + b), 40, 'win carries payouts');
});
