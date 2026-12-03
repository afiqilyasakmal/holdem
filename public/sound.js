// Procedural sound effects (Web Audio API) — no audio files, works offline, ~zero bandwidth.
// Every sound is synthesised from noise bursts (cards, swishes) and short tones (chips, chimes).

const VOLUME = 1.0;
const MUTE_KEY = 'holdem.muted';
const FORCE_KEY = 'holdem.forceSound';

let ctx = null;
let master = null;
let noiseBuf = null;
let muted = false;
let forceSound = true; // iPhone: play even when the ring/silent switch is on silent
let primed = false;
try {
  muted = localStorage.getItem(MUTE_KEY) === '1';
  forceSound = localStorage.getItem(FORCE_KEY) !== '0';
} catch {}

/** iOS 16.4+: 'playback' ignores the silent switch (like a music app); 'ambient' mixes with other music. */
function applySession() {
  try {
    if (navigator.audioSession) navigator.audioSession.type = forceSound ? 'playback' : 'ambient';
  } catch {}
}
applySession();
export const canForceSound = () => !!navigator.audioSession;
export const isForceSound = () => forceSound;
export function setForceSound(on) {
  forceSound = !!on;
  try {
    localStorage.setItem(FORCE_KEY, forceSound ? '1' : '0');
  } catch {}
  applySession();
}

function attach(c, destination) {
  ctx = c;
  master = ctx.createGain();
  master.gain.value = muted ? 0 : VOLUME;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 4;
  master.connect(comp);
  comp.connect(destination || ctx.destination);
  noiseBuf = null;
}

/**
 * Must run inside a user gesture (browser autoplay rules). iOS Safari only counts touchend/click,
 * can leave the context 'interrupted' after a call/lock screen, and needs a sound started inside the gesture.
 */
export function unlock() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  applySession();
  try {
    if (!ctx) attach(new AC());
    if (ctx.state !== 'running') ctx.resume?.().catch(() => {});
    if (!primed || ctx.state !== 'running') {
      const b = ctx.createBuffer(1, 1, 22050); // 1 silent sample, started inside the gesture
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.connect(ctx.destination);
      src.start(0);
      primed = ctx.state === 'running';
    }
  } catch {}
}
for (const ev of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'click', 'keydown'])
  window.addEventListener(ev, unlock, { passive: true, capture: true });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ctx && ctx.state !== 'running') ctx.resume?.().catch(() => {});
});
/** true once audio can actually be heard (unlocked by a tap and not interrupted) */
export const audioReady = () => !!ctx && ctx.state === 'running';

export const isMuted = () => muted;
export function setMuted(m) {
  muted = !!m;
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {}
  if (master) master.gain.value = muted ? 0 : VOLUME;
}

// ------------------------------------------------------------------ primitives
const rnd = (a, b) => a + Math.random() * (b - a);

function noise() {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}

function envelope(g, t, attack, peak, dur) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
}

function noiseHit(t, { type = 'bandpass', freq = 3000, freqEnd, q = 1, dur = 0.05, gain = 0.4, attack = 0.002 }) {
  const src = ctx.createBufferSource();
  src.buffer = noise();
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(freq, t);
  if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + attack + dur);
  const g = ctx.createGain();
  envelope(g, t, attack, gain, dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, rnd(0, 0.8));
  src.stop(t + attack + dur + 0.05);
}

function tone(t, { freq, freqEnd, type = 'sine', dur = 0.2, gain = 0.25, attack = 0.004 }) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + attack + dur);
  const g = ctx.createGain();
  envelope(g, t, attack, gain, dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + attack + dur + 0.05);
}

/** one clay chip hitting another: short inharmonic ping + tick */
function clink(t, g = 0.16) {
  const base = rnd(2400, 3300);
  tone(t, { freq: base, dur: 0.07, gain: g });
  tone(t, { freq: base * 1.47, dur: 0.05, gain: g * 0.55 });
  tone(t, { freq: base * 2.13, dur: 0.03, gain: g * 0.3 });
  noiseHit(t, { type: 'highpass', freq: 5500, dur: 0.012, gain: g * 0.6 });
}

