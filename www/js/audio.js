/* ==========================================================================
   PURE SUDOKU — ZERO-DEPENDENCY WEB AUDIO SYNTHESIZER
   ========================================================================== */

let audioCtx = null;
let resumePending = false;
let audioEpoch = 0;
const pendingTones = [];
const scheduledTimers = new Set();

function ensureAudioContext() {
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  if (!audioCtx || audioCtx.state === 'closed') {
    audioCtx = new AudioCtor();
    resumePending = false;
    pendingTones.length = 0;
  }
  return audioCtx;
}

function scheduleTone(ctx, freq, duration, type, vol, delaySec = 0) {
  const startAt = ctx.currentTime + Math.max(0, delaySec);
  const attackAt = startAt + Math.min(0.003, duration * 0.25);
  const stopAt = startAt + duration;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startAt);
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.linearRampToValueAtTime(vol, attackAt);
  gain.gain.exponentialRampToValueAtTime(0.0008, stopAt);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.onended = () => {
    try {
      osc.disconnect();
      gain.disconnect();
    } catch (_) {}
  };
  osc.start(startAt);
  osc.stop(stopAt);
}

export function playTone(freq, duration = 0.06, type = 'sine', vol = 0.08, enabled = true, delaySec = 0) {
  if (!enabled) return;
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    if (ctx.state === 'running') {
      scheduleTone(ctx, freq, duration, type, vol, delaySec);
    } else if (ctx.state === 'suspended') {
      pendingTones.push({ freq, duration, type, vol, delaySec });
      if (pendingTones.length > 8) pendingTones.shift();
      if (!resumePending) {
        resumePending = true;
        const epochAtStart = audioEpoch;
        ctx.resume()
          .then(() => {
            resumePending = false;
            const queued = pendingTones.splice(0, pendingTones.length);
            if (epochAtStart !== audioEpoch) {
              ctx.suspend().catch(() => {});
              return;
            }
            if (ctx.state === 'running') {
              for (const t of queued) {
                scheduleTone(ctx, t.freq, t.duration, t.type, t.vol, t.delaySec);
              }
            }
          })
          .catch(() => {
            resumePending = false;
            pendingTones.length = 0;
          });
      }
    }
  } catch (_) {
    // Audio unavailable in restricted environments
  }
}

export function cancelScheduledAudio() {
  for (const id of scheduledTimers) {
    clearTimeout(id);
  }
  scheduledTimers.clear();
}

export function suspendAudio() {
  audioEpoch++;
  pendingTones.length = 0;
  cancelScheduledAudio();
  try {
    if (audioCtx && audioCtx.state === 'running') {
      audioCtx.suspend().catch(() => {});
    }
  } catch (_) {}
}

export const soundTap = (enabled) => playTone(480, 0.035, 'sine', 0.045, enabled);
export const soundNote = (enabled) => playTone(740, 0.035, 'sine', 0.04, enabled);
export const soundErase = (enabled) => playTone(260, 0.05, 'sine', 0.05, enabled);
export const soundBlocked = (enabled) => playTone(210, 0.055, 'triangle', 0.045, enabled);
export const soundPlace = (enabled) => playTone(620, 0.065, 'triangle', 0.065, enabled);

export const soundComplete = (enabled) => {
  if (!enabled) return;
  playTone(783.99, 0.09, 'triangle', 0.065, true, 0);
  playTone(1046.5, 0.14, 'triangle', 0.07, true, 0.07);
};

export const soundError = (enabled) => {
  if (!enabled) return;
  playTone(220, 0.07, 'triangle', 0.075, true, 0);
  playTone(165, 0.11, 'triangle', 0.075, true, 0.065);
};

export const soundWin = (enabled) => {
  if (!enabled) return;
  cancelScheduledAudio();
  [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
    const id = setTimeout(() => {
      scheduledTimers.delete(id);
      playTone(freq, 0.22, 'triangle', 0.085, true);
    }, i * 110);
    scheduledTimers.add(id);
  });
};
