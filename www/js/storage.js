/* ==========================================================================
   PURE SUDOKU — SCHEMA-VALIDATED LOCAL STORAGE & STATS PERSISTENCE
   ========================================================================== */

import { DIFF_KEYS } from './engine.js';

export const STORAGE_KEY = 'pure_sudoku_m3_state_v1';
export const SCHEMA_VERSION = 2;
export const MAX_PERSISTED_HISTORY = 50;

const VALID_THEMES = ['light', 'dark'];
const VALID_ACCENTS = ['indigo', 'emerald', 'amber'];

export function createFreshStats() {
  const byDifficulty = {};
  for (const k of DIFF_KEYS) {
    byDifficulty[k] = {
      played: 0,
      won: 0,
      streak: 0,
      bestStreak: 0,
      bestTime: null,
      totalTime: 0
    };
  }
  return {
    played: 0,
    won: 0,
    streak: 0,
    bestStreak: 0,
    lastCompletedDailyDate: null,
    byDifficulty
  };
}

export function createDefaultSettings(prefersDark = false) {
  return {
    theme: prefersDark ? 'dark' : 'light',
    accent: 'indigo',
    mistakeLimit: true,
    checkMistakes: true,
    highlightSame: true,
    highlightPeers: true,
    autoPruneNotes: true,
    sound: true,
    haptics: true
  };
}

export function normalizeStats(raw) {
  const fresh = createFreshStats();
  if (!raw || typeof raw !== 'object') return fresh;

  fresh.played = Number.isFinite(raw.played) && raw.played >= 0 ? Math.floor(raw.played) : 0;
  fresh.won = Number.isFinite(raw.won) && raw.won >= 0 ? Math.floor(raw.won) : 0;
  fresh.streak = Number.isFinite(raw.streak) && raw.streak >= 0 ? Math.floor(raw.streak) : 0;
  fresh.bestStreak = Number.isFinite(raw.bestStreak) && raw.bestStreak >= 0
    ? Math.floor(raw.bestStreak)
    : fresh.streak;
  fresh.lastCompletedDailyDate = typeof raw.lastCompletedDailyDate === 'string'
    ? raw.lastCompletedDailyDate
    : null;

  for (const k of DIFF_KEYS) {
    const src = raw.byDifficulty && typeof raw.byDifficulty === 'object' ? raw.byDifficulty[k] : null;
    if (src && typeof src === 'object') {
      fresh.byDifficulty[k] = {
        played: Number.isFinite(src.played) && src.played >= 0 ? Math.floor(src.played) : 0,
        won: Number.isFinite(src.won) && src.won >= 0 ? Math.floor(src.won) : 0,
        streak: Number.isFinite(src.streak) && src.streak >= 0 ? Math.floor(src.streak) : 0,
        bestStreak: Number.isFinite(src.bestStreak) && src.bestStreak >= 0 ? Math.floor(src.bestStreak) : 0,
        bestTime: typeof src.bestTime === 'number' && Number.isFinite(src.bestTime) && src.bestTime >= 0
          ? Math.floor(src.bestTime)
          : null,
        totalTime: Number.isFinite(src.totalTime) && src.totalTime >= 0 ? Math.floor(src.totalTime) : 0
      };
    } else if (raw.bestTimes && typeof raw.bestTimes[k] === 'number' && raw.bestTimes[k] >= 0) {
      fresh.byDifficulty[k].bestTime = Math.floor(raw.bestTimes[k]);
    }
  }
  return fresh;
}

export function normalizeSettings(raw, prefersDark = false) {
  const defaults = createDefaultSettings(prefersDark);
  if (!raw || typeof raw !== 'object') return defaults;
  return {
    theme: VALID_THEMES.includes(raw.theme) ? raw.theme : defaults.theme,
    accent: VALID_ACCENTS.includes(raw.accent) ? raw.accent : defaults.accent,
    mistakeLimit: typeof raw.mistakeLimit === 'boolean' ? raw.mistakeLimit : defaults.mistakeLimit,
    checkMistakes: typeof raw.checkMistakes === 'boolean' ? raw.checkMistakes : defaults.checkMistakes,
    highlightSame: typeof raw.highlightSame === 'boolean' ? raw.highlightSame : defaults.highlightSame,
    highlightPeers: typeof raw.highlightPeers === 'boolean' ? raw.highlightPeers : defaults.highlightPeers,
    autoPruneNotes: typeof raw.autoPruneNotes === 'boolean' ? raw.autoPruneNotes : defaults.autoPruneNotes,
    sound: typeof raw.sound === 'boolean' ? raw.sound : defaults.sound,
    haptics: typeof raw.haptics === 'boolean' ? raw.haptics : defaults.haptics
  };
}