/** Vocal-ish sound: buzzy source (pitch glide + vibrato) through vowel formant filters, optional breath noise. */
function voice(t, { f0, f0End, dur, formants, gain = 0.5, attack = 0.04, release = 0.15, vibrato = 0, vibRate = 6, breath = 0, type = 'sawtooth' }) {
  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, t);
  out.gain.exponentialRampToValueAtTime(gain, t + attack);
  out.gain.setValueAtTime(gain, t + Math.max(attack, dur - release));
  out.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  out.connect(master);
  const bank = ctx.createGain();
  for (const [f, q, g] of formants) {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = f;
    bp.Q.value = q;
    const fg = ctx.createGain();
    fg.gain.value = g;
    bank.connect(bp).connect(fg).connect(out);
  }
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f0End) o.frequency.exponentialRampToValueAtTime(f0End, t + dur);
  if (vibrato) {
    const lfo = ctx.createOscillator();
    const lg = ctx.createGain();
    lfo.frequency.value = vibRate;
    lg.gain.value = vibrato;
    lfo.connect(lg).connect(o.frequency);
    lfo.start(t);
    lfo.stop(t + dur + 0.05);
  }
  o.connect(bank);
  o.start(t);
  o.stop(t + dur + 0.05);
  if (breath) {
    const n = ctx.createBufferSource();
    n.buffer = noise();
    const ng = ctx.createGain();
    ng.gain.value = breath;
    n.connect(ng).connect(bank);
    n.start(t, rnd(0, 0.5));
    n.stop(t + dur + 0.05);
  }
}
const VOWEL_A = [[800, 9, 1], [1200, 10, 0.55], [2500, 12, 0.25]];
const VOWEL_E = [[420, 9, 1], [2000, 12, 0.5], [2650, 14, 0.25]];
const VOWEL_O = [[550, 9, 1], [880, 10, 0.6], [2400, 12, 0.15]];

/** brassy note (trombone / horn): sawtooth through a lowpass that opens up ("wah") */
function brass(t, { freq, freqEnd, dur, gain = 0.3, bright = 1800, vibrato = 0, detune = [] }) {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 4;
  lp.frequency.setValueAtTime(300, t);
  lp.frequency.exponentialRampToValueAtTime(bright, t + 0.08);
  lp.frequency.exponentialRampToValueAtTime(bright * 0.5, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.03);
  g.gain.setValueAtTime(gain, t + dur * 0.75);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  lp.connect(g).connect(master);
  for (const d of [0, ...detune]) {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(freq * (1 + d), t);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd * (1 + d), t + dur);
    if (vibrato) {
      const lfo = ctx.createOscillator();
      const lg = ctx.createGain();
      lfo.frequency.value = 5.5;
      lg.gain.setValueAtTime(0, t);
      lg.gain.linearRampToValueAtTime(vibrato, t + dur * 0.4);
      lfo.connect(lg).connect(o.frequency);
      lfo.start(t);
      lfo.stop(t + dur + 0.05);
    }
    o.connect(lp);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
}

