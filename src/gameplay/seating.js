// Spectators, seat queue, swap requests and takeovers.
// A seat keeps its internal player id across swaps; only the controller (token + name) changes.
// That keeps the running hand (keyed by player id) intact when someone takes over mid-hand.
import { GAME, SPECTATORS } from './config.js';
import { fail, emit, log } from './events.js';
import { stat } from './stats.js';

const handLive = (h) => !!h && h.street !== 'showdown' && h.street !== 'done';
const MODES = ['continue', 'fresh'];

export function ensure(room) {
  room.spectators ||= [];
  room.queue ||= [];
  room.requests ||= [];
}
export const getSpectator = (room, id) => (room.spectators || []).find((s) => s.id === id);
const getPlayer = (room, id) => room.players.find((p) => p.id === id);

export function nameTaken(room, name) {
  const n = name.toLowerCase();
  return [...room.players, ...(room.spectators || [])].some((x) => x.name.toLowerCase() === n);
}

const reqExpired = (r, now) => !r.accepted && now - r.at > SPECTATORS.requestSeconds * 1000;
export function activeRequests(room, now) {
  return (room.requests || []).filter((r) => !reqExpired(r, now));
}
/** Drop expired requests. Returns true if anything changed. */
export function prune(room, now) {
  ensure(room);
  const before = room.requests.length;
  room.requests = room.requests.filter((r) => !reqExpired(r, now) && getSpectator(room, r.from) && getPlayer(room, r.to));
  return room.requests.length !== before;
}
const dropRequestsOf = (room, id) => {
  room.requests = (room.requests || []).filter((r) => r.from !== id && r.to !== id);
};

// ---------------------------------------------------------------- join / leave

export function addSpectator(room, { id, token, name, now }) {
  ensure(room);
  if (room.spectators.length >= SPECTATORS.max) fail(`Penonton penuh (maks ${SPECTATORS.max})`);
  if (nameTaken(room, name)) fail('Nama sudah dipakai di meja ini');
  const s = { id, token, name, savedChips: null, joinedAt: now };
  room.spectators.push(s);
  stat(room, token, name);
  if (!room.hostId) room.hostId = id;
  log(room, now, `👀 ${name} menonton`);
  emit(room, 'spectate', { id });
  return s;
}

export function removeSpectator(room, id, now) {
  ensure(room);
  const s = getSpectator(room, id);
  if (!s) return;
  room.spectators = room.spectators.filter((x) => x.id !== id);
  room.queue = room.queue.filter((x) => x !== id);
  dropRequestsOf(room, id);
  stat(room, s.token, s.name).cashout += s.savedChips || 0;
  log(room, now, `👀 ${s.name} berhenti menonton`);
  emit(room, 'leave', { id });
  if (room.hostId === id) room.hostId = room.players[0]?.id ?? room.spectators[0]?.id ?? null;
}

// ---------------------------------------------------------------- sitting down / standing up

function freeSeat(room) {
  if (room.players.length >= GAME.maxPlayers) return null;
  const taken = new Set(room.players.map((p) => p.seat));
  for (let s = 0; s < GAME.maxPlayers; s++) if (!taken.has(s)) return s;
  return null;
}

function seatSpectator(room, s, now) {
  const seat = freeSeat(room);
  if (seat === null) return false;
  room.spectators = room.spectators.filter((x) => x.id !== s.id);
  room.queue = room.queue.filter((x) => x !== s.id);
  dropRequestsOf(room, s.id);
  if (!(s.savedChips > 0)) stat(room, s.token, s.name).buyIn += room.settings.startingStack;
  room.players.push({
    id: s.id,
    token: s.token,
    name: s.name,
    seat,
    chips: s.savedChips > 0 ? s.savedChips : room.settings.startingStack,
    away: false,
    joinedAt: now,
  });
  log(room, now, `🪑 ${s.name} duduk`);
  emit(room, 'sit', { id: s.id });
  return true;
}

/** Spectator takes a free seat directly (plays from the next hand if one is running). */
export function sit(room, id, now) {
  ensure(room);
  const s = getSpectator(room, id) || fail('Kamu bukan penonton');
  if (!seatSpectator(room, s, now)) fail('Meja penuh — masuk antrian atau minta gantian');
}

