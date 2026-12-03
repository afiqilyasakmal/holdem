// Request protocol → engine calls. Transport-agnostic (used by the Vercel function and the dev server).
import { randomBytes, randomInt } from 'node:crypto';
import { ROOM, PROTOCOL_VERSION, CHAT, GAME } from '../gameplay/config.js';
import * as Seat from '../gameplay/seating.js';
import * as Session from '../gameplay/session.js';
import { cleanChat } from './chat.js';
import * as E from '../gameplay/engine.js';
import { store, storeKind, withRoom } from './store.js';
import { viewFor } from './view.js';

class HttpError extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
}

const newId = () => randomBytes(6).toString('hex');
const newToken = () => randomBytes(18).toString('base64url');
const newCode = () =>
  Array.from({ length: ROOM.codeLength }, () => ROOM.codeAlphabet[randomInt(ROOM.codeAlphabet.length)]).join('');

export function normCode(code) {
  const c = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length !== ROOM.codeLength) throw new HttpError(400, 'Kode meja harus 4 karakter');
  return c;
}

const byToken = (room, token) =>
  token ? room.players.find((p) => p.token === token) || (room.spectators || []).find((s) => s.token === token) : null;
const isPlayer = (room, id) => room.players.some((p) => p.id === id);

function requireMe(room, token) {
  if (!room) throw new HttpError(404, 'Meja tidak ditemukan atau sudah kedaluwarsa');
  if (room.closed) throw new HttpError(410, 'Meja sudah ditutup host');
  const me = byToken(room, token);
  if (!me) throw new HttpError(401, 'Kamu tidak ada di meja ini');
  return me;
}
function requirePlayer(room, me) {
  if (!isPlayer(room, me.id)) throw new HttpError(403, 'Penonton tidak bisa melakukan ini');
}

