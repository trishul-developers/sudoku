/* ==========================================================================
   PURE SUDOKU — UI CONTROLLER, PERSISTENT DOM RENDERER & LIFECYCLE BRIDGE
   ========================================================================== */

import {
  DIFF_KEYS,
  PEERS,
  UNITS,
  computeConflictMask,
  findSmartHint,
  generatePuzzle,
  getDailyDateKey,
  getValidCandidatesMask,
  hasConflict,
  isBoardSolved
} from './engine.js';
import {
  cancelScheduledAudio,
  soundBlocked,
  soundComplete,
  soundErase,
  soundError,
  soundNote,
  soundPlace,
  soundTap,
  soundWin,
  suspendAudio
} from './audio.js';
import {
  MAX_HINTS,
  MAX_PERSISTED_HISTORY,
  createDefaultSettings,
  createFreshStats,
  loadSavedState,
  persistState
} from './storage.js';

const DIFF_LABELS = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
  expert: 'Expert',
  daily: 'Daily'
};

const THEME_BG_COLORS = {
  light: { indigo: '#F8F9FF', emerald: '#F6FBF7', amber: '#FFFBF7' },
  dark: { indigo: '#10131A', emerald: '#0E1512', amber: '#15120D' }
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_PATHS = {
  sun: 'M12 7c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zM2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1zm18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1zM11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1zm0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1zM5.99 4.58a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41L5.99 4.58zm12.37 12.37a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0a.996.996 0 0 0 0-1.41l-1.06-1.06zm1.06-10.96a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06zM7.05 18.36a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06z',
  moon: 'M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 0 1-4.4 2.26 5.403 5.403 0 0 1-3.14-9.8c-.44-.06-.9-.1-1.36-.1z',
  play: 'M8 5v14l11-7z',
  pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z'
};

const prefersDarkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

const state = {
  difficulty: 'easy',
  dailyDateKey: null,
  givens: new Array(81).fill(0),
  board: new Array(81).fill(0),
  solution: new Array(81).fill(0),
  notes: new Array(81).fill(0),
  selectedIdx: 0,
  notesMode: false,
  fastDigit: null,
  mistakes: 0,
  hintsLeft: MAX_HINTS,
  seconds: 0,
  paused: false,
  gameOver: false,
  hasMadeMove: false,
  unrankedContinue: false,
  statsFilter: 'all',
  history: [],
  redoStack: [],
  savedSlots: { standard: null, daily: null },
  settings: createDefaultSettings(Boolean(prefersDarkQuery && prefersDarkQuery.matches)),
  stats: createFreshStats()
};

const dom = {};
const cellNodes = [];
const numBtns = [];
const modalStack = [];
let confirmAction = null;
let hintTargetIdx = -1;
let pendingHint = null;
let bannerTimeout = null;
let autosaveTimeout = null;
let isGenerating = false;
let gameGenSeq = 0;

let timerInterval = null;
let timerAnchorPerfMs = null;
let timerBaseSeconds = 0;
let lastSavedSecond = 0;

let fitScheduled = false;
let lastBoardSquare = 0;
let swUpdatePending = false;
let showFirstRunBanner = false;
let pauseOpener = null;
const winWaveTimers = [];

let puzzleWorker = null;
let workerReqId = 0;
const pendingWorkerJobs = new Map();

function setSvgIcon(svgEl, pathData) {
  if (!svgEl) return;
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathData);
  svgEl.replaceChildren(path);
}

function initWorker() {
  if (typeof Worker === 'undefined') return;
  try {
    puzzleWorker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    puzzleWorker.addEventListener('message', (event) => {
      const { id, ok, result, error } = event.data || {};
      const job = pendingWorkerJobs.get(id);
      if (!job) return;
      pendingWorkerJobs.delete(id);
      if (ok) job.resolve(result);
      else job.reject(new Error(error || 'Worker failed'));
    });
    puzzleWorker.addEventListener('error', () => {
      for (const job of pendingWorkerJobs.values()) job.reject(new Error('Worker error'));
      pendingWorkerJobs.clear();
      puzzleWorker = null;
    });
  } catch (_) {
    puzzleWorker = null;
  }
}

function resetWorker() {
  if (puzzleWorker) {
    try { puzzleWorker.terminate(); } catch (_) {}
    puzzleWorker = null;
  }
  pendingWorkerJobs.clear();
  initWorker();
}

function generatePuzzleAsync(difficulty, dateKey) {
  if (!puzzleWorker) {
    return Promise.resolve(generatePuzzle(difficulty, { dateKey }));
  }
  return new Promise((resolve) => {
    const id = ++workerReqId;
    pendingWorkerJobs.set(id, {
      resolve,
      reject: () => resolve(generatePuzzle(difficulty, { dateKey }))
    });
    try {
      puzzleWorker.postMessage({ id, difficulty, dateKey });
    } catch (_) {
      pendingWorkerJobs.delete(id);
      resolve(generatePuzzle(difficulty, { dateKey }));
    }
  });
}

function triggerHaptic(type = 'tap') {
  if (!state.settings.haptics) return;
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.haptic === 'function') {
      window.AndroidBridge.haptic(type);
      return;
    }
    if (navigator.vibrate) {
      navigator.vibrate(type === 'error' ? [35, 30, 35] : type === 'success' ? [25, 30, 45] : 12);
    }
  } catch (_) {}
}

function syncAndroidBackIntercept() {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.setBackInterceptEnabled === 'function') {
      const hasOpenModal = modalStack.length > 0;
      const activeGame = !state.paused && !state.gameOver;
      window.AndroidBridge.setBackInterceptEnabled(hasOpenModal || activeGame);
    }
  } catch (_) {}
}

function formatTime(sec) {
  const safe = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function hideBanner() {
  if (!dom.infoBanner || !dom.infoBannerText) return;
  clearTimeout(bannerTimeout);
  if (swUpdatePending) {
    if (dom.btnSwUpdate) dom.btnSwUpdate.hidden = false;
    dom.infoBannerText.textContent = 'A new version of Pure Sudoku is ready.';
    dom.infoBanner.className = 'info-banner highlight';
    dom.infoBanner.hidden = false;
    return;
  }
  dom.infoBannerText.textContent = '';
  dom.infoBanner.className = 'info-banner';
  dom.infoBanner.hidden = true;
  scheduleFitBoard();
}

function setBanner(msg, type = '', durationMs = 0, { keepUpdateBtn = false } = {}) {
  if (!dom.infoBanner || !dom.infoBannerText) return;
  clearTimeout(bannerTimeout);
  if (!msg && !keepUpdateBtn && !swUpdatePending) {
    hideBanner();
    return;
  }
  if (dom.btnSwUpdate) {
    dom.btnSwUpdate.hidden = !(keepUpdateBtn || swUpdatePending);
  }
  dom.infoBannerText.textContent = msg;
  dom.infoBanner.className = 'info-banner' + (type ? ` ${type}` : '');
  dom.infoBanner.hidden = false;
  scheduleFitBoard();
  if (durationMs > 0) {
    bannerTimeout = setTimeout(() => {
      if (!pendingHint) hideBanner();
      else dom.infoBanner.className = 'info-banner highlight';
    }, durationMs);
  }
}

function clearPendingHint() {
  if (!pendingHint) return;
  pendingHint = null;
  if (dom.hintLabel) dom.hintLabel.textContent = 'Hint';
  if (dom.btnHint) dom.btnHint.classList.remove('active');
  hideBanner();
}

function snapshotCurrentSlot() {
  if (state.gameOver) return null;
  return {
    difficulty: state.difficulty,
    dateKey: state.dailyDateKey,
    givens: state.givens.slice(),
    board: state.board.slice(),
    solution: state.solution.slice(),
    notes: state.notes.slice(),
    mistakes: state.mistakes,
    hintsLeft: state.hintsLeft,
    seconds: state.seconds,
    hasMadeMove: state.hasMadeMove,
    notesMode: state.notesMode,
    unrankedContinue: state.unrankedContinue,
    selectedIdx: state.selectedIdx,
    history: state.history.slice(-MAX_PERSISTED_HISTORY),
    redoStack: state.redoStack.slice(-MAX_PERSISTED_HISTORY)
  };
}

function saveState() {
  const slotKey = state.difficulty === 'daily' ? 'daily' : 'standard';
  state.savedSlots[slotKey] = snapshotCurrentSlot();
  return persistState(window.localStorage, state);
}

function notifySettingsSaved(saved) {
  if (!dom.autosaveStatus) return;
  clearTimeout(autosaveTimeout);
  if (saved) {
    dom.autosaveStatus.textContent = '✓ Auto-saved';
    dom.autosaveStatus.classList.remove('warning');
  } else {
    dom.autosaveStatus.textContent = 'Storage unavailable';
    dom.autosaveStatus.classList.add('warning');
  }
  autosaveTimeout = setTimeout(() => {
    dom.autosaveStatus.textContent = 'Changes auto-save instantly';
    dom.autosaveStatus.classList.remove('warning');
  }, 1800);
}

function applyThemeAndAccent(persist = false) {
  const html = document.documentElement;
  const theme = state.settings.theme;
  const accent = state.settings.accent;
  html.setAttribute('data-theme', theme);
  html.setAttribute('data-accent', accent);

  const isDark = theme === 'dark';
  const themeColor = (THEME_BG_COLORS[theme] && THEME_BG_COLORS[theme][accent]) || (isDark ? '#10131A' : '#F8F9FF');
  if (dom.metaThemeColor) dom.metaThemeColor.setAttribute('content', themeColor);
  if (dom.metaAppleStatus) dom.metaAppleStatus.setAttribute('content', isDark ? 'black-translucent' : 'default');

  setSvgIcon(dom.iconTheme, isDark ? ICON_PATHS.sun : ICON_PATHS.moon);

  for (const btn of dom.accentSwatches) {
    const isActive = btn.dataset.accentPick === accent;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  }

  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.setSystemBarTheme === 'function') {
      window.AndroidBridge.setSystemBarTheme(theme, Boolean(persist));
    }
  } catch (_) {}
}

