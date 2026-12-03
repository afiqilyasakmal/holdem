// Shared helpers: user-facing errors, structured event stream and human log.
import { GAME } from './config.js';

export class GameError extends Error {}
export const fail = (msg) => {
  throw new GameError(msg);
};

/** Structured events for client sound/animation (ring buffer, monotonically increasing seq). */
export function emit(room, type, data = {}) {
  room.seq = (room.seq || 0) + 1;
  (room.events ||= []).push({ seq: room.seq, type, ...data });
  if (room.events.length > 40) room.events.splice(0, room.events.length - 40);
}

export function log(room, now, msg) {
  room.log.push({ t: now, m: msg });
  if (room.log.length > GAME.logSize) room.log.splice(0, room.log.length - GAME.logSize);
}

