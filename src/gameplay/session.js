// End of a session: end the game (after the running hand), final standings, play again, close, hand over host.
import { GAME } from './config.js';
import { fail, emit, log } from './events.js';
import { settleFresh } from './seating.js';
import { standings, awards, stat } from './stats.js';

const handLive = (h) => !!h && h.street !== 'showdown' && h.street !== 'done';
const isHere = (room, id) => room.players.some((p) => p.id === id) || (room.spectators || []).some((s) => s.id === id);
const nameOf = (room, id) => (room.players.find((p) => p.id === id) || (room.spectators || []).find((s) => s.id === id))?.name;

function requireHost(room, id) {
  if (room.hostId !== id) fail('Hanya host yang bisa melakukan ini');
}

/** Host ends the game. If a hand is running it is finished first. */
export function endGame(room, id, now) {
  requireHost(room, id);
  if (room.phase === 'ended') fail('Permainan sudah berakhir');
  if (handLive(room.hand)) {
    room.ending = true;
    log(room, now, '🏁 Permainan berakhir setelah hand ini');
    emit(room, 'ending');
  } else finalize(room, now);
}

export function cancelEnd(room, id, now) {
  requireHost(room, id);
  if (!room.ending) return;
  room.ending = false;
  log(room, now, '▶️ Batal mengakhiri, lanjut main');
}

export function finalize(room, now) {
  settleFresh(room);
  const list = standings(room);
  room.final = { at: now, hands: room.handNo, standings: list, awards: awards(list) };
  room.phase = 'ended';
  room.ending = false;
  room.hand = null;
  room.nextHandAt = null;
  log(room, now, `🏁 Permainan selesai — ${list[0] ? `juara: ${list[0].name}` : 'tanpa juara'}`);
  emit(room, 'ended');
}

/** Same people, fresh chips and fresh stats. */
export function restart(room, id, now) {
  requireHost(room, id);
  if (room.phase !== 'ended') fail('Akhiri permainan dulu');
  room.stats = {};
  for (const p of room.players) {
    p.chips = room.settings.startingStack;
    p.away = false;
    delete p.fresh;
    stat(room, p.token, p.name).buyIn += p.chips;
  }
  for (const s of room.spectators || []) {
    s.savedChips = null;
    stat(room, s.token, s.name);
  }
  room.final = null;
  room.phase = 'lobby';
  room.button = -1;
  log(room, now, '🔄 Permainan baru — chip semua di-reset');
  emit(room, 'restart');
}

export function close(room, id, now) {
  requireHost(room, id);
  room.closed = true;
  log(room, now, '🚪 Meja ditutup host');
  emit(room, 'closed');
}

export function transferHost(room, id, targetId, now) {
  requireHost(room, id);
  if (targetId === id) fail('Kamu sudah host');
  if (!isHere(room, targetId)) fail('Orang itu tidak ada di meja');
  room.hostId = targetId;
  log(room, now, `👑 ${nameOf(room, targetId)} sekarang host`);
  emit(room, 'host', { id: targetId });
}

export const MIN_PLAYERS = GAME.minPlayers;
