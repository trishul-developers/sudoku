/* ==========================================================================
   PURE SUDOKU — UI CONTROLLER, PERSISTENT DOM RENDERER & LIFECYCLE BRIDGE
   ========================================================================== */

import {
  DIFF_KEYS,
  PEERS,
  computeConflictMask,
  findSmartHint,
  generatePuzzle,
  getDailyDateKey,
  getValidCandidatesMask,
  hasConflict
} from './engine.js';
import {
  soundError,
  soundPlace,
  soundTap,
  soundWin,
  suspendAudio
} from './audio.js';
import {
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

const MAX_HISTORY = 100;
const prefersDarkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

const state = {
  difficulty: 'easy',
  givens: new Array(81).fill(0),
  board: new Array(81).fill(0),
  solution: new Array(81).fill(0),
  notes: new Array(81).fill(0),
  selectedIdx: 0,
  notesMode: false,
  fastMode: false,
  fastDigit: null,
  mistakes: 0,
  hintsLeft: 3,
  seconds: 0,
  paused: false,
  gameOver: false,
  hasMadeMove: false,
  statsFilter: 'all',
  history: [],
  redoStack: [],
  settings: createDefaultSettings(Boolean(prefersDarkQuery && prefersDarkQuery.matches)),
  stats: createFreshStats()
};

const dom = {};
const cellNodes = [];
const numBtns = [];
const modalStack = [];
let confirmAction = null;
let hintTargetIdx = -1;
let bannerTimeout = null;
let autosaveTimeout = null;

let timerRafOrInterval = null;
let timerAnchorMs = null;
let timerBaseSeconds = 0;
let lastSavedSecond = 0;

let fitScheduled = false;
let lastBoardSquare = 0;

let puzzleWorker = null;
let workerReqId = 0;
const pendingWorkerJobs = new Map();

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

function generatePuzzleAsync(difficulty) {
  const dateKey = difficulty === 'daily' ? getDailyDateKey() : undefined;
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

function setBanner(msg, type = '', durationMs = 0) {
  if (!dom.infoBanner || !dom.infoBannerText) return;
  clearTimeout(bannerTimeout);
  dom.infoBannerText.textContent = msg;
  dom.infoBanner.className = 'info-banner' + (type ? ` ${type}` : '');
  if (durationMs > 0) {
    bannerTimeout = setTimeout(() => {
      dom.infoBanner.className = 'info-banner';
    }, durationMs);
  }
}

function saveState() {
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

function applyThemeAndAccent() {
  const html = document.documentElement;
  html.setAttribute('data-theme', state.settings.theme);
  html.setAttribute('data-accent', state.settings.accent);

  const isDark = state.settings.theme === 'dark';
  const themeColor = isDark ? '#10131A' : '#F8F9FF';
  if (dom.metaThemeColor) dom.metaThemeColor.setAttribute('content', themeColor);
  if (dom.metaAppleStatus) dom.metaAppleStatus.setAttribute('content', isDark ? 'black-translucent' : 'default');

  if (dom.iconTheme) {
    dom.iconTheme.innerHTML = isDark
      ? '<path d="M12 7c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zM2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1zm18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1zM11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1zm0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1zM5.99 4.58a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41L5.99 4.58zm12.37 12.37a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0a.996.996 0 0 0 0-1.41l-1.06-1.06zm1.06-10.96a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06zM7.05 18.36a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06z"/>'
      : '<path d="M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 0 1-4.4 2.26 5.403 5.403 0 0 1-3.14-9.8c-.44-.06-.9-.1-1.36-.1z"/>';
  }

  for (const btn of dom.accentSwatches) {
    btn.classList.toggle('active', btn.dataset.accentPick === state.settings.accent);
  }

  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.setSystemBarTheme === 'function') {
      window.AndroidBridge.setSystemBarTheme(state.settings.theme);
    }
  } catch (_) {}
}

function syncSettingsSwitches() {
  const map = [
    [dom.toggleMistakeLimit, state.settings.mistakeLimit],
    [dom.toggleCheckMistakes, state.settings.checkMistakes],
    [dom.toggleHighlightSame, state.settings.highlightSame],
    [dom.toggleHighlightPeers, state.settings.highlightPeers],
    [dom.toggleAutoPrune, state.settings.autoPruneNotes],
    [dom.toggleSound, state.settings.sound],
    [dom.toggleHaptics, state.settings.haptics]
  ];
  for (const [el, val] of map) {
    if (!el) continue;
    el.classList.toggle('on', val);
    el.setAttribute('aria-checked', String(val));
  }
}

function cacheDOM() {
  dom.appShell = document.getElementById('app-shell');
  dom.grid = document.getElementById('sudoku-grid');
  dom.numpad = document.getElementById('numpad');
  dom.timerDisplay = document.getElementById('timer-display');
  dom.mistakesDisplay = document.getElementById('mistakes-display');
  dom.hintsDisplay = document.getElementById('hints-display');
  dom.progressDisplay = document.getElementById('progress-display');
  dom.infoBanner = document.getElementById('info-banner');
  dom.infoBannerText = document.getElementById('info-banner-text');
  dom.btnSwUpdate = document.getElementById('btn-sw-update');
  dom.pauseOverlay = document.getElementById('pause-overlay');
  dom.btnResume = document.getElementById('btn-resume');
  dom.btnPause = document.getElementById('btn-pause');
  dom.iconPause = document.getElementById('icon-pause');
  dom.iconTheme = document.getElementById('icon-theme');
  dom.metaThemeColor = document.getElementById('meta-theme-color');
  dom.metaAppleStatus = document.getElementById('meta-apple-status');
  dom.btnUndo = document.getElementById('btn-undo');
  dom.btnRedo = document.getElementById('btn-redo');
  dom.btnErase = document.getElementById('btn-erase');
  dom.btnNotes = document.getElementById('btn-notes');
  dom.notesBadge = document.getElementById('notes-badge');
  dom.btnHint = document.getElementById('btn-hint');
  dom.hintBadge = document.getElementById('hint-badge');
  dom.btnFastMode = document.getElementById('btn-fast-mode');
  dom.btnAutoNotes = document.getElementById('btn-auto-notes');
  dom.diffChips = Array.from(document.querySelectorAll('.diff-chip'));
  dom.accentSwatches = Array.from(document.querySelectorAll('.accent-swatch'));
  dom.statsFilterChips = Array.from(document.querySelectorAll('.stats-filter-chip'));
  dom.toggleMistakeLimit = document.getElementById('toggle-mistake-limit');
  dom.toggleCheckMistakes = document.getElementById('toggle-check-mistakes');
  dom.toggleHighlightSame = document.getElementById('toggle-highlight-same');
  dom.toggleHighlightPeers = document.getElementById('toggle-highlight-peers');
  dom.toggleAutoPrune = document.getElementById('toggle-auto-prune');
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
        lastAria: ''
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
    btn.appendChild(valSpan);

    padFrag.appendChild(btn);
    numBtns.push(btn);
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
    square = Math.floor(Math.min(shell.clientWidth, Math.max(230, remaining)));
  }

  if (square !== lastBoardSquare) {
    lastBoardSquare = square;
    shell.style.setProperty('--board-size', `${square}px`);
  }
}