// ------------------------------------------------------------------ soundboard (bluff / ledekan)
const SB = {
  /** "FAAAHH": breathy F then a long falling "aah" */
  faah(t) {
    noiseHit(t, { type: 'highpass', freq: 2500, dur: 0.22, gain: 0.35, attack: 0.08 });
    voice(t + 0.16, { f0: 330, f0End: 135, dur: 1.5, formants: VOWEL_A, gain: 0.9, attack: 0.06, release: 0.5, vibrato: 7, vibRate: 5, breath: 0.25 });
  },
  /** sad trombone: wah wah wah waaaah */
  sadTrombone(t) {
    const notes = [[293.7, 0.32], [277.2, 0.32], [261.6, 0.32], [246.9, 1.1]];
    let at = t;
    for (const [f, d] of notes) {
      brass(at, { freq: f, dur: d, gain: 0.28, bright: 1400, vibrato: d > 1 ? 9 : 0 });
      at += d + 0.04;
    }
  },
  /** ba-dum-tss rimshot */
  rimshot(t) {
    noiseHit(t, { freq: 1900, q: 0.8, dur: 0.12, gain: 0.6 });
    tone(t, { freq: 190, freqEnd: 120, dur: 0.1, gain: 0.4 });
    tone(t + 0.16, { freq: 130, freqEnd: 80, dur: 0.22, gain: 0.7 });
    noiseHit(t + 0.16, { type: 'lowpass', freq: 500, dur: 0.08, gain: 0.3 });
    noiseHit(t + 0.42, { type: 'highpass', freq: 6500, dur: 0.9, gain: 0.45, attack: 0.003 });
    noiseHit(t + 0.42, { freq: 1800, q: 0.8, dur: 0.1, gain: 0.4 });
  },
  /** stadium air horn: short-short-long */
  airhorn(t) {
    for (const [at, d] of [[0, 0.16], [0.22, 0.16], [0.44, 0.95]])
      brass(t + at, { freq: 415, freqEnd: 440, dur: d, gain: 0.22, bright: 3800, detune: [0.012, -0.009, 0.5] });
  },
  /** quiz-show wrong-answer buzzer */
  buzzer(t) {
    for (const f of [110, 116.5]) tone(t, { freq: f, type: 'sawtooth', dur: 0.75, gain: 0.32, attack: 0.01 });
    tone(t, { freq: 220, type: 'square', dur: 0.75, gain: 0.08, attack: 0.01 });
  },
  /** crickets: krik... krik... krik */
  crickets(t) {
    for (let g = 0; g < 4; g++)
      for (let i = 0; i < 3; i++) {
        const at = t + g * 0.45 + i * 0.05;
        tone(at, { freq: 4400 + rnd(-60, 60), dur: 0.03, gain: 0.3 });
        tone(at, { freq: 8800, dur: 0.02, gain: 0.06 });
      }
  },
  /** sneaky "heh heh heh heh" */
  hehe(t) {
    [175, 168, 160, 150].forEach((f, i) => {
      const at = t + i * 0.2;
      noiseHit(at, { type: 'bandpass', freq: 1800, q: 0.6, dur: 0.05, gain: 0.35, attack: 0.01 });
      voice(at + 0.04, { f0: f * 1.1, f0End: f, dur: 0.14, formants: VOWEL_E, gain: 2.2, attack: 0.015, release: 0.08, breath: 0.15 });
    });
  },
  /** chicken: pok, pok, petoook! */
  chicken(t) {
    const cluck = (at, f, d, loud) => {
      noiseHit(at, { type: 'lowpass', freq: 1200, dur: 0.02, gain: 0.25 });
      voice(at + 0.01, { f0: f, f0End: f * 0.8, dur: d, formants: VOWEL_O, gain: loud, attack: 0.01, release: d * 0.5, type: 'square' });
    };
    cluck(t, 620, 0.09, 0.5);
    cluck(t + 0.2, 640, 0.09, 0.5);
    cluck(t + 0.42, 600, 0.08, 0.5);
    voice(t + 0.52, { f0: 700, f0End: 1150, dur: 0.18, formants: VOWEL_E, gain: 0.6, attack: 0.01, release: 0.05, type: 'square' });
    voice(t + 0.7, { f0: 1100, f0End: 520, dur: 0.45, formants: VOWEL_O, gain: 0.7, attack: 0.02, release: 0.2, vibrato: 25, vibRate: 14, type: 'square' });
  },
};

