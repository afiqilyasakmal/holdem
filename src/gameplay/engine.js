// Server-authoritative No-Limit Texas Hold'em engine.
// Pure-ish: functions mutate the room object passed in and never touch I/O.
// `now` (ms) and `rng` are injected so tests are deterministic.
import { GAME } from './config.js';
import { newDeck, shuffle, bestHand, compareScores, describeHand } from './cards.js';

import { GameError, fail, emit, log } from './events.js';
import * as Seat from './seating.js';
import { stat, statOf } from './stats.js';
import * as Session from './session.js';
export { GameError, emit };

// ---------------------------------------------------------------- room setup

export function createRoom({ code, settings = {}, now }) {
  const startingStack = GAME.stackOptions.includes(settings.startingStack)
    ? settings.startingStack
    : GAME.defaultStartingStack;
  const blinds =
    GAME.blindOptions.find((b) => b[0] === settings.smallBlind && b[1] === settings.bigBlind) || [
      GAME.defaultSmallBlind,
      GAME.defaultBigBlind,
    ];
  return {
    code,
    v: 1,
    createdAt: now,
    settings: {
      startingStack,
      smallBlind: blinds[0],
      bigBlind: blinds[1],
      turnSeconds: GAME.turnSeconds,
      showdownSeconds: GAME.showdownSeconds,
    },
    hostId: null,
    phase: 'lobby', // 'lobby' | 'playing'
    players: [],
    button: -1,
    handNo: 0,
    hand: null,
    nextHandAt: null,
    log: [],
  };
}

