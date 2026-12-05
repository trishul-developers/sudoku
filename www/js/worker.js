import { generatePuzzle } from './engine.js';

self.addEventListener('message', (event) => {
  const { id, difficulty, dateKey } = event.data || {};
  try {
    const result = generatePuzzle(difficulty, { dateKey });
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err) });
  }
});
