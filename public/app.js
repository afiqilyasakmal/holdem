// Holdem Yuk! — browser client. Owns no game state: renders the server's per-player view.
import { play, isMuted, setMuted, playBoard, preload } from './sound.js';
const PROTOCOL = 1;
const POLL_MS = 1200;
const POLL_HIDDEN_MS = 4000;
const SESSION_KEY = 'holdem.session.v1';
const NAME_KEY = 'holdem.name';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => Number(n || 0).toLocaleString('id-ID');
const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
const AV_COLORS = ['#e4b75a', '#7fc8a9', '#f08a6c', '#9bb7f0', '#d7a1e8', '#f2d06b'];

let session = load(SESSION_KEY);
let view = null;
let clockOffset = 0; // serverNow - Date.now()
let pollTimer = null;
let inflight = false;
let raiseOpen = false;
let raiseValue = 0;
let actionsKey = '';
let lastTurnAlert = '';
let lastSeq = null; // last server event played as sound
let lastTickSec = 0;
let seatSlot = {}; // playerId -> table slot (pos-N), for chat bubbles
let chatMuted = load('holdem.chatMuted') === true;
let chatCoolUntil = 0;

const CHAT_PRESETS = [
  ['😏 Gertak', ['All-in nih, berani?', 'Kartu gue bagus banget, sumpah', 'Mending fold aja deh', 'Udah, ngalah aja', 'Yakin mau call?', 'Tinggal nunggu satu kartu lagi…']],
  ['🥺 Pura-pura lemah', ['Waduh, kartu gue jelek nih', 'Gue nekat aja deh', 'Bismillah aja', 'Aduh, salah pencet']],
  ['🔥 Ngompor', ['Cepetan dong, mikir apa sih', 'Takut ya?', 'Sultan mah bebas', 'Modal dikit, gaya selangit', 'Rebuy lagi nih?']],
  ['🎉 Reaksi', ['Hoki doang itu!', 'Bad beat parah', 'Nice hand!', 'Wkwkwk', 'GG']],
];
const CHAT_EMOJIS = ['😂', '😏', '😎', '🤔', '😱', '😭', '🤡', '🐔', '🔥', '💸', '🙏', '👀'];
const CHAT_MAX = 40;

// Soundboard: entries from /sounds/sounds.json; file-based ones only show once the file exists
let board = { maxSeconds: 5, sounds: [] };
const boardById = (id) => board.sounds.find((x) => x.id === id);
fetch('/sounds/sounds.json')
  .then((r) => r.json())
  .then(async (m) => {
    const list = Array.isArray(m.sounds) ? m.sounds : [];
    const ok = await Promise.all(
      list.map((x) => (x.synth ? true : fetch('/sounds/' + x.file, { method: 'HEAD' }).then((r) => r.ok).catch(() => false))),
    );
    board = { maxSeconds: Number(m.maxSeconds) || 5, sounds: list.filter((_, i) => ok[i]) };
  })
  .catch(() => {});
// decode clips after the first tap so they play instantly later
window.addEventListener('pointerdown', () => setTimeout(() => board.sounds.forEach((x) => x.file && preload('/sounds/' + x.file)?.catch(() => {})), 50), { once: true });

function load(k) {
  try { return JSON.parse(localStorage.getItem(k)); } catch { return null; }
}
function save(k, v) {
  try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {}
}

async function api(body) {
  const res = await fetch('/api/game', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ protocol: PROTOCOL, ...body }),
  });
  let data;
  try { data = await res.json(); } catch { data = { ok: false, error: 'Koneksi bermasalah' }; }
  if (!res.ok && data.ok !== false) data = { ok: false, status: res.status, error: 'Koneksi bermasalah' };
  return data;
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  if (err) play('error');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = 'toast'), 2600);
}

// ------------------------------------------------------------------ home
const params = new URLSearchParams(location.search);
$('#name').value = load(NAME_KEY) || '';
if (params.get('room')) $('#code').value = params.get('room').toUpperCase().slice(0, 4);

document.querySelectorAll('.tab').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.tab));
  }),
);
$('#code').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
});
$('#code').addEventListener('keydown', (e) => e.key === 'Enter' && $('#btn-join').click());