function syncSettingsSwitches() {
  const map = [
    [dom.toggleCheckMistakes, state.settings.checkMistakes],
    [dom.toggleMistakeLimit, state.settings.mistakeLimit],
    [dom.toggleHighlightSame, state.settings.highlightSame],
    [dom.toggleHighlightPeers, state.settings.highlightPeers],
    [dom.toggleAutoPrune, state.settings.autoPruneNotes],
    [dom.toggleFastMode, state.settings.fastMode],
    [dom.toggleShowTimer, state.settings.showTimer],
    [dom.toggleSound, state.settings.sound],
    [dom.toggleHaptics, state.settings.haptics]
  ];
  for (const [el, val] of map) {
    if (!el) continue;
    el.classList.toggle('on', val);
    el.setAttribute('aria-checked', String(val));
  }
  const limitDisabled = !state.settings.checkMistakes;
  if (dom.toggleMistakeLimit) dom.toggleMistakeLimit.disabled = limitDisabled;
  if (dom.rowMistakeLimit) dom.rowMistakeLimit.classList.toggle('disabled', limitDisabled);
}

function cacheDOM() {
  dom.appShell = document.getElementById('app-shell');
  dom.grid = document.getElementById('sudoku-grid');
  dom.numpad = document.getElementById('numpad');
  dom.timerPill = document.getElementById('timer-pill');
  dom.timerDisplay = document.getElementById('timer-display');
  dom.mistakesDisplay = document.getElementById('mistakes-display');
  dom.progressDisplay = document.getElementById('progress-display');
  dom.progressFill = document.getElementById('progress-fill');
  dom.infoBanner = document.getElementById('info-banner');
  dom.infoBannerText = document.getElementById('info-banner-text');
  dom.btnSwUpdate = document.getElementById('btn-sw-update');
  dom.pauseOverlay = document.getElementById('pause-overlay');
  dom.btnResume = document.getElementById('btn-resume');
  dom.btnRestartPuzzle = document.getElementById('btn-restart-puzzle');
  dom.btnPause = document.getElementById('btn-pause');
  dom.iconPause = document.getElementById('icon-pause');
  dom.iconTheme = document.getElementById('icon-theme');
  dom.metaThemeColor = document.getElementById('meta-theme-color');
  dom.metaAppleStatus = document.getElementById('meta-apple-status');
  dom.btnUndo = document.getElementById('btn-undo');
  dom.btnErase = document.getElementById('btn-erase');
  dom.btnNotes = document.getElementById('btn-notes');
  dom.notesBadge = document.getElementById('notes-badge');
  dom.btnHint = document.getElementById('btn-hint');
  dom.hintBadge = document.getElementById('hint-badge');
  dom.hintLabel = document.getElementById('hint-label');
  dom.btnAutoNotes = document.getElementById('btn-auto-notes');
  dom.chipDaily = document.getElementById('chip-daily');
  dom.diffChips = Array.from(document.querySelectorAll('.diff-chip'));
  dom.accentSwatches = Array.from(document.querySelectorAll('.accent-swatch'));
  dom.statsFilterChips = Array.from(document.querySelectorAll('.stats-filter-chip'));
  dom.rowMistakeLimit = document.getElementById('row-mistake-limit');
  dom.toggleMistakeLimit = document.getElementById('toggle-mistake-limit');
  dom.toggleCheckMistakes = document.getElementById('toggle-check-mistakes');
  dom.toggleHighlightSame = document.getElementById('toggle-highlight-same');
  dom.toggleHighlightPeers = document.getElementById('toggle-highlight-peers');
  dom.toggleAutoPrune = document.getElementById('toggle-auto-prune');
  dom.toggleFastMode = document.getElementById('toggle-fast-mode');
  dom.toggleShowTimer = document.getElementById('toggle-show-timer');
  dom.toggleSound = document.getElementById('toggle-sound');
  dom.toggleHaptics = document.getElementById('toggle-haptics');
  dom.autosaveStatus = document.getElementById('settings-autosave-status');
}

function initDOMGrid() {
  const gridFrag = document.createDocumentFragment();
  for (let r = 0; r < 9; r++) {
    const rowEl = document.createElement('div');
    rowEl.className = 'sudoku-row';
    rowEl.setAttribute('role', 'row');
    rowEl.setAttribute('aria-rowindex', String(r + 1));

    for (let c = 0; c < 9; c++) {
      const idx = r * 9 + c;
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cell';
      cell.dataset.idx = String(idx);
      cell.dataset.row = String(r);
      cell.dataset.col = String(c);
      cell.setAttribute('role', 'gridcell');
      cell.setAttribute('aria-colindex', String(c + 1));
      cell.setAttribute('tabindex', idx === 0 ? '0' : '-1');
      cell.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');

      const valEl = document.createElement('span');
      valEl.className = 'cell-val';
      valEl.hidden = true;

      const notesEl = document.createElement('div');
      notesEl.className = 'notes-grid';
      notesEl.hidden = true;
      const noteItems = [];
      for (let d = 1; d <= 9; d++) {
        const span = document.createElement('span');
        span.className = 'note-item';
        notesEl.appendChild(span);
        noteItems.push(span);
      }

      cell.appendChild(valEl);
      cell.appendChild(notesEl);
      rowEl.appendChild(cell);

      cellNodes.push({
        el: cell,
        valEl,
        notesEl,
        noteItems,
        lastClass: 'cell',
        lastVal: -1,
        lastNotesMask: -1,
        lastHlDigit: -1,
        lastAria: '',
        lastTabIndex: idx === 0 ? '0' : '-1'
      });
    }
    gridFrag.appendChild(rowEl);
  }
  dom.grid.appendChild(gridFrag);

  const padFrag = document.createDocumentFragment();
  for (let d = 1; d <= 9; d++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'num-btn';
    btn.dataset.digit = String(d);
    btn.setAttribute('aria-label', `Number ${d}`);
    btn.setAttribute('aria-pressed', 'false');

    const valSpan = document.createElement('span');
    valSpan.className = 'num-val';
    valSpan.textContent = String(d);

    const remSpan = document.createElement('span');
    remSpan.className = 'num-rem';
    remSpan.textContent = '9';

    btn.appendChild(valSpan);
    btn.appendChild(remSpan);

    padFrag.appendChild(btn);
    numBtns.push({ btn, remSpan });
  }
  dom.numpad.appendChild(padFrag);
}

function scheduleFitBoard() {
  if (fitScheduled) return;
  fitScheduled = true;
  requestAnimationFrame(() => {
    fitScheduled = false;
    fitBoardToViewport();
  });
}

function fitBoardToViewport() {
  const shell = dom.appShell;
  if (!shell) return;
  const screenHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const bodyStyle = getComputedStyle(document.body);
  const padY = (parseFloat(bodyStyle.paddingTop) || 0) + (parseFloat(bodyStyle.paddingBottom) || 0);
  const isLandscapeSplit = window.matchMedia &&
    window.matchMedia('(orientation: landscape) and (min-width: 600px) and (max-height: 620px)').matches;

  let square;
  if (isLandscapeSplit) {
    const headerH = Array.from(shell.children)
      .filter((el) => !el.classList.contains('play-area'))
      .reduce((acc, el) => acc + el.getBoundingClientRect().height, 0);
    const gap = parseFloat(getComputedStyle(shell).rowGap) || 0;
    const availH = screenHeight - padY - headerH - gap * 4 - 8;
    const availW = shell.clientWidth - 280;
    square = Math.floor(Math.max(220, Math.min(availH, availW)));
  } else {
    const gap = parseFloat(getComputedStyle(shell).rowGap) || 0;
    const controlsPane = shell.querySelector('.controls-pane');
    const controlsH = controlsPane ? controlsPane.getBoundingClientRect().height : 0;
    const playArea = shell.querySelector('.play-area');
    const playGap = playArea ? (parseFloat(getComputedStyle(playArea).rowGap) || 0) : 0;
    const topChromeH = Array.from(shell.children)
      .filter((el) => !el.classList.contains('play-area'))
      .reduce((acc, el) => acc + el.getBoundingClientRect().height, 0);
    const remaining = screenHeight - padY - topChromeH - controlsH - playGap - gap * (shell.children.length - 1) - 4;
    square = Math.floor(Math.min(shell.clientWidth, Math.max(220, remaining)));
  }

  if (square !== lastBoardSquare) {
    lastBoardSquare = square;
    shell.style.setProperty('--board-size', `${square}px`);
  }
}

