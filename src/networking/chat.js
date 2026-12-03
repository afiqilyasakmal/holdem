// Chat validation + light profanity filter. Messages live only in the room's event ring buffer.
import { CHAT } from '../gameplay/config.js';

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
const squash = (w) =>
  w
    .toLowerCase()
    .replace(/[013457@$]/g, (c) => LEET[c])
    .replace(/(.)\1+/g, '$1'); // "anjjjing" → "anjing"
const PARTS = CHAT.blockedParts.map(squash);
const WORDS = new Set(CHAT.blockedWords.map(squash));

export function censor(text) {
  return text.replace(/[\p{L}\p{N}@$]+/gu, (w) => {
    const n = squash(w);
    return WORDS.has(n) || PARTS.some((b) => n.includes(b)) ? '*'.repeat([...w].length) : w;
  });
}

/** Returns { text, emoji } or throws Error with a user-facing message. */
export function cleanChat(body) {
  if (body.kind === 'sound') {
    const id = String(body.text ?? '');
    if (!/^[a-z0-9-]{1,32}$/.test(id)) throw new Error('Suara tidak dikenal');
    return { text: id, sound: true };
  }
  if (body.kind === 'emoji') {
    if (!CHAT.emojis.includes(body.text)) throw new Error('Emoji tidak dikenal');
    return { text: body.text, emoji: true };
  }
  const t = [...String(body.text ?? '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim()]
    .slice(0, CHAT.maxLength)
    .join('');
  if (!t) throw new Error('Pesan kosong');
  return { text: CHAT.filterProfanity ? censor(t) : t, emoji: false };
}
