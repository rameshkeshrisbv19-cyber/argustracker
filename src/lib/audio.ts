let ctx: AudioContext | null = null;

function ac() {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

/** Short mechanical key-click, synthesised (no assets). */
export function keyClick(vol = 0.05) {
  const a = ac();
  if (!a) return;
  const t = a.currentTime;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = "square";
  osc.frequency.setValueAtTime(1500 + Math.random() * 900, t);
  osc.frequency.exponentialRampToValueAtTime(320, t + 0.035);
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  osc.connect(gain).connect(a.destination);
  osc.start(t);
  osc.stop(t + 0.06);
}

/** Alert sweep for anomaly events. */
export function alertBeep(level: "MEDIUM" | "HIGH" | "CRITICAL", vol = 0.07) {
  const a = ac();
  if (!a) return;
  const t = a.currentTime;
  const base = level === "CRITICAL" ? 220 : level === "HIGH" ? 420 : 640;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(base, t);
  osc.frequency.linearRampToValueAtTime(base * 2.1, t + 0.16);
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
  osc.connect(gain).connect(a.destination);
  osc.start(t);
  osc.stop(t + 0.3);
}

/* ----------------------------------------------------------------------
 *  Male-voice text-to-speech (browser SpeechSynthesis API)
 * ---------------------------------------------------------------------- */

/** Names that browsers commonly give to male / deep voices. */
const MALE_VOICE_HINTS = [
  "male", "david", "daniel", "alex", "thomas", "george", "james", "john",
  "michael", "bruce", "kevin", "lee", "reed", "barry", "guy", "mark",
  "aaron", "rishi", "prabhat",
];

function isMale(v: SpeechSynthesisVoice): boolean {
  const n = v.name.toLowerCase();
  if (MALE_VOICE_HINTS.some((h) => n.includes(h))) return true;
  // Some engines tag a gender on the voice URI ("...male...") rather than the name.
  if (v.voiceURI && /male/i.test(v.voiceURI)) return true;
  return false;
}

let cachedVoice: SpeechSynthesisVoice | null = null;
let voicesTried = false;

function pickMaleVoice(): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const synth = window.speechSynthesis;
  const voices = synth.getVoices();
  voicesTried = true;
  if (!voices.length) return null;
  const en = voices.filter((v) => /^en[-_]/i.test(v.lang) || /^en$/i.test(v.lang));
  // 1. an English voice whose name looks male
  const enMale = en.find(isMale);
  if (enMale) return enMale;
  // 2. any male voice, regardless of language
  const anyMale = voices.find(isMale);
  if (anyMale) return anyMale;
  // 3. fallback: the first English voice (still better than nothing)
  if (en[0]) return en[0];
  // 4. last resort: whatever the platform hands us
  return voices[0];
}

function ensureVoicePicked(): SpeechSynthesisVoice | null {
  if (cachedVoice) return cachedVoice;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const synth = window.speechSynthesis;
  // The voice list loads asynchronously on Chrome / Edge; the `voiceschanged`
  // event fires once it is ready. Kick the search off now and re-attempt on
  // the event so the very first call is already loud + male.
  const v = pickMaleVoice();
  if (v) {
    cachedVoice = v;
    return v;
  }
  if (!voicesTried) {
    const onReady = () => {
      cachedVoice = pickMaleVoice();
      synth.removeEventListener("voiceschanged", onReady);
    };
    synth.addEventListener("voiceschanged", onReady, { once: true });
    // Some browsers do not fire `voiceschanged` once getVoices() has been
    // called at least once, so also schedule a fallback poll.
    setTimeout(() => {
      if (!cachedVoice) cachedVoice = pickMaleVoice();
    }, 350);
  }
  return null;
}

/**
 * Speak `text` in a deep, loud male voice.
 *
 * - `volume` is pinned to 1.0 (the Web Speech API maximum). The only ceiling
 *   left is the device's system / app volume, which is exactly what "as loud
 *   as you make it" means in a browser.
 * - `pitch` is dropped to ~0.7 so the result reads as a male voice even when
 *   the platform default voice is gender-neutral.
 * - The voice selection prefers male-named English voices, then any
 *   male-named voice, then the first English voice, then the platform default.
 */
export function speakMale(text: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const t = text?.trim();
  if (!t) return;
  const synth = window.speechSynthesis;
  try {
    synth.cancel();
  } catch {
    /* some platforms throw on cancel-before-anything; safe to ignore */
  }
  const u = new SpeechSynthesisUtterance(t);
  u.volume = 1;
  u.rate = 0.95;
  u.pitch = 0.7;
  const v = ensureVoicePicked();
  if (v) u.voice = v;
  synth.speak(u);
}
