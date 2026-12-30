/* ==========================================================================
   PURE SUDOKU — SCHEMA-VALIDATED LOCAL STORAGE & STATS PERSISTENCE
   ========================================================================== */

import { DIFF_KEYS } from './engine.js';

export const STORAGE_KEY = 'pure_sudoku_m3_state_v1';
export const SCHEMA_VERSION = 2;
export const MAX_PERSISTED_HISTORY = 50;
export const MAX_HINTS = 3;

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
    showTimer: true,
    fastMode: false,
    sound: true,
    haptics: true
  };
}

export function normalizeStats(raw) {
  const fresh = createFreshStats();
  if (!raw || typeof raw !== 'object') return fresh;

  const played = Number.isFinite(raw.played) && raw.played >= 0 ? Math.floor(raw.played) : 0;
  const rawWon = Number.isFinite(raw.won) && raw.won >= 0 ? Math.floor(raw.won) : 0;
  const won = Math.min(rawWon, played);
  const streak = Number.isFinite(raw.streak) && raw.streak >= 0 ? Math.floor(raw.streak) : 0;
  const rawBestStreak = Number.isFinite(raw.bestStreak) && raw.bestStreak >= 0
    ? Math.floor(raw.bestStreak)
    : streak;

  fresh.played = played;
  fresh.won = won;
  fresh.streak = streak;
  fresh.bestStreak = Math.max(rawBestStreak, streak);
  fresh.lastCompletedDailyDate = typeof raw.lastCompletedDailyDate === 'string'
    ? raw.lastCompletedDailyDate
    : null;

  for (const k of DIFF_KEYS) {
    const src = raw.byDifficulty && typeof raw.byDifficulty === 'object' ? raw.byDifficulty[k] : null;
    if (src && typeof src === 'object') {
      const dPlayed = Number.isFinite(src.played) && src.played >= 0 ? Math.floor(src.played) : 0;
      const dWon = Math.min(
        Number.isFinite(src.won) && src.won >= 0 ? Math.floor(src.won) : 0,
        dPlayed
      );
      const dStreak = Number.isFinite(src.streak) && src.streak >= 0 ? Math.floor(src.streak) : 0;
      const dBestStreak = Number.isFinite(src.bestStreak) && src.bestStreak >= 0
        ? Math.floor(src.bestStreak)
        : dStreak;

      fresh.byDifficulty[k] = {
        played: dPlayed,
        won: dWon,
        streak: dStreak,
        bestStreak: Math.max(dBestStreak, dStreak),
        bestTime: typeof src.bestTime === 'number' && Number.isFinite(src.bestTime) && src.bestTime >= 0
          ? Math.floor(src.bestTime)
          : null,
        totalTime: Number.isFinite(src.totalTime) && src.totalTime >= 0 ? Math.floor(src.totalTime) : 0
      };
    } else if (
      raw.bestTimes &&
      typeof raw.bestTimes[k] === 'number' &&
      Number.isFinite(raw.bestTimes[k]) &&
      raw.bestTimes[k] >= 0
    ) {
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
    showTimer: typeof raw.showTimer === 'boolean' ? raw.showTimer : defaults.showTimer,
    fastMode: typeof raw.fastMode === 'boolean' ? raw.fastMode : defaults.fastMode,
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

function areBoardArraysConsistent(givens, board, solution) {
  for (let i = 0; i < 81; i++) {
    if (givens[i] !== 0) {
      if (givens[i] !== solution[i] || board[i] !== givens[i]) return false;
    }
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

function sanitizeSavedSlot(slot) {
  if (!slot || typeof slot !== 'object' || slot.gameOver) return null;
  if (
    !isIntArray81(slot.board, 0, 9) ||
    !isIntArray81(slot.givens, 0, 9) ||
    !isIntArray81(slot.solution, 1, 9) ||
    !isIntArray81(slot.notes, 0, 511) ||
    !areBoardArraysConsistent(slot.givens, slot.board, slot.solution)
  ) {
    return null;
  }
  let selectedIdx = Number.isInteger(slot.selectedIdx) && slot.selectedIdx >= 0 && slot.selectedIdx < 81
    ? slot.selectedIdx
    : slot.board.findIndex((v, i) => !v && !slot.givens[i]);
  if (selectedIdx < 0) selectedIdx = 0;

  return {
    difficulty: DIFF_KEYS.includes(slot.difficulty) ? slot.difficulty : 'easy',
    dateKey: typeof slot.dateKey === 'string' ? slot.dateKey : null,
    givens: slot.givens.slice(),
    board: slot.board.slice(),
    solution: slot.solution.slice(),
    notes: slot.notes.slice(),
    mistakes: Number.isInteger(slot.mistakes) && slot.mistakes >= 0 ? slot.mistakes : 0,
    hintsLeft: Number.isInteger(slot.hintsLeft) && slot.hintsLeft >= 0
      ? Math.min(MAX_HINTS, slot.hintsLeft)
      : MAX_HINTS,
    seconds: Number.isFinite(slot.seconds) && slot.seconds >= 0 ? Math.floor(slot.seconds) : 0,
    hasMadeMove: Boolean(slot.hasMadeMove),
    notesMode: Boolean(slot.notesMode),
    unrankedContinue: Boolean(slot.unrankedContinue),
    selectedIdx,
    history: sanitizeHistory(slot.history),
    redoStack: sanitizeHistory(slot.redoStack)
  };
}

export function validateSavedState(data, prefersDark = false) {
  if (!data || typeof data !== 'object') return null;
  if (typeof data.version === 'number' && data.version > SCHEMA_VERSION) {
    return null;
  }

  const settings = normalizeSettings(data.settings, prefersDark);
  const stats = normalizeStats(data.stats);
  const difficulty = DIFF_KEYS.includes(data.difficulty) ? data.difficulty : 'easy';
  const savedSlots = {
    standard: sanitizeSavedSlot(data.savedSlots?.standard),
    daily: sanitizeSavedSlot(data.savedSlots?.daily)
  };

  const activeSlot = sanitizeSavedSlot(data);
  if (!activeSlot) {
    return {
      restoredGame: false,
      difficulty,
      settings,
      stats,
      savedSlots
    };
  }

  return {
    restoredGame: true,
    difficulty,
    givens: activeSlot.givens,
    board: activeSlot.board,
    solution: activeSlot.solution,
    notes: activeSlot.notes,
    mistakes: activeSlot.mistakes,
    hintsLeft: activeSlot.hintsLeft,
    seconds: activeSlot.seconds,
    hasMadeMove: activeSlot.hasMadeMove,
    notesMode: activeSlot.notesMode,
    unrankedContinue: activeSlot.unrankedContinue,
    selectedIdx: activeSlot.selectedIdx,
    history: activeSlot.history,
    redoStack: activeSlot.redoStack,
    dateKey: activeSlot.dateKey,
    settings,
    stats,
    savedSlots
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
  const activeSlotKey = state.difficulty === 'daily' ? 'daily' : 'standard';
  const savedSlots = {
    standard: activeSlotKey === 'standard' ? null : (state.savedSlots?.standard || null),
    daily: activeSlotKey === 'daily' ? null : (state.savedSlots?.daily || null)
  };

  const buildPayload = (includeHistory) => ({
    version: SCHEMA_VERSION,
    difficulty: state.difficulty,
    dateKey: state.dailyDateKey || null,
    givens: state.givens,
    board: state.board,
    solution: state.solution,
    notes: state.notes,
    mistakes: state.mistakes,
    hintsLeft: Math.min(MAX_HINTS, Math.max(0, state.hintsLeft || 0)),
    seconds: state.seconds,
    gameOver: state.gameOver,
    hasMadeMove: state.hasMadeMove,
    notesMode: state.notesMode,
    unrankedContinue: Boolean(state.unrankedContinue),
    selectedIdx: state.selectedIdx,
    history: includeHistory ? (state.history || []).slice(-MAX_PERSISTED_HISTORY) : [],
    redoStack: includeHistory ? (state.redoStack || []).slice(-MAX_PERSISTED_HISTORY) : [],
    savedSlots: includeHistory
      ? savedSlots
      : {
          standard: savedSlots.standard ? { ...savedSlots.standard, history: [], redoStack: [] } : null,
          daily: savedSlots.daily ? { ...savedSlots.daily, history: [], redoStack: [] } : null
        },
    settings: state.settings,
    stats: state.stats
  });

  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(buildPayload(true)));
    return true;
  } catch (_) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(buildPayload(false)));
      return true;
    } catch (_) {
      return false;
    }
  }
}