function getName() {
  const n = $('#name').value.trim();
  if (!n) {
    toast('Isi nama dulu ya', true);
    $('#name').focus();
    return null;
  }
  save(NAME_KEY, n);
  return n;
}

$('#btn-create').addEventListener('click', async (e) => {
  const name = getName();
  if (!name) return;
  const [sb, bb] = $('#blinds').value.split('/').map(Number);
  e.target.disabled = true;
  const r = await api({ op: 'create', name, startingStack: Number($('#stack').value), smallBlind: sb, bigBlind: bb });
  e.target.disabled = false;
  if (!r.ok) return toast(r.error, true);
  enterRoom(r);
});

$('#btn-join').addEventListener('click', async (e) => {
  const name = getName();
  if (!name) return;
  const code = $('#code').value.trim();
  if (code.length !== 4) return toast('Kode meja 4 karakter', true);
  e.target.disabled = true;
  const r = await api({ op: 'join', code, name });
  e.target.disabled = false;
  if (!r.ok) return toast(r.error, true);
  enterRoom(r);
});

function enterRoom(r) {
  lastSeq = null;
  session = { code: r.code, token: r.token };
  save(SESSION_KEY, session);
  history.replaceState(null, '', `?room=${r.code}`);
  $('#home').classList.add('hidden');
  $('#game').classList.remove('hidden');
  applyView(r.view);
  schedulePoll(0);
}

function exitToHome(msg) {
  lastSeq = null;
  session = null;
  view = null;
  save(SESSION_KEY, null);
  clearTimeout(pollTimer);
  history.replaceState(null, '', location.pathname);
  $('#game').classList.add('hidden');
  $('#home').classList.remove('hidden');
  closeSheet();
  if (msg) toast(msg, true);
}

// ------------------------------------------------------------------ polling
function schedulePoll(ms) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, ms ?? (document.hidden ? POLL_HIDDEN_MS : POLL_MS));
}
async function poll() {
  if (!session) return;
  if (inflight) return schedulePoll();
  inflight = true;
  try {
    const r = await api({ op: 'state', code: session.code, token: session.token, v: view?.v ?? -1 });
    if (!r.ok) {
      if (r.status === 401 || r.status === 404) return exitToHome(r.error);
    } else if (!r.same) applyView(r.view);
    else if (r.serverNow) clockOffset = r.serverNow - Date.now();
  } catch {
    /* offline blip – retry */
  } finally {
    inflight = false;
  }
  schedulePoll();
}
document.addEventListener('visibilitychange', () => session && schedulePoll(document.hidden ? undefined : 0));

async function send(op, extra = {}) {
  if (!session) return;
  const r = await api({ op, code: session.code, token: session.token, ...extra });
  if (!r.ok) {
    if (r.status === 401 || r.status === 404) return exitToHome(r.error);
    toast(r.error, true);
    schedulePoll(0);
    return r;
  }
  if (r.view) applyView(r.view);
  return r;
}

// ------------------------------------------------------------------ render
function cardHTML(c, cls = '') {
  if (!c) return `<div class="card back ${cls}"></div>`;
  const r = c[0] === 'T' ? '10' : c[0];
  const s = c[1];
  const red = s === 'h' || s === 'd' ? ' red' : '';
  return `<div class="card${red} ${cls}" data-c="${c}"><span class="r">${r}</span><span class="s">${SUIT[s]}</span></div>`;
}

function applyView(v) {
  if (v.protocol !== PROTOCOL) {
    toast('Versi game diperbarui — memuat ulang…');
    setTimeout(() => location.reload(), 800);
    return;
  }
  const prev = view;
  view = v;
  clockOffset = v.serverNow - Date.now();
  if (prev && prev.hand?.no !== v.hand?.no) raiseOpen = false;
  render();
  const soundTime = playEvents(v);
  // my turn alert
  const myTurn = v.hand?.toAct === v.meId;
  const key = `${v.hand?.no}-${v.hand?.street}-${v.hand?.currentBet}`;
  if (myTurn && lastTurnAlert !== key) {
    lastTurnAlert = key;
    play('yourTurn', soundTime + 0.1);
    if (navigator.userActivation?.hasBeenActive) try { navigator.vibrate?.(120); } catch {}
  }
  document.title = myTurn ? '🔔 Giliranmu! · Holdem Yuk!' : 'Holdem Yuk!';
}

