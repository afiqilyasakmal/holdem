// Holdem Yuk! — browser client. Owns no game state: renders the server's per-player view.
import * as FX from './fx.js';
import { play, isMuted, setMuted, playBoard, preload, audioReady, unlock, canForceSound, isForceSound, setForceSound } from './sound.js';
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
let boardReveal = { no: null, times: {} }; // board index -> ms timestamp when its flip starts
let dealTimes = { no: null, map: {} }; // playerId -> [ms, ms] when each hole card lands
// While the board is still being turned over, hold back anything that gives the result away
let resultGate = { no: null, showAt: 0, winAt: 0, payouts: {} };
function gateFor(v) {
  const h = v.hand;
  const now = Date.now();
  const g = h && resultGate.no === h.no ? resultGate : null;
  const flipsPending = h && boardReveal.no === h.no && Object.values(boardReveal.times).some((t) => t + 450 > now);
  return {
    hideCards: !!g && now < g.showAt, // opponents' hole cards still face down
    hideResult: !!g && now < g.winAt, // winners, banner, +chips, rebuy
    flipsPending: !!flipsPending,
    payouts: g && now < g.winAt ? g.payouts : {},
  };
}
function rerenderAt(ms) {
  const d = ms - Date.now();
  if (d > 0) setTimeout(() => { actionsKey = ''; render(); }, d + 30);
}
let swapMode = 'continue'; // spectator's choice: 'continue' (lanjutin chip) | 'fresh' (mulai dari awal)
const nameIsMe = (v, name) => nameOf(v, v.meId) === name;
const nameOf = (v, id) => v.players.find((p) => p.id === id)?.name || v.spectators?.find((s) => s.id === id)?.name || '?';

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
  renderCodeCards();
});
// the join code is shown on four playing cards that turn face up as you type
const CODE_SUITS = ['♠', '♥', '♣', '♦'];
function renderCodeCards() {
  const v = $('#code').value;
  $('#code-cards').innerHTML = [0, 1, 2, 3]
    .map((i) => {
      const ch = v[i];
      const red = i % 2 === 1;
      return `<div class="code-card${ch ? ' up' : ''}${i === v.length ? ' cursor' : ''}"><div class="back"></div><div class="face${red ? ' red' : ''}"><small>${CODE_SUITS[i]}</small>${ch ? esc(ch) : ''}</div></div>`;
    })
    .join('');
}
for (const ev of ['focus', 'blur']) $('#code').addEventListener(ev, renderCodeCards);
renderCodeCards();
// chip / blind pickers write into hidden inputs read by "Bikin meja"
document.querySelectorAll('[data-stack]').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('[data-stack]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
    $('#stack').value = b.dataset.stack;
  }),
);
document.querySelectorAll('[data-blinds]').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('[data-blinds]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
    $('#blinds').value = b.dataset.blinds;
  }),
);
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

async function joinRoom(btn, spectate) {
  const name = getName();
  if (!name) return;
  const code = $('#code').value.trim();
  if (code.length !== 4) return toast('Kode meja 4 karakter', true);
  btn.disabled = true;
  const r = await api({ op: 'join', code, name, spectate });
  btn.disabled = false;
  if (!r.ok) return toast(r.error, true);
  enterRoom(r);
  if (r.spectator && !spectate) toast('Meja penuh — kamu masuk sebagai penonton 👀');
}
$('#btn-join').addEventListener('click', (e) => joinRoom(e.currentTarget, false));
$('#btn-watch').addEventListener('click', (e) => joinRoom(e.currentTarget, true));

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
      if (r.status === 401 || r.status === 404 || r.status === 410) return exitToHome(r.error);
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
    if (r.status === 401 || r.status === 404 || r.status === 410) return exitToHome(r.error);
    toast(r.error, true);
    schedulePoll(0);
    return r;
  }
  if (r.view) applyView(r.view);
  return r;
}

