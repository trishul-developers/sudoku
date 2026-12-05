/* ==========================================================================
   PURE SUDOKU — ZERO-DEPENDENCY WEB AUDIO SYNTHESIZER
   ========================================================================== */

let audioCtx = null;

function ensureAudioContext() {
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  if (!audioCtx) {
    audioCtx = new AudioCtor();
  }
  return audioCtx;
}

export function playTone(freq, duration = 0.06, type = 'sine', vol = 0.08, enabled = true) {
  if (!enabled) return;
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const schedule = () => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      gain.gain.setValueAtTime(vol, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    };

    if (ctx.state === 'suspended') {
      ctx.resume().then(schedule).catch(() => {});
    } else {
      schedule();
    }
  } catch (_) {
    // Audio unavailable in restricted environments
  }
}

export function suspendAudio() {
  try {
    if (audioCtx && audioCtx.state === 'running') {
      audioCtx.suspend().catch(() => {});
    }
  } catch (_) {}
}

export const soundTap = (enabled) => playTone(520, 0.04, 'sine', 0.05, enabled);
export const soundPlace = (enabled) => playTone(660, 0.07, 'triangle', 0.07, enabled);
export const soundError = (enabled) => playTone(190, 0.14, 'sawtooth', 0.07, enabled);
export const soundWin = (enabled) => {
  if (!enabled) return;
  [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
    setTimeout(() => playTone(freq, 0.22, 'triangle', 0.09, true), i * 110);
  });
};