// ------------------------------------------------------------------ sound effects
const ACTION_SOUND = { Fold: 'fold', Check: 'check', Call: 'call', Bet: 'bet', Raise: 'bet', 'All-in': 'allIn' };
const EVENT_GAP = { hand: 1.2, street: 0.5, showdown: 0.5, allIn: 0.7, win: 0.4 };

/** Play sounds for server events we haven't heard yet, spaced out in order. Returns total delay used. */
function playEvents(v) {
  const evs = v.events || [];
  const maxSeq = evs.length ? evs[evs.length - 1].seq : 0;
  if (lastSeq === null || document.hidden || maxSeq < lastSeq) {
    lastSeq = maxSeq; // first load / background tab / new room: don't replay history
    return 0;
  }
  const fresh = evs.filter((e) => e.seq > lastSeq).slice(-8);
  lastSeq = maxSeq;
  let at = 0;
  for (const e of fresh) {
    let name = null;
    let gap = 0.28;
    switch (e.type) {
      case 'act': name = ACTION_SOUND[e.action]; if (name === 'allIn') gap = EVENT_GAP.allIn; break;
      case 'hand': name = 'deal'; gap = EVENT_GAP.hand; break;
      case 'street': name = e.street === 'flop' ? 'flop' : 'flip'; gap = EVENT_GAP.street; break;
      case 'collect': name = 'collect'; break;
      case 'showdown': name = 'showdown'; gap = EVENT_GAP.showdown; break;
      case 'win': name = e.winners?.includes(v.meId) ? 'win' : 'otherWins'; gap = EVENT_GAP.win; break;
      case 'timeout': name = 'timeout'; break;
      case 'join': name = e.id === v.meId ? null : 'join'; break;
      case 'leave': name = 'leave'; break;
      case 'rebuy': name = 'rebuy'; break;
      case 'start': name = 'start'; break;
      case 'chat':
        if (!chatMuted) {
          if (e.sound) {
            const sb = boardById(e.text);
            if (!sb) continue; // sound not installed on this device
            showBubble({ ...e, text: `${sb.emoji} ${sb.label}` });
            playBoard(sb, board.maxSeconds);
          } else {
            showBubble(e);
            play('pop');
          }
        }
        continue;
    }
    if (name) {
      play(name, at);
      at += gap;
    }
  }
  return at;
}

// ------------------------------------------------------------------ quick chat
function showBubble(e) {
  const off = seatSlot[e.id];
  if (off === undefined) return;
  const layer = $('#bubbles');
  layer.querySelector(`[data-id="${e.id}"]`)?.remove();
  const b = document.createElement('div');
  const side = off === 1 || off === 2 ? ' side-l' : off === 4 || off === 5 ? ' side-r' : '';
  b.className = `bubble pos-${off}${side}${e.emoji ? ' emoji' : ''}${off === 3 ? ' below' : ''}`;
  b.dataset.id = e.id;
  b.textContent = e.text;
  layer.appendChild(b);
  setTimeout(() => b.remove(), e.emoji ? 2500 : 3600);
}

async function sendChat(body) {
  const wait = chatCoolUntil - Date.now();
  if (wait > 0) return toast(`Tunggu ${Math.ceil(wait / 1000)} detik lagi`, true);
  closeSheet();
  chatCoolUntil = Date.now() + 2000;
  $('#btn-chat').classList.add('cool');
  setTimeout(() => $('#btn-chat').classList.remove('cool'), 2000);
  await send('chat', body);
}