function pulseCellClass(indices, className, durationMs = 460) {
  for (const i of indices) {
    const el = cellNodes[i]?.el;
    if (!el) continue;
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
  }
  setTimeout(() => {
    for (const i of indices) {
      cellNodes[i]?.el.classList.remove(className);
    }
  }, durationMs);
}

function triggerCompletionCelebration(idx, digit) {
  const conflicts = computeConflictMask(state.board);
  const r = Math.floor(idx / 9);
  const c = idx % 9;
  const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
  const checkUnits = [UNITS[r].cells, UNITS[9 + c].cells, UNITS[18 + b].cells];
  const completedCells = new Set();

  for (const cells of checkUnits) {
    let fullValid = true;
    for (let k = 0; k < 9; k++) {
      const ci = cells[k];
      if (state.board[ci] === 0 || conflicts[ci] === 1 || (state.settings.checkMistakes && state.board[ci] !== state.solution[ci])) {
        fullValid = false;
        break;
      }
    }
    if (fullValid) {
      for (let k = 0; k < 9; k++) completedCells.add(cells[k]);
    }
  }

  let digitMatches = [];
  for (let i = 0; i < 81; i++) {
    if (state.board[i] === digit && conflicts[i] === 0 && (!state.settings.checkMistakes || state.board[i] === state.solution[i])) {
      digitMatches.push(i);
    }
  }

  let celebrated = false;
  if (completedCells.size > 0) {
    pulseCellClass(completedCells, 'house-complete', 480);
    celebrated = true;
  }
  if (digitMatches.length === 9) {
    pulseCellClass(digitMatches, 'digit-complete', 360);
    celebrated = true;
  }
  if (celebrated) {
    soundComplete(state.settings.sound);
    triggerHaptic('success');
  }
}

function clearWinWaveTimers() {
  while (winWaveTimers.length > 0) {
    clearTimeout(winWaveTimers.pop());
  }
  for (let i = 0; i < cellNodes.length; i++) {
    cellNodes[i]?.el.classList.remove('win-wave');
  }
}

function triggerWinWave() {
  clearWinWaveTimers();
  for (let i = 0; i < 81; i++) {
    const r = Math.floor(i / 9);
    const c = i % 9;
    const delay = (r + c) * 24;
    const t1 = setTimeout(() => {
      const el = cellNodes[i]?.el;
      if (!el) return;
      el.classList.add('win-wave');
      const t2 = setTimeout(() => el.classList.remove('win-wave'), 500);
      winWaveTimers.push(t2);
    }, delay);
    winWaveTimers.push(t1);
  }
}

function updateTimerDisplay() {
  if (!dom.timerDisplay || !dom.timerPill) return;
  if (state.settings.showTimer) {
    dom.timerDisplay.textContent = formatTime(state.seconds);
    dom.timerPill.classList.remove('timer-hidden');
    dom.timerPill.removeAttribute('aria-label');
  } else {
    dom.timerDisplay.textContent = 'Hidden';
    dom.timerPill.classList.add('timer-hidden');
    dom.timerPill.setAttribute('aria-label', 'Timer hidden');
  }
}

function renderBoard(animateIdx = -1) {
  const conflicts = computeConflictMask(state.board);
  const selIdx = state.selectedIdx;
  const selRow = selIdx >= 0 ? Math.floor(selIdx / 9) : -1;
  const selCol = selIdx >= 0 ? selIdx % 9 : -1;
  const selBox = selIdx >= 0 ? Math.floor(selRow / 3) * 3 + Math.floor(selCol / 3) : -1;

  const digitCounts = new Uint8Array(10);
  let filledCorrect = 0;
  for (let i = 0; i < 81; i++) {
    const val = state.board[i];
    if (val >= 1 && val <= 9) {
      const isRight = val === state.solution[i];
      if (!state.settings.checkMistakes || isRight) {
        digitCounts[val]++;
        filledCorrect++;
      }
    }
  }

  // Auto-clear fastDigit BEFORE computing activeDigit (skip in Notes or Manual mode)
  if (state.settings.fastMode && state.fastDigit && !state.notesMode && state.settings.checkMistakes && digitCounts[state.fastDigit] >= 9) {
    state.fastDigit = null;
  }

  const activeDigit = state.settings.fastMode && state.fastDigit
    ? state.fastDigit
    : (selIdx >= 0 ? state.board[selIdx] : 0);

  const hintUnitSet = pendingHint && Array.isArray(pendingHint.unitCells)
    ? new Set(pendingHint.unitCells)
    : null;

  for (let i = 0; i < 81; i++) {
    const node = cellNodes[i];
    const val = state.board[i];
    const isGiven = state.givens[i] !== 0;
    const mask = state.notes[i];

    const r = Math.floor(i / 9);
    const c = i % 9;
    const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);

    const isSelected = i === selIdx;
    const isPeer = state.settings.highlightPeers && !isSelected && selIdx >= 0 &&
      (r === selRow || c === selCol || b === selBox);
    const isSame = state.settings.highlightSame && activeDigit > 0 && val === activeDigit && !isSelected;
    const isWrong = val !== 0 && !isGiven && state.settings.checkMistakes && val !== state.solution[i];
    const isConflict = val !== 0 && (conflicts[i] === 1 || isWrong);
    const isHintTarget = i === hintTargetIdx || (pendingHint && i === pendingHint.idx);
    const isHintUnit = Boolean(hintUnitSet && hintUnitSet.has(i) && !isHintTarget);

    let cls = 'cell';
    if (isGiven) cls += ' given';
    else if (val !== 0) cls += ' user-val';
    if (isPeer) cls += ' peer';
    if (isHintUnit) cls += ' hint-unit';
    if (isSame) cls += ' same-digit';
    if (isSelected) cls += ' selected';
    if (isConflict) cls += ' conflict';
    if (isHintTarget) cls += ' hint-target';

    if (cls !== node.lastClass) {
      node.el.className = cls;
      node.lastClass = cls;
    }

    const nextTab = isSelected ? '0' : '-1';
    if (nextTab !== node.lastTabIndex) {
      node.el.setAttribute('tabindex', nextTab);
      node.el.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      node.lastTabIndex = nextTab;
    }

    const hlDigit = state.settings.highlightSame ? activeDigit : 0;
    const forceAnim = i === animateIdx && val !== 0;

    if (val !== node.lastVal || forceAnim) {
      if (val !== 0) {
        node.valEl.textContent = String(val);
        node.valEl.hidden = false;
        node.notesEl.hidden = true;
        if (forceAnim) {
          node.valEl.classList.remove('digit-pop');
          void node.valEl.offsetWidth;
          node.valEl.classList.add('digit-pop');
        } else {
          node.valEl.classList.remove('digit-pop');
        }
      } else {
        node.valEl.hidden = true;
        node.valEl.textContent = '';
        node.valEl.classList.remove('digit-pop');
      }
      node.lastVal = val;
    }

    if (val === 0) {
      if (mask !== node.lastNotesMask || hlDigit !== node.lastHlDigit || node.notesEl.hidden === (mask !== 0)) {
        if (mask !== 0) {
          node.notesEl.hidden = false;
          for (let d = 1; d <= 9; d++) {
            const has = (mask & (1 << (d - 1))) !== 0;
            const item = node.noteItems[d - 1];
            item.textContent = has ? String(d) : '';
            item.classList.toggle('highlight-note', has && hlDigit === d);
          }
        } else {
          node.notesEl.hidden = true;
        }
        node.lastNotesMask = mask;
        node.lastHlDigit = hlDigit;
      }
    } else {
      node.lastNotesMask = -1;
      node.lastHlDigit = -1;
    }

    let aria = `Row ${r + 1}, Column ${c + 1}`;
    if (val !== 0) {
      aria += isGiven ? `, given ${val}` : `, ${val}`;
      if (isConflict) aria += ', conflict';
    } else if (mask !== 0) {
      const notesList = [];
      for (let d = 1; d <= 9; d++) {
        if (mask & (1 << (d - 1))) notesList.push(d);
      }
      aria += `, notes ${notesList.join(' ')}`;
    } else {
      aria += ', empty';
    }
    if (aria !== node.lastAria) {
      node.el.setAttribute('aria-label', aria);
      node.lastAria = aria;
    }
  }

  updateTimerDisplay();

  if (!state.settings.checkMistakes) {
    dom.mistakesDisplay.textContent = state.unrankedContinue ? 'Manual (Unranked)' : 'Manual';
  } else if (state.unrankedContinue) {
    dom.mistakesDisplay.textContent = `${state.mistakes} (∞)`;
  } else {
    dom.mistakesDisplay.textContent = state.settings.mistakeLimit
      ? `${state.mistakes} / 3`
      : String(state.mistakes);
  }
  dom.hintBadge.textContent = String(state.hintsLeft);

  const pct = Math.round((filledCorrect / 81) * 100);
  dom.progressDisplay.textContent = `${pct}%`;
  if (dom.progressFill) {
    dom.progressFill.style.width = `${pct}%`;
  }

  const canErase = !state.gameOver && selIdx >= 0 && state.givens[selIdx] === 0 &&
    (state.board[selIdx] !== 0 || state.notes[selIdx] !== 0);
  const autoNotesDisabled = state.difficulty === 'hard' || state.difficulty === 'expert';

  dom.btnUndo.disabled = state.history.length === 0 || state.gameOver;
  dom.btnErase.disabled = !canErase;
  dom.btnHint.disabled = state.hintsLeft <= 0 || state.gameOver;
  dom.btnHint.classList.toggle('active', Boolean(pendingHint));
  if (dom.hintLabel) dom.hintLabel.textContent = pendingHint ? 'Apply' : 'Hint';

  dom.btnNotes.disabled = state.gameOver;
  dom.btnNotes.classList.toggle('active', state.notesMode);
  dom.btnNotes.setAttribute('aria-pressed', String(state.notesMode));
  dom.notesBadge.textContent = state.notesMode ? 'ON' : 'OFF';

  if (dom.btnAutoNotes) {
    dom.btnAutoNotes.disabled = state.gameOver || autoNotesDisabled;
    dom.btnAutoNotes.title = autoNotesDisabled
      ? 'Auto-Notes is disabled on Hard and Expert levels'
      : 'Compute valid pencil candidates for empty cells';
  }
  if (dom.btnRestartPuzzle) {
    dom.btnRestartPuzzle.disabled = state.gameOver;
  }

  const todayKey = getDailyDateKey();
  const dailyDone = state.stats.lastCompletedDailyDate === todayKey;
  if (dom.chipDaily) dom.chipDaily.classList.toggle('daily-done', dailyDone);

  const savedStd = state.savedSlots?.standard;
  const savedDaily = state.savedSlots?.daily;
  for (const chip of dom.diffChips) {
    const d = chip.dataset.diff;
    const active = d === state.difficulty;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
    const hasSave = !active && (
      d === 'daily'
        ? Boolean(savedDaily && savedDaily.dateKey === todayKey && savedDaily.hasMadeMove)
        : Boolean(savedStd && savedStd.difficulty === d && savedStd.hasMadeMove)
    );
    chip.classList.toggle('has-save', hasSave);
  }

  for (let d = 1; d <= 9; d++) {
    const { btn, remSpan } = numBtns[d - 1];
    const remaining = Math.max(0, 9 - digitCounts[d]);
    const completed = remaining === 0;
    const locked = state.settings.fastMode && state.fastDigit === d;
    btn.classList.toggle('completed', completed);
    btn.classList.toggle('locked-digit', locked);
    btn.setAttribute('aria-pressed', String(locked));
    btn.setAttribute('aria-label', `Number ${d}, ${remaining} remaining`);
    btn.disabled = state.gameOver;
    remSpan.textContent = String(remaining);
  }
}

