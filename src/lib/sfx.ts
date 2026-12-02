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
  flip() {
    // A coin spinning up and settling: quick rising sweep, then a ping.
    tone(500, 1400, 0.16, "triangle", 0.1);
    tone(1560, 1560, 0.07, "sine", 0.08, 0.17);
  },
  tick(step: number) {
    // Plinko peg tick: a short click that rises in pitch as the ball falls.
    tone(500 + step * 45, 420 + step * 40, 0.035, "square", 0.045);
  },
  land(win: boolean) {
    // Plinko landing: a bright arpeggio on a paying slot, a soft thud else.
    if (win) {
      tone(784, 784, 0.08, "sine", 0.11);
      tone(988, 988, 0.08, "sine", 0.11, 0.07);
      tone(1318, 1318, 0.12, "sine", 0.11, 0.14);
    } else {
      tone(220, 140, 0.12, "triangle", 0.09);
    }
  },
  spin() {
    // A wheel spinning up: two soft rising sweeps.
    tone(220, 660, 0.35, "triangle", 0.08);
    tone(330, 880, 0.35, "triangle", 0.05, 0.08);
  },
  win() {
    // A short three-note win chime.
    tone(784, 784, 0.09, "sine", 0.12);
    tone(988, 988, 0.09, "sine", 0.12, 0.09);
    tone(1318, 1318, 0.16, "sine", 0.12, 0.18);
  },
};
