// Tiny WebAudio sound effects — synthesized in code, zero asset weight
// (Blaze's data-light rule: no audio files are ever downloaded).
let ctx: AudioContext | null = null;
let enabled = true;

export function setSfxEnabled(v: boolean) {
  enabled = v;
}

function ac(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    } catch {
      return null;
    }
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

function tone(freqA: number, freqB: number, dur: number, type: OscillatorType, vol = 0.12, delay = 0) {
  if (!enabled) return;
  const a = ac();
  if (!a) return;
  const t0 = a.currentTime + delay;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(Math.max(30, freqA), t0);
  o.frequency.exponentialRampToValueAtTime(Math.max(30, freqB), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g);
  g.connect(a.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}

export const sfx = {
  click() {
    tone(650, 520, 0.06, "square", 0.05);
  },
  cashout() {
    tone(880, 880, 0.09, "sine", 0.12);
    tone(1318, 1318, 0.13, "sine", 0.12, 0.09);
  },
  crash() {
    tone(300, 46, 0.4, "sawtooth", 0.13);
  },
  // Plinko: a short peg tick (pitch rises slightly as the ball descends)
  // and a landing chime — a happy arpeggio on a win, a soft thud otherwise.
  tick(step = 0) {
    tone(500 + step * 30, 420 + step * 30, 0.045, "square", 0.04);
  },
  land(win: boolean) {
    if (win) {
      tone(784, 784, 0.09, "sine", 0.11);
      tone(988, 988, 0.09, "sine", 0.11, 0.08);
      tone(1318, 1318, 0.14, "sine", 0.11, 0.16);
    } else {
      tone(220, 160, 0.16, "sine", 0.09);
    }
  },
};
