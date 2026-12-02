// Data-driven game values (studio rule: no hardcoded tuning values in gameplay code).

export const GAME = Object.freeze({
  minPlayers: 2,
  maxPlayers: 6,
  defaultStartingStack: 1000,
  defaultSmallBlind: 10,
  defaultBigBlind: 20,
  stackOptions: [500, 1000, 2000, 5000],
  blindOptions: [
    [5, 10],
    [10, 20],
    [25, 50],
    [50, 100],
  ],
  turnSeconds: 30,
  showdownSeconds: 6, // pause after a showdown before next hand
  foldWinSeconds: 3, // pause after everyone folded
  maxNameLength: 14,
  logSize: 30,
});

export const ROOM = Object.freeze({
  codeLength: 4,
  // No 0/O, 1/I/L to avoid confusion when reading the code aloud
  codeAlphabet: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
  ttlSeconds: 6 * 60 * 60,
});

export const PROTOCOL_VERSION = 1;
