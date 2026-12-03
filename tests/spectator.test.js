import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/networking/rooms.js';
import { createRoom, addPlayer, startGame, applyAction, tick } from '../src/gameplay/engine.js';
import * as Seat from '../src/gameplay/seating.js';

const st = (code, token) => handle({ op: 'state', code, token }).then((r) => r.view);

async function fullTable() {
  const a = await handle({ op: 'create', name: 'P1', startingStack: 1000, smallBlind: 10, bigBlind: 20 });
  const t = [a.token];
  for (let i = 2; i <= 6; i++) t.push((await handle({ op: 'join', code: a.code, name: 'P' + i })).token);
  return { code: a.code, t };
}

test('7th person joins as spectator; spectators see no hole cards and cannot act', async () => {
  const { code, t } = await fullTable();
  const s = await handle({ op: 'join', code, name: 'Nonton' });
  assert.equal(s.ok, true);
  assert.equal(s.spectator, true);
  assert.equal(s.view.role, 'spectator');
  await handle({ op: 'start', code, token: t[0] });
  const v = await st(code, s.token);
  assert.equal(v.players.filter((p) => p.cards).length, 0, 'no cards visible to spectator');
  assert.equal(v.actions, null);
  assert.equal(v.spectators[0].name, 'Nonton');
  const bad = await handle({ op: 'act', code, token: s.token, action: 'fold' });
  assert.equal(bad.status, 403);
  const chat = await handle({ op: 'chat', code, token: s.token, text: 'ayo all-in' });
  assert.ok(chat.ok, 'spectators can chat');
  // spectate on purpose even when seats are free
  const lobby = await handle({ op: 'create', name: 'H' });
  const w = await handle({ op: 'join', code: lobby.code, name: 'W', spectate: true });
  assert.equal(w.view.role, 'spectator');
  assert.equal(w.view.freeSeats, 5);
});

test('swap request accepted in lobby: immediate, continue keeps chips, host follows the person', async () => {
  const a = await handle({ op: 'create', name: 'Host' });
  const b = await handle({ op: 'join', code: a.code, name: 'B' });
  const s = await handle({ op: 'join', code: a.code, name: 'S', spectate: true });
  const hostSeat = a.view.meId;
  const r = await handle({ op: 'request', code: a.code, token: s.token, targetId: hostSeat, mode: 'continue' });
  assert.ok(r.ok, r.error);
  const va = await st(a.code, a.token);
  assert.equal(va.requests.length, 1);
  const req = va.requests[0];
  assert.equal(req.to, va.meId);
  const acc = await handle({ op: 'respond', code: a.code, token: a.token, reqId: req.id, accept: true });
  assert.ok(acc.ok, acc.error);
  assert.equal(acc.view.role, 'spectator', 'old host is now watching');
  const vs = await st(a.code, s.token);
  assert.equal(vs.role, 'player');
  assert.equal(vs.meId, hostSeat, 'newcomer sits in the same seat');
  assert.equal(vs.players.find((p) => p.id === hostSeat).name, 'S');
  assert.equal(vs.players.find((p) => p.id === hostSeat).chips, 1000);
  assert.equal(acc.view.spectators.find((x) => x.name === 'Host').isHost, true, 'host role stays with the person');
  void b;
});

test('accepted mid-hand → swap waits for the hand to end; fresh mode saves the leaver stack', () => {
  const T = 1_000_000;
  const room = createRoom({ code: 'X', now: T });
  addPlayer(room, { id: 'a', token: 'ta', name: 'A', now: T });
  addPlayer(room, { id: 'b', token: 'tb', name: 'B', now: T });
  addPlayer(room, { id: 'c', token: 'tc', name: 'C', now: T });
  Seat.addSpectator(room, { id: 's', token: 'ts', name: 'S', now: T });
  startGame(room, 'a', T);
  Seat.request(room, 's', 'b', 'fresh', T);
  Seat.respond(room, 'b', room.requests[0].id, true, T);
  assert.equal(room.players.find((p) => p.id === 'b').token, 'tb', 'not swapped during the hand');
  // finish the hand: everyone folds to the big blind
  while (room.hand.street !== 'done' && room.hand.street !== 'showdown') applyAction(room, room.hand.toAct, 'fold', 0, T);
  const bChips = room.players.find((p) => p.id === 'b').chips;
  tick(room, room.nextHandAt + 1);
  const seat = room.players.find((p) => p.id === 'b');
  assert.equal(seat.token, 'ts');
  assert.equal(seat.name, 'S');
  assert.equal(seat.chips + (room.hand.ps.b?.contrib || 0), 1000, 'fresh stack for newcomer');
  const leaver = room.spectators.find((x) => x.token === 'tb');
  assert.equal(leaver.name, 'B');
  assert.equal(leaver.savedChips, bChips, 'leaver chips saved');
  // leaver sits back later (free seat available) with their saved stack
  Seat.sit(room, leaver.id, T);
  assert.equal(room.players.find((p) => p.token === 'tb').chips, bChips);
});