function openChat(tab = 'preset') {
  const card = $('#sheet-card');
  const tabs = [['preset', 'Kalimat'], ['sound', 'Suara'], ['emoji', 'Emoji'], ['type', 'Ketik']];
  let body = '';
  if (tab === 'preset')
    body = CHAT_PRESETS.map(([title, items]) => `<div class="chat-group"><h4>${title}</h4><div class="chat-chips">${items
      .map((t) => `<button data-chat-text="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>`).join('');
  if (tab === 'sound')
    body = board.sounds.length
      ? `<div class="sound-grid">${board.sounds.map((x) => `<button data-chat-sound="${esc(x.id)}"><span>${x.emoji}</span>${esc(x.label)}</button>`).join('')}</div>
        <p class="fine">Bunyi diputar di HP semua pemain${isMuted() ? ' (suaramu sedang 🔇)' : ''}.</p>`
      : '<p class="fine">Belum ada suara. Taruh file MP3 di folder <b>public/sounds/</b> (lihat README).</p>';
  if (tab === 'emoji') body = `<div class="emoji-grid">${CHAT_EMOJIS.map((e) => `<button data-chat-emoji="${e}">${e}</button>`).join('')}</div>`;
  if (tab === 'type')
    body = `<form class="chat-type" id="chat-form"><input id="chat-input" maxlength="${CHAT_MAX}" autocomplete="off" enterkeyhint="send" placeholder="Tulis pesan… (maks ${CHAT_MAX})"><button class="btn primary" type="submit">Kirim</button></form>
      <div class="chat-count"><span id="chat-count">0</span>/${CHAT_MAX}</div>`;
  card.innerHTML = `<div class="chat-tabs">${tabs.map(([k, l]) => `<button data-chat-tab="${k}" class="${k === tab ? 'active' : ''}">${l}</button>`).join('')}</div>
    <div class="chat-pane">${body}</div>
    <button class="btn ghost" data-act="close-sheet">Tutup</button>`;
  card.querySelectorAll('[data-chat-tab]').forEach((b) => b.addEventListener('click', () => openChat(b.dataset.chatTab)));
  card.querySelectorAll('[data-chat-text]').forEach((b) => b.addEventListener('click', () => sendChat({ text: b.dataset.chatText })));
  card.querySelectorAll('[data-chat-sound]').forEach((b) => b.addEventListener('click', () => sendChat({ kind: 'sound', text: b.dataset.chatSound })));
  card.querySelectorAll('[data-chat-emoji]').forEach((b) => b.addEventListener('click', () => sendChat({ kind: 'emoji', text: b.dataset.chatEmoji })));
  const form = card.querySelector('#chat-form');
  if (form) {
    const input = $('#chat-input');
    input.addEventListener('input', () => ($('#chat-count').textContent = [...input.value].length));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const text = input.value.trim();
      if (text) sendChat({ text });
    });
    input.focus();
  }
  $('#sheet').classList.remove('hidden');
}
$('#btn-chat').addEventListener('click', () => openChat());

function renderSoundBtn() {
  const b = $('#btn-sound');
  b.textContent = isMuted() ? '🔇' : '🔊';
  b.setAttribute('aria-label', isMuted() ? 'Nyalakan suara' : 'Matikan suara');
  b.title = isMuted() ? 'Suara mati' : 'Suara nyala';
}
$('#btn-sound').addEventListener('click', () => {
  setMuted(!isMuted());
  renderSoundBtn();
  if (!isMuted()) play('call');
});
renderSoundBtn();

function render() {
  const v = view;
  if (!v) return;
  $('#room-code').textContent = v.code;
  $('#store-warning').classList.toggle('hidden', v.store !== 'memory' || /^(localhost|127\.)/.test(location.hostname));
  const h = v.hand;
  const streetName = { preflop: 'Pre-flop', flop: 'Flop', turn: 'Turn', river: 'River', showdown: 'Showdown', done: 'Selesai' };
  $('#hand-info').textContent =
    v.phase === 'lobby'
      ? `Lobby · ${v.players.length}/6 pemain`
      : h
        ? `Hand #${h.no} · ${streetName[h.street]} · Blind ${fmt(v.settings.smallBlind)}/${fmt(v.settings.bigBlind)}`
        : '';

  renderSeats(v);
  renderCenter(v);
  renderDock(v);
  $('#log-list').innerHTML = v.log.map((l) => `<li>${esc(l.m)}</li>`).join('');
}