function pushHistory() {
  state.history.push({
    board: state.board.slice(),
    notes: state.notes.slice(),
    selectedIdx: state.selectedIdx
  });
  if (state.history.length > MAX_PERSISTED_HISTORY) state.history.shift();
  state.redoStack.length = 0;
}

function isReplayingCompletedDaily() {
  return state.difficulty === 'daily' && state.stats.lastCompletedDailyDate === (state.dailyDateKey || getDailyDateKey());
}

function recordFirstMoveIfNeeded() {
  if (!state.hasMadeMove) {
    if (!pendingHint) hideBanner();
    state.hasMadeMove = true;
    if (!isReplayingCompletedDaily()) {
      state.stats.played++;
      state.stats.byDifficulty[state.difficulty].played++;
    }
  }
}

function prunePeerNotes(idx, digit) {
  if (!state.settings.autoPruneNotes) return;
  const bit = 1 << (digit - 1);
  const peers = PEERS[idx];
  for (let i = 0; i < peers.length; i++) {
    state.notes[peers[i]] &= ~bit;
  }
}

function placeOrNoteInCell(idx, digit) {
  if (state.gameOver || state.paused || isGenerating || idx < 0 || idx >= 81) return;
  if (state.givens[idx] !== 0) {
    soundBlocked(state.settings.sound);
    pulseCellClass([idx], 'error-shake', 260);
    return;
  }

  if (state.notesMode) {
    if (state.board[idx] !== 0) {
      soundBlocked(state.settings.sound);
      pulseCellClass([idx], 'error-shake', 260);
      setBanner('Erase the placed digit first to add pencil notes.', '', 1800);
      return;
    }
    hintTargetIdx = -1;
    clearPendingHint();
    pushHistory();
    recordFirstMoveIfNeeded();
    state.notes[idx] ^= 1 << (digit - 1);
    soundNote(state.settings.sound);
    triggerHaptic('tap');
    renderBoard(-1);
    saveState();
    return;
  }

  if (state.board[idx] === digit) {
    state.selectedIdx = idx;
    onErase();
    return;
  }

  if (hintTargetIdx !== -1 && !pendingHint) hideBanner();
  hintTargetIdx = -1;
  clearPendingHint();

  pushHistory();
  recordFirstMoveIfNeeded();
  state.board[idx] = digit;
  state.notes[idx] = 0;

  if (state.settings.checkMistakes) {
    const incorrect = digit !== state.solution[idx];
    if (incorrect) {
      state.mistakes++;
      const triggersLoss = state.settings.mistakeLimit && !state.unrankedContinue && state.mistakes >= 3;
      triggerHaptic('error');
      pulseCellClass([idx], 'error-shake', 280);
      setBanner(`Incorrect digit (${digit}) at Row ${Math.floor(idx / 9) + 1}, Col ${(idx % 9) + 1}.`, 'error', 2600);
      if (triggersLoss) {
        renderBoard(idx);
        endGame(false);
        return;
      }
      soundError(state.settings.sound);
      renderBoard(idx);
      saveState();
      return;
    }
    prunePeerNotes(idx, digit);
  } else {
    if (!hasConflict(state.board, idx, digit)) {
      prunePeerNotes(idx, digit);
    }
  }

  soundPlace(state.settings.sound);
  triggerHaptic('tap');
  renderBoard(idx);
  triggerCompletionCelebration(idx, digit);
  saveState();
  checkWinCondition();
}

function onErase() {
  if (state.gameOver || state.paused || isGenerating) return;
  const idx = state.selectedIdx;
  if (idx < 0 || state.givens[idx] !== 0) {
    soundBlocked(state.settings.sound);
    if (idx >= 0) pulseCellClass([idx], 'error-shake', 260);
    return;
  }
  if (state.board[idx] === 0 && state.notes[idx] === 0) return;
  pushHistory();
  state.board[idx] = 0;
  state.notes[idx] = 0;
  hintTargetIdx = -1;
  clearPendingHint();
  soundErase(state.settings.sound);
  triggerHaptic('tap');
  renderBoard(-1);
  saveState();
}

function onUndo() {
  if (state.gameOver || state.paused || isGenerating || state.history.length === 0) return;
  state.redoStack.push({
    board: state.board.slice(),
    notes: state.notes.slice(),
    selectedIdx: state.selectedIdx
  });
  const snap = state.history.pop();
  state.board = snap.board;
  state.notes = snap.notes;
  state.selectedIdx = snap.selectedIdx;
  hintTargetIdx = -1;
  clearPendingHint();
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  renderBoard(-1);
  saveState();
}

function onRedo() {
  if (state.gameOver || state.paused || isGenerating || state.redoStack.length === 0) return;
  state.history.push({
    board: state.board.slice(),
    notes: state.notes.slice(),
    selectedIdx: state.selectedIdx
  });
  const snap = state.redoStack.pop();
  state.board = snap.board;
  state.notes = snap.notes;
  state.selectedIdx = snap.selectedIdx;
  hintTargetIdx = -1;
  clearPendingHint();
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  renderBoard(-1);
  saveState();
}

function toggleNotesMode() {
  if (state.gameOver || state.paused || isGenerating) return;
  state.notesMode = !state.notesMode;
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  // Do not wipe an active hint banner when toggling Notes mode
  if (!pendingHint && hintTargetIdx === -1) {
    setBanner(state.notesMode ? 'Pencil Notes mode enabled.' : 'Normal number entry enabled.', '', 1800);
  }
  renderBoard(-1);
  saveState();
}

function applyAutoNotes() {
  hintTargetIdx = -1;
  clearPendingHint();
  pushHistory();
  let updated = 0;
  for (let i = 0; i < 81; i++) {
    if (state.board[i] === 0) {
      state.notes[i] = getValidCandidatesMask(state.board, i);
      updated++;
    }
  }
  soundNote(state.settings.sound);
  triggerHaptic('tap');
  setBanner(`Auto-Notes filled candidates for ${updated} empty cells.`, 'highlight', 2500);
  renderBoard(-1);
  saveState();
}