/** Main entry. `body` is the parsed request; returns a JSON-able object. */
export async function handle(body) {
  const now = Date.now();
  const op = body?.op;
  try {
    switch (op) {
      case 'create': {
        E.cleanName(body.name); // validate early
        for (let attempt = 0; attempt < 20; attempt++) {
          const code = newCode();
          const room = E.createRoom({
            code,
            now,
            settings: {
              startingStack: Number(body.startingStack),
              smallBlind: Number(body.smallBlind),
              bigBlind: Number(body.bigBlind),
            },
          });
          const id = newId();
          const token = newToken();
          E.addPlayer(room, { id, token, name: body.name, now });
          if (await store.createIfAbsent(code, room))
            return { ok: true, code, token, view: viewFor(room, id, storeKind, now) };
        }
        throw new HttpError(503, 'Gagal membuat kode meja, coba lagi');
      }

      case 'join': {
        const code = normCode(body.code);
        return await withRoom(code, (room) => {
          if (!room) throw new HttpError(404, `Meja ${code} tidak ditemukan`);
          if (room.closed) throw new HttpError(410, `Meja ${code} sudah ditutup`);
          // re-join with an existing token (e.g. after refresh)
          const existing = body.token && byToken(room, body.token);
          if (existing) return { ok: true, code, token: existing.token, view: viewFor(room, existing.id, storeKind, now) };
          const id = newId();
          const token = newToken();
          const name = E.cleanName(body.name);
          const spectate = !!body.spectate || room.players.length >= GAME.maxPlayers;
          if (spectate) Seat.addSpectator(room, { id, token, name, now });
          else E.addPlayer(room, { id, token, name, now });
          return { save: true, ok: true, code, token, spectator: spectate, view: viewFor(room, id, storeKind, now) };
        });
      }

      case 'state': {
        const code = normCode(body.code);
        let room = await store.get(code);
        let me = requireMe(room, body.token);
        if (E.needsTick(room, now)) {
          const out = await withRoom(code, (r) => {
            if (!r) return { room: null };
            const changed = E.tick(r, now);
            return { save: changed, room: r };
          });
          room = out.room;
          me = requireMe(room, body.token);
        }
        if (Number(body.v) === room.v && Number(body.protocol) === PROTOCOL_VERSION)
          return { ok: true, same: true, serverNow: now };
        return { ok: true, view: viewFor(room, me.id, storeKind, now) };
      }

      case 'chat': {
        const code = normCode(body.code);
        return await withRoom(code, (room) => {
          const me = requireMe(room, body.token);
          room.chatAt ||= {};
          if (now - (room.chatAt[me.id] || 0) < CHAT.cooldownMs)
            throw new HttpError(429, 'Pelan-pelan, tunggu 2 detik sebelum kirim lagi');
          let msg;
          try {
            msg = cleanChat(body);
          } catch (e) {
            throw new HttpError(400, e.message);
          }
          room.chatAt[me.id] = now;
          E.emit(room, 'chat', { id: me.id, ...msg });
          room.log.push({ t: now, m: `💬 ${me.name}: ${msg.text}` });
          if (room.log.length > 30) room.log.splice(0, room.log.length - 30);
          return { save: true, ok: true, view: viewFor(room, me.id, storeKind, now) };
        });
      }

      case 'start':
      case 'act':
      case 'leave':
      case 'rebuy':
      case 'away':
      case 'kick':
      case 'request':
      case 'cancelRequest':
      case 'respond':
      case 'takeover':
      case 'queue':
      case 'sit':
      case 'stand':
      case 'end':
      case 'cancelEnd':
      case 'restart':
      case 'close':
      case 'transferHost': {
        const code = normCode(body.code);
        return await withRoom(code, (room) => {
          const me = requireMe(room, body.token);
          E.tick(room, now);
          if (op === 'start') E.startGame(room, me.id, now);
          if (['act', 'rebuy', 'away', 'respond', 'stand'].includes(op)) requirePlayer(room, me);
          if (op === 'act') E.applyAction(room, me.id, String(body.action), body.amount, now);
          if (op === 'rebuy') E.rebuy(room, me.id, now);
          if (op === 'away') E.setAway(room, me.id, !!body.away, now);
          if (op === 'kick') {
            if (room.hostId !== me.id) throw new HttpError(403, 'Hanya host yang bisa mengeluarkan pemain');
            if (body.targetId === me.id) throw new HttpError(400, 'Tidak bisa mengeluarkan diri sendiri');
            const target = String(body.targetId);
            if (isPlayer(room, target)) E.removePlayer(room, target, now);
            else Seat.removeSpectator(room, target, now);
          }
          if (op === 'request') Seat.request(room, me.id, String(body.targetId), String(body.mode), now);
          if (op === 'cancelRequest') Seat.cancelRequest(room, me.id);
          if (op === 'respond') Seat.respond(room, me.id, body.reqId, !!body.accept, now);
          if (op === 'takeover') Seat.takeover(room, me.id, String(body.targetId), String(body.mode), now);
          if (op === 'queue') Seat.setQueue(room, me.id, !!body.on, now);
          if (op === 'sit') Seat.sit(room, me.id, now);
          if (op === 'stand') Seat.stand(room, me.id, now);
          if (op === 'end') Session.endGame(room, me.id, now);
          if (op === 'cancelEnd') Session.cancelEnd(room, me.id, now);
          if (op === 'restart') Session.restart(room, me.id, now);
          if (op === 'transferHost') Session.transferHost(room, me.id, String(body.targetId), now);
          if (op === 'close') {
            Session.close(room, me.id, now);
            return { save: true, ok: true, closed: true };
          }
          if (op === 'leave') {
            if (isPlayer(room, me.id)) E.removePlayer(room, me.id, now);
            else Seat.removeSpectator(room, me.id, now);
            const empty = room.players.length === 0 && !(room.spectators || []).length;
            return { save: true, deleteRoom: empty, ok: true, left: true };
          }
          // the seat id stays the same after a swap but the person (token) moves: re-resolve who "me" is
          const meNow = byToken(room, body.token);
          return { save: true, ok: true, view: viewFor(room, meNow.id, storeKind, now) };
          return { save: true, ok: true, view: viewFor(room, me.id, storeKind, now) };
        });
      }

      default:
        throw new HttpError(400, 'op tidak dikenal');
    }
  } catch (err) {
    if (err instanceof E.GameError) return { ok: false, status: 400, error: err.message };
    if (err instanceof HttpError) return { ok: false, status: err.status, error: err.message };
    console.error(err);
    return { ok: false, status: 500, error: 'Terjadi kesalahan server' };
  }
}