// ------------------------------------------------------------------ render
/** anim: { cls, startMs } → CSS animation that starts at an absolute time (survives re-renders mid-animation) */
function animAttr(startMs, keepMs) {
  if (!startMs || !FX.enabled()) return null;
  const d = startMs - Date.now();
  if (d < -keepMs) return null;
  return `style="--d:${(d / 1000).toFixed(3)}s"`;
}
function cardHTML(c, cls = '', style = '') {
  if (!c) return `<div class="card back ${cls}" ${style}></div>`;
  const r = c[0] === 'T' ? '10' : c[0];
  const s = c[1];
  const red = s === 'h' || s === 'd' ? ' red' : '';
  return `<div class="card${red} ${cls}" data-c="${c}" ${style}><span class="r">${r}</span><span class="s">${SUIT[s]}</span></div>`;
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
  if (prev && prev.code === v.code && prev.role !== v.role)
    toast(v.role === 'player' ? '🪑 Kamu sekarang main!' : '👀 Kamu sekarang menonton');
  const plan = planEvents(v); // schedules card flips/deals so the render below already knows them
  render();
  const soundTime = runPlan(plan, v);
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

/** Work out which server events are new and when each one fires (seconds from now). */
function planEvents(v) {
  const evs = v.events || [];
  const maxSeq = evs.length ? evs[evs.length - 1].seq : 0;
  if (lastSeq === null || document.hidden || maxSeq < lastSeq) {
    lastSeq = maxSeq; // first load / background tab / new room: don't replay history
    return { items: [], total: 0 };
  }
  const fresh = evs.filter((e) => e.seq > lastSeq).slice(-8);
  lastSeq = maxSeq;
  const items = [];
  let at = 0;
  for (const e of fresh) {
    let name = null;
    let gap = 0.28;
    switch (e.type) {
      case 'act': name = ACTION_SOUND[e.action]; if (name === 'allIn') gap = EVENT_GAP.allIn; break;
      case 'hand': name = 'deal'; gap = EVENT_GAP.hand; break;
      case 'street': name = e.street === 'flop' ? 'flop' : 'flip'; gap = EVENT_GAP.street; break;
      case 'collect': name = 'collect'; gap = 0.45; break;
      case 'showdown': name = 'showdown'; gap = EVENT_GAP.showdown; break;
      case 'win': name = e.winners?.includes(v.meId) ? 'win' : 'otherWins'; gap = EVENT_GAP.win; break;
      case 'timeout': name = 'timeout'; break;
      case 'join': name = e.id === v.meId ? null : 'join'; break;
      case 'leave': name = 'leave'; break;
      case 'rebuy': name = 'rebuy'; break;
      case 'request':
        if (e.to === v.meId) {
          name = 'yourTurn';
          if (navigator.userActivation?.hasBeenActive) try { navigator.vibrate?.([80, 60, 80]); } catch {}
        }
        break;
      case 'accepted': name = e.from === v.meId || e.to === v.meId ? 'start' : null; break;
      case 'declined': name = e.from === v.meId ? 'error' : null; break;
      case 'swap': name = 'start'; break;
      case 'sit': name = 'join'; break;
      case 'start': name = 'start'; break;
      case 'host':
        if (e.id === v.meId) setTimeout(() => toast('👑 Kamu sekarang host'), 300);
        break;
      case 'ending': setTimeout(() => toast('🏁 Ini hand terakhir'), 200); break;
      case 'ended': name = v.final?.standings?.[0] && nameIsMe(v, v.final.standings[0].name) ? 'win' : 'start'; break;
      case 'restart': name = 'shuffle'; break;
      case 'chat':
        items.push({ e, at: 0, name: null });
        continue;
    }
    items.push({ e, at, name });
    if (FX.enabled()) scheduleCards(e, v, at);
    if (name) at += gap;
  }
  return { items, total: at };
}

/** Timestamps for dealt hole cards and board flips, read by the renderers. */
function scheduleCards(e, v, at) {
  const base = Date.now() + at * 1000;
  const h = v.hand;
  if (e.type === 'hand' && h) {
    boardReveal = { no: e.no, times: {} };
    const inHand = v.players.filter((p) => p.inHand).sort((a, b) => ((a.seat - h.button + 5) % 6) - ((b.seat - h.button + 5) % 6));
    const n = inHand.length;
    const map = {};
    inHand.forEach((p, i) => (map[p.id] = [base + 700 + i * 110, base + 700 + (n + i) * 110]));
    dealTimes = { no: e.no, map };
  }
  if (e.type === 'street' && h) {
    if (boardReveal.no !== h.no) boardReveal = { no: h.no, times: {} };
    const idx = { flop: [0, 1, 2], turn: [3], river: [4] }[e.street] || [];
    idx.forEach((k, i) => (boardReveal.times[k] = base + i * 150));
    rerenderAt(base + idx.length * 150 + 500); // hand name etc. once the cards are face up
  }
  if (e.type === 'showdown' && h) {
    if (resultGate.no !== h.no) resultGate = { no: h.no, showAt: 0, winAt: 0, payouts: {} };
    resultGate.showAt = base;
    rerenderAt(base);
  }
  if (e.type === 'win' && h) {
    if (resultGate.no !== h.no) resultGate = { no: h.no, showAt: base, winAt: 0, payouts: {} };
    resultGate.winAt = base;
    resultGate.payouts = e.payouts || {};
    rerenderAt(base);
  }
}

/** Play sounds and animations for the planned events. Returns total delay used (s). */
function runPlan(plan, v) {
  for (const { e, at, name } of plan.items) {
    if (e.type === 'chat') {
      if (chatMuted) continue;
      if (e.sound) {
        const sb = boardById(e.text);
        if (!sb) continue; // sound not installed on this device
        showBubble({ ...e, text: `${sb.emoji} ${sb.label}` });
        playBoard(sb, board.maxSeconds);
      } else {
        showBubble(e);
        play('pop');
      }
      continue;
    }
    if (name) play(name, at);
    if (FX.enabled()) setTimeout(() => runFx(e), at * 1000);
  }
  return plan.total;
}

const chipCount = (amount) => Math.max(1, Math.min(5, Math.round(Math.log2(Math.max(1, amount / (view?.settings.bigBlind || 20))) + 1)));

function runFx(e) {
  const v = view;
  if (!v || document.hidden) return;
  const slot = (id) => seatSlot[id];
  if (e.type === 'act') {
    const off = slot(e.id);
    if (off === undefined) return;
    if (e.action === 'Fold') {
      const from = FX.cardsPoint(off, e.id === v.meId);
      const to = FX.potPoint();
      FX.card(from, to, 0, { dur: 380, fade: true });
      FX.card(from, to, 70, { dur: 380, fade: true });
    } else if (['Call', 'Bet', 'Raise', 'All-in'].includes(e.action)) {
      const n = { Call: 2, Bet: 3, Raise: 3, 'All-in': 6 }[e.action];
      FX.chips(FX.seatPoint(off), FX.betPoint(off), n);
    }
  }
  if (e.type === 'collect') {
    const pot = FX.potPoint();
    Object.entries(e.bets || {}).forEach(([id, amt], i) => {
      const off = slot(id);
      if (off !== undefined) FX.chips(FX.betPoint(off), pot, chipCount(amt), i * 40, 420);
    });
  }
  if (e.type === 'hand') {
    const center = FX.potPoint();
    for (const [id, times] of Object.entries(dealTimes.map)) {
      const off = slot(id);
      if (off === undefined) continue;
      const to = FX.cardsPoint(off, id === v.meId);
      for (const t of times) FX.card(center, to, t - 260 - Date.now(), { dur: 260, small: id !== v.meId });
    }
  }
  if (e.type === 'win') {
    const pot = FX.potPoint();
    const payouts = e.payouts || {};
    const total = Object.values(payouts).reduce((a, b) => a + b, 0);
    const tableChips = v.players.reduce((s, p) => s + p.chips, 0);
    for (const [id, amt] of Object.entries(payouts)) {
      const off = slot(id);
      if (off === undefined) continue;
      const at = FX.seatPoint(off);
      FX.chips(pot, at, Math.min(6, chipCount(amt) + 1), 0, 560);
      const p = v.players.find((x) => x.id === id);
      if (p) {
        FX.roll(`.seat.pos-${off} .pchips`, p.chips - amt, p.chips, fmt, 120);
        if (id === v.meId) FX.roll('#me .c', p.chips - amt, p.chips, (n) => `${fmt(n)} chip`, 120);
      }
      FX.confetti(at, id === v.meId ? 20 : 12, 450);
    }
    if (total > 0 && total >= tableChips * 0.5) FX.banner(`BIG POT! ${fmt(total)}`, 300);
  }
}

// ------------------------------------------------------------------ quick chat
function showBubble(e) {
  const off = seatSlot[e.id];
  const layer = $('#bubbles');
  if (off === undefined) {
    // spectator: bubble at the top of the table with their name
    const sp = view?.spectators?.find((x) => x.id === e.id);
    if (!sp) return;
    layer.querySelector('.bubble.spec')?.remove();
    const b = document.createElement('div');
    b.className = `bubble spec${e.emoji ? ' emoji' : ''}`;
    b.textContent = e.emoji ? `👀 ${sp.name} ${e.text}` : `👀 ${sp.name}: ${e.text}`;
    if (e.emoji) b.style.fontSize = '22px';
    layer.appendChild(b);
    setTimeout(() => b.remove(), 3600);
    return;
  }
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

  if (v.ending && v.phase === 'playing') $('#hand-info').textContent = '🏁 Hand terakhir · ' + $('#hand-info').textContent;
  if (v.phase === 'ended') $('#hand-info').textContent = '🏁 Permainan selesai';
  renderFinal(v);
  const pill = $('#btn-specs');
  const nSpec = v.spectators?.length || 0;
  pill.classList.toggle('hidden', nSpec === 0);
  pill.textContent = `👀 ${nSpec} penonton`;
  if (v.role === 'spectator') $('#hand-info').textContent = '👀 Menonton · ' + $('#hand-info').textContent;
  renderSeats(v);
  renderCenter(v);
  renderDock(v);
  $('#log-list').innerHTML = v.log.map((l) => `<li>${esc(l.m)}</li>`).join('');
}

function renderSeats(v) {
  const me = v.players.find((p) => p.id === v.meId);
  const mySeat = me ? me.seat : 0;
  const h = v.hand;
  const g = gateFor(v);
  const over = h && (h.street === 'showdown' || h.street === 'done') && !g.hideResult;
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
      const show = (g.hideCards && p.id !== v.meId ? null : p.cards) || [null, null];
      const best = over && h.result?.hands?.[p.id]?.cards || [];
      const dt = dealTimes.no === h?.no ? dealTimes.map[p.id] : null;
      cards = show
        .map((c, k) => {
          const st = dt ? animAttr(dt[k], 300) : null;
          return cardHTML(c, `${c && over && best.length ? (best.includes(c) ? 'hi' : 'dim') : ''}${st ? ' arrive' : ''}`, st || '');
        })
        .join('');
    }
    let badge = '';
    if (winners.has(p.id)) badge = `<div class="badge win">+${fmt(won[p.id])}</div>`;
    if (over && h.result?.showdown && h.result.hands[p.id]) badge += `<div class="badge hand" title="${esc(h.result.hands[p.id].desc || '')}">${esc(h.result.hands[p.id].name)}</div>`;
    else if (!winners.has(p.id)) {
      if (p.away) badge = `<div class="badge">Away</div>`;
      else if (h && !p.inHand && v.phase === 'playing' && !g.hideResult) badge = `<div class="badge">${p.chips > 0 ? 'Menunggu' : 'Bangkrut'}</div>`;
      else if (p.last) badge = `<div class="badge">${esc(p.last)}</div>`;
    }
    const rq = (v.requests || []).find((r) => r.to === p.id);
    const reqTag = rq ? `<div class="req-tag${rq.accepted ? ' ok' : ''}">${rq.accepted ? '🔁' : '🙋'} ${esc(nameOf(v, rq.from))}</div>` : '';
    const color = AV_COLORS[p.seat % AV_COLORS.length];
    const ring = acting ? `<svg viewBox="0 0 36 36"><circle class="timer-ring" cx="18" cy="18" r="16.5" pathLength="100" stroke-dasharray="100" stroke-dashoffset="0"/></svg>` : '';
    html += `<div class="${cls}">
      <div class="cards-row">${cards}</div>
      <div class="plate">
        <div class="avatar" style="--av:${color}">${esc(p.name[0].toUpperCase())}${ring}</div>
        <div class="pinfo"><div class="pname${p.name.length > 11 ? ' long' : ''}" title="${esc(p.name)}">${esc(p.name)}${p.isHost ? '<span class="host-tag">★</span>' : ''}</div><div class="pchips">${fmt(p.chips - (g.payouts[p.id] || 0))}</div></div>
      </div>
      ${badge}${reqTag}
      ${h && h.button === p.seat && v.phase === 'playing' ? '<div class="dealer">D</div>' : ''}
    </div>`;
    if (p.bet > 0 && !(h && (h.street === 'showdown' || h.street === 'done'))) html += `<div class="bet pos-${off}"><span class="chip-ico"></span>${fmt(p.bet)}</div>`;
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
  const g = gateFor(v);
  const over = (h.street === 'showdown' || h.street === 'done') && !g.hideResult;
  const best = new Set();
  if (over && h.result?.showdown) for (const pot of h.result.pots) for (const id of pot.winners) for (const c of h.result.hands[id]?.cards || []) best.add(c);
  const board = [0, 1, 2, 3, 4]
    .map((i) => {
      if (!h.board[i]) return '<div class="card slot"></div>';
      const hl = over && best.size ? (best.has(h.board[i]) ? 'hi' : 'dim') : '';
      const st = boardReveal.no === h.no ? animAttr(boardReveal.times[i], 600) : null;
      return cardHTML(h.board[i], `${hl}${st ? ' flip' : ''}`, st || '');
    })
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
  renderReqPrompt(v);
  if (!me) return renderSpectatorDock(v);
  const g = gateFor(v);
  const myDeal = dealTimes.no === h?.no ? dealTimes.map[me.id] : null;
  const myCards = me.cards
    ? me.cards.map((c, k) => { const st = myDeal ? animAttr(myDeal[k], 300) : null; return cardHTML(c, st ? 'arrive' : '', st || ''); }).join('')
    : '';
  const hn = h?.myHandName && !me.folded && !g.flipsPending ? `<div class="hn">${esc(h.myHandName)}</div>` : '';
  $('#me').innerHTML = `${myCards ? `<div class="my-cards">${myCards}</div>` : ''}
    <div class="meta"><b>${esc(me.name)}${me.folded ? ' · fold' : ''}</b><div class="c">${fmt(me.chips - (g.payouts[me.id] || 0))} chip</div>${hn}</div>`;

  const a = v.actions;
  const key = JSON.stringify([h?.no, h?.street, h?.toAct, h?.currentBet, a, me.away, v.canRebuy, v.phase, raiseOpen, v.requests, g.hideResult]);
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
  else if (v.phase === 'ended') msg = '🏁 Permainan selesai';
  else if (h && (h.street === 'showdown' || h.street === 'done')) msg = 'Hand berikutnya sebentar lagi…';
  else if (h?.toAct) {
    const t = v.players.find((p) => p.id === h.toAct);
    msg = me.inHand && !me.folded ? `Menunggu ${esc(t?.name || '')}…` : `Giliran ${esc(t?.name || '')}`;
  }
  const incoming = (v.requests || []).find((r) => r.to === v.meId && r.accepted);
  if (incoming) msg = `🔁 ${esc(nameOf(v, incoming.from))} gantiin kamu setelah hand ini`;
  if (g.hideResult) msg = 'Kartu sedang dibuka…';
  if (v.canRebuy && !g.hideResult) btns.push(`<button class="btn primary" data-act="rebuy">Rebuy ${fmt(v.settings.startingStack)}</button>`);
  if (me.away) btns.push(`<button class="btn primary" data-act="back">Kembali main</button>`);
  box.innerHTML = `<div class="wait-row"><div class="wait-msg">${msg}</div>${btns.join('')}</div>`;
}