function onAutoNotes() {
  if (state.gameOver || state.paused || isGenerating) return;
  if (state.difficulty === 'hard' || state.difficulty === 'expert') {
    soundBlocked(state.settings.sound);
    setBanner('Auto-Notes is disabled on Hard and Expert levels.', '', 2200);
    return;
  }
  const hasManualNotes = state.notes.some((m, i) => state.board[i] === 0 && m !== 0);
  if (hasManualNotes) {
    confirmWithPlayer(
      'Overwrite existing notes?',
      'Auto-Notes will replace your current pencil marks on all empty cells with fresh candidates.',
      applyAutoNotes,
      'Replace Notes'
    );
  } else {
    applyAutoNotes();
  }
}

function commitHint(hint) {
  pushHistory();
  recordFirstMoveIfNeeded();
  state.hintsLeft = Math.max(0, state.hintsLeft - 1);
  state.selectedIdx = hint.idx;
  state.board[hint.idx] = hint.digit;
  state.notes[hint.idx] = 0;
  hintTargetIdx = hint.idx;
  clearPendingHint();
  prunePeerNotes(hint.idx, hint.digit);
  soundPlace(state.settings.sound);
  triggerHaptic('success');
  setBanner(hint.message, 'highlight', 4500);
  renderBoard(hint.idx);
  triggerCompletionCelebration(hint.idx, hint.digit);
  saveState();
  checkWinCondition();
}

function onSmartHint() {
  if (state.gameOver || state.paused || isGenerating) return;
  if (state.hintsLeft <= 0) {
    setBanner('No hints remaining for this puzzle.', 'error', 2400);
    return;
  }

  // Step 2: if a coaching hint is already previewed, apply it now
  if (pendingHint) {
    commitHint(pendingHint);
    return;
  }

  // Step 1: highlight the driving unit/cell and show the logical clue without spending a hint yet
  const hint = findSmartHint(state.board, state.solution, state.selectedIdx);
  if (!hint) return;
  pendingHint = hint;
  state.selectedIdx = hint.idx;
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  setBanner(hint.clueMessage, 'highlight');
  renderBoard(-1);
}

function checkWinCondition() {
  if (!isBoardSolved(state.board, state.solution)) {
    if (!state.settings.checkMistakes && state.board.every((v) => v !== 0)) {
      soundError(state.settings.sound);
      triggerHaptic('error');
      setBanner('Grid is full, but some digits conflict or are incorrect.', 'error', 4000);
    }
    return false;
  }
  endGame(true);
  return true;
}

function syncElapsedSeconds() {
  if (timerAnchorPerfMs === null) return;
  const elapsed = Math.floor((performance.now() - timerAnchorPerfMs) / 1000);
  state.seconds = timerBaseSeconds + Math.max(0, elapsed);
  updateTimerDisplay();
  if (state.seconds - lastSavedSecond >= 10) {
    lastSavedSecond = state.seconds;
    saveState();
  }
}

function syncPauseButtonUI() {
  if (dom.iconPause) setSvgIcon(dom.iconPause, state.paused ? ICON_PATHS.play : ICON_PATHS.pause);
  if (dom.btnPause) dom.btnPause.setAttribute('aria-label', state.paused ? 'Resume Game' : 'Pause Game');
}

function startTimer() {
  stopTimer();
  if (state.paused || state.gameOver || isGenerating || modalStack.length > 0 || document.hidden) return;
  timerBaseSeconds = state.seconds;
  timerAnchorPerfMs = performance.now();
  lastSavedSecond = state.seconds;
  timerInterval = setInterval(syncElapsedSeconds, 500);
}