// ------------------------------------------------------------------ sound library
const S = {
  ...Object.fromEntries(Object.entries(SB).map(([k, fn]) => ['sb_' + k, fn])),
  /** single card sliding off the deck */
  flick(t) {
    noiseHit(t, { freq: rnd(2600, 4200), q: 0.9, dur: 0.045, gain: 0.32 });
  },
  /** riffle shuffle + dealing two cards each */
  shuffle(t) {
    for (let i = 0; i < 16; i++) noiseHit(t + i * 0.03 + rnd(0, 0.008), { freq: rnd(3200, 5200), q: 1.3, dur: 0.022, gain: 0.16 });
    noiseHit(t + 0.52, { type: 'lowpass', freq: 600, dur: 0.05, gain: 0.25 }); // deck squared up
  },
  deal(t) {
    S.shuffle(t);
    for (let i = 0; i < 4; i++) S.flick(t + 0.7 + i * 0.11);
  },
  /** board card flipped face up */
  flip(t) {
    noiseHit(t, { freq: 1600, freqEnd: 4200, q: 0.7, dur: 0.06, gain: 0.32 });
    tone(t + 0.035, { freq: 200, freqEnd: 90, dur: 0.06, gain: 0.14 });
  },
  flop(t) {
    for (let i = 0; i < 3; i++) S.flip(t + i * 0.14);
  },
  /** two knuckle knocks on the felt */
  check(t) {
    for (const k of [0, 0.12]) {
      tone(t + k, { freq: 150, freqEnd: 70, dur: 0.07, gain: 0.45 });
      noiseHit(t + k, { type: 'lowpass', freq: 900, dur: 0.025, gain: 0.28 });
    }
  },
  call(t) {
    clink(t, 0.16);
    clink(t + 0.07, 0.13);
  },
  bet(t) {
    for (let i = 0; i < 4; i++) clink(t + i * 0.055 + rnd(0, 0.015), 0.15);
  },
  /** stack shoved in: low swell + cascade of chips */
  allIn(t) {
    tone(t, { freq: 72, freqEnd: 44, dur: 0.75, gain: 0.45, attack: 0.12 });
    noiseHit(t, { freq: 1400, freqEnd: 350, q: 0.6, dur: 0.4, gain: 0.14, attack: 0.04 });
    for (let i = 0; i < 10; i++) clink(t + 0.06 + i * 0.042 + rnd(0, 0.02), 0.13);
  },
  /** cards tossed into the muck */
  fold(t) {
    noiseHit(t, { freq: 3600, freqEnd: 700, q: 0.6, dur: 0.22, gain: 0.22, attack: 0.02 });
  },
  /** bets swept into the pot */
  collect(t) {
    noiseHit(t, { freq: 2300, freqEnd: 1100, q: 0.5, dur: 0.3, gain: 0.1, attack: 0.04 });
    for (let i = 0; i < 5; i++) clink(t + 0.08 + i * 0.05 + rnd(0, 0.01), 0.08);
  },
  /** cards turned over at showdown */
  showdown(t) {
    for (let i = 0; i < 2; i++) S.flip(t + i * 0.1);
    tone(t + 0.15, { freq: 392, dur: 0.4, gain: 0.08, type: 'triangle' });
  },
  /** I won: bright arpeggio + chip shower */
  win(t) {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(t + i * 0.09, { freq: f, type: 'triangle', dur: i === 3 ? 0.7 : 0.25, gain: 0.17 }));
    tone(t + 0.27, { freq: 1567.98, dur: 0.6, gain: 0.05 });
    for (let i = 0; i < 9; i++) clink(t + 0.35 + i * 0.05 + rnd(0, 0.02), 0.11);
  },
  /** someone else won: chips slide to them */
  otherWins(t) {
    S.collect(t);
  },
  /** it's your turn: soft two-note chime */
  yourTurn(t) {
    tone(t, { freq: 880, dur: 0.35, gain: 0.2 });
    tone(t, { freq: 1760, dur: 0.18, gain: 0.04 });
    tone(t + 0.13, { freq: 1318.5, dur: 0.55, gain: 0.18 });
  },
  /** countdown tick (last seconds of your turn) */
  tick(t, urgent = false) {
    tone(t, { freq: urgent ? 1560 : 1150, type: 'square', dur: 0.03, gain: urgent ? 0.14 : 0.1 });
    noiseHit(t, { type: 'highpass', freq: 4000, dur: 0.01, gain: 0.15 });
  },
  timeout(t) {
    tone(t, { freq: 233, type: 'triangle', dur: 0.16, gain: 0.16 });
    tone(t + 0.19, { freq: 175, type: 'triangle', dur: 0.28, gain: 0.16 });
  },
  join(t) {
    tone(t, { freq: 520, freqEnd: 880, dur: 0.09, gain: 0.13 });
    tone(t + 0.08, { freq: 1046.5, dur: 0.14, gain: 0.08 });
  },
  leave(t) {
    tone(t, { freq: 700, freqEnd: 330, dur: 0.18, gain: 0.16 });
  },
  rebuy(t) {
    S.bet(t);
    tone(t + 0.22, { freq: 987.8, dur: 0.2, gain: 0.08 });
  },
  start(t) {
    tone(t, { freq: 392, type: 'triangle', dur: 0.15, gain: 0.12 });
    tone(t + 0.12, { freq: 523.25, type: 'triangle', dur: 0.3, gain: 0.12 });
  },
  /** chat bubble pop */
  pop(t) {
    tone(t, { freq: 680, freqEnd: 1250, dur: 0.06, gain: 0.14 });
    noiseHit(t, { type: 'highpass', freq: 3000, dur: 0.012, gain: 0.08 });
  },
  error(t) {
    tone(t, { freq: 185, type: 'square', dur: 0.08, gain: 0.08 });
    tone(t + 0.1, { freq: 147, type: 'square', dur: 0.12, gain: 0.08 });
  },
};