// ------------------------------------------------------------------ spectators
function renderSpectatorDock(v) {
  const sp = v.spectators.find((s) => s.id === v.meId);
  if (!sp) return;
  $('#me').innerHTML = `<div class="watch-meta"><b>👀 Kamu menonton</b><span>${esc(sp.name)}${sp.savedChips > 0 ? ` · chip simpanan ${fmt(sp.savedChips)}` : ''}${sp.queuePos ? ` · antrian #${sp.queuePos}` : ''}</span></div>`;
  const mine = (v.requests || []).find((r) => r.from === v.meId);
  const key = JSON.stringify(['spec', mine, v.freeSeats, sp.queuePos, v.players.map((p) => [p.id, p.away]), v.phase]);
  if (key === actionsKey) return;
  actionsKey = key;
  const box = $('#actions');
  let msg = '';
  const btns = [];
  if (mine?.accepted) msg = `✅ ${esc(nameOf(v, mine.to))} setuju — kamu masuk setelah hand ini`;
  else if (mine) {
    msg = `🙋 Menunggu jawaban ${esc(nameOf(v, mine.to))}… <span class="req-left" data-exp="${mine.expiresAt}"></span>`;
    btns.push('<button class="btn ghost" data-act="cancel-req">Batal</button>');
  } else if (v.freeSeats > 0) {
    msg = `Ada ${v.freeSeats} kursi kosong`;
    btns.push('<button class="btn primary" data-act="sit">🪑 Duduk</button>');
  } else {
    const away = v.players.filter((p) => p.away).length;
    msg = away ? `${away} pemain lagi away — bisa diambil alih` : 'Meja penuh';
    btns.push(`<button class="btn primary" data-act="open-swap">${away ? '🔁 Ambil alih / gantian' : '🙋 Minta gantian'}</button>`);
    btns.push(sp.queuePos ? `<button class="btn ghost" data-act="queue-off">Keluar antrian</button>` : `<button class="btn" data-act="queue-on">📋 Antri</button>`);
  }
  box.innerHTML = `<div class="wait-row"><div class="wait-msg">${msg}</div>${btns.join('')}</div>`;
}