function renderBoard(animateIdx = -1) {
  const conflicts = computeConflictMask(state.board);
  const selIdx = state.selectedIdx;
  const selRow = selIdx >= 0 ? Math.floor(selIdx / 9) : -1;
  const selCol = selIdx >= 0 ? selIdx % 9 : -1;
  const selBox = selIdx >= 0 ? Math.floor(selRow / 3) * 3 + Math.floor(selCol / 3) : -1;

  const activeDigit = state.fastMode && state.fastDigit
    ? state.fastDigit
    : (selIdx >= 0 ? state.board[selIdx] : 0);

  const digitCounts = new Uint8Array(10);
  let filledCorrect = 0;

  for (let i = 0; i < 81; i++) {
    const node = cellNodes[i];
    const val = state.board[i];
    const isGiven = state.givens[i] !== 0;
    const mask = state.notes[i];

    if (val >= 1 && val <= 9) {
      digitCounts[val]++;
      if (val === state.solution[i]) filledCorrect++;
    }

    const r = Math.floor(i / 9);
    const c = i % 9;
    const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);

    const isSelected = i === selIdx;
    const isPeer = state.settings.highlightPeers && !isSelected && selIdx >= 0 &&
      (r === selRow || c === selCol || b === selBox);
    const isSame = state.settings.highlightSame && activeDigit > 0 && val === activeDigit && !isSelected;
    const isWrong = val !== 0 && !isGiven && state.settings.checkMistakes && val !== state.solution[i];
    const isConflict = val !== 0 && (conflicts[i] === 1 || isWrong);
    const isHintTarget = i === hintTargetIdx;

    let cls = 'cell';
    if (isGiven) cls += ' given';
    else if (val !== 0) cls += ' user-val';
    if (isPeer) cls += ' peer';
    if (isSame) cls += ' same-digit';
    if (isSelected) cls += ' selected';
    if (isConflict) cls += ' conflict';
    if (isHintTarget) cls += ' hint-target';

    if (cls !== node.lastClass) {
      node.el.className = cls;
      node.lastClass = cls;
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

  if (!state.settings.checkMistakes) {
    dom.mistakesDisplay.textContent = 'Manual';
  } else {
    dom.mistakesDisplay.textContent = state.settings.mistakeLimit
      ? `${state.mistakes} / 3`
      : String(state.mistakes);
  }
  dom.hintsDisplay.textContent = String(state.hintsLeft);
  dom.hintBadge.textContent = String(state.hintsLeft);
  dom.progressDisplay.textContent = `${Math.round((filledCorrect / 81) * 100)}%`;

  dom.btnUndo.disabled = state.history.length === 0 || state.gameOver;
  dom.btnRedo.disabled = state.redoStack.length === 0 || state.gameOver;
  dom.btnErase.disabled = state.gameOver;
  dom.btnHint.disabled = state.hintsLeft <= 0 || state.gameOver;
  dom.btnNotes.classList.toggle('active', state.notesMode);
  dom.btnNotes.setAttribute('aria-pressed', String(state.notesMode));
  dom.notesBadge.textContent = state.notesMode ? 'ON' : 'OFF';

  dom.btnFastMode.classList.toggle('md-btn-primary', state.fastMode);
  dom.btnFastMode.classList.toggle('md-btn-tonal', !state.fastMode);
  dom.btnFastMode.firstElementChild.textContent = state.fastMode ? 'Choose Number First' : 'Choose Cell First';

  for (const chip of dom.diffChips) {
    const active = chip.dataset.diff === state.difficulty;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
  }

  for (let d = 1; d <= 9; d++) {
    const btn = numBtns[d - 1];
    const completed = digitCounts[d] >= 9;
    const locked = state.fastMode && state.fastDigit === d;
    btn.classList.toggle('completed', completed);
    btn.classList.toggle('locked-digit', locked);
    btn.setAttribute('aria-pressed', String(locked));
    btn.disabled = state.gameOver;
  }
}

function pushHistory() {
  state.history.push({
    board: state.board.slice(),
    notes: state.notes.slice(),
    selectedIdx: state.selectedIdx
  });
  if (state.history.length > MAX_HISTORY) state.history.shift();
  state.redoStack.length = 0;
}

function recordFirstMoveIfNeeded() {
  if (!state.hasMadeMove) {
    state.hasMadeMove = true;
    state.stats.played++;
    state.stats.byDifficulty[state.difficulty].played++;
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
  if (state.gameOver || state.paused || idx < 0 || idx >= 81) return;
  if (state.givens[idx] !== 0) {
    soundTap(state.settings.sound);
    return;
  }

  hintTargetIdx = -1;

  if (state.notesMode) {
    if (state.board[idx] !== 0) return;
    pushHistory();
    recordFirstMoveIfNeeded();
    state.notes[idx] ^= 1 << (digit - 1);
    soundTap(state.settings.sound);
    triggerHaptic('tap');
    renderBoard(-1);
    saveState();
    return;
  }

  if (state.board[idx] === digit) return;

  pushHistory();
  recordFirstMoveIfNeeded();
  state.board[idx] = digit;
  state.notes[idx] = 0;

  if (state.settings.checkMistakes) {
    const incorrect = digit !== state.solution[idx];
    if (incorrect) {
      state.mistakes++;
      const triggersLoss = state.settings.mistakeLimit && state.mistakes >= 3;
      triggerHaptic('error');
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
  saveState();
  checkWinCondition();
}

function onErase() {
  if (state.gameOver || state.paused) return;
  const idx = state.selectedIdx;
  if (idx < 0 || state.givens[idx] !== 0) return;
  if (state.board[idx] === 0 && state.notes[idx] === 0) return;
  pushHistory();
  state.board[idx] = 0;
  state.notes[idx] = 0;
  hintTargetIdx = -1;
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  renderBoard(-1);
  saveState();
}

function onUndo() {
  if (state.gameOver || state.paused || state.history.length === 0) return;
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
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  renderBoard(-1);
  saveState();
}

function onRedo() {
  if (state.gameOver || state.paused || state.redoStack.length === 0) return;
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
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  renderBoard(-1);
  saveState();
}

function toggleNotesMode() {
  if (state.gameOver || state.paused) return;
  state.notesMode = !state.notesMode;
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  setBanner(state.notesMode ? 'Pencil Notes mode enabled.' : 'Normal number entry enabled.', '', 1800);
  renderBoard(-1);
  saveState();
}

function onAutoNotes() {
  if (state.gameOver || state.paused) return;
  pushHistory();
  recordFirstMoveIfNeeded();
  let updated = 0;
  for (let i = 0; i < 81; i++) {
    if (state.board[i] === 0) {
      state.notes[i] = getValidCandidatesMask(state.board, i);
      updated++;
    }
  }
  soundTap(state.settings.sound);
  triggerHaptic('tap');
  setBanner(`Auto-Notes filled candidates for ${updated} empty cells.`, 'highlight', 2500);
  renderBoard(-1);
  saveState();
}

function commitHint(hint) {
  pushHistory();
  recordFirstMoveIfNeeded();
  state.hintsLeft = Math.max(0, state.hintsLeft - 1);
  state.selectedIdx = hint.idx;
  state.board[hint.idx] = hint.digit;
  state.notes[hint.idx] = 0;
  hintTargetIdx = hint.idx;
  prunePeerNotes(hint.idx, hint.digit);
  soundPlace(state.settings.sound);
  triggerHaptic('success');
  setBanner(hint.message, 'highlight', 5000);
  renderBoard(hint.idx);
  saveState();
  checkWinCondition();
}

function onSmartHint() {
  if (state.gameOver || state.paused) return;
  if (state.hintsLeft <= 0) {
    setBanner('No hints remaining for this puzzle.', 'error', 2400);
    return;
  }
  const hint = findSmartHint(state.board, state.solution, state.selectedIdx);
  if (!hint) return;
  commitHint(hint);
}

function checkWinCondition() {
  for (let i = 0; i < 81; i++) {
    if (state.board[i] !== state.solution[i]) return false;
  }
  endGame(true);
  return true;
}

function syncElapsedSeconds() {
  if (timerAnchorMs === null) return;
  const elapsed = Math.floor((Date.now() - timerAnchorMs) / 1000);
  state.seconds = timerBaseSeconds + Math.max(0, elapsed);
  dom.timerDisplay.textContent = formatTime(state.seconds);
  if (state.seconds - lastSavedSecond >= 10) {
    lastSavedSecond = state.seconds;
    saveState();
  }
}

function startTimer() {
  stopTimer();
  if (state.paused || state.gameOver || modalStack.length > 0) return;
  timerBaseSeconds = state.seconds;
  timerAnchorMs = Date.now();
  lastSavedSecond = state.seconds;
  timerRafOrInterval = setInterval(syncElapsedSeconds, 500);
}

function stopTimer() {
  if (timerAnchorMs !== null) {
    syncElapsedSeconds();
    timerAnchorMs = null;
  }
  if (timerRafOrInterval !== null) {
    clearInterval(timerRafOrInterval);
    timerRafOrInterval = null;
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
  dom.grid.inert = state.paused;
  dom.grid.setAttribute('aria-hidden', String(state.paused));

  if (state.paused) {
    stopTimer();
    dom.iconPause.innerHTML = '<path d="M8 5v14l11-7z"/>';
    dom.btnPause.setAttribute('aria-label', 'Resume Game');
    dom.btnResume.focus({ preventScroll: true });
  } else {
    dom.iconPause.innerHTML = '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
    dom.btnPause.setAttribute('aria-label', 'Pause Game');
    startTimer();
  }

  syncAndroidBackIntercept();
  if (!skipSave) saveState();
}

function hasActiveProgress() {
  return state.hasMadeMove && !state.gameOver;
}

function resetStreakOnAbandon() {
  if (!hasActiveProgress()) return;
  state.stats.streak = 0;
  state.stats.byDifficulty[state.difficulty].streak = 0;
}

async function startNewGame(diff = state.difficulty) {
  resetStreakOnAbandon();
  stopTimer();
  if (dom.grid) dom.grid.dataset.ready = 'false';

  state.difficulty = DIFF_KEYS.includes(diff) ? diff : 'easy';
  for (const chip of dom.diffChips) {
    const active = chip.dataset.diff === state.difficulty;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
  }
  setBanner(`Generating ${DIFF_LABELS[state.difficulty]} puzzle…`);

  const generated = await generatePuzzleAsync(state.difficulty);
  state.givens = generated.puzzle.slice();
  state.board = generated.puzzle.slice();
  state.solution = generated.solution.slice();
  state.notes = new Array(81).fill(0);
  state.mistakes = 0;
  state.hintsLeft = 3;
  state.seconds = 0;
  state.gameOver = false;
  state.hasMadeMove = false;
  state.paused = false;
  state.fastDigit = null;
  state.history = [];
  state.redoStack = [];
  hintTargetIdx = -1;

  const firstEmpty = state.board.findIndex((v) => v === 0);
  state.selectedIdx = firstEmpty >= 0 ? firstEmpty : 0;

  dom.pauseOverlay.classList.remove('active');
  dom.grid.inert = false;
  dom.grid.setAttribute('aria-hidden', 'false');
  dom.iconPause.innerHTML = '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
  dom.timerDisplay.textContent = '00:00';

  setBanner(`${DIFF_LABELS[state.difficulty]} puzzle ready. Select a cell to begin.`, '', 2500);
  renderBoard(-1);
  if (dom.grid) dom.grid.dataset.ready = 'true';
  startTimer();
  saveState();
  syncAndroidBackIntercept();
}

function requestNewGame(diff = state.difficulty) {
  if (hasActiveProgress()) {
    const label = diff === state.difficulty ? 'start a new puzzle' : `switch to ${DIFF_LABELS[diff]}`;
    confirmWithPlayer(
      'Abandon current puzzle?',
      `You have progress in this puzzle. Do you want to discard it and ${label}?`,
      () => { startNewGame(diff); }
    );
  } else {
    startNewGame(diff);
  }
}

function endGame(won) {
  stopTimer();
  state.gameOver = true;
  state.paused = false;
  dom.pauseOverlay.classList.remove('active');
  dom.grid.inert = false;

  const dStats = state.stats.byDifficulty[state.difficulty];
  const todayKey = getDailyDateKey();
  const isDuplicateDailyWin = won && state.difficulty === 'daily' && state.stats.lastCompletedDailyDate === todayKey;

  if (won) {
    if (!isDuplicateDailyWin) {
      state.stats.won++;
      state.stats.streak++;
      if (state.stats.streak > state.stats.bestStreak) state.stats.bestStreak = state.stats.streak;

      dStats.won++;
      dStats.streak++;
      if (dStats.streak > dStats.bestStreak) dStats.bestStreak = dStats.streak;
      dStats.totalTime += state.seconds;
      if (typeof dStats.bestTime !== 'number' || state.seconds < dStats.bestTime) {
        dStats.bestTime = state.seconds;
      }
      if (state.difficulty === 'daily') {
        state.stats.lastCompletedDailyDate = todayKey;
      }
    }

    document.getElementById('endgame-badge').textContent = '✓';
    document.getElementById('title-endgame').textContent = 'Puzzle Solved!';
    document.getElementById('endgame-subtitle').textContent = isDuplicateDailyWin
      ? 'Daily Challenge replayed! (Already credited to today’s stats.)'
      : 'Clean deduction and zero wasted resources.';
    soundWin(state.settings.sound);
    triggerHaptic('success');
  } else {
    state.stats.streak = 0;
    dStats.streak = 0;
    document.getElementById('endgame-badge').textContent = '✕';
    document.getElementById('title-endgame').textContent = 'Out of Mistakes';
    document.getElementById('endgame-subtitle').textContent = 'You reached 3 mistakes. Review the board or try a fresh grid.';
    soundError(state.settings.sound);
    triggerHaptic('error');
  }

  document.getElementById('end-time').textContent = formatTime(state.seconds);
  document.getElementById('end-diff').textContent = DIFF_LABELS[state.difficulty];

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

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal || modal.classList.contains('open')) return;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modalStack.push({ id, opener });
  modal.classList.add('open');
  dom.appShell.inert = true;
  stopTimer();

  const focusable = modal.querySelector('button:not([disabled]), [tabindex="0"]');
  if (focusable) focusable.focus({ preventScroll: true });
  syncAndroidBackIntercept();
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal || !modal.classList.contains('open')) return;
  modal.classList.remove('open');

  let opener = null;
  for (let i = modalStack.length - 1; i >= 0; i--) {
    if (modalStack[i].id === id) {
      opener = modalStack[i].opener;
      modalStack.splice(i, 1);
      break;
    }
  }

  if (modalStack.length === 0) {
    dom.appShell.inert = false;
    if (!state.paused && !state.gameOver) startTimer();
  }
  if (opener && typeof opener.focus === 'function') {
    opener.focus({ preventScroll: true });
  }
  syncAndroidBackIntercept();
}

function confirmWithPlayer(title, message, onConfirm) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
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

function bindEvents() {
  dom.grid.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell) return;
    const idx = Number(cell.dataset.idx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= 81) return;
    state.selectedIdx = idx;
    if (state.fastMode && state.fastDigit) {
      placeOrNoteInCell(idx, state.fastDigit);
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
    if (state.fastMode) {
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
    applyThemeAndAccent();
    saveState();
  });
  document.getElementById('btn-settings').addEventListener('click', () => {
    syncSettingsSwitches();
    openModal('modal-settings');
  });

  dom.btnPause.addEventListener('click', () => togglePause());
  dom.btnResume.addEventListener('click', () => togglePause(false));
  dom.btnUndo.addEventListener('click', onUndo);
  dom.btnRedo.addEventListener('click', onRedo);
  dom.btnErase.addEventListener('click', onErase);
  dom.btnNotes.addEventListener('click', toggleNotesMode);
  dom.btnHint.addEventListener('click', onSmartHint);
  dom.btnAutoNotes.addEventListener('click', onAutoNotes);

  dom.btnFastMode.addEventListener('click', () => {
    state.fastMode = !state.fastMode;
    state.fastDigit = null;
    soundTap(state.settings.sound);
    setBanner(
      state.fastMode ? 'Number-First mode: pick a digit, then tap cells.' : 'Cell-First mode enabled.',
      '',
      2200
    );
    renderBoard(-1);
  });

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
        saveState();
        renderStatsModal();
      }
    );
  });

  const bindToggle = (el, key) => {
    el.addEventListener('click', () => {
      state.settings[key] = !state.settings[key];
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
    if (e.key === 'Escape' && modalStack.length > 0) {
      e.preventDefault();
      closeModal(modalStack[modalStack.length - 1].id);
      return;
    }
    if (modalStack.length > 0 || state.paused || state.gameOver) return;

    const activeEl = document.activeElement;
    const isNonCellButton = activeEl instanceof HTMLButtonElement && !activeEl.classList.contains('cell');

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

    if (e.key === ' ') {
      if (isNonCellButton) return;
      if (activeEl && activeEl.classList.contains('cell')) {
        e.preventDefault();
        toggleNotesMode();
      }
      return;
    }

    if (e.key >= '1' && e.key <= '9') {
      e.preventDefault();
      placeOrNoteInCell(state.selectedIdx, Number(e.key));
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

    const dirs = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1]
    };
    if (dirs[e.key]) {
      e.preventDefault();
      const idx = state.selectedIdx >= 0 ? state.selectedIdx : 0;
      const r = (Math.floor(idx / 9) + dirs[e.key][0] + 9) % 9;
      const c = ((idx % 9) + dirs[e.key][1] + 9) % 9;
      state.selectedIdx = r * 9 + c;
      renderBoard(-1);
      cellNodes[state.selectedIdx].el.focus({ preventScroll: true });
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) onBackground();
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
      setBanner('A new version of Pure Sudoku is ready.', 'highlight');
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
  if (saved) {
    state.settings = saved.settings;
    state.stats = saved.stats;
    state.difficulty = saved.difficulty;
  }

  applyThemeAndAccent();
  syncSettingsSwitches();

  const params = new URLSearchParams(window.location.search);
  const requestedMode = params.get('mode');

  if (saved && saved.restoredGame && (!requestedMode || requestedMode === saved.difficulty)) {
    state.givens = saved.givens;
    state.board = saved.board;
    state.solution = saved.solution;
    state.notes = saved.notes;
    state.mistakes = saved.mistakes;
    state.hintsLeft = saved.hintsLeft;
    state.seconds = saved.seconds;
    state.hasMadeMove = saved.hasMadeMove;
    state.notesMode = saved.notesMode;
    state.selectedIdx = saved.selectedIdx;
    state.history = saved.history;
    state.redoStack = saved.redoStack;
    dom.timerDisplay.textContent = formatTime(state.seconds);
    togglePause(true, { skipSave: true });
    renderBoard(-1);
    if (dom.grid) dom.grid.dataset.ready = 'true';
  } else {
    const initialDiff = requestedMode && DIFF_KEYS.includes(requestedMode) ? requestedMode : state.difficulty;
    startNewGame(initialDiff);
  }

  fitBoardToViewport();
  registerServiceWorker();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