test('takeover of an AWAY player mid-hand: newcomer gets their cards and the turn', () => {
  const T = 2_000_000;
  const room = createRoom({ code: 'Y', now: T });
  for (const id of ['a', 'b', 'c']) addPlayer(room, { id, token: 't' + id, name: id.toUpperCase(), now: T });
  Seat.addSpectator(room, { id: 's', token: 'ts', name: 'S', now: T });
  startGame(room, 'a', T);
  const slow = room.hand.toAct;
  assert.throws(() => Seat.takeover(room, 's', slow, 'continue', T), /masih aktif/);
  tick(room, T + 31_000); // slow times out → folds/checks and goes away
  assert.equal(room.players.find((p) => p.id === slow).away, true);
  // make the away player the one to act again is not guaranteed; take over anyway
  const cards = room.hand.ps[slow].hole.slice();
  Seat.takeover(room, 's', slow, 'continue', T + 32_000);
  const seat = room.players.find((p) => p.id === slow);
  assert.equal(seat.token, 'ts');
  assert.equal(seat.away, false);
  assert.deepEqual(room.hand.ps[slow].hole, cards, 'same cards, new controller');
  assert.ok(room.spectators.some((x) => x.token === 't' + slow));
});

test('queue fills a freed seat; stand keeps chips and sit restores them', async () => {
  const { code, t } = await fullTable();
  const q = await handle({ op: 'join', code, name: 'Q' });
  const on = await handle({ op: 'queue', code, token: q.token, on: true });
  assert.equal(on.view.spectators[0].queuePos, 1);
  await handle({ op: 'leave', code, token: t[5] });
  const vq = await st(code, q.token);
  assert.equal(vq.role, 'player', 'queued spectator took the free seat');

  const stand = await handle({ op: 'stand', code, token: t[1] });
  assert.ok(stand.ok, stand.error);
  assert.equal(stand.view.role, 'spectator');
  assert.equal(stand.view.spectators.find((s) => s.name === 'P2').savedChips, 1000);
  const sit = await handle({ op: 'sit', code, token: t[1] });
  assert.ok(sit.ok, sit.error);
  assert.equal(sit.view.role, 'player');
});

test('requests expire after 20s; busted player yields seat to the queue', () => {
  const T = 3_000_000;
  const room = createRoom({ code: 'Z', now: T });
  for (const id of ['a', 'b']) addPlayer(room, { id, token: 't' + id, name: id, now: T });
  Seat.addSpectator(room, { id: 's', token: 'ts', name: 's', now: T });
  Seat.request(room, 's', 'a', 'continue', T);
  assert.equal(Seat.activeRequests(room, T + 19_000).length, 1);
  assert.equal(Seat.activeRequests(room, T + 21_000).length, 0);
  assert.throws(() => Seat.respond(room, 'a', room.requests[0].id, true, T + 21_000), /tidak berlaku/);

  // fill to 6, queue s, bust one player → s takes that seat at the next hand
  for (const id of ['c', 'd', 'e', 'f']) addPlayer(room, { id, token: 't' + id, name: id, now: T });
  Seat.setQueue(room, 's', true, T);
  room.players.find((p) => p.id === 'f').chips = 0;
  startGame(room, 'a', T);
  assert.ok(room.players.some((p) => p.token === 'ts'), 'queued spectator seated');
  assert.ok(room.spectators.some((x) => x.token === 'tf'), 'busted player now watching');
});