function renderReqPrompt(v) {
  const el = $('#req-prompt');
  const r = (v.requests || []).find((x) => x.to === v.meId && !x.accepted);
  if (!r) {
    el.classList.add('hidden');
    el.dataset.key = '';
    return;
  }
  if (el.dataset.key === String(r.id)) return;
  el.dataset.key = String(r.id);
  const me = v.players.find((p) => p.id === v.meId);
  const mode = r.mode === 'fresh'
    ? `Dia mulai dari awal, chipmu (${fmt(me?.chips)}) disimpan buat nanti`
    : `Dia lanjutin chipmu (${fmt(me?.chips)})`;
  el.innerHTML = `<b>🙋 ${esc(nameOf(v, r.from))} mau gantiin kamu</b>
    <div class="sub">${mode}. Kamu jadi penonton${v.hand && !['showdown', 'done'].includes(v.hand.street) ? ' setelah hand ini selesai' : ''}. <span class="req-left" data-exp="${r.expiresAt}"></span></div>
    <div class="row"><button class="btn ghost" data-act="req-decline" data-id="${r.id}">Nanti dulu</button><button class="btn primary" data-act="req-accept" data-id="${r.id}">Kasih kursi</button></div>`;
  el.classList.remove('hidden');
}

// ------------------------------------------------------------------ host tools, standings, end screen
const hostTools = (id) =>
  `<span class="host-tools"><button class="btn ghost" data-act="make-host" data-id="${id}">👑 Jadikan host</button><button class="btn ghost" data-act="kick" data-id="${id}">Keluarkan</button></span>`;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '±0');