function renderSeats(v) {
  const me = v.players.find((p) => p.id === v.meId);
  const mySeat = me ? me.seat : 0;
  const h = v.hand;
  const over = h && (h.street === 'showdown' || h.street === 'done');
  const winners = new Set();
  const won = {};
  if (over && h.result) for (const pot of h.result.pots) for (const id of pot.winners) {
    winners.add(id);
    won[id] = (won[id] || 0) + (pot.payouts[id] || 0);
  }
  // spread players evenly around the table, me always at the bottom (slot 0), clockwise
  const SLOTS = { 1: [0], 2: [0, 3], 3: [0, 2, 4], 4: [0, 2, 3, 4], 5: [0, 1, 2, 4, 5], 6: [0, 1, 2, 3, 4, 5] };
  const ordered = v.players.slice().sort((a, b) => ((a.seat - mySeat + 6) % 6) - ((b.seat - mySeat + 6) % 6));
  const slots = SLOTS[ordered.length] || SLOTS[6];
  seatSlot = Object.fromEntries(ordered.map((p, i) => [p.id, slots[i]]));
  let html = '';
  if (v.phase === 'lobby')
    for (let off = 0; off < 6; off++)
      if (!slots.includes(off)) html += `<div class="seat empty pos-${off}"><div class="plate">Kursi kosong</div></div>`;
  for (let i = 0; i < ordered.length; i++) {
    const p = ordered[i];
    const off = slots[i];
    const acting = h && h.toAct === p.id;
    const cls = ['seat', `pos-${off}`, acting && 'acting', p.folded && 'folded', p.away && 'away', winners.has(p.id) && 'winner', p.id === v.meId && 'me'].filter(Boolean).join(' ');
    let cards = '';
    if (p.inHand && p.hasCards) {
      const show = p.cards || [null, null];
      const best = over && h.result?.hands?.[p.id]?.cards || [];
      cards = show.map((c) => cardHTML(c, c && over && best.length ? (best.includes(c) ? 'hi' : 'dim') : '')).join('');
    }
    let badge = '';
    if (winners.has(p.id)) badge = `<div class="badge win">+${fmt(won[p.id])}</div>`;
    if (over && h.result?.showdown && h.result.hands[p.id]) badge += `<div class="badge hand" title="${esc(h.result.hands[p.id].desc || '')}">${esc(h.result.hands[p.id].name)}</div>`;
    else if (!winners.has(p.id)) {
      if (p.away) badge = `<div class="badge">Away</div>`;
      else if (h && !p.inHand && v.phase === 'playing') badge = `<div class="badge">${p.chips > 0 ? 'Menunggu' : 'Bangkrut'}</div>`;
      else if (p.last) badge = `<div class="badge">${esc(p.last)}</div>`;
    }
    const color = AV_COLORS[p.seat % AV_COLORS.length];
    const ring = acting ? `<svg viewBox="0 0 36 36"><circle class="timer-ring" cx="18" cy="18" r="16.5" pathLength="100" stroke-dasharray="100" stroke-dashoffset="0"/></svg>` : '';
    html += `<div class="${cls}">
      <div class="cards-row">${cards}</div>
      <div class="plate">
        <div class="avatar" style="--av:${color}">${esc(p.name[0].toUpperCase())}${ring}</div>
        <div class="pinfo"><div class="pname${p.name.length > 11 ? ' long' : ''}" title="${esc(p.name)}">${esc(p.name)}${p.isHost ? '<span class="host-tag">★</span>' : ''}</div><div class="pchips">${fmt(p.chips)}</div></div>
      </div>
      ${badge}
      ${h && h.button === p.seat && v.phase === 'playing' ? '<div class="dealer">D</div>' : ''}
    </div>`;
    if (p.bet > 0 && !over) html += `<div class="bet pos-${off}"><span class="chip-ico"></span>${fmt(p.bet)}</div>`;
  }
  $('#seats').innerHTML = html;
  updateTimer();
}