export const SOUND_NAMES = Object.keys(S);

/** Play a named sound `delay` seconds from now. Silently no-ops if muted or audio is locked. */
export function play(name, delay = 0, ...args) {
  if (!ctx || muted || ctx.state !== 'running' || !S[name]) return;
  try {
    S[name](ctx.currentTime + 0.01 + delay, ...args);
  } catch {}
}

// ------------------------------------------------------------------ soundboard files
const buffers = new Map(); // url -> Promise<AudioBuffer>
let boardSrc = null; // currently playing soundboard clip (only one at a time)

export function preload(url) {
  if (!ctx) return null;
  if (!buffers.has(url))
    buffers.set(
      url,
      fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error('missing');
          return r.arrayBuffer();
        })
        .then((ab) => new Promise((res, rej) => ctx.decodeAudioData(ab, res, rej)))
        .catch((e) => {
          buffers.delete(url);
          throw e;
        }),
    );
  return buffers.get(url);
}

function stopBoard() {
  try {
    boardSrc?.stop();
  } catch {}
  boardSrc = null;
}

/** Play a soundboard entry: { file } from /sounds or { synth } built-in. Cuts off any clip still playing. */
export async function playBoard(entry, maxSeconds = 5) {
  if (!ctx || muted || ctx.state !== 'running' || !entry) return;
  stopBoard();
  if (entry.synth) return play('sb_' + entry.synth);
  try {
    const buf = await preload('/sounds/' + entry.file);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    const t = ctx.currentTime + 0.01;
    const len = Math.min(buf.duration, maxSeconds);
    const vol = Math.min(Math.max(Number(entry.gain) || 1, 0.1), 2);
    g.gain.setValueAtTime(vol, t);
    if (buf.duration > maxSeconds) {
      g.gain.setValueAtTime(vol, t + len - 0.3);
      g.gain.linearRampToValueAtTime(0.0001, t + len);
    }
    src.connect(g).connect(master);
    src.start(t);
    src.stop(t + len + 0.02);
    boardSrc = src;
  } catch {}
}

/** Render a sequence offline (used by the preview tool / tests). */
export async function renderPreview(sequence, seconds) {
  const sr = 44100;
  const off = new OfflineAudioContext(1, Math.ceil(sr * seconds), sr);
  const prev = { ctx, master, noiseBuf };
  attach(off);
  master.gain.value = VOLUME;
  for (const [name, at, ...args] of sequence) S[name](at, ...args);
  const buf = await off.startRendering();
  ({ ctx, master, noiseBuf } = prev);
  return buf.getChannelData(0);
}