const MEDALS = ['🥇', '🥈', '🥉'];

function standingRows(all, final) {
  const here = all.filter((x) => x.here);
  const gone = all.filter((x) => !x.here);
  const last = here.length - 1;
  const rows = here
    .map((x, i) => {
      const medal = MEDALS[i] || (final && i === last && x.net < 0 && here.length > 3 ? '💸' : `${i + 1}.`);
      return `<div class="st-row${i === 0 && x.net > 0 ? ' champ' : ''}">
        <span class="st-rank">${medal}</span>
        <span class="st-name">${esc(x.name)}<small>modal ${fmt(x.buyIn)}${x.rebuys ? `, ${x.rebuys}× rebuy` : ''}, menang ${x.won} dari ${x.hands} hand</small></span>
        <span class="st-net ${x.net > 0 ? 'up' : x.net < 0 ? 'down' : ''}">${signed(x.net)}</span>
      </div>`;
    })
    .join('');
  const goneRows = gone
    .map((x) => `<div class="st-row gone">
        <span class="st-rank">🚪</span>
        <span class="st-name">${esc(x.name)}<small>main ${x.hands} hand, pulang bawa ${fmt(x.value)}</small></span>
        <span class="st-net ${x.net > 0 ? 'up' : x.net < 0 ? 'down' : ''}">${signed(x.net)}</span>
      </div>`)
    .join('');
  return (rows || '<p class="fine">Belum ada yang main.</p>') + (goneRows ? `<h4 class="st-sub">Sudah keluar</h4>${goneRows}` : '');
}

