import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/networking/rooms.js';
import { createRoom, addPlayer, startGame, applyAction, legalActions, tick, rebuy, removePlayer } from '../src/gameplay/engine.js';
import * as Seat from '../src/gameplay/seating.js';
import * as Session from '../src/gameplay/session.js';
import { standings } from '../src/gameplay/stats.js';

const sumNet = (room) => standings(room).reduce((s, x) => s + x.net, 0);

test('accounting: nets always sum to zero through rebuys, swaps, leaving (fuzz)', () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  for (let game = 0; game < 25; game++) {
    let T = 1_000_000;
    const room = createRoom({ code: 'F', now: T, settings: { startingStack: 500, smallBlind: 10, bigBlind: 20 } });
    for (let i = 0; i < 4; i++) addPlayer(room, { id: 'p' + i, token: 'tp' + i, name: 'P' + i, now: T });
    Seat.addSpectator(room, { id: 's0', token: 'ts0', name: 'S0', now: T });
    Seat.addSpectator(room, { id: 's1', token: 'ts1', name: 'S1', now: T });
    startGame(room, 'p0', T, rnd);
    for (let hand = 0; hand < 30 && room.phase === 'playing'; hand++) {
      let guard = 0;
      while (room.hand && !['showdown', 'done'].includes(room.hand.street)) {
        if (++guard > 200) throw new Error('stuck');
        const id = room.hand.toAct;
        // random seat swaps mid-hand
        const spec = room.spectators[0];
        if (spec && rnd(25) === 0) {
          const p = room.players[rnd(room.players.length)];
          p.away = true;
          try {
            Seat.takeover(room, spec.id, p.id, rnd(2) ? 'continue' : 'fresh', T);
          } catch (e) {
            if (!/tunggu hand selesai/.test(e.message)) throw e;
            p.away = false;
          }
          continue;
        }
        const la = legalActions(room, id);
        const k = rnd(10);
        if (k === 0) applyAction(room, id, 'fold', 0, T);
        else if (k < 3 && la.canRaise) applyAction(room, id, 'raise', la.maxRaiseTo, T);
        else applyAction(room, id, la.canCheck ? 'check' : 'call', 0, T);
      }
      for (const p of room.players) if (p.chips === 0 && rnd(2)) rebuy(room, p.id, T);
      if (rnd(8) === 0 && room.players.length > 2) removePlayer(room, room.players.at(-1).id, T);
      T = room.nextHandAt + 1;
      tick(room, T, rnd);
    }
    Session.finalize(room, T);
    const total = room.final.standings.reduce((s, x) => s + x.net, 0);
    assert.equal(total, 0, `game ${game}: nets sum to 0 (${JSON.stringify(room.final.standings.map((x) => [x.name, x.net]))})`);
  }
});

test('end game waits for the running hand, then standings + awards; restart and close', async () => {
  const a = await handle({ op: 'create', name: 'Host', startingStack: 1000, smallBlind: 10, bigBlind: 20 });
  const b = await handle({ op: 'join', code: a.code, name: 'Budi' });
  const c = await handle({ op: 'join', code: a.code, name: 'Citra' });
  const notHost = await handle({ op: 'end', code: a.code, token: b.token });
  assert.equal(notHost.ok, false);
  await handle({ op: 'start', code: a.code, token: a.token });
  const end = await handle({ op: 'end', code: a.code, token: a.token });
  assert.ok(end.ok, end.error);
  assert.equal(end.view.ending, true);
  assert.equal(end.view.phase, 'playing', 'hand keeps running');
  // finish the hand by folding
  const toks = [a.token, b.token, c.token];
  for (let i = 0; i < 10; i++) {
    for (const t of toks) {
      const v = (await handle({ op: 'state', code: a.code, token: t })).view;
      if (v.actions) await handle({ op: 'act', code: a.code, token: t, action: 'fold' });
    }
  }
  // fast-forward past the pause by poking the stored room
  const { store } = await import('../src/networking/store.js');
  const room = await store.get(a.code);
  room.nextHandAt = Date.now() - 1;
  await store.set(a.code, room);
  const v = (await handle({ op: 'state', code: a.code, token: b.token })).view;
  assert.equal(v.phase, 'ended');
  assert.equal(v.final.standings.length, 3);
  assert.equal(v.final.standings.reduce((s, x) => s + x.net, 0), 0);
  assert.ok(v.final.awards.some((x) => x.title === 'Pot Terbesar'));
  const startAgain = await handle({ op: 'start', code: a.code, token: a.token });
  assert.equal(startAgain.ok, false, 'must restart first');
  const re = await handle({ op: 'restart', code: a.code, token: a.token });
  assert.ok(re.ok, re.error);
  assert.equal(re.view.phase, 'lobby');
  assert.ok(re.view.players.every((p) => p.chips === 1000));
  assert.equal(re.view.final, null);
  const cl = await handle({ op: 'close', code: a.code, token: a.token });
  assert.ok(cl.ok);
  const after = await handle({ op: 'state', code: a.code, token: b.token });
  assert.equal(after.status, 410);
  const joinClosed = await handle({ op: 'join', code: a.code, name: 'Late' });
  assert.equal(joinClosed.status, 410);
});

