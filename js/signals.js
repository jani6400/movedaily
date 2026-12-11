// Töne, Vibration, Sprachansage und Bildschirm-Sperre verhindern.

import { store } from './storage.js';

// ==================== Sanfte Klänge ====================
// Glocken-/Marimba-artige Töne statt Piepsen: weicher Anschlag, lange Ausklingzeit,
// Tiefpass und ein leises Echo für Raum.
let ctx = null;
let out = null;

function setupAudio() {
  if (ctx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  const master = ctx.createGain();
  master.gain.value = 0.9;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 3200;
  // leises Echo
  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.19;
  const fb = ctx.createGain();
  fb.gain.value = 0.22;
  const wet = ctx.createGain();
  wet.gain.value = 0.18;
  lp.connect(master);
  lp.connect(delay);
  delay.connect(fb).connect(delay);
  delay.connect(wet).connect(master);
  master.connect(ctx.destination);
  out = lp;
}

// iOS: Web Audio gilt als „Umgebungsklang“ und verstummt beim Stummschalter (die Sprachansage nicht).
// Mit dem Sitzungstyp „playback“ (iOS 17+) bzw. einem stillen, laufenden Audio-Element (ältere iOS)
// klingen die Töne wie die Ansage.
let keepalive = null;
function silentWav() {
  const n = 8000; // 1 s Stille, 8 kHz, 8 Bit mono
  const b = new Uint8Array(44 + n);
  const dv = new DataView(b.buffer);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) b[o + i] = t.charCodeAt(i); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n, true); str(8, 'WAVEfmt '); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true);
  dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); str(36, 'data'); dv.setUint32(40, n, true);
  b.fill(128, 44);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}
function playbackSession() {
  try {
    if (navigator.audioSession) { navigator.audioSession.type = 'playback'; return; }
  } catch { /* nicht unterstützt */ }
  const iOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!iOS) return;
  if (!keepalive) {
    keepalive = new Audio(silentWav());
    keepalive.loop = true;
    keepalive.setAttribute('playsinline', '');
    keepalive.volume = 0.01;
  }
  keepalive.play().catch(() => {});
}
export function releaseAudio() {
  if (keepalive) keepalive.pause();
}

// Nach Unterbrechungen (Sprachansage, Anruf, App-Wechsel) läuft der AudioContext auf iOS nicht von selbst weiter
function ensureRunning() {
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
}

// Muss in einem Klick-Handler aufgerufen werden (iOS/Android entsperren Audio nur nach Nutzer-Geste)
export function unlockAudio() {
  try {
    playbackSession();
    setupAudio();
    if (ctx && ctx.state !== 'running') ctx.resume();
    // iOS spielt erst nach einem echten Klang im Klick: ein unhörbar kurzer Puffer
    if (ctx) {
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
    }
  } catch { /* kein Audio */ }
  if ('speechSynthesis' in window && store.settings.voice) {
    // leere Ansage entsperrt die Sprachausgabe auf iOS
    const u = new SpeechSynthesisUtterance('');
    u.volume = 0;
    speechSynthesis.speak(u);
  }
}

// Ein weicher Glockenton: Grundton + leise Obertöne, sanfter Anschlag, exponentielles Ausklingen
function bell(freq, { at = 0, dur = 1.4, vol = 0.12, partials = [[1, 1], [2, 0.28], [3.01, 0.08]] } = {}) {
  if (!store.settings.sound || !ctx || !out) return;
  const late = ctx.state !== 'running';
  ensureRunning();
  const t = ctx.currentTime + at + (late ? 0.06 : 0);
  for (const [mult, amp] of partials) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq * mult;
    const d = dur / (mult > 1 ? mult * 0.9 : 1); // Obertöne klingen schneller aus
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol * amp, t + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + d + 0.05);
  }
}

// Kurzer, gedämpfter Holz-Klick für den Countdown
function wood(freq = 700, vol = 0.09) {
  if (!store.settings.sound || !ctx || !out) return;
  const late = ctx.state !== 'running';
  ensureRunning();
  const t = ctx.currentTime + (late ? 0.06 : 0);
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = freq;
  f.Q.value = 4;
  o.type = 'triangle';
  o.frequency.setValueAtTime(freq * 1.15, t);
  o.frequency.exponentialRampToValueAtTime(freq, t + 0.05);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  o.connect(f).connect(g).connect(out);
  o.start(t);
  o.stop(t + 0.2);
}

