import { DIFF_KEYS, generatePuzzle } from './engine.js';

let latestRequestId = -Infinity;

self.addEventListener('message', (event) => {
  const { id, difficulty, dateKey, seed } = event.data || {};
  const mode = typeof difficulty === 'string' && DIFF_KEYS.includes(difficulty) ? difficulty : 'easy';
  const hasNumericId = typeof id === 'number' && Number.isFinite(id);
  if (hasNumericId) {
    if (id < latestRequestId) return;
    latestRequestId = id;
  }

  try {
    const result = generatePuzzle(mode, { dateKey, seed });
    // Skip stale responses if a newer request already superseded this one
    if (hasNumericId && id < latestRequestId) return;
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    if (hasNumericId && id < latestRequestId) return;
    self.postMessage({
      id,
      ok: false,
      error: err && typeof err.message === 'string' ? err.message : String(err)
    });
  }
});