test('transfer host to a player or a spectator', async () => {
  const a = await handle({ op: 'create', name: 'Host' });
  const b = await handle({ op: 'join', code: a.code, name: 'Budi' });
  const s = await handle({ op: 'join', code: a.code, name: 'Spec', spectate: true });
  const bid = b.view.meId;
  const t1 = await handle({ op: 'transferHost', code: a.code, token: a.token, targetId: bid });
  assert.ok(t1.ok, t1.error);
  assert.equal(t1.view.hostId, bid);
  const old = await handle({ op: 'transferHost', code: a.code, token: a.token, targetId: bid });
  assert.equal(old.ok, false, 'old host lost the rights');
  const t2 = await handle({ op: 'transferHost', code: a.code, token: b.token, targetId: s.view.meId });
  assert.ok(t2.ok);
  const vs = (await handle({ op: 'state', code: a.code, token: s.token })).view;
  assert.equal(vs.hostId, vs.meId);
  assert.equal(vs.canStart, true, 'spectator host can start the game');
});

test('leaving and rejoining with the same name keeps one record; old token-keyed stats are merged', () => {
  const T = 5_000_000;
  const room = createRoom({ code: 'M', now: T });
  addPlayer(room, { id: 'a', token: 'ta', name: 'Afiq', now: T });
  addPlayer(room, { id: 'b', token: 'tb', name: 'Budi', now: T });
  addPlayer(room, { id: 'x', token: 'tx', name: 'Tejo', now: T });
  removePlayer(room, 'x', T); // joined and left without playing
  removePlayer(room, 'a', T);
  addPlayer(room, { id: 'a2', token: 'ta2', name: 'afiq', now: T }); // back, new token, same name
  const list = standings(room);
  assert.equal(list.filter((x) => x.name.toLowerCase() === 'afiq').length, 1);
  assert.equal(list.find((x) => x.name === 'afiq').buyIn, 2000);
  assert.ok(!list.some((x) => x.name === 'Tejo'), 'never played, net 0: hidden');
  // legacy layout: one record per token
  const legacy = createRoom({ code: 'L', now: T });
  legacy.players = [{ id: 'p', token: 't2', name: 'Afiq', seat: 0, chips: 1500 }];
  legacy.stats = {
    t1: { name: 'Afiq', order: 0, buyIn: 1000, cashout: 1200, rebuys: 0, hands: 3, won: 1, biggestPot: 300, allIns: 0, folds: 1, foldWins: 0, best: null },
    t2: { name: 'Afiq', order: 2, buyIn: 1000, cashout: 0, rebuys: 0, hands: 2, won: 1, biggestPot: 500, allIns: 1, folds: 0, foldWins: 1, best: null },
  };
  const merged = standings(legacy);
  assert.equal(merged.length, 1);
  assert.deepEqual([merged[0].buyIn, merged[0].value, merged[0].net, merged[0].hands, merged[0].biggestPot], [2000, 2700, 700, 5, 500]);
});
