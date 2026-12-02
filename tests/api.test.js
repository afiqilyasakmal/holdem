// Integration test of the request protocol (in-memory store).
import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/networking/rooms.js';

test('create → join → start → play a hand over the protocol; no card leaks', async () => {
  const a = await handle({ op: 'create', name: 'Afiq', startingStack: 1000, smallBlind: 10, bigBlind: 20 });
  assert.ok(a.ok, a.error);
  assert.match(a.code, /^[A-Z2-9]{4}$/);
  const code = a.code.toLowerCase(); // codes are case-insensitive

  const bad = await handle({ op: 'join', code: 'ZZZZ', name: 'X' });
  assert.equal(bad.status, 404);
  const dup = await handle({ op: 'join', code, name: 'afiq' });
  assert.equal(dup.ok, false);

  const b = await handle({ op: 'join', code, name: 'Budi' });
  const c = await handle({ op: 'join', code, name: 'Citra' });
  assert.ok(b.ok && c.ok);

  const notHost = await handle({ op: 'start', code, token: b.token });
  assert.equal(notHost.ok, false);
  const s = await handle({ op: 'start', code, token: a.token });
  assert.ok(s.ok, s.error);
  assert.equal(s.view.phase, 'playing');

  const tokens = [a.token, b.token, c.token];
  // each player sees only their own cards
  for (const t of tokens) {
    const st = await handle({ op: 'state', code, token: t });
    const mine = st.view.players.filter((p) => p.cards);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].id, st.view.meId);
    assert.equal(JSON.stringify(st.view).includes('"deck"'), false);
  }

  // play: everyone calls/checks until showdown
  for (let i = 0; i < 20; i++) {
    let acted = false;
    for (const t of tokens) {
      const st = await handle({ op: 'state', code, token: t });
      const v = st.view;
      if (v.hand.street === 'showdown') {
        const shown = v.players.filter((p) => p.cards);
        assert.equal(shown.length, 3, 'all hands revealed at showdown');
        assert.equal(v.players.reduce((s, p) => s + p.chips, 0), 3000);
        return;
      }
      if (v.actions) {
        const r = await handle({ op: 'act', code, token: t, action: v.actions.canCheck ? 'check' : 'call' });
        assert.ok(r.ok, r.error);
        acted = true;
      }
    }
    assert.ok(acted, 'someone acted');
  }
  assert.fail('did not reach showdown');
});

test('unchanged state returns same:true; wrong token is rejected', async () => {
  const a = await handle({ op: 'create', name: 'A' });
  const st = await handle({ op: 'state', code: a.code, token: a.token });
  const again = await handle({ op: 'state', code: a.code, token: a.token, v: st.view.v, protocol: 1 });
  assert.equal(again.same, true);
  const nope = await handle({ op: 'state', code: a.code, token: 'nope' });
  assert.equal(nope.status, 401);
});

test('table is full at 6 players; leave deletes empty room', async () => {
  const a = await handle({ op: 'create', name: 'P1' });
  for (let i = 2; i <= 6; i++) assert.ok((await handle({ op: 'join', code: a.code, name: 'P' + i })).ok);
  const seventh = await handle({ op: 'join', code: a.code, name: 'P7' });
  assert.equal(seventh.ok, false);
  assert.match(seventh.error, /penuh/);

  const solo = await handle({ op: 'create', name: 'Solo' });
  const startSolo = await handle({ op: 'start', code: solo.code, token: solo.token });
  assert.equal(startSolo.ok, false, 'needs 2 players');
  await handle({ op: 'leave', code: solo.code, token: solo.token });
  const gone = await handle({ op: 'join', code: solo.code, name: 'X' });
  assert.equal(gone.status, 404);
});