export function setQueue(room, id, on, now) {
  ensure(room);
  const s = getSpectator(room, id) || fail('Kamu bukan penonton');
  room.queue = room.queue.filter((x) => x !== id);
  if (on) {
    room.queue.push(id);
    log(room, now, `📋 ${s.name} masuk antrian`);
  }
  fillSeats(room, now);
}

/** Move queued spectators into any free seats. */
export function fillSeats(room, now) {
  ensure(room);
  while (room.queue.length && freeSeat(room) !== null) {
    const s = getSpectator(room, room.queue[0]);
    if (!s) room.queue.shift();
    else seatSpectator(room, s, now);
  }
}

/** Player stands up to watch; their chips are kept for when they sit again. */
export function stand(room, playerId, now) {
  ensure(room);
  const p = getPlayer(room, playerId) || fail('Kamu bukan pemain');
  const ps = room.hand?.ps[playerId];
  if (handLive(room.hand) && ps && !ps.folded) fail('Fold dulu atau tunggu hand selesai');
  if (room.spectators.length >= SPECTATORS.max) fail('Penonton penuh');
  if (ps) ps.left = true;
  room.players = room.players.filter((x) => x.id !== playerId);
  dropRequestsOf(room, playerId);
  room.spectators.push({ id: p.id, token: p.token, name: p.name, savedChips: p.chips, joinedAt: now });
  log(room, now, `👀 ${p.name} jadi penonton`);
  emit(room, 'stand', { id: p.id });
  fillSeats(room, now);
  if (room.players.length < GAME.minPlayers && !handLive(room.hand)) {
    room.phase = 'lobby';
    room.hand = null;
    room.nextHandAt = null;
  }
}

// ---------------------------------------------------------------- swaps

/**
 * Hand the seat `p` to spectator `s`. The seat (player id, cards, position) stays; tokens and names trade places.
 * mode 'continue': newcomer keeps playing the seat's stack.
 * mode 'fresh': newcomer starts with a fresh stack (or their own saved one); the leaver's stack is saved.
 */
function doSwap(room, s, p, mode, now) {
  if (p.fresh) {
    if (handLive(room.hand) && room.hand.ps[p.id]) fail('Kursi ini baru saja diganti — tunggu hand selesai');
    settleOne(room, p);
  }
  const leaver = { token: p.token, name: p.name };
  const incomingSaved = s.savedChips;
  // chip accounting: who brought / took how much
  const stIn = stat(room, s.token, s.name);
  const stOut = stat(room, p.token, p.name);
  if (mode === 'continue') {
    const ps = handLive(room.hand) ? room.hand.ps[p.id] : null;
    const stack = p.chips + (ps ? ps.contrib : 0); // value of the seat at the start of this hand
    stOut.cashout += stack;
    stIn.buyIn += stack;
    if (incomingSaved > 0) stIn.cashout += incomingSaved; // their own saved stack goes home with them
  } else if (!(incomingSaved > 0)) stIn.buyIn += room.settings.startingStack;
  p.token = s.token;
  p.name = s.name;
  p.away = false;
  s.token = leaver.token;
  s.name = leaver.name;
  s.savedChips = null;
  s.joinedAt = now;
  if (mode === 'fresh') {
    const stack = incomingSaved > 0 ? incomingSaved : room.settings.startingStack;
    if (handLive(room.hand) && room.hand.ps[p.id]) p.fresh = { specId: s.id, stack, token: leaver.token, name: leaver.name };
    else {
      s.savedChips = p.chips;
      p.chips = stack;
    }
  }
  if (room.hostId === p.id) room.hostId = s.id;
  else if (room.hostId === s.id) room.hostId = p.id;
  room.queue = room.queue.filter((x) => x !== s.id);
  dropRequestsOf(room, s.id);
  dropRequestsOf(room, p.id);
  room.spectators = [...room.spectators.filter((x) => x.id !== s.id), s];
  log(room, now, `🔁 ${p.name} gantiin ${s.name} (${mode === 'fresh' ? 'mulai dari awal' : 'lanjutin chip'})`);
  emit(room, 'swap', { seat: p.id, out: s.id });
}