// Töne (C-Dur-Pentatonik, klingt immer harmonisch)
const N = { G4: 392, A4: 440, C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, C6: 1046.5 };

export const tick = () => wood(760);                                   // 3 – 2 – 1
export const go = () => { bell(N.G4, { vol: 0.11 }); bell(N.C5, { at: 0.14, vol: 0.12, dur: 1.8 }); }; // Start
export const workEnd = () => { bell(N.E5, { vol: 0.1 }); bell(N.C5, { at: 0.16, vol: 0.09, dur: 1.6 }); }; // Übung fertig
export const sideSwitch = () => bell(N.D5, { vol: 0.09, dur: 1.2 });
export const finish = () => {
  [N.C5, N.E5, N.G5, N.C6].forEach((f, i) => bell(f, { at: i * 0.16, vol: 0.1, dur: 2.2 }));
};
export const preview = () => { unlockAudio(); go(); setTimeout(tick, 1600); setTimeout(finish, 2300); setTimeout(() => { if (!document.body.classList.contains('playing')) releaseAudio(); }, 5000); };

export function vibrate(pattern) {
  if (store.settings.vibrate && navigator.vibrate) navigator.vibrate(pattern);
}

// ==================== Sprachausgabe ====================
// Browser können nur Stimmen nutzen, die auf dem Gerät installiert sind. Gewählt wird eine männliche
// oder weibliche, möglichst natürlich klingende deutsche Stimme (Einstellung voiceGender). Ist keine
// des gewählten Geschlechts installiert, spricht ersatzweise die beste andere deutsche Stimme.
// iPhone: Normale und erweiterte Variante einer Stimme heißen oft gleich („Anna“) und unterscheiden sich
// nur in voiceURI (…compact… / …enhanced… / …premium…). Deshalb wird die Auswahl über voiceURI gespeichert.
const MALE = /\b(stefan|conrad|killian|kilian|markus|yannick|martin|viktor|eddy|reed|rocko|grandpa|florian|jonas|ralf|christoph|bernd|klaus|kasper|hans|daniel|thomas|michael|lukas|felix|christian|matthias|male|männlich)\b|siri_male/i;
const FEMALE = /\b(anna|petra|helena|hedda|katja|marlene|vicki|sandy|shelley|flo|amala|seraphina|louisa|elke|gisela|tanja|ingrid|grandma|female|weiblich)\b|siri_female|google deutsch/i;
const QUALITY = /natural|neural|premium|enhanced|erweitert|siri/i;

const idOf = (v) => v.voiceURI || v.name;
export const voiceId = idOf;

export function genderOf(v) {
  const s = `${v.name} ${v.voiceURI || ''}`;
  if (FEMALE.test(s)) return 'female'; // zuerst: „female“ enthält „male“
  if (MALE.test(s)) return 'male';
  return 'unknown';
}

// Qualitätsstufe (iPhone/Mac: compact < enhanced < premium; Edge: Online-Stimmen sind natürlicher)
export function qualityOf(v) {
  const s = `${v.name} ${v.voiceURI || ''}`;
  if (/premium/i.test(s)) return 'Premium';
  if (/enhanced|erweitert/i.test(s)) return 'Erweitert';
  if (/natural|neural|online/i.test(s)) return 'Natürlich';
  if (/siri/i.test(s)) return 'Siri';
  return '';
}

const wantedGender = () => (store.settings.voiceGender === 'female' ? 'female' : 'male');

function score(v, g) {
  let s = 0;
  const vg = genderOf(v);
  if (vg === g) s += 100;
  else if (vg !== 'unknown') s -= 100;
  const q = qualityOf(v);
  if (q === 'Premium') s += 40;
  else if (q) s += 30;
  if (/online/i.test(v.name)) s += 10; // Edge: natürliche Online-Stimmen
  if (v.localService) s += 5;
  if (/de-DE/i.test(v.lang)) s += 3;
  if (v.default) s += 1;
  return s;
}