function stopTimer() {
  if (timerAnchorPerfMs !== null) {
    syncElapsedSeconds();
    timerAnchorPerfMs = null;
  }
  if (timerInterval !== null) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function togglePause(forcePause = null, { skipSave = false } = {}) {
  if (state.gameOver) return;
  const nextPaused = forcePause !== null ? forcePause : !state.paused;
  if (nextPaused === state.paused && dom.pauseOverlay.classList.contains('active') === nextPaused) {
    return;
  }
  state.paused = nextPaused;
  dom.pauseOverlay.classList.toggle('active', state.paused);
  dom.grid.inert = state.paused || isGenerating;
  dom.grid.setAttribute('aria-hidden', String(state.paused));

  syncPauseButtonUI();
  if (state.paused) {
    pauseOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    stopTimer();
    if (modalStack.length === 0) {
      dom.btnResume.focus({ preventScroll: true });
    }
  } else {
    startTimer();
    if (modalStack.length === 0) {
      const target = (pauseOpener && document.contains(pauseOpener) && !pauseOpener.closest('.pause-overlay'))
        ? pauseOpener
        : cellNodes[state.selectedIdx]?.el;
      if (target && typeof target.focus === 'function') {
        target.focus({ preventScroll: true });
      }
      pauseOpener = null;
    }
  }

  syncAndroidBackIntercept();
  if (!skipSave) saveState();
}

function hasActiveProgress() {
  return state.hasMadeMove && !state.gameOver;
}

function resetStreakOnAbandon() {
  if (!hasActiveProgress() || isReplayingCompletedDaily()) return;
  state.stats.streak = 0;
  state.stats.byDifficulty[state.difficulty].streak = 0;
}

function restoreSlotIntoState(slot) {
  state.difficulty = slot.difficulty;
  state.dailyDateKey = slot.dateKey;
  state.givens = slot.givens.slice();
  state.board = slot.board.slice();
  state.solution = slot.solution.slice();
  state.notes = slot.notes.slice();
  state.mistakes = slot.mistakes;
  state.hintsLeft = slot.hintsLeft;
  state.seconds = slot.seconds;
  state.hasMadeMove = slot.hasMadeMove;
  state.notesMode = slot.notesMode;
  state.unrankedContinue = Boolean(slot.unrankedContinue);
  state.selectedIdx = slot.selectedIdx;
  state.history = slot.history.slice();
  state.redoStack = slot.redoStack.slice();
  state.gameOver = false;
  state.fastDigit = null;
  hintTargetIdx = -1;
  clearPendingHint();
}

function restartSamePuzzle() {
  if (isGenerating || state.gameOver) return;
  cancelScheduledAudio();
  clearWinWaveTimers();
  stopTimer();
  state.board = state.givens.slice();
  state.notes = new Array(81).fill(0);
  state.mistakes = 0;
  state.hintsLeft = MAX_HINTS;
  state.seconds = 0;
  state.gameOver = false;
  state.hasMadeMove = false;
  state.paused = false;
  state.unrankedContinue = false;
  state.fastDigit = null;
  state.history = [];
  state.redoStack = [];
  hintTargetIdx = -1;
  clearPendingHint();

  const firstEmpty = state.board.findIndex((v) => v === 0);
  state.selectedIdx = firstEmpty >= 0 ? firstEmpty : 0;

  dom.pauseOverlay.classList.remove('active');
  dom.grid.inert = false;
  syncPauseButtonUI();
  dom.grid.setAttribute('aria-hidden', 'false');
  syncPauseButtonUI();
  setBanner(`${DIFF_LABELS[state.difficulty]} puzzle restarted.`, '', 2200);
  renderBoard(-1);
  startTimer();
  saveState();
  syncAndroidBackIntercept();
}

async function startNewGame(diff = state.difficulty, { preserveActiveSlot = false, startPaused = null } = {}) {
  const targetDiff = DIFF_KEYS.includes(diff) ? diff : 'easy';
  const switchingBetweenDailyAndStandard =
    (state.difficulty === 'daily') !== (targetDiff === 'daily');

  cancelScheduledAudio();
  clearWinWaveTimers();
  stopTimer();
  clearPendingHint();

  if (preserveActiveSlot && switchingBetweenDailyAndStandard && !isGenerating) {
    // Save current slot before switching between Daily and Standard without punishing streak
    const curSlotKey = state.difficulty === 'daily' ? 'daily' : 'standard';
    state.savedSlots[curSlotKey] = snapshotCurrentSlot();
  } else if (!isGenerating) {
    resetStreakOnAbandon();
  }

  if (isGenerating) {
    resetWorker();
  }

  const seq = ++gameGenSeq;
  isGenerating = true;
  if (startPaused !== null) {
    state.paused = Boolean(startPaused);
  }
  if (dom.grid) {
    dom.grid.dataset.ready = 'false';
    dom.grid.inert = true;
  }

  state.difficulty = targetDiff;
  const dateKey = targetDiff === 'daily' ? getDailyDateKey() : null;
  state.dailyDateKey = dateKey;

  for (const chip of dom.diffChips) {
    const active = chip.dataset.diff === state.difficulty;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
  }
  setBanner(`Generating ${DIFF_LABELS[state.difficulty]} puzzle…`);

  const generated = await generatePuzzleAsync(state.difficulty, dateKey || undefined);
  if (seq !== gameGenSeq) return; // Superseded by a newer startNewGame call

  isGenerating = false;
  state.givens = generated.puzzle.slice();
  state.board = generated.puzzle.slice();
  state.solution = generated.solution.slice();
  state.notes = new Array(81).fill(0);
  state.mistakes = 0;
  state.hintsLeft = MAX_HINTS;
  state.seconds = 0;
  state.gameOver = false;
  state.hasMadeMove = false;
  state.unrankedContinue = false;
  state.fastDigit = null;
  state.history = [];
  state.redoStack = [];
  hintTargetIdx = -1;

  const firstEmpty = state.board.findIndex((v) => v === 0);
  state.selectedIdx = firstEmpty >= 0 ? firstEmpty : 0;

  // Respect live pause state (including backgrounding or user pausing mid-generation)
  if (document.hidden || state.paused) {
    state.paused = true;
    dom.pauseOverlay.classList.add('active');
    dom.grid.inert = true;
    dom.grid.setAttribute('aria-hidden', 'true');
  } else {
    state.paused = false;
    dom.pauseOverlay.classList.remove('active');
    dom.grid.inert = false;
    dom.grid.setAttribute('aria-hidden', 'false');
  }
  syncPauseButtonUI();

  if (showFirstRunBanner) {
    showFirstRunBanner = false;
    setBanner('Select any cell or tap a number to begin.', '', 4500);
  } else {
    hideBanner();
  }
  renderBoard(-1);
  if (dom.grid) dom.grid.dataset.ready = 'true';
  if (!state.paused) startTimer();
  saveState();
  syncAndroidBackIntercept();
}

function requestNewGame(diff = state.difficulty, { startPaused = null } = {}) {
  const targetDiff = DIFF_KEYS.includes(diff) ? diff : 'easy';
  const switchingToDaily = targetDiff === 'daily' && state.difficulty !== 'daily';
  const switchingFromDaily = targetDiff !== 'daily' && state.difficulty === 'daily';

  // Seamless dual-slot switching between Daily and Standard without losing progress or streak
  if (switchingToDaily || switchingFromDaily) {
    stopTimer();
    if (!isGenerating) {
      const curKey = state.difficulty === 'daily' ? 'daily' : 'standard';
      state.savedSlots[curKey] = snapshotCurrentSlot();
    }

    const nextKey = targetDiff === 'daily' ? 'daily' : 'standard';
    const nextSlot = state.savedSlots[nextKey];
    const todayKey = getDailyDateKey();
    const canRestoreNext = nextSlot && (
      nextKey === 'daily'
        ? nextSlot.dateKey === todayKey
        : nextSlot.difficulty === targetDiff
    );

    if (canRestoreNext) {
      gameGenSeq++;
      if (isGenerating) {
        isGenerating = false;
        resetWorker();
      }
      restoreSlotIntoState(nextSlot);
      state.paused = false;
      dom.pauseOverlay.classList.remove('active');
      dom.grid.inert = false;
      dom.grid.setAttribute('aria-hidden', 'false');
      if (dom.grid) dom.grid.dataset.ready = 'true';
      syncPauseButtonUI();
      setBanner(`Resumed your ${DIFF_LABELS[state.difficulty]} puzzle.`, '', 2200);
      renderBoard(-1);
      startTimer();
      saveState();
      syncAndroidBackIntercept();
      return;
    }

    // Warn before silently overwriting an in-progress Standard slot of a different difficulty
    if (switchingFromDaily && nextSlot && nextSlot.hasMadeMove && nextSlot.difficulty !== targetDiff) {
      confirmWithPlayer(
        `Replace saved ${DIFF_LABELS[nextSlot.difficulty]} puzzle?`,
        `You have an in-progress ${DIFF_LABELS[nextSlot.difficulty]} puzzle saved. Starting ${DIFF_LABELS[targetDiff]} will discard it.`,
        () => { startNewGame(targetDiff, { preserveActiveSlot: true, startPaused }); },
        'Start New'
      );
      return;
    }

    startNewGame(targetDiff, { preserveActiveSlot: true, startPaused });
    return;
  }

  // Pressing New Game while in Daily restarts today's deterministic puzzle without punishing streak
  if (targetDiff === 'daily' && state.difficulty === 'daily' && !isGenerating && !state.gameOver) {
    if (hasActiveProgress()) {
      confirmWithPlayer(
        'Restart today’s Daily?',
        'Today’s Daily Challenge is the same puzzle all day. Do you want to reset your board and timer?',
        restartSamePuzzle,
        'Restart'
      );
    } else {
      restartSamePuzzle();
    }
    return;
  }

  if (!isGenerating && hasActiveProgress()) {
    const label = targetDiff === state.difficulty ? 'start a new puzzle' : `switch to ${DIFF_LABELS[targetDiff]}`;
    const streakNote = !isReplayingCompletedDaily() && state.stats.streak > 0
      ? ` This will also reset your active ${state.stats.streak}-game streak.`
      : '';
    confirmWithPlayer(
      'Abandon current puzzle?',
      `You have progress in this puzzle. Do you want to discard it and ${label}?${streakNote}`,
      () => { startNewGame(targetDiff, { startPaused }); }
    );
  } else {
    startNewGame(targetDiff, { startPaused });
  }
}

function buildShareText() {
  const datePart = state.difficulty === 'daily' ? ` (${state.dailyDateKey || getDailyDateKey()})` : '';
  const unrankedPart = state.unrankedContinue ? ' (Unranked)' : '';
  const hintsUsed = MAX_HINTS - state.hintsLeft;
  const cleanMark = !state.unrankedContinue && state.mistakes === 0 && hintsUsed === 0 ? ' ✨ Flawless' : '';
  return `Pure Sudoku — ${DIFF_LABELS[state.difficulty]}${datePart}${unrankedPart}\n⏱ ${formatTime(state.seconds)} | ✕ ${state.mistakes} | 💡 ${hintsUsed}${cleanMark}`;
}

async function shareEndgameResult() {
  const text = buildShareText();
  const btnShare = document.getElementById('btn-end-share');
  const flashShareBtn = (label) => {
    if (!btnShare) return;
    const prev = btnShare.dataset.origLabel || btnShare.textContent;
    btnShare.dataset.origLabel = prev;
    btnShare.textContent = label;
    setTimeout(() => {
      btnShare.textContent = prev;
    }, 2000);
  };

  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.shareText === 'function') {
      window.AndroidBridge.shareText(text);
      return;
    }
  } catch (_) {}

  if (navigator.share) {
    try {
      await navigator.share({ title: 'Pure Sudoku', text });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      flashShareBtn('Copied!');
      setBanner('Result copied to clipboard!', 'highlight', 2400);
      return;
    } catch (_) {}
  }

  flashShareBtn('Copy Unavailable');
  setBanner(text.replace('\n', ' — '), 'highlight', 4000);
}

function endGame(won) {
  stopTimer();
  clearPendingHint();
  state.gameOver = true;
  state.paused = false;
  dom.pauseOverlay.classList.remove('active');
  dom.grid.inert = false;

  const slotKey = state.difficulty === 'daily' ? 'daily' : 'standard';
  state.savedSlots[slotKey] = null;

  const dStats = state.stats.byDifficulty[state.difficulty];
  const todayKey = state.dailyDateKey || getDailyDateKey();
  const isDuplicateDailyWin = won && state.difficulty === 'daily' && state.stats.lastCompletedDailyDate === todayKey;
  const hintsUsed = MAX_HINTS - state.hintsLeft;
  let isNewBest = false;

  const bestPill = document.getElementById('end-best-pill');
  const btnContinue = document.getElementById('btn-end-continue');
  const btnShare = document.getElementById('btn-end-share');

  if (won) {
    if (!isDuplicateDailyWin && !state.unrankedContinue) {
      state.stats.won++;
      state.stats.streak++;
      if (state.stats.streak > state.stats.bestStreak) state.stats.bestStreak = state.stats.streak;

      dStats.won++;
      if (state.difficulty === 'daily') {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const prevKey = getDailyDateKey(yesterday);
        dStats.streak = state.stats.lastCompletedDailyDate === prevKey ? dStats.streak + 1 : 1;
        state.stats.lastCompletedDailyDate = todayKey;
      } else {
        dStats.streak++;
      }
      if (dStats.streak > dStats.bestStreak) dStats.bestStreak = dStats.streak;
      dStats.totalTime += state.seconds;
      if (typeof dStats.bestTime !== 'number' || state.seconds < dStats.bestTime) {
        dStats.bestTime = state.seconds;
        isNewBest = true;
      }
    }

    document.getElementById('endgame-badge').textContent = '✓';
    document.getElementById('title-endgame').textContent = 'Puzzle Solved!';
    let subtitle;
    if (isDuplicateDailyWin) {
      subtitle = 'Daily Challenge replayed! (Already credited to today’s stats.)';
    } else if (state.unrankedContinue) {
      subtitle = 'Finished in unranked mode after reaching 3 mistakes.';
    } else if (state.mistakes === 0 && hintsUsed === 0) {
      subtitle = 'Flawless solve — zero mistakes and zero hints.';
    } else {
      subtitle = `Solved with ${state.mistakes} mistake${state.mistakes === 1 ? '' : 's'} and ${hintsUsed} hint${hintsUsed === 1 ? '' : 's'}.`;
    }
    document.getElementById('endgame-subtitle').textContent = subtitle;
    if (bestPill) bestPill.hidden = !isNewBest;
    if (btnContinue) btnContinue.hidden = true;
    if (btnShare) btnShare.hidden = false;

    soundWin(state.settings.sound);
    triggerHaptic('success');
    triggerWinWave();
  } else {
    if (!isReplayingCompletedDaily()) {
      state.stats.streak = 0;
      dStats.streak = 0;
    }
    document.getElementById('endgame-badge').textContent = '✕';
    document.getElementById('title-endgame').textContent = 'Out of Mistakes';
    document.getElementById('endgame-subtitle').textContent = 'You reached 3 mistakes. Keep playing unranked, review the board, or start fresh.';
    if (bestPill) bestPill.hidden = true;
    if (btnContinue) btnContinue.hidden = false;
    if (btnShare) btnShare.hidden = true;
    soundError(state.settings.sound);
    triggerHaptic('error');
  }

  document.getElementById('end-time').textContent = formatTime(state.seconds);
  document.getElementById('end-diff').textContent = DIFF_LABELS[state.difficulty];
  document.getElementById('end-mistakes').textContent = String(state.mistakes);
  document.getElementById('end-hints').textContent = String(hintsUsed);
  const btnEndNew = document.getElementById('btn-end-new');
  if (btnEndNew) {
    btnEndNew.textContent = state.difficulty === 'daily' ? 'Replay Daily' : 'Play Another';
  }

  renderBoard(-1);
  saveState();
  openModal('modal-endgame');
}