function renderCenter(v) {
  const h = v.hand;
  const el = $('#center');
  if (v.phase === 'lobby') {
    const n = v.players.length;
    const host = v.players.find((p) => p.isHost);
    el.innerHTML = `<div class="lobby-box">
      <p>Bagikan kode ini ke teman:</p>
      <div class="lobby-code">${esc(v.code)}</div>
      <button class="btn ghost" data-act="share">Salin link undangan</button>
      <h2>${n < 2 ? 'Menunggu pemain lain…' : `${n} pemain siap`}</h2>
      ${v.canStart
        ? `<button class="btn primary" data-act="start" ${n < 2 ? 'disabled' : ''}>Mulai Permainan</button>`
        : `<p>Menunggu ${esc(host?.name || 'host')} memulai</p>`}
    </div>`;
    return;
  }
  if (!h) {
    el.innerHTML = '';
    return;
  }
  const over = h.street === 'showdown' || h.street === 'done';
  const best = new Set();
  if (over && h.result?.showdown) for (const pot of h.result.pots) for (const id of pot.winners) for (const c of h.result.hands[id]?.cards || []) best.add(c);
  const board = [0, 1, 2, 3, 4]
    .map((i) => (h.board[i] ? cardHTML(h.board[i], over && best.size ? (best.has(h.board[i]) ? 'hi' : 'dim') : '') : '<div class="card slot"></div>'))
    .join('');
  let banner = '';
  if (over && h.result) {
    const nameOf = (id) => v.players.find((p) => p.id === id)?.name || '?';
    const main = h.result.pots[0];
    if (main) {
      const ws = main.winners.map(nameOf).join(' & ');
      const w0 = h.result.hands[main.winners[0]];
      const hn = h.result.showdown ? (main.winners.length > 1 ? `Seri, pot dibagi · ${w0?.desc || ''}` : w0?.desc || w0?.name) : '';
      banner = `<div class="banner">${esc(ws)} menang ${fmt(h.result.pots.reduce((s, p) => s + p.amount, 0))}${hn ? ` · ${esc(hn)}` : ''}</div>`;
      if (h.result.pots.length > 1) banner = `<div class="banner">${h.result.pots.map((p, i) => `${i ? 'Side' : 'Main'} ${fmt(p.amount)}: ${esc(p.winners.map(nameOf).join(' & '))}`).join(' · ')}</div>`;
    }
  }
  el.innerHTML = `<div class="board">${board}</div>
    <div class="pot"><span class="chip-ico"></span>Pot ${fmt(h.potTotal)}</div>${banner}`;
}

