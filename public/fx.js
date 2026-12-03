// Table animations: flying chips & cards, confetti, banners, rolling numbers.
// Everything is spawned in an overlay (#fx) so the normal re-render of the table never interrupts it.
// Uses the Web Animations API; positions are measured from the live layout, so it follows each viewer's seating.

const ANIM_KEY = 'holdem.anim';
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let on = true;
try {
  on = localStorage.getItem(ANIM_KEY) !== '0';
} catch {}

export const enabled = () => on && !reduceMotion();
export const userEnabled = () => on;
export function setEnabled(v) {
  on = !!v;
  try {
    localStorage.setItem(ANIM_KEY, on ? '1' : '0');
  } catch {}
  if (!on) layer().innerHTML = '';
}

const layer = () => document.getElementById('fx');
const tableRect = () => document.getElementById('table').getBoundingClientRect();
const rnd = (a, b) => a + Math.random() * (b - a);

function center(el) {
  const t = tableRect();
  const r = el.getBoundingClientRect();
  return { x: r.left - t.left + r.width / 2, y: r.top - t.top + r.height / 2 };
}

/** Center of an element matched by selector, or of an invisible probe with the given classes (for empty spots). */
export function point(selector, probeClass) {
  const el = selector && document.querySelector(selector);
  if (el && el.offsetParent !== null) return center(el);
  if (!probeClass) return null;
  const d = document.createElement('div');
  d.className = probeClass;
  d.style.visibility = 'hidden';
  document.getElementById('seats').appendChild(d);
  const p = center(d);
  d.remove();
  return p;
}
export const seatPoint = (off) => point(`.seat.pos-${off} .plate`, `seat pos-${off}`);
export const betPoint = (off) => point(null, `bet pos-${off}`);
export function cardsPoint(off, isMe) {
  if (isMe) return point('#me .my-cards') || seatPoint(off);
  const p = seatPoint(off);
  return p && { x: p.x, y: p.y - 26 };
}
export function potPoint() {
  const p = point('#center .pot');
  if (p) return p;
  const t = tableRect();
  return { x: t.width / 2, y: t.height / 2 };
}

function spawn(cls, html = '') {
  const el = document.createElement('div');
  el.className = cls;
  el.innerHTML = html;
  layer().appendChild(el);
  return el;
}
const tr = (p, extra = '') => `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) ${extra}`;

/** n chips fly from `from` to `to`, starting after `delay` ms. */
export function chips(from, to, n = 3, delay = 0, dur = 480) {
  if (!enabled() || !from || !to) return;
  for (let i = 0; i < n; i++) {
    const el = spawn('fx-chip');
    const j = { x: to.x + rnd(-7, 7), y: to.y + rnd(-5, 5) };
    const a = el.animate(
      [
        { transform: tr(from, 'scale(.7)'), opacity: 0 },
        { opacity: 1, offset: 0.15 },
        { transform: tr(j, 'scale(1)'), opacity: 1, offset: 0.9 },
        { transform: tr(j, 'scale(1)'), opacity: 0 },
      ],
      { duration: dur, delay: delay + i * 55, easing: 'cubic-bezier(.25,.75,.3,1)', fill: 'both' },
    );
    a.onfinish = () => el.remove();
  }
}

/** a face-down card flies from `from` to `to` (deal / fold). */
export function card(from, to, delay = 0, { dur = 260, fade = false, small = true } = {}) {
  if (!enabled() || !from || !to) return;
  const el = spawn(`fx-card${small ? '' : ' big'}`);
  const spin = rnd(-25, 25);
  const a = el.animate(
    [
      { transform: tr(from, `rotate(${spin}deg) scale(.8)`), opacity: fade ? 1 : 0.2 },
      { transform: tr(to, 'rotate(0deg) scale(1)'), opacity: fade ? 0 : 1 },
    ],
    { duration: dur, delay: Math.max(0, delay), easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'both' },
  );
  a.onfinish = () => el.remove();
}

const CONFETTI = ['#e4b75a', '#f3d999', '#7fc8a9', '#f08a6c', '#9bb7f0', '#d7a1e8', '#fbf6ea'];
export function confetti(at, n = 14, delay = 0) {
  if (!enabled() || !at) return;
  for (let i = 0; i < n; i++) {
    const el = spawn('fx-confetti');
    el.style.background = CONFETTI[i % CONFETTI.length];
    const ang = rnd(-Math.PI, 0);
    const v = rnd(50, 120);
    const mid = { x: at.x + Math.cos(ang) * v, y: at.y + Math.sin(ang) * v };
    const end = { x: mid.x + rnd(-20, 20), y: mid.y + rnd(60, 110) };
    const rot = rnd(-540, 540);
    const a = el.animate(
      [
        { transform: tr(at, 'rotate(0deg) scale(.6)'), opacity: 1 },
        { transform: tr(mid, `rotate(${rot / 2}deg) scale(1)`), opacity: 1, offset: 0.35, easing: 'ease-in' },
        { transform: tr(end, `rotate(${rot}deg) scale(.9)`), opacity: 0 },
      ],
      { duration: rnd(900, 1300), delay, easing: 'cubic-bezier(.2,.8,.4,1)', fill: 'both' },
    );
    a.onfinish = () => el.remove();
  }
}

export function banner(text, delay = 0) {
  if (!enabled()) return;
  const el = spawn('fx-banner');
  el.textContent = text;
  const a = el.animate(
    [
      { transform: 'translate(-50%, -50%) scale(.4) rotate(-8deg)', opacity: 0 },
      { transform: 'translate(-50%, -50%) scale(1.15) rotate(-3deg)', opacity: 1, offset: 0.15 },
      { transform: 'translate(-50%, -50%) scale(1) rotate(-3deg)', opacity: 1, offset: 0.3 },
      { transform: 'translate(-50%, -50%) scale(1) rotate(-3deg)', opacity: 1, offset: 0.8 },
      { transform: 'translate(-50%, -60%) scale(.95) rotate(-3deg)', opacity: 0 },
    ],
    { duration: 2200, delay, easing: 'ease-out', fill: 'both' },
  );
  a.onfinish = () => el.remove();
}

/** count a number up from `from` to `to`. Looks the element up by selector every frame,
 *  so a table re-render in the middle doesn't kill the effect. */
export function roll(selector, from, to, fmt, delay = 0, dur = 700) {
  if (!enabled()) return;
  setTimeout(() => {
    const t0 = performance.now();
    const step = (t) => {
      const el = document.querySelector(selector);
      const k = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      if (el) el.textContent = fmt(Math.round(from + (to - from) * e));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, delay);
}