const allGerman = () => {
  if (!('speechSynthesis' in window)) return [];
  const seen = new Set();
  return speechSynthesis.getVoices().filter((v) => {
    if (!v.lang || !v.lang.replace('_', '-').toLowerCase().startsWith('de')) return false;
    const id = idOf(v);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

// Alle deutschen Stimmen, nach Eignung für das gewählte Geschlecht sortiert (beste zuerst)
export function allGermanVoices(g = wantedGender()) {
  return allGerman().sort((a, b) => score(b, g) - score(a, g) || a.name.localeCompare(b.name));
}
// Deutsche Stimmen des gewählten Geschlechts (beste zuerst)
export function germanVoices(g = wantedGender()) {
  return allGermanVoices(g).filter((v) => genderOf(v) === g);
}

let voice = null;
function pickVoice() {
  const g = wantedGender();
  const all = allGermanVoices(g);
  const wanted = store.settings.voiceName;
  // gespeichert ist voiceURI (ältere Versionen: Name)
  voice = (wanted && (all.find((v) => idOf(v) === wanted) || all.find((v) => v.name === wanted))) || all[0] || null;
}
if ('speechSynthesis' in window) {
  pickVoice();
  speechSynthesis.addEventListener?.('voiceschanged', pickVoice);
}
export const currentVoice = () => { pickVoice(); return voice; };
// true, wenn eine Stimme des gewählten Geschlechts installiert ist
export const hasWantedVoice = () => germanVoices().length > 0;

// iOS/Safari meldet die Stimmen verzögert und feuert „voiceschanged“ nicht zuverlässig:
// einige Sekunden nachfragen, bis sich die Liste nicht mehr ändert.
export function watchVoices(cb, ms = 6000) {
  if (!('speechSynthesis' in window)) return () => {};
  let last = -1, stable = 0;
  const check = () => {
    const n = speechSynthesis.getVoices().length;
    if (n !== last) { last = n; stable = 0; cb(); } else stable++;
  };
  speechSynthesis.addEventListener?.('voiceschanged', cb);
  const t = setInterval(() => { check(); if (stable > 6) clearInterval(t); }, 300);
  setTimeout(() => clearInterval(t), ms);
  check();
  return () => { clearInterval(t); speechSynthesis.removeEventListener?.('voiceschanged', cb); };
}

export function speak(text, { interrupt = true } = {}) {
  if (!store.settings.voice || !('speechSynthesis' in window) || !text) return;
  pickVoice();
  if (!voice) return; // keine deutsche Stimme auf dem Gerät
  if (interrupt) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = voice.lang || 'de-DE';
  u.voice = voice;
  u.rate = 0.96; // ruhiges Sprechtempo
  u.pitch = 0.98;
  u.volume = 1;
  u.onend = ensureRunning;
  u.onerror = ensureRunning;
  speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}

export const voiceAvailable = () => 'speechSynthesis' in window;

// Abwechslungsreiche, natürliche Formulierungen
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const PHRASES = {
  first: (name, amount) => pick([`Los geht's. Wir starten mit: ${name}. ${amount}.`, `Auf geht's! Erste Übung: ${name}. ${amount}.`]),
  next: (name, amount) => pick([`Als Nächstes: ${name}. ${amount}.`, `Weiter mit: ${name}. ${amount}.`, `Jetzt kommt: ${name}. ${amount}.`]),
  last: (name, amount) => pick([`Letzte Übung: ${name}. ${amount}.`, `Endspurt. Zum Schluss: ${name}. ${amount}.`]),
  start: () => pick(['Und los.', 'Los geht\'s.', 'Start.']),
  side1: () => pick(['Erste Seite. Los.', 'Wir beginnen mit der ersten Seite.']),
  side2: () => pick(['Und jetzt die andere Seite.', 'Zweite Seite. Los.']),
  switch: () => pick(['Seite wechseln.', 'Wechsel die Seite.']),
  half: () => pick(['Halbzeit.', 'Die Hälfte ist geschafft.', 'Halbzeit. Ruhig weiteratmen.']),
  tenLeft: () => pick(['Noch zehn Sekunden.', 'Zehn Sekunden noch.']),
  reps: (n) => `${n} Wiederholungen. Tipp auf Fertig, wenn du durch bist.`,
  done: () => pick(['Geschafft! Richtig gut gemacht.', 'Fertig für heute. Stark!', 'Geschafft. Dein Körper sagt danke.']),
};

// ==================== Bildschirm anlassen ====================
let lock = null;
let wantLock = false;

async function acquire() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { lock = null; });
    }
  } catch { /* nicht unterstützt oder verweigert */ }
}

export function keepAwake(on) {
  wantLock = on;
  if (on && !lock) acquire();
  if (!on && lock) { lock.release(); lock = null; }
}

document.addEventListener('visibilitychange', () => {
  if (wantLock && document.visibilityState === 'visible' && !lock) acquire();
  if (document.visibilityState === 'visible') ensureRunning();
});