function openStandings() {
  const v = view;
  $('#sheet-card').innerHTML = `<h3>📊 Klasemen sementara</h3>
    <div class="standings">${standingRows(v.standings || [], false)}</div>
    <p class="fine">Untung/rugi = chip sekarang − total modal (chip awal + rebuy).</p>
    <button class="btn ghost" data-act="close-sheet">Tutup</button>`;
  $('#sheet').classList.remove('hidden');
}

function renderFinal(v) {
  const el = $('#final');
  if (v.phase !== 'ended' || !v.final) {
    el.classList.add('hidden');
    el.dataset.key = '';
    return;
  }
  const isHost = v.hostId === v.meId;
  const key = JSON.stringify([v.final.at, isHost]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const f = v.final;
  const champ = f.standings[0];
  el.innerHTML = `<div class="final-card">
    <div class="final-head"><span class="trophy">🏆</span><h2>Permainan selesai</h2>
      <p>${f.hands} hand${champ && champ.net > 0 ? ` · juara <b>${esc(champ.name)}</b> ${signed(champ.net)}` : ''}</p></div>
    <div class="standings">${standingRows(f.standings, true)}</div>
    ${f.awards.length ? `<div class="awards">${f.awards.map((a) => `<div class="award"><span>${a.icon}</span><b>${esc(a.title)}</b><i>${esc(a.name)}</i><small>${esc(typeof a.detail === 'number' ? fmt(a.detail) : a.detail)}</small></div>`).join('')}</div>` : ''}
    <div class="final-actions">
      <button class="btn" data-act="share-final">📤 Bagikan ke grup</button>
      ${isHost ? '<button class="btn primary" data-act="restart">🔄 Main lagi</button><button class="btn danger" data-act="close-table">🚪 Tutup meja</button>' : '<button class="btn ghost" data-act="leave">Keluar</button>'}
    </div>
    ${isHost ? '' : '<p class="fine">Menunggu host: main lagi atau tutup meja.</p>'}
  </div>`;
  el.classList.remove('hidden');
  if (FX.enabled() && champ && champ.net > 0) setTimeout(() => FX.confetti({ x: innerWidth / 2, y: 120 }, 30), 200);
}

/** Draw the final standings into an image and share it (or download it). */
async function shareFinal() {
  const f = view?.final;
  if (!f) return;
  const W = 1080;
  const rows = f.standings.length;
  const H = 300 + rows * 110 + (f.awards.length ? 40 + Math.ceil(f.awards.length / 2) * 130 : 0);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, '#12553c');
  grd.addColorStop(1, '#06120d');
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
  g.textAlign = 'center';
  g.fillStyle = '#f3d999';
  g.font = '700 64px Georgia, serif';
  g.fillText('🏆 Holdem Yuk!', W / 2, 110);
  g.fillStyle = '#cfe7d8';
  g.font = '500 34px system-ui, sans-serif';
  const date = new Date(f.at).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  g.fillText(`Meja ${view.code} · ${f.hands} hand · ${date}`, W / 2, 170);
  let y = 260;
  f.standings.forEach((x, i) => {
    g.fillStyle = i === 0 && x.net > 0 ? '#3a2d0b' : '#0c231acc';
    g.beginPath();
    if (g.roundRect) g.roundRect(60, y - 62, W - 120, 92, 22);
    else g.rect(60, y - 62, W - 120, 92);
    g.fill();
    g.textAlign = 'left';
    g.fillStyle = '#fbf6ea';
    g.font = '700 42px system-ui, sans-serif';
    g.fillText(`${MEDALS[i] || `${i + 1}.`}  ${x.name}`, 90, y);
    g.textAlign = 'right';
    g.fillStyle = x.net > 0 ? '#7fd1a6' : x.net < 0 ? '#ff9a85' : '#cfe7d8';
    g.font = '800 44px system-ui, sans-serif';
    g.fillText(signed(x.net), W - 90, y);
    y += 110;
  });
  if (f.awards.length) {
    g.textAlign = 'center';
    g.fillStyle = '#f3d999';
    g.font = '700 40px Georgia, serif';
    g.fillText('Penghargaan', W / 2, y + 20);
    y += 90;
    f.awards.forEach((a, i) => {
      const x = i % 2 === 0 ? W / 4 + 20 : (3 * W) / 4 - 20;
      if (i % 2 === 0 && i) y += 130;
      g.fillStyle = '#fbf6ea';
      g.font = '600 32px system-ui, sans-serif';
      g.fillText(`${a.icon} ${a.title}`, x, y);
      g.fillStyle = '#f3d999';
      g.font = '800 36px system-ui, sans-serif';
      g.fillText(a.name, x, y + 46);
    });
  }
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const file = new File([blob], `holdem-yuk-${view.code}.png`, { type: 'image/png' });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Hasil Holdem Yuk!' });
      return;
    }
  } catch (e) {
    if (e?.name === 'AbortError') return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Gambar klasemen diunduh');
}