function renderDock(v) {
  const me = v.players.find((p) => p.id === v.meId);
  const h = v.hand;
  if (!me) return;
  const myCards = me.cards ? me.cards.map((c) => cardHTML(c)).join('') : '';
  const hn = h?.myHandName && !me.folded ? `<div class="hn">${esc(h.myHandName)}</div>` : '';
  $('#me').innerHTML = `${myCards ? `<div class="my-cards">${myCards}</div>` : ''}
    <div class="meta"><b>${esc(me.name)}${me.folded ? ' · fold' : ''}</b><div class="c">${fmt(me.chips)} chip</div>${hn}</div>`;

  const a = v.actions;
  const key = JSON.stringify([h?.no, h?.street, h?.toAct, h?.currentBet, a, me.away, v.canRebuy, v.phase, raiseOpen]);
  if (key === actionsKey) return;
  actionsKey = key;
  const box = $('#actions');
  if (a) {
    const callLbl = a.canCheck ? 'Check' : a.toCall >= me.chips ? 'All-in' : 'Call';
    const raiseLbl = a.isBet ? 'Bet' : 'Raise';
    if (!raiseOpen) {
      box.innerHTML = `<div class="act-row">
        <button class="btn fold" data-act="fold">Fold</button>
        <button class="btn call" data-act="${a.canCheck ? 'check' : 'call'}">${callLbl}${a.canCheck ? '' : `<small>${fmt(a.toCall)}</small>`}</button>
        <button class="btn raise" data-act="open-raise" ${a.canRaise ? '' : 'disabled'}>${raiseLbl}<small>${a.canRaise ? `min ${fmt(a.minRaiseTo)}` : '—'}</small></button>
      </div>`;
    } else {
      raiseValue = Math.min(Math.max(raiseValue || a.minRaiseTo, a.minRaiseTo), a.maxRaiseTo);
      const pot = (h.potTotal || 0) + a.toCall;
      const presets = [
        ['½ Pot', Math.round(h.currentBet + pot / 2)],
        ['¾ Pot', Math.round(h.currentBet + (pot * 3) / 4)],
        ['Pot', Math.round(h.currentBet + pot)],
        ['All-in', a.maxRaiseTo],
      ];
      box.innerHTML = `<div class="raise-panel">
        <div class="raise-top">
          <input type="range" id="raise-range" min="${a.minRaiseTo}" max="${a.maxRaiseTo}" step="${v.settings.smallBlind}" value="${raiseValue}">
          <input class="raise-amt" id="raise-amt" type="number" inputmode="numeric" min="${a.minRaiseTo}" max="${a.maxRaiseTo}" value="${raiseValue}">
        </div>
        <div class="presets">${presets
          .map(([l, n]) => `<button class="btn" data-preset="${Math.min(Math.max(n, a.minRaiseTo), a.maxRaiseTo)}">${l}</button>`)
          .join('')}</div>
        <div class="act-row">
          <button class="btn ghost" data-act="close-raise">Batal</button>
          <button class="btn raise" data-act="raise" style="grid-column: span 2">${raiseLbl} ke <span id="raise-lbl">${fmt(raiseValue)}</span></button>
        </div>
      </div>`;
      const range = $('#raise-range');
      const amt = $('#raise-amt');
      const set = (n) => {
        raiseValue = Math.min(Math.max(Math.round(Number(n) || a.minRaiseTo), a.minRaiseTo), a.maxRaiseTo);
        range.value = raiseValue;
        $('#raise-lbl').textContent = raiseValue >= a.maxRaiseTo ? 'All-in' : fmt(raiseValue);
      };
      range.addEventListener('input', () => {
        set(range.value);
        amt.value = raiseValue;
      });
      amt.addEventListener('change', () => {
        set(amt.value);
        amt.value = raiseValue;
      });
      box.querySelectorAll('[data-preset]').forEach((b) =>
        b.addEventListener('click', () => {
          set(b.dataset.preset);
          amt.value = raiseValue;
        }),
      );
      set(raiseValue);
    }
    return;
  }
  // not my turn
  let msg = '';
  const btns = [];
  if (v.phase === 'lobby') msg = v.canStart ? 'Kamu host — tekan Mulai saat semua siap' : 'Menunggu host memulai…';
  else if (h && (h.street === 'showdown' || h.street === 'done')) msg = 'Hand berikutnya sebentar lagi…';
  else if (h?.toAct) {
    const t = v.players.find((p) => p.id === h.toAct);
    msg = me.inHand && !me.folded ? `Menunggu ${esc(t?.name || '')}…` : `Giliran ${esc(t?.name || '')}`;
  }
  if (v.canRebuy) btns.push(`<button class="btn primary" data-act="rebuy">Rebuy ${fmt(v.settings.startingStack)}</button>`);
  if (me.away) btns.push(`<button class="btn primary" data-act="back">Kembali main</button>`);
  box.innerHTML = `<div class="wait-row"><div class="wait-msg">${msg}</div>${btns.join('')}</div>`;
}

function updateTimer() {
  const ring = document.querySelector('.timer-ring');
  const h = view?.hand;
  if (!ring || !h?.deadline) return;
  const total = view.settings.turnSeconds * 1000;
  const left = Math.max(0, h.deadline - (Date.now() + clockOffset));
  ring.setAttribute('stroke-dashoffset', String(100 - (left / total) * 100));
  if (h.toAct === view.meId && left > 0 && left <= 5000) {
    const sec = Math.ceil(left / 1000);
    if (sec !== lastTickSec) {
      lastTickSec = sec;
      play('tick', 0, sec <= 3);
    }
  } else lastTickSec = 0;
  ring.style.stroke = left < 8000 ? '#ff7a5c' : '';
}
setInterval(updateTimer, 250);