function isIntArray81(arr, min, max) {
  if (!Array.isArray(arr) || arr.length !== 81) return false;
  for (let i = 0; i < 81; i++) {
    const v = arr[i];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return false;
  }
  return true;
}

function sanitizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(-MAX_PERSISTED_HISTORY)) {
    if (
      item &&
      typeof item === 'object' &&
      isIntArray81(item.board, 0, 9) &&
      isIntArray81(item.notes, 0, 511)
    ) {
      const sel = Number.isInteger(item.selectedIdx) && item.selectedIdx >= 0 && item.selectedIdx < 81
        ? item.selectedIdx
        : 0;
      out.push({
        board: item.board.slice(),
        notes: item.notes.slice(),
        selectedIdx: sel
      });
    }
  }
  return out;
}

export function validateSavedState(data, prefersDark = false) {
  if (!data || typeof data !== 'object') return null;

  const settings = normalizeSettings(data.settings, prefersDark);
  const stats = normalizeStats(data.stats);
  const difficulty = DIFF_KEYS.includes(data.difficulty) ? data.difficulty : 'easy';

  const hasValidBoard =
    !data.gameOver &&
    isIntArray81(data.board, 0, 9) &&
    isIntArray81(data.givens, 0, 9) &&
    isIntArray81(data.solution, 1, 9) &&
    isIntArray81(data.notes, 0, 511);

  if (!hasValidBoard) {
    return {
      restoredGame: false,
      difficulty,
      settings,
      stats
    };
  }

  let selectedIdx = Number.isInteger(data.selectedIdx) && data.selectedIdx >= 0 && data.selectedIdx < 81
    ? data.selectedIdx
    : data.board.findIndex((v, i) => !v && !data.givens[i]);
  if (selectedIdx < 0) selectedIdx = 0;

  return {
    restoredGame: true,
    difficulty,
    givens: data.givens.slice(),
    board: data.board.slice(),
    solution: data.solution.slice(),
    notes: data.notes.slice(),
    mistakes: Number.isInteger(data.mistakes) && data.mistakes >= 0 ? data.mistakes : 0,
    hintsLeft: Number.isInteger(data.hintsLeft) && data.hintsLeft >= 0 ? data.hintsLeft : 3,
    seconds: Number.isFinite(data.seconds) && data.seconds >= 0 ? Math.floor(data.seconds) : 0,
    hasMadeMove: Boolean(data.hasMadeMove),
    notesMode: Boolean(data.notesMode),
    selectedIdx,
    history: sanitizeHistory(data.history),
    redoStack: sanitizeHistory(data.redoStack),
    settings,
    stats
  };
}

export function loadSavedState(storage, prefersDark = false) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return validateSavedState(parsed, prefersDark);
  } catch (_) {
    return null;
  }
}

export function persistState(storage, state) {
  try {
    const payload = {
      version: SCHEMA_VERSION,
      difficulty: state.difficulty,
      givens: state.givens,
      board: state.board,
      solution: state.solution,
      notes: state.notes,
      mistakes: state.mistakes,
      hintsLeft: state.hintsLeft,
      seconds: state.seconds,
      gameOver: state.gameOver,
      hasMadeMove: state.hasMadeMove,
      notesMode: state.notesMode,
      selectedIdx: state.selectedIdx,
      history: state.history.slice(-MAX_PERSISTED_HISTORY),
      redoStack: state.redoStack.slice(-MAX_PERSISTED_HISTORY),
      settings: state.settings,
      stats: state.stats
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch (_) {
    return false;
  }
}