function openSwap() {
  const v = view;
  const sp = v.spectators.find((s) => s.id === v.meId);
  if (!sp) return;
  const fresh = sp.savedChips > 0 ? sp.savedChips : v.settings.startingStack;
  $('#sheet-card').innerHTML = `<h3>Gantiin siapa?</h3>
    <div class="mode-toggle">
      <button data-act="set-mode" data-mode="continue" class="${swapMode === 'continue' ? 'active' : ''}">Lanjutin chip dia</button>
      <button data-act="set-mode" data-mode="fresh" class="${swapMode === 'fresh' ? 'active' : ''}">Mulai dari awal · ${fmt(fresh)}</button>
    </div>
    <div class="plist">${v.players
      .map((p) => {
        const pending = (v.requests || []).find((r) => r.to === p.id);
        const status = p.away ? 'away' : pending ? `diminta ${esc(nameOf(v, pending.from))}` : 'aktif';
        const btn = p.away
          ? `<button class="btn primary" data-act="take" data-id="${p.id}">Ambil alih</button>`
          : `<button class="btn" data-act="req" data-id="${p.id}">Minta gantian</button>`;
        return `<div><span>${esc(p.name)} · ${fmt(p.chips)} <span class="tag">(${status})</span></span>${btn}</div>`;
      })
      .join('')}</div>
    <p class="fine">Minta gantian: pemain harus setuju dan tukerannya setelah hand selesai. Ambil alih (khusus pemain away): langsung, termasuk kartunya sekarang.</p>
    <button class="btn ghost" data-act="close-sheet">Tutup</button>`;
  $('#sheet').classList.remove('hidden');
}