export function cleanName(name) {
  const n = String(name ?? '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, GAME.maxNameLength);
  if (!n) fail('Nama wajib diisi');
  return n;
}

export function addPlayer(room, { id, token, name, now }) {
  if (room.players.length >= GAME.maxPlayers) fail('Meja penuh (maks 6 pemain)');
  const clean = cleanName(name);
  if (Seat.nameTaken(room, clean)) fail('Nama sudah dipakai di meja ini');
  const taken = new Set(room.players.map((p) => p.seat));
  let seat = 0;
  while (taken.has(seat)) seat++;
  const p = {
    id,
    token,
    name: clean,
    seat,
    chips: room.settings.startingStack,
    away: false,
    joinedAt: now,
  };
  room.players.push(p);
  stat(room, token, p.name).buyIn += p.chips;
  if (!room.hostId) room.hostId = id;
  log(room, now, `${p.name} bergabung`);
  emit(room, 'join', { id });
  return p;
}

export function removePlayer(room, playerId, now) {
  const p = getPlayer(room, playerId);
  if (!p) return;
  const h = room.hand;
  if (h && h.ps[playerId] && !h.ps[playerId].folded && !isHandOver(h)) {
    if (h.toAct === playerId) {
      applyAction(room, playerId, 'fold', 0, now);
    } else {
      const ps = h.ps[playerId];
      ps.folded = true;
      ps.last = 'Fold';
      h.need = h.need.filter((x) => x !== playerId);
    }
  }
  if (h && h.ps[playerId]) h.ps[playerId].left = true;
  room.players = room.players.filter((x) => x.id !== playerId);
  Seat.settleOne(room, p); // a pending 'fresh' takeover: the previous owner keeps the hand's result
  stat(room, p.token, p.name).cashout += p.chips;
  log(room, now, `${p.name} keluar`);
  emit(room, 'leave', { id: playerId });
  room.requests = (room.requests || []).filter((r) => r.to !== playerId);
  if (room.hostId === playerId) room.hostId = room.players[0]?.id ?? room.spectators?.[0]?.id ?? null;
  if (h && !isHandOver(h)) advance(room, now);
  Seat.fillSeats(room, now);
  if (room.players.length < GAME.minPlayers && !(h && !isHandOver(h))) {
    room.phase = 'lobby';
    room.hand = null;
    room.nextHandAt = null;
  }
}

export function getPlayer(room, id) {
  return room.players.find((p) => p.id === id);
}

export function startGame(room, playerId, now, rng) {
  if (room.hostId !== playerId) fail('Hanya host yang bisa memulai');
  if (room.phase === 'playing') fail('Permainan sudah berjalan');
  if (room.phase === 'ended') fail('Permainan sudah berakhir — tekan "Main lagi"');
  for (const p of room.players) p.away = false;
  const ready = room.players.filter((p) => p.chips > 0);
  if (ready.length < GAME.minPlayers) fail(`Butuh minimal ${GAME.minPlayers} pemain dengan chip`);
  room.phase = 'playing';
  log(room, now, 'Permainan dimulai!');
  emit(room, 'start');
  startHand(room, now, rng);
}

export function rebuy(room, playerId, now) {
  const p = getPlayer(room, playerId) || fail('Pemain tidak ditemukan');
  if (p.chips > 0) fail('Rebuy hanya saat chip habis');
  const ps = room.hand?.ps[playerId];
  if (ps && !ps.folded && !isHandOver(room.hand)) fail('Tunggu hand ini selesai');
  p.chips = room.settings.startingStack;
  const st = stat(room, p.token, p.name);
  st.buyIn += p.chips;
  st.rebuys += 1;
  log(room, now, `${p.name} rebuy ${p.chips}`);
  emit(room, 'rebuy', { id: playerId });
}

export function setAway(room, playerId, away, now) {
  const p = getPlayer(room, playerId) || fail('Pemain tidak ditemukan');
  p.away = !!away;
  log(room, now, away ? `${p.name} duduk sebentar` : `${p.name} kembali main`);
}

// ---------------------------------------------------------------- hand flow

const isHandOver = (h) => h.street === 'showdown' || h.street === 'done';

function seatsOrder(room) {
  // playerIds by seat number
  return room.players.slice().sort((a, b) => a.seat - b.seat);
}

/** Next seat (strictly after `fromSeat`, wrapping) whose player id passes `pred`. */
function nextBySeat(players, fromSeat, pred) {
  const sorted = players.slice().sort((a, b) => a.seat - b.seat);
  const after = sorted.filter((p) => p.seat > fromSeat);
  const before = sorted.filter((p) => p.seat <= fromSeat);
  return [...after, ...before].find(pred) || null;
}

export function startHand(room, now, rng) {
  if (room.ending) return Session.finalize(room, now);
  Seat.beforeHand(room, now);
  const eligible = seatsOrder(room).filter((p) => p.chips > 0 && !p.away);
  if (eligible.length < GAME.minPlayers) {
    room.phase = 'lobby';
    room.hand = null;
    room.nextHandAt = null;
    log(room, now, 'Pemain aktif kurang dari 2 — kembali ke lobby');
    return;
  }
  const { smallBlind, bigBlind } = room.settings;
  room.handNo += 1;
  const btn = nextBySeat(eligible, room.button, () => true);
  room.button = btn.seat;
  const headsUp = eligible.length === 2;
  const sb = headsUp ? btn : nextBySeat(eligible, btn.seat, () => true);
  const bb = nextBySeat(eligible, sb.seat, () => true);

  const h = {
    no: room.handNo,
    street: 'preflop',
    deck: shuffle(newDeck(), rng),
    board: [],
    button: btn.seat,
    sbId: sb.id,
    bbId: bb.id,
    ps: {},
    toAct: null,
    deadline: null,
    currentBet: 0,
    minRaise: bigBlind,
    need: [],
    acted: [], // acted since last full raise (cannot re-raise after a short all-in)
    result: null,
  };
  room.hand = h;
  room.nextHandAt = null;
  for (const p of eligible) {
    stat(room, p.token, p.name).hands += 1;
    h.ps[p.id] = { hole: [], contrib: 0, bet: 0, folded: false, allIn: false, last: '' };
  }
  // deal two cards each, starting left of the button
  for (let r = 0; r < 2; r++) {
    let cur = btn;
    for (let i = 0; i < eligible.length; i++) {
      cur = nextBySeat(eligible, cur.seat, () => true);
      h.ps[cur.id].hole.push(h.deck.pop());
    }
  }
  postBlind(room, sb, smallBlind, 'SB');
  postBlind(room, bb, bigBlind, 'BB');
  h.currentBet = bigBlind;
  h.need = eligible.filter((p) => !h.ps[p.id].allIn).map((p) => p.id);
  log(room, now, `Hand #${h.no} — dealer ${btn.name}`);
  emit(room, 'hand', { no: h.no });
  const first = headsUp ? sb : nextBySeat(eligible, bb.seat, () => true);
  h.toAct = null;
  setNextToAct(room, first.seat - 0.5, now); // first player itself is a candidate
  advance(room, now);
}

function postBlind(room, p, amount, label) {
  const ps = room.hand.ps[p.id];
  const put = Math.min(amount, p.chips);
  p.chips -= put;
  ps.bet += put;
  ps.contrib += put;
  ps.last = label;
  if (p.chips === 0) ps.allIn = true;
}

function livePlayers(room) {
  const h = room.hand;
  return Object.keys(h.ps).filter((id) => !h.ps[id].folded);
}

function canActIds(room) {
  const h = room.hand;
  return livePlayers(room).filter((id) => !h.ps[id].allIn);
}

/** pick the next player in `need`, scanning seats after `fromSeat` */
function setNextToAct(room, fromSeat, now) {
  const h = room.hand;
  const inHand = room.players.filter((p) => h.ps[p.id]);
  const nxt = nextBySeat(inHand, fromSeat, (p) => h.need.includes(p.id));
  h.toAct = nxt ? nxt.id : null;
  h.deadline = nxt ? now + room.settings.turnSeconds * 1000 : null;
}

export function legalActions(room, playerId) {
  const h = room.hand;
  if (!h || isHandOver(h) || h.toAct !== playerId) return null;
  const p = getPlayer(room, playerId);
  const ps = h.ps[playerId];
  const toCall = Math.max(0, h.currentBet - ps.bet);
  const maxTo = ps.bet + p.chips;
  const othersCanAct = canActIds(room).some((id) => id !== playerId);
  const canRaise = p.chips > toCall && !h.acted.includes(playerId) && othersCanAct;
  const minTo = Math.min(h.currentBet + h.minRaise, maxTo);
  return {
    canCheck: toCall === 0,
    toCall: Math.min(toCall, p.chips),
    canRaise,
    minRaiseTo: minTo,
    maxRaiseTo: maxTo,
    isBet: h.currentBet === 0,
  };
}

export function applyAction(room, playerId, action, amount, now) {
  const h = room.hand;
  if (!h || isHandOver(h)) fail('Tidak ada hand yang berjalan');
  if (h.toAct !== playerId) fail('Bukan giliranmu');
  const la = legalActions(room, playerId);
  const p = getPlayer(room, playerId);
  const ps = h.ps[playerId];
  const put = (n) => {
    p.chips -= n;
    ps.bet += n;
    ps.contrib += n;
    if (p.chips === 0) ps.allIn = true;
  };

  switch (action) {
    case 'fold':
      ps.folded = true;
      ps.last = 'Fold';
      break;
    case 'check':
      if (!la.canCheck) fail('Tidak bisa check, harus call/fold');
      ps.last = 'Check';
      break;
    case 'call': {
      if (la.toCall <= 0) fail('Tidak ada yang perlu di-call');
      put(la.toCall);
      ps.last = ps.allIn ? 'All-in' : 'Call';
      break;
    }
    case 'raise': {
      if (!la.canRaise) fail('Tidak bisa raise sekarang');
      let to = Math.floor(Number(amount));
      if (!Number.isFinite(to)) fail('Jumlah raise tidak valid');
      to = Math.min(to, la.maxRaiseTo);
      if (to < la.minRaiseTo) fail(`Minimal raise ke ${la.minRaiseTo}`);
      const increment = to - h.currentBet;
      put(to - ps.bet);
      if (increment >= h.minRaise) {
        // full raise: re-opens action for everyone
        h.minRaise = increment;
        h.acted = [];
        h.need = canActIds(room).filter((id) => id !== playerId);
      } else {
        // short all-in: only players who now face more chips must respond
        for (const id of canActIds(room)) {
          if (id !== playerId && h.ps[id].bet < to && !h.need.includes(id)) h.need.push(id);
        }
      }
      h.currentBet = to;
      ps.last = ps.allIn ? 'All-in' : la.isBet ? 'Bet' : 'Raise';
      break;
    }
    default:
      fail('Aksi tidak dikenal');
  }
  h.need = h.need.filter((id) => id !== playerId);
  if (!h.acted.includes(playerId)) h.acted.push(playerId);
  if (ps.last === 'All-in') stat(room, p.token, p.name).allIns += 1;
  if (ps.last === 'Fold') stat(room, p.token, p.name).folds += 1;
  const amt = ['Call', 'Bet', 'Raise', 'All-in'].includes(ps.last) ? ` ${ps.bet}` : '';
  log(room, now, `${p.name}: ${ps.last}${amt}`);
  emit(room, 'act', { id: playerId, action: ps.last });
  getPlayer(room, playerId).away = false;
  setNextToAct(room, p.seat, now);
  advance(room, now);
}

/** Move the hand forward until somebody must act or the hand ends. */
function advance(room, now) {
  const h = room.hand;
  if (!h || isHandOver(h)) return;
  // drop players that can no longer act from `need`
  const actable = new Set(canActIds(room));
  h.need = h.need.filter((id) => actable.has(id));

  const live = livePlayers(room);
  if (live.length === 1) return finishHand(room, now, false);

  if (h.need.length > 0) {
    if (!h.toAct || !h.need.includes(h.toAct)) {
      const cur = getPlayer(room, h.toAct) || { seat: h.button };
      setNextToAct(room, cur.seat, now);
    }
    return;
  }
  // betting round complete
  const bets = Object.fromEntries(Object.entries(h.ps).filter(([, x]) => x.bet > 0).map(([id, x]) => [id, x.bet]));
  if (Object.keys(bets).length) emit(room, 'collect', { bets });
  for (const id of Object.keys(h.ps)) h.ps[id].bet = 0;
  h.currentBet = 0;
  h.minRaise = room.settings.bigBlind;
  h.acted = [];

  if (h.street === 'river') return finishHand(room, now, true);
  if (canActIds(room).length <= 1) {
    // everyone (or all but one) is all-in → run the board out
    while (h.board.length < 5) dealStreet(room, now);
    return finishHand(room, now, true);
  }
  dealStreet(room, now);
  for (const id of live) if (!h.ps[id].allIn) h.ps[id].last = '';
  h.need = canActIds(room);
  setNextToAct(room, h.button, now);
}

function dealStreet(room, now) {
  const h = room.hand;
  h.deck.pop(); // burn
  if (h.board.length === 0) {
    h.board.push(h.deck.pop(), h.deck.pop(), h.deck.pop());
    h.street = 'flop';
  } else if (h.board.length === 3) {
    h.board.push(h.deck.pop());
    h.street = 'turn';
  } else {
    h.board.push(h.deck.pop());
    h.street = 'river';
  }
  log(room, now, `${h.street.toUpperCase()}: ${h.board.join(' ')}`);
  emit(room, 'street', { street: h.street });
}

/** Build main + side pots from total contributions. */
export function buildPots(ps) {
  const ids = Object.keys(ps);
  const levels = [...new Set(ids.map((id) => ps[id].contrib).filter((c) => c > 0))].sort(
    (a, b) => a - b,
  );
  const pots = [];
  let prev = 0;
  for (const lvl of levels) {
    let amount = 0;
    for (const id of ids) amount += Math.max(0, Math.min(ps[id].contrib, lvl) - prev);
    const eligible = ids.filter((id) => !ps[id].folded && ps[id].contrib >= lvl);
    if (amount > 0) {
      const last = pots[pots.length - 1];
      if (last && (eligible.length === 0 || sameSet(last.eligible, eligible))) last.amount += amount;
      else pots.push({ amount, eligible });
    }
    prev = lvl;
  }
  // a pot nobody live can win (only folded money above all live players) — fold into previous
  return pots.filter((p, i) => {
    if (p.eligible.length === 0 && i > 0) {
      pots[i - 1].amount += p.amount;
      return false;
    }
    return true;
  });
}
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

function finishHand(room, now, showdown) {
  const h = room.hand;
  const pots = buildPots(h.ps);
  const live = livePlayers(room);
  const evals = {};
  if (showdown)
    for (const id of live) {
      const best = bestHand([...h.ps[id].hole, ...h.board]);
      evals[id] = { ...best, desc: describeHand(best, h.ps[id].hole) };
      const st = statOf(room, id);
      if (st && (!st.best || compareScores(best.score, st.best.score) > 0)) st.best = { score: best.score, desc: evals[id].desc };
    }

  // order for odd chips: first seat left of the button
  const seatOf = (id) => getPlayer(room, id)?.seat ?? 99;
  const leftOfButton = (id) => (seatOf(id) - h.button + 6) % 6 || 6;

  const results = [];
  for (const pot of pots) {
    // nobody eligible (e.g. every other contributor left) → live players share it
    let winners = pot.eligible.length ? pot.eligible.slice() : live.slice();
    if (showdown && winners.length > 1) {
      let best = null;
      for (const id of winners) {
        if (!best || compareScores(evals[id].score, evals[best[0]].score) > 0) best = [id];
        else if (compareScores(evals[id].score, evals[best[0]].score) === 0) best.push(id);
      }
      winners = best;
    }
    winners.sort((a, b) => leftOfButton(a) - leftOfButton(b));
    const share = Math.floor(pot.amount / winners.length);
    let odd = pot.amount - share * winners.length;
    const payouts = {};
    for (const id of winners) {
      const won = share + (odd > 0 ? 1 : 0);
      if (odd > 0) odd--;
      payouts[id] = won;
      const pl = getPlayer(room, id);
      if (pl) pl.chips += won;
    }
    results.push({ amount: pot.amount, winners, payouts });
  }

  if (showdown) emit(room, 'showdown');
  const payouts = {};
  for (const r of results) for (const [id, amt] of Object.entries(r.payouts)) payouts[id] = (payouts[id] || 0) + amt;
  for (const [id, amt] of Object.entries(payouts)) {
    const st = statOf(room, id);
    if (!st) continue;
    st.won += 1;
    st.biggestPot = Math.max(st.biggestPot, amt);
    if (!showdown) st.foldWins += 1;
  }
  emit(room, 'win', { winners: Object.keys(payouts), payouts, showdown });
  h.street = showdown ? 'showdown' : 'done';
  h.toAct = null;
  h.deadline = null;
  h.need = [];
  h.result = {
    showdown,
    pots: results,
    hands: Object.fromEntries(
      Object.entries(evals).map(([id, e]) => [id, { name: e.name, desc: e.desc, cards: e.cards }]),
    ),
  };
  for (const r of results) {
    const names = r.winners.map((id) => h.ps[id] && (getPlayer(room, id)?.name || '?')).join(', ');
    const how = showdown && r.winners[0] && evals[r.winners[0]] ? ` (${evals[r.winners[0]].desc})` : '';
    log(room, now, `${names} menang ${r.amount}${how}`);
  }
  const pause = showdown ? room.settings.showdownSeconds : GAME.foldWinSeconds;
  room.nextHandAt = now + pause * 1000;
}

/** Lazy timers: called on every request. Returns true if state changed. */
export function tick(room, now, rng) {
  const pruned = Seat.prune(room, now);
  const h = room.hand;
  if (room.phase !== 'playing') return pruned;
  if (!h) {
    startHand(room, now, rng);
    return true;
  }
  if (isHandOver(h)) {
    if (room.nextHandAt && now >= room.nextHandAt) {
      startHand(room, now, rng);
      return true;
    }
    return pruned;
  }
  if (h.toAct && h.deadline && now >= h.deadline) {
    const id = h.toAct;
    const la = legalActions(room, id);
    const p = getPlayer(room, id);
    log(room, now, `${p.name} kehabisan waktu`);
    emit(room, 'timeout', { id });
    applyAction(room, id, la.canCheck ? 'check' : 'fold', 0, now);
    p.away = true;
    return true;
  }
  return pruned;
}

/** Deadline the server needs to wake up for (used by store to know if a tick is due). */
export function needsTick(room, now) {
  if (room.phase !== 'playing') return false;
  const h = room.hand;
  if (!h) return true;
  if (isHandOver(h)) return !!room.nextHandAt && now >= room.nextHandAt;
  return !!h.deadline && now >= h.deadline;
}

export { isHandOver };