// ------------------------------------------------------------------ interactions
function inviteLink() {
  return `${location.origin}/?room=${view?.code || session?.code}`;
}
async function share() {
  const url = inviteLink();
  const text = `Ayo main poker! Kode meja: ${view.code}`;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: 'Holdem Yuk!', text, url }); return; } catch {}
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    toast('Link undangan disalin');
  } catch {
    toast(`Kode: ${view.code}`);
  }
}
$('#btn-code').addEventListener('click', share);
$('#btn-log').addEventListener('click', () => $('#log').classList.toggle('open'));
$('#log').addEventListener('click', () => $('#log').classList.remove('open'));

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  if (act === 'share') return share();
  if (act === 'open-raise') { raiseOpen = true; raiseValue = view.actions.minRaiseTo; actionsKey = ''; return render(); }
  if (act === 'close-raise') { raiseOpen = false; actionsKey = ''; return render(); }
  b.disabled = true;
  try {
    if (act === 'start') await send('start');
    else if (['fold', 'check', 'call'].includes(act)) await send('act', { action: act });
    else if (act === 'raise') { raiseOpen = false; await send('act', { action: 'raise', amount: raiseValue }); }
    else if (act === 'rebuy') await send('rebuy');
    else if (act === 'back') await send('away', { away: false });
    else if (act === 'sitout') { closeSheet(); await send('away', { away: true }); }
    else if (act === 'leave') {
      closeSheet();
      await send('leave');
      exitToHome();
      toast('Kamu keluar dari meja');
    } else if (act === 'kick') { closeSheet(); await send('kick', { targetId: b.dataset.id }); }
    else if (act === 'close-sheet') closeSheet();
    else if (act === 'toggle-chat') {
      chatMuted = !chatMuted;
      save('holdem.chatMuted', chatMuted);
      if (chatMuted) $('#bubbles').innerHTML = '';
      closeSheet();
      toast(chatMuted ? 'Chat dibisukan' : 'Chat ditampilkan');
    }
  } finally {
    b.disabled = false;
    actionsKey = '';
    render();
  }
});

// keyboard shortcuts on laptop: F fold, C check/call, R raise
document.addEventListener('keydown', (e) => {
  if (!view || e.target.matches('input, select, textarea')) return;
  const k = e.key.toLowerCase();
  if (k === 't' && $('#sheet').classList.contains('hidden')) {
    e.preventDefault();
    return openChat();
  }
  if (!view.actions) return;
  if (k === 'f') document.querySelector('[data-act="fold"]')?.click();
  if (k === 'c') document.querySelector('[data-act="check"], [data-act="call"]')?.click();
  if (k === 'r') document.querySelector('[data-act="open-raise"]')?.click();
});

$('#btn-menu').addEventListener('click', () => {
  const v = view;
  if (!v) return;
  const me = v.players.find((p) => p.id === v.meId);
  const isHost = v.hostId === v.meId;
  $('#sheet-card').innerHTML = `<h3>Meja ${esc(v.code)}</h3>
    <div class="plist">${v.players
      .map((p) => `<div><span>${esc(p.name)}${p.isHost ? ' ★' : ''} · ${fmt(p.chips)}</span>${isHost && p.id !== v.meId ? `<button class="btn ghost" data-act="kick" data-id="${p.id}">Keluarkan</button>` : ''}</div>`)
      .join('')}</div>
    <p class="fine">Blind ${fmt(v.settings.smallBlind)}/${fmt(v.settings.bigBlind)} · Chip awal ${fmt(v.settings.startingStack)} · ${v.settings.turnSeconds} dtk/giliran</p>
    <button class="btn" data-act="share">Bagikan link undangan</button>
    <button class="btn" data-act="toggle-chat">${chatMuted ? 'Tampilkan chat' : 'Bisukan chat'}</button>
    ${v.phase === 'playing' && !me?.away ? '<button class="btn" data-act="sitout">Duduk dulu (skip hand berikutnya)</button>' : ''}
    <button class="btn danger" data-act="leave">Keluar dari meja</button>
    <button class="btn ghost" data-act="close-sheet">Tutup</button>`;
  $('#sheet').classList.remove('hidden');
});
$('#sheet').addEventListener('click', (e) => e.target.id === 'sheet' && closeSheet());
function closeSheet() {
  $('#sheet').classList.add('hidden');
}

// ------------------------------------------------------------------ boot
(async function boot() {
  if (!session) return;
  // opened an invite link for another table → stay on home with that code prefilled
  if (params.get('room') && params.get('room').toUpperCase() !== session.code) return;
  const r = await api({ op: 'state', code: session.code, token: session.token });
  if (r.ok && r.view) {
    $('#home').classList.add('hidden');
    $('#game').classList.remove('hidden');
    applyView(r.view);
    schedulePoll();
  } else {
    save(SESSION_KEY, null);
    session = null;
  }
})();