export function request(room, fromId, toId, mode, now) {
  ensure(room);
  prune(room, now);
  const s = getSpectator(room, fromId) || fail('Hanya penonton yang bisa minta gantian');
  const p = getPlayer(room, toId) || fail('Pemain tidak ditemukan');
  if (!MODES.includes(mode)) fail('Mode tidak dikenal');
  if (p.away) fail(`${p.name} lagi away — pakai "Ambil alih"`);
  room.requests = room.requests.filter((r) => r.from !== fromId);
  room.reqSeq = (room.reqSeq || 0) + 1;
  room.requests.push({ id: room.reqSeq, from: fromId, to: toId, mode, at: now, accepted: false });
  log(room, now, `🙋 ${s.name} minta gantiin ${p.name}`);
  emit(room, 'request', { from: fromId, to: toId });
}

export function cancelRequest(room, fromId) {
  ensure(room);
  room.requests = room.requests.filter((r) => r.from !== fromId);
}

export function respond(room, playerId, reqId, accept, now) {
  ensure(room);
  const r = room.requests.find((x) => x.id === Number(reqId) && x.to === playerId);
  if (!r || reqExpired(r, now)) fail('Permintaan sudah tidak berlaku');
  const s = getSpectator(room, r.from);
  const p = getPlayer(room, playerId);
  if (!s || !p) fail('Permintaan sudah tidak berlaku');
  if (!accept) {
    room.requests = room.requests.filter((x) => x !== r);
    log(room, now, `🙅 ${p.name} belum mau gantian`);
    emit(room, 'declined', { from: s.id, to: p.id });
    return;
  }
  if (handLive(room.hand) && room.hand.ps[playerId]) {
    // wait for this hand to finish; the newcomer is seated before the next deal
    room.requests = room.requests.filter((x) => x === r || x.to !== playerId);
    r.accepted = true;
    log(room, now, `✅ ${p.name} kasih kursi ke ${s.name} setelah hand ini`);
    emit(room, 'accepted', { from: s.id, to: p.id });
  } else doSwap(room, s, p, r.mode, now);
}

/** Spectator takes over an AWAY player's seat immediately — even mid-hand, with their cards. */
export function takeover(room, specId, targetId, mode, now) {
  ensure(room);
  const s = getSpectator(room, specId) || fail('Hanya penonton yang bisa ambil alih');
  const p = getPlayer(room, targetId) || fail('Pemain tidak ditemukan');
  if (!MODES.includes(mode)) fail('Mode tidak dikenal');
  if (!p.away) fail(`${p.name} masih aktif — minta gantian dulu`);
  doSwap(room, s, p, mode, now);
  const h = room.hand;
  if (handLive(h) && h.toAct === p.id) h.deadline = now + room.settings.turnSeconds * 1000;
}

/** Leaver of a mid-hand 'fresh' takeover gets the seat's result; newcomer starts with their own stack. */
export function settleOne(room, p) {
  if (!p.fresh) return;
  const s = getSpectator(room, p.fresh.specId);
  if (s && s.token === p.fresh.token) s.savedChips = (s.savedChips || 0) + p.chips;
  else stat(room, p.fresh.token, p.fresh.name).cashout += p.chips; // leaver already left / moved on
  p.chips = p.fresh.stack;
  delete p.fresh;
}
export function settleFresh(room) {
  for (const p of room.players) settleOne(room, p);
}

/** Run before every new hand: settle 'fresh' stacks, apply accepted swaps, give busted seats to the queue. */
export function beforeHand(room, now) {
  ensure(room);
  settleFresh(room);
  for (const r of room.requests.filter((x) => x.accepted)) {
    const s = getSpectator(room, r.from);
    const p = getPlayer(room, r.to);
    if (s && p) doSwap(room, s, p, r.mode, now);
  }
  room.requests = room.requests.filter((r) => !r.accepted);
  // busted players give their seat to whoever is waiting in the queue
  for (const p of room.players.filter((x) => x.chips === 0)) {
    if (!room.queue.length || room.spectators.length >= SPECTATORS.max) break;
    room.players = room.players.filter((x) => x.id !== p.id);
    dropRequestsOf(room, p.id);
    room.spectators.push({ id: p.id, token: p.token, name: p.name, savedChips: null, joinedAt: now });
    log(room, now, `👀 ${p.name} bangkrut, kursinya untuk antrian`);
    fillSeats(room, now);
  }
  fillSeats(room, now);
}
