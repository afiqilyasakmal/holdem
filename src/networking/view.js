// Per-player projection of the room. Never leaks the deck or opponents' hole cards before showdown.
import { PROTOCOL_VERSION } from '../gameplay/config.js';
import { legalActions, isHandOver } from '../gameplay/engine.js';
import { bestHand, describeHand } from '../gameplay/cards.js';
import { activeRequests } from '../gameplay/seating.js';
import { standings } from '../gameplay/stats.js';
import { GAME, SPECTATORS } from '../gameplay/config.js';

export function viewFor(room, meId, storeKind, now) {
  const h = room.hand;
  const over = h && isHandOver(h);
  const players = room.players
    .slice()
    .sort((a, b) => a.seat - b.seat)
    .map((p) => {
      const ps = h?.ps[p.id];
      let cards = null;
      if (ps) {
        if (p.id === meId) cards = ps.hole;
        else if (over && h.result?.showdown && !ps.folded) cards = ps.hole;
      }
      return {
        id: p.id,
        name: p.name,
        seat: p.seat,
        chips: p.chips,
        away: p.away,
        isHost: room.hostId === p.id,
        inHand: !!ps,
        folded: ps?.folded ?? false,
        allIn: ps?.allIn ?? false,
        bet: ps?.bet ?? 0,
        last: ps?.last ?? '',
        cards,
        hasCards: !!ps && !ps.folded,
      };
    });

  let hand = null;
  if (h) {
    const contrib = Object.values(h.ps).reduce((s, x) => s + x.contrib, 0);
    const bets = Object.values(h.ps).reduce((s, x) => s + x.bet, 0);
    hand = {
      no: h.no,
      street: h.street,
      board: h.board,
      button: h.button,
      sbId: h.sbId,
      bbId: h.bbId,
      toAct: h.toAct,
      deadline: h.deadline,
      currentBet: h.currentBet,
      pot: contrib - bets, // collected from previous streets
      potTotal: contrib,
      result: h.result,
    };
  }
  const me = room.players.find((p) => p.id === meId);
  const myPs = h?.ps[meId];
  if (hand && myPs && !myPs.folded && h.board.length >= 3)
    hand.myHandName = describeHand(bestHand([...myPs.hole, ...h.board]), myPs.hole);
  return {
    protocol: PROTOCOL_VERSION,
    store: storeKind,
    code: room.code,
    v: room.v,
    serverNow: now,
    phase: room.phase,
    hostId: room.hostId,
    meId,
    settings: room.settings,
    players,
    hand,
    nextHandAt: room.nextHandAt,
    actions: legalActions(room, meId),
    canStart: room.phase === 'lobby' && room.hostId === meId,
    canRebuy: !!me && me.chips === 0 && !(myPs && !myPs.folded && !over),
    role: me ? 'player' : 'spectator',
    ending: !!room.ending,
    final: room.final || null,
    standings: room.phase === 'ended' ? null : standings(room),
    freeSeats: GAME.maxPlayers - room.players.length,
    spectators: (room.spectators || []).map((s) => ({
      id: s.id,
      name: s.name,
      queuePos: (room.queue || []).indexOf(s.id) + 1, // 0 = not queued
      savedChips: s.savedChips,
      isHost: room.hostId === s.id,
    })),
    requests: activeRequests(room, now).map((r) => ({
      id: r.id,
      from: r.from,
      to: r.to,
      mode: r.mode,
      accepted: r.accepted,
      expiresAt: r.at + SPECTATORS.requestSeconds * 1000,
    })),
    log: room.log.slice(-12),
    events: (room.events || []).slice(-20),
  };
}