function openSpecs() {
  const v = view;
  const isHost = v.hostId === v.meId;
  const list = v.spectators
    .slice()
    .sort((a, b) => (a.queuePos || 99) - (b.queuePos || 99))
    .map((s) => `<div class="spec-row"><span>${esc(s.name)}${s.isHost ? ' ★' : ''}${s.id === v.meId ? ' (kamu)' : ''} <span class="tag">${s.queuePos ? `antrian #${s.queuePos}` : ''}${s.savedChips > 0 ? ` · simpanan ${fmt(s.savedChips)}` : ''}</span></span>${isHost && s.id !== v.meId ? hostTools(s.id) : ''}</div>`)
    .join('');
  $('#sheet-card').innerHTML = `<h3>👀 Penonton (${v.spectators.length})</h3>
    <div class="plist">${list || '<p class="fine">Belum ada penonton.</p>'}</div>
    <p class="fine">Penonton bisa chat & soundboard, tapi tidak melihat kartu pemain sampai showdown.</p>
    <button class="btn ghost" data-act="close-sheet">Tutup</button>`;
  $('#sheet').classList.remove('hidden');
}
$('#btn-specs').addEventListener('click', openSpecs);
$('#audio-hint').addEventListener('click', () => {
  unlock();
  setTimeout(() => play('call'), 60);
});

function updateTimer() {
  // show a "tap to enable sound" pill while the browser still blocks audio
  $('#audio-hint').classList.toggle('hidden', !session || !view || isMuted() || audioReady());
  for (const el of document.querySelectorAll('.req-left')) {
    const left = Math.max(0, Math.ceil((Number(el.dataset.exp) - (Date.now() + clockOffset)) / 1000));
    el.textContent = `(${left} dtk)`;
  }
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
  if (act === 'open-specs') return openSpecs();
  if (act === 'open-standings') return openStandings();
  if (act === 'share-final') return shareFinal();
  if (act === 'close-table' && !b.dataset.sure) {
    b.dataset.sure = '1';
    b.textContent = 'Yakin? Ketuk lagi untuk tutup';
    setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = '🚪 Tutup meja'; } }, 3000);
    return;
  }
  if (act === 'end-game' && view?.phase === 'playing' && !b.dataset.sure) {
    b.dataset.sure = '1';
    b.textContent = 'Yakin? Ketuk lagi (selesai setelah hand ini)';
    return;
  }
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
    else if (act === 'toggle-anim') {
      FX.setEnabled(!FX.userEnabled());
      closeSheet();
      toast(FX.userEnabled() ? '✨ Animasi nyala' : 'Animasi dimatikan');
    }
    else if (act === 'toggle-force') {
      setForceSound(!isForceSound());
      closeSheet();
      toast(isForceSound() ? '🔔 Suara tetap bunyi walau iPhone mode senyap' : '🔕 Ikut mode senyap (musik lain tidak terganggu)');
    }
    else if (act === 'sit') await send('sit');
    else if (act === 'queue-on') await send('queue', { on: true });
    else if (act === 'queue-off') await send('queue', { on: false });
    else if (act === 'open-swap') openSwap();
    else if (act === 'set-mode') { swapMode = b.dataset.mode; openSwap(); }
    else if (act === 'req') { closeSheet(); const r = await send('request', { targetId: b.dataset.id, mode: swapMode }); if (r?.ok) toast('🙋 Permintaan terkirim'); }
    else if (act === 'take') { closeSheet(); const r = await send('takeover', { targetId: b.dataset.id, mode: swapMode }); if (r?.ok) toast('🔁 Kamu ambil alih kursinya!'); }
    else if (act === 'cancel-req') await send('cancelRequest');
    else if (act === 'req-accept') await send('respond', { reqId: Number(b.dataset.id), accept: true });
    else if (act === 'req-decline') await send('respond', { reqId: Number(b.dataset.id), accept: false });
    else if (act === 'stand') { closeSheet(); await send('stand'); }
    else if (act === 'end-game') { closeSheet(); await send('end'); }
    else if (act === 'cancel-end') { closeSheet(); await send('cancelEnd'); }
    else if (act === 'restart') await send('restart');
    else if (act === 'close-table') { const r = await send('close'); if (r?.ok) exitToHome(); toast('Meja ditutup'); }
    else if (act === 'make-host') { closeSheet(); const r = await send('transferHost', { targetId: b.dataset.id }); if (r?.ok) toast(`👑 ${nameOf(view, b.dataset.id)} sekarang host`); }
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
      .map((p) => `<div><span>${esc(p.name)}${p.isHost ? ' ★' : ''} · ${fmt(p.chips)}</span>${isHost && p.id !== v.meId ? hostTools(p.id) : ''}</div>`)
      .join('')}</div>
    <p class="fine">Blind ${fmt(v.settings.smallBlind)}/${fmt(v.settings.bigBlind)} · Chip awal ${fmt(v.settings.startingStack)} · ${v.settings.turnSeconds} dtk/giliran</p>
    <button class="btn" data-act="share">Bagikan link undangan</button>
    <button class="btn" data-act="toggle-anim">${FX.userEnabled() ? '✨ Animasi: NYALA' : '✨ Animasi: MATI'}</button>
    <button class="btn" data-act="toggle-chat">${chatMuted ? 'Tampilkan chat' : 'Bisukan chat'}</button>
    ${canForceSound() ? `<button class="btn" data-act="toggle-force">${isForceSound() ? '🔔 Bunyi walau mode senyap: NYALA' : '🔕 Bunyi walau mode senyap: MATI'}</button>` : ''}
    ${me && v.phase === 'playing' && !me.away ? '<button class="btn" data-act="sitout">Duduk dulu (skip hand berikutnya)</button>' : ''}
    ${me && !(me.inHand && !me.folded && v.hand && !['showdown', 'done'].includes(v.hand.street)) ? '<button class="btn" data-act="stand">👀 Jadi penonton (chip disimpan)</button>' : ''}
    ${v.spectators?.length ? `<button class="btn" data-act="open-specs">👀 Lihat penonton (${v.spectators.length})</button>` : ''}
    ${v.standings?.length && v.phase !== 'ended' ? '<button class="btn" data-act="open-standings">📊 Klasemen sementara</button>' : ''}
    ${isHost && v.phase !== 'ended' ? (v.ending ? '<button class="btn" data-act="cancel-end">▶️ Batal akhiri, lanjut main</button>' : '<button class="btn" data-act="end-game">🏁 Akhiri permainan</button>') : ''}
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