function renderStatsModal() {
  const filter = state.statsFilter;
  for (const chip of dom.statsFilterChips) {
    const active = chip.dataset.statDiff === filter;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-selected', String(active));
    chip.setAttribute('tabindex', active ? '0' : '-1');
  }

  if (filter === 'all') {
    document.getElementById('stat-played').textContent = String(state.stats.played);
    document.getElementById('stat-won').textContent = String(state.stats.won);
    document.getElementById('stat-streak').textContent = String(state.stats.streak);
    document.getElementById('stat-best-streak').textContent = String(state.stats.bestStreak);
    let overallBest = null;
    for (const k of DIFF_KEYS) {
      const bt = state.stats.byDifficulty[k].bestTime;
      if (typeof bt === 'number' && (overallBest === null || bt < overallBest)) {
        overallBest = bt;
      }
    }
    document.getElementById('stat-best-time').textContent = typeof overallBest === 'number' ? formatTime(overallBest) : '--:--';
  } else {
    const d = state.stats.byDifficulty[filter];
    document.getElementById('stat-played').textContent = String(d.played);
    document.getElementById('stat-won').textContent = String(d.won);
    document.getElementById('stat-streak').textContent = String(d.streak);
    document.getElementById('stat-best-streak').textContent = String(d.bestStreak);
    document.getElementById('stat-best-time').textContent = typeof d.bestTime === 'number' ? formatTime(d.bestTime) : '--:--';
  }

  const tbody = document.getElementById('stats-diff-tbody');
  tbody.textContent = '';
  for (const k of DIFF_KEYS) {
    const d = state.stats.byDifficulty[k];
    const winPct = d.played > 0 ? `${Math.round((d.won / d.played) * 100)}%` : '0%';
    const best = typeof d.bestTime === 'number' ? formatTime(d.bestTime) : '--:--';
    const avg = d.won > 0 ? formatTime(Math.round(d.totalTime / d.won)) : '--:--';

    const tr = document.createElement('tr');
    if (k === state.difficulty) tr.className = 'active-diff-row';
    for (const text of [DIFF_LABELS[k], String(d.played), String(d.won), winPct, best, avg]) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

function syncModalInertAndStack() {
  dom.appShell.inert = modalStack.length > 0;
  for (let i = 0; i < modalStack.length; i++) {
    const el = document.getElementById(modalStack[i].id);
    if (!el) continue;
    el.dataset.stackLevel = String(i + 1);
    el.inert = i < modalStack.length - 1;
  }
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal || modal.classList.contains('open')) return;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modalStack.push({ id, opener });
  modal.classList.add('open');
  syncModalInertAndStack();
  stopTimer();

  const focusable = modal.querySelector('button:not([disabled]):not([hidden]), [tabindex="0"]');
  if (focusable) focusable.focus({ preventScroll: true });
  syncAndroidBackIntercept();
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal || !modal.classList.contains('open')) return;
  modal.classList.remove('open');
  modal.inert = false;
  delete modal.dataset.stackLevel;
  if (id === 'modal-confirm') confirmAction = null;

  let opener = null;
  for (let i = modalStack.length - 1; i >= 0; i--) {
    if (modalStack[i].id === id) {
      opener = modalStack[i].opener;
      modalStack.splice(i, 1);
      break;
    }
  }

  syncModalInertAndStack();
  if (modalStack.length === 0 && !state.paused && !state.gameOver) {
    startTimer();
  }
  if (opener && typeof opener.focus === 'function') {
    opener.focus({ preventScroll: true });
  }
  syncAndroidBackIntercept();
}

function confirmWithPlayer(title, message, onConfirm, confirmLabel = 'Continue') {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  document.getElementById('btn-confirm-yes').textContent = confirmLabel;
  confirmAction = onConfirm;
  openModal('modal-confirm');
}

function handleBack() {
  if (modalStack.length > 0) {
    const top = modalStack[modalStack.length - 1];
    closeModal(top.id);
    return true;
  }
  if (!state.paused && !state.gameOver) {
    togglePause(true);
    return true;
  }
  return false;
}

function onBackground() {
  suspendAudio();
  if (!state.gameOver) {
    togglePause(true, { skipSave: true });
  }
  saveState();
}

function onSystemThemeChange(theme) {
  if (theme !== 'dark' && theme !== 'light') return;
  state.settings.theme = theme;
  applyThemeAndAccent();
  saveState();
}

window.PureSudokuBridge = { handleBack, onBackground, onSystemThemeChange };
window.pureSudokuHandleBack = handleBack;
window.pureSudokuOnBackground = onBackground;

function toggleFastMode() {
  if (state.gameOver || state.paused || isGenerating) return;
  state.settings.fastMode = !state.settings.fastMode;
  state.fastDigit = null;
  soundTap(state.settings.sound);
  syncSettingsSwitches();
  if (!pendingHint && hintTargetIdx === -1) {
    setBanner(
      state.settings.fastMode ? 'Number-First mode: pick a digit, then tap cells.' : 'Cell-First mode enabled.',
      '',
      2200
    );
  }
  renderBoard(-1);
  saveState();
}

function bindEvents() {
  dom.grid.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell) return;
    const idx = Number(cell.dataset.idx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= 81) return;
    if (pendingHint && idx !== pendingHint.idx) {
      clearPendingHint();
    }
    state.selectedIdx = idx;
    if (state.settings.fastMode) {
      if (state.fastDigit) {
        placeOrNoteInCell(idx, state.fastDigit);
      } else {
        soundTap(state.settings.sound);
        setBanner('Number-First mode: tap a digit below first, then tap cells.', '', 2000);
        renderBoard(-1);
      }
    } else {
      soundTap(state.settings.sound);
      renderBoard(-1);
    }
  });

  dom.numpad.addEventListener('click', (e) => {
    const btn = e.target.closest('.num-btn');
    if (!btn || btn.disabled) return;
    const digit = Number(btn.dataset.digit);
    if (!Number.isInteger(digit) || digit < 1 || digit > 9) return;
    if (state.settings.fastMode) {
      state.fastDigit = state.fastDigit === digit ? null : digit;
      soundTap(state.settings.sound);
      renderBoard(-1);
    } else {
      placeOrNoteInCell(state.selectedIdx, digit);
    }
  });

  for (const chip of dom.diffChips) {
    chip.addEventListener('click', () => {
      const target = chip.dataset.diff;
      if (target === state.difficulty) return;
      requestNewGame(target);
    });
  }

  document.getElementById('btn-new-game').addEventListener('click', () => requestNewGame(state.difficulty));
  document.getElementById('btn-stats').addEventListener('click', () => {
    renderStatsModal();
    openModal('modal-stats');
  });
  document.getElementById('btn-theme').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyThemeAndAccent(true);
    saveState();
  });
  document.getElementById('btn-settings').addEventListener('click', () => {
    syncSettingsSwitches();
    openModal('modal-settings');
  });

  dom.btnPause.addEventListener('click', () => togglePause());
  dom.btnResume.addEventListener('click', () => togglePause(false));
  dom.btnRestartPuzzle.addEventListener('click', () => {
    if (isGenerating || state.gameOver) return;
    confirmWithPlayer(
      'Restart this puzzle?',
      'Your board and timer will reset to the starting clues of this same puzzle.',
      restartSamePuzzle,
      'Restart'
    );
  });
  dom.btnUndo.addEventListener('click', onUndo);
  dom.btnErase.addEventListener('click', onErase);
  dom.btnNotes.addEventListener('click', toggleNotesMode);
  dom.btnHint.addEventListener('click', onSmartHint);
  dom.btnAutoNotes.addEventListener('click', onAutoNotes);

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });

  document.getElementById('btn-confirm-cancel').addEventListener('click', () => {
    confirmAction = null;
    closeModal('modal-confirm');
  });
  document.getElementById('btn-confirm-yes').addEventListener('click', () => {
    const fn = confirmAction;
    confirmAction = null;
    closeModal('modal-confirm');
    if (typeof fn === 'function') fn();
  });

  document.getElementById('btn-end-close').addEventListener('click', () => closeModal('modal-endgame'));
  document.getElementById('btn-end-continue').addEventListener('click', () => {
    state.gameOver = false;
    state.unrankedContinue = true;
    closeModal('modal-endgame');
    setBanner('Unranked mode: finish the grid at your own pace.', 'highlight', 2600);
    renderBoard(-1);
    startTimer();
    saveState();
  });
  document.getElementById('btn-end-share').addEventListener('click', shareEndgameResult);
  document.getElementById('btn-end-new').addEventListener('click', () => {
    closeModal('modal-endgame');
    startNewGame(state.difficulty);
  });

  const statsBar = document.getElementById('stats-filter-bar');
  statsBar.addEventListener('click', (e) => {
    const chip = e.target.closest('.stats-filter-chip');
    if (!chip) return;
    state.statsFilter = chip.dataset.statDiff;
    renderStatsModal();
  });
  statsBar.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const cur = dom.statsFilterChips.findIndex((c) => c.dataset.statDiff === state.statsFilter);
    const next = (cur + (e.key === 'ArrowRight' ? 1 : -1) + dom.statsFilterChips.length) % dom.statsFilterChips.length;
    state.statsFilter = dom.statsFilterChips[next].dataset.statDiff;
    renderStatsModal();
    dom.statsFilterChips[next].focus();
  });

  document.getElementById('btn-reset-stats').addEventListener('click', () => {
    confirmWithPlayer(
      'Reset all statistics?',
      'This clears games played, wins, streaks, and best times across all difficulties.',
      () => {
        state.stats = createFreshStats();
        if (hasActiveProgress() && !isReplayingCompletedDaily()) {
          state.stats.played = 1;
          state.stats.byDifficulty[state.difficulty].played = 1;
        }
        saveState();
        renderStatsModal();
      },
      'Reset'
    );
  });

  const bindToggle = (el, key) => {
    if (!el) return;
    el.addEventListener('click', () => {
      if (el.disabled) return;
      state.settings[key] = !state.settings[key];
      if ((key === 'checkMistakes' || key === 'mistakeLimit') && hasActiveProgress()) {
        state.unrankedContinue = true;
      }
      if (key === 'fastMode') state.fastDigit = null;
      syncSettingsSwitches();
      renderBoard(-1);
      notifySettingsSaved(saveState());
    });
  };
  bindToggle(dom.toggleMistakeLimit, 'mistakeLimit');
  bindToggle(dom.toggleCheckMistakes, 'checkMistakes');
  bindToggle(dom.toggleHighlightSame, 'highlightSame');
  bindToggle(dom.toggleHighlightPeers, 'highlightPeers');
  bindToggle(dom.toggleAutoPrune, 'autoPruneNotes');
  bindToggle(dom.toggleFastMode, 'fastMode');
  bindToggle(dom.toggleShowTimer, 'showTimer');
  bindToggle(dom.toggleSound, 'sound');
  bindToggle(dom.toggleHaptics, 'haptics');

  for (const swatch of dom.accentSwatches) {
    swatch.addEventListener('click', () => {
      state.settings.accent = swatch.dataset.accentPick;
      applyThemeAndAccent();
      notifySettingsSaved(saveState());
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (modalStack.length > 0) {
        e.preventDefault();
        closeModal(modalStack[modalStack.length - 1].id);
      } else if (pendingHint) {
        e.preventDefault();
        clearPendingHint();
        renderBoard(-1);
      } else if (state.settings.fastMode && state.fastDigit) {
        e.preventDefault();
        state.fastDigit = null;
        renderBoard(-1);
      }
      return;
    }

    if (modalStack.length > 0 || state.gameOver) return;

    const activeEl = document.activeElement;
    const isNonCellButton = activeEl instanceof HTMLButtonElement && !activeEl.classList.contains('cell');

    if ((e.key === 'p' || e.key === 'P') && !e.ctrlKey && !e.metaKey && !isNonCellButton) {
      e.preventDefault();
      togglePause();
      return;
    }

    if (state.paused || isGenerating) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) onRedo();
      else onUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      onRedo();
      return;
    }

    // Never intercept browser/OS modifier shortcuts (Ctrl+F, Ctrl+H, Ctrl+N, Alt+Arrow, etc.)
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const isTextInput = activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement || Boolean(activeEl && activeEl.isContentEditable);
    if (isTextInput) return;

    if (e.key === ' ') {
      if (isNonCellButton) return;
      e.preventDefault();
      toggleNotesMode();
      return;
    }

    if (e.key === 'Enter' && !isNonCellButton && state.settings.fastMode && state.fastDigit && state.selectedIdx >= 0) {
      e.preventDefault();
      placeOrNoteInCell(state.selectedIdx, state.fastDigit);
      return;
    }

    if (e.key >= '1' && e.key <= '9') {
      e.preventDefault();
      const digit = Number(e.key);
      if (state.settings.fastMode) {
        state.fastDigit = state.fastDigit === digit ? null : digit;
        soundTap(state.settings.sound);
        renderBoard(-1);
      } else {
        placeOrNoteInCell(state.selectedIdx, digit);
      }
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
      e.preventDefault();
      onErase();
      return;
    }
    if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      toggleNotesMode();
      return;
    }
    if (e.key === 'h' || e.key === 'H') {
      e.preventDefault();
      onSmartHint();
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      toggleFastMode();
      return;
    }

    const dirs = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      w: [-1, 0],
      W: [-1, 0],
      s: [1, 0],
      S: [1, 0],
      a: [0, -1],
      A: [0, -1],
      d: [0, 1],
      D: [0, 1]
    };
    if (dirs[e.key]) {
      e.preventDefault();
      if (pendingHint) clearPendingHint();
      const idx = state.selectedIdx >= 0 ? state.selectedIdx : 0;
      const r = (Math.floor(idx / 9) + dirs[e.key][0] + 9) % 9;
      const c = ((idx % 9) + dirs[e.key][1] + 9) % 9;
      state.selectedIdx = r * 9 + c;
      renderBoard(-1);
      cellNodes[state.selectedIdx].el.focus({ preventScroll: true });
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      onBackground();
    } else if (dom.chipDaily) {
      const todayKey = getDailyDateKey();
      dom.chipDaily.classList.toggle('daily-done', state.stats.lastCompletedDailyDate === todayKey);
    }
  });
  window.addEventListener('pagehide', () => {
    stopTimer();
    saveState();
  });
  window.addEventListener('resize', scheduleFitBoard);
  window.visualViewport?.addEventListener('resize', scheduleFitBoard);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  if (location.hostname === 'appassets.androidplatform.net') return;

  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const promptUpdate = (worker) => {
      if (!worker || !dom.btnSwUpdate) return;
      swUpdatePending = true;
      setBanner('A new version of Pure Sudoku is ready.', 'highlight', 0, { keepUpdateBtn: true });
      dom.btnSwUpdate.hidden = false;
      dom.btnSwUpdate.onclick = () => {
        worker.postMessage({ type: 'SKIP_WAITING' });
      };
    };

    if (reg.waiting) promptUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          promptUpdate(installing);
        }
      });
    });

    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || refreshing) return;
      refreshing = true;
      window.location.reload();
    });
  }).catch(() => {});
}

function bootstrap() {
  cacheDOM();
  initDOMGrid();
  initWorker();
  bindEvents();

  const saved = loadSavedState(window.localStorage, Boolean(prefersDarkQuery && prefersDarkQuery.matches));
  showFirstRunBanner = !saved;
  if (saved) {
    state.settings = saved.settings;
    state.stats = saved.stats;
    state.difficulty = saved.difficulty;
    if (saved.savedSlots) state.savedSlots = saved.savedSlots;
  }

  applyThemeAndAccent();
  syncSettingsSwitches();

  const params = new URLSearchParams(window.location.search);
  const requestedMode = params.get('mode');
  const validRequestedMode = requestedMode && DIFF_KEYS.includes(requestedMode) ? requestedMode : null;

  const isStaleDaily = Boolean(
    saved && saved.restoredGame &&
    saved.difficulty === 'daily' &&
    saved.dateKey !== getDailyDateKey()
  );

  if (saved && saved.restoredGame && !isStaleDaily) {
    restoreSlotIntoState(saved);
    updateTimerDisplay();
    togglePause(true, { skipSave: true });
    renderBoard(-1);
    if (dom.grid) dom.grid.dataset.ready = 'true';

    // If launched via shortcut (?mode=daily) while another game is saved, switch safely unpaused
    if (validRequestedMode && validRequestedMode !== state.difficulty) {
      requestNewGame(validRequestedMode, { startPaused: false });
    }
  } else {
    const initialDiff = validRequestedMode || state.difficulty;
    startNewGame(initialDiff, { startPaused: false });
  }

  fitBoardToViewport();
  registerServiceWorker();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
