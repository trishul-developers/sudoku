/* ==========================================================================
   PURE SUDOKU — BITMASK ENGINE, LOGICAL GRADER & SMART HINT SOLVER
   ========================================================================== */

export const ALL_MASK = 0x1FF; // 9 bits: 0b111111111
export const DIFF_KEYS = ['easy', 'medium', 'hard', 'expert', 'daily'];

export const TARGET_GIVENS = {
  easy: 43,
  medium: 35,
  hard: 29,
  expert: 24,
  daily: 33
};

// Precomputed 20 unique peer indices for every cell (0..80)
export const PEERS = Array.from({ length: 81 }, (_, idx) => {
  const r = Math.floor(idx / 9);
  const c = idx % 9;
  const br = Math.floor(r / 3) * 3;
  const bc = Math.floor(c / 3) * 3;
  const set = new Set();
  for (let i = 0; i < 9; i++) {
    if (i !== c) set.add(r * 9 + i);
    if (i !== r) set.add(i * 9 + c);
    const bi = (br + Math.floor(i / 3)) * 9 + (bc + (i % 3));
    if (bi !== idx) set.add(bi);
  }
  return Uint8Array.from(set);
});

// Precomputed 27 units (9 rows, 9 cols, 9 boxes) for Hidden Single detection
export const UNITS = (() => {
  const units = [];
  for (let r = 0; r < 9; r++) {
    const cells = new Uint8Array(9);
    for (let c = 0; c < 9; c++) cells[c] = r * 9 + c;
    units.push({ type: 'Row', number: r + 1, cells });
  }
  for (let c = 0; c < 9; c++) {
    const cells = new Uint8Array(9);
    for (let r = 0; r < 9; r++) cells[r] = r * 9 + c;
    units.push({ type: 'Column', number: c + 1, cells });
  }
  for (let b = 0; b < 9; b++) {
    const br = Math.floor(b / 3) * 3;
    const bc = (b % 3) * 3;
    const cells = new Uint8Array(9);
    for (let i = 0; i < 9; i++) {
      cells[i] = (br + Math.floor(i / 3)) * 9 + (bc + (i % 3));
    }
    units.push({ type: 'Box', number: b + 1, cells });
  }
  return units;
})();

const CELL_ROW = new Uint8Array(81);
const CELL_COL = new Uint8Array(81);
const CELL_BOX = new Uint8Array(81);
for (let i = 0; i < 81; i++) {
  const r = Math.floor(i / 9);
  const c = i % 9;
  CELL_ROW[i] = r;
  CELL_COL[i] = c;
  CELL_BOX[i] = Math.floor(r / 3) * 3 + Math.floor(c / 3);
}

// 512-entry popcount lookup table for 9-bit candidate masks
const POPCOUNT = new Uint8Array(512);
for (let m = 1; m < 512; m++) {
  POPCOUNT[m] = POPCOUNT[m & (m - 1)] + 1;
}

// Reusable scratch buffers to eliminate inner-loop GC allocations
const scratchRow = new Int32Array(9);
const scratchCol = new Int32Array(9);
const scratchBox = new Int32Array(9);
const scratchBoard = new Int32Array(81);
const scratchDigits = new Int32Array(9);

export function bitToDigit(bit) {
  return 32 - Math.clz32(bit); // 1..9 for single-bit mask (1 << (d - 1))
}

export function createRNG(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getDailyDateKey(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function hashDateKey(dateKey) {
  let h = 2166136261;
  for (let i = 0; i < dateKey.length; i++) {
    h ^= dateKey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function countSolutions(board, limit = 2) {
  scratchRow.fill(0);
  scratchCol.fill(0);
  scratchBox.fill(0);
  for (let i = 0; i < 81; i++) {
    const val = board[i];
    scratchBoard[i] = val;
    if (val !== 0) {
      if (val < 1 || val > 9) return 0;
      const bit = 1 << (val - 1);
      const r = CELL_ROW[i];
      const c = CELL_COL[i];
      const b = CELL_BOX[i];
      if ((scratchRow[r] & bit) || (scratchCol[c] & bit) || (scratchBox[b] & bit)) {
        return 0;
      }
      scratchRow[r] |= bit;
      scratchCol[c] |= bit;
      scratchBox[b] |= bit;
    }
  }

  let solutions = 0;
  function dfs() {
    if (solutions >= limit) return;
    let bestIdx = -1;
    let bestMask = 0;
    let bestCount = 10;

    for (let i = 0; i < 81; i++) {
      if (scratchBoard[i] !== 0) continue;
      const mask = ALL_MASK & ~(scratchRow[CELL_ROW[i]] | scratchCol[CELL_COL[i]] | scratchBox[CELL_BOX[i]]);
      if (mask === 0) return;
      const cnt = POPCOUNT[mask];
      if (cnt < bestCount) {
        bestCount = cnt;
        bestIdx = i;
        bestMask = mask;
        if (cnt === 1) break;
      }
    }

    if (bestIdx === -1) {
      solutions++;
      return;
    }

    const r = CELL_ROW[bestIdx];
    const c = CELL_COL[bestIdx];
    const b = CELL_BOX[bestIdx];
    let m = bestMask;
    while (m && solutions < limit) {
      const bit = m & -m;
      m ^= bit;
      const digit = bitToDigit(bit);
      scratchBoard[bestIdx] = digit;
      scratchRow[r] |= bit;
      scratchCol[c] |= bit;
      scratchBox[b] |= bit;

      dfs();

      scratchBoard[bestIdx] = 0;
      scratchRow[r] ^= bit;
      scratchCol[c] ^= bit;
      scratchBox[b] ^= bit;
    }
  }

  dfs();
  return solutions;
}

export function generateFullSolution(rng) {
  const board = new Int32Array(81);
  scratchRow.fill(0);
  scratchCol.fill(0);
  scratchBox.fill(0);

  function fill(idx) {
    if (idx === 81) return true;
    const r = CELL_ROW[idx];
    const c = CELL_COL[idx];
    const b = CELL_BOX[idx];
    let avail = ALL_MASK & ~(scratchRow[r] | scratchCol[c] | scratchBox[b]);
    if (avail === 0) return false;

    let len = 0;
    while (avail) {
      const bit = avail & -avail;
      avail ^= bit;
      scratchDigits[len++] = bit;
    }
    const localBits = new Int32Array(len);
    for (let i = 0; i < len; i++) localBits[i] = scratchDigits[i];
    for (let i = len - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = localBits[i];
      localBits[i] = localBits[j];
      localBits[j] = tmp;
    }

    for (let i = 0; i < len; i++) {
      const bit = localBits[i];
      board[idx] = bitToDigit(bit);
      scratchRow[r] |= bit;
      scratchCol[c] |= bit;
      scratchBox[b] |= bit;
      if (fill(idx + 1)) return true;
      board[idx] = 0;
      scratchRow[r] ^= bit;
      scratchCol[c] ^= bit;
      scratchBox[b] ^= bit;
    }
    return false;
  }

  fill(0);
  return Array.from(board);
}

export function ratePuzzle(puzzle) {
  const work = Int32Array.from(puzzle);
  const rowM = new Int32Array(9);
  const colM = new Int32Array(9);
  const boxM = new Int32Array(9);
  let empty = 0;

  for (let i = 0; i < 81; i++) {
    const v = work[i];
    if (v === 0) {
      empty++;
    } else {
      const bit = 1 << (v - 1);
      rowM[CELL_ROW[i]] |= bit;
      colM[CELL_COL[i]] |= bit;
      boxM[CELL_BOX[i]] |= bit;
    }
  }

  let nakedCount = 0;
  let hiddenCount = 0;

  while (empty > 0) {
    let progressed = false;

    for (let i = 0; i < 81; i++) {
      if (work[i] !== 0) continue;
      const mask = ALL_MASK & ~(rowM[CELL_ROW[i]] | colM[CELL_COL[i]] | boxM[CELL_BOX[i]]);
      if (POPCOUNT[mask] === 1) {
        const digit = bitToDigit(mask);
        work[i] = digit;
        rowM[CELL_ROW[i]] |= mask;
        colM[CELL_COL[i]] |= mask;
        boxM[CELL_BOX[i]] |= mask;
        empty--;
        nakedCount++;
        progressed = true;
      }
    }
    if (progressed) continue;

    for (let u = 0; u < 27; u++) {
      const cells = UNITS[u].cells;
      for (let d = 0; d < 9; d++) {
        const bit = 1 << d;
        let target = -1;
        let count = 0;
        for (let k = 0; k < 9; k++) {
          const idx = cells[k];
          if (work[idx] !== 0) continue;
          const mask = ALL_MASK & ~(rowM[CELL_ROW[idx]] | colM[CELL_COL[idx]] | boxM[CELL_BOX[idx]]);
          if (mask & bit) {
            target = idx;
            count++;
            if (count > 1) break;
          }
        }
        if (count === 1 && target !== -1) {
          work[target] = d + 1;
          rowM[CELL_ROW[target]] |= bit;
          colM[CELL_COL[target]] |= bit;
          boxM[CELL_BOX[target]] |= bit;
          empty--;
          hiddenCount++;
          progressed = true;
          break;
        }
      }
      if (progressed) break;
    }
    if (!progressed) break;
  }

  const givens = puzzle.reduce((acc, v) => acc + (v ? 1 : 0), 0);
  const tier = empty > 0 ? 3 : (hiddenCount > 0 ? 2 : 1);
  return {
    givens,
    tier,
    nakedCount,
    hiddenCount,
    unsolvedBySingles: empty,
    solvedLogically: empty === 0
  };
}

function digOnce(solution, targetGivens, rng) {
  const puzzle = solution.slice();
  let givens = 81;

  if (targetGivens % 2 === 0) {
    puzzle[40] = 0;
    if (countSolutions(puzzle, 2) === 1) {
      givens--;
    } else {
      puzzle[40] = solution[40];
    }
  }

  const pairs = [];
  for (let i = 0; i < 40; i++) {
    pairs.push([i, 80 - i]);
  }
  shuffleInPlace(pairs, rng);

  for (let p = 0; p < pairs.length && givens - 2 >= targetGivens; p++) {
    const [a, b] = pairs[p];
    if (puzzle[a] === 0 || puzzle[b] === 0) continue;
    const savedA = puzzle[a];
    const savedB = puzzle[b];
    puzzle[a] = 0;
    puzzle[b] = 0;
    if (countSolutions(puzzle, 2) === 1) {
      givens -= 2;
    } else {
      puzzle[a] = savedA;
      puzzle[b] = savedB;
    }
  }

  if (givens > targetGivens) {
    const singles = Array.from({ length: 81 }, (_, i) => i);
    shuffleInPlace(singles, rng);
    for (let s = 0; s < singles.length && givens > targetGivens; s++) {
      const idx = singles[s];
      if (puzzle[idx] === 0) continue;
      const saved = puzzle[idx];
      puzzle[idx] = 0;
      if (countSolutions(puzzle, 2) === 1) {
        givens--;
      } else {
        puzzle[idx] = saved;
      }
    }
  }

  return puzzle;
}

export function generatePuzzle(difficulty = 'easy', options = {}) {
  const mode = DIFF_KEYS.includes(difficulty) ? difficulty : 'easy';
  const targetGivens = TARGET_GIVENS[mode];

  let seed;
  if (typeof options.seed === 'number') {
    seed = options.seed >>> 0;
  } else if (mode === 'daily') {
    const dateKey = options.dateKey || getDailyDateKey();
    seed = hashDateKey(dateKey);
  } else {
    seed = (Date.now() ^ Math.floor(Math.random() * 0xFFFFFFFF)) >>> 0;
  }

  const rng = createRNG(seed);
  const maxAttempts = mode === 'expert' ? 4 : mode === 'hard' ? 3 : 1;
  let best = null;
  let bestScore = -1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const solution = generateFullSolution(rng);
    const puzzle = digOnce(solution, targetGivens, rng);
    const rating = ratePuzzle(puzzle);
    const score =
      rating.tier * 100 +
      rating.unsolvedBySingles * 5 +
      rating.hiddenCount * 2 -
      Math.abs(rating.givens - targetGivens) * 10;

    if (score > bestScore) {
      bestScore = score;
      best = { puzzle, solution, rating };
    }
    if (mode === 'expert' && rating.tier === 3 && rating.givens <= targetGivens + 1) break;
    if (mode === 'hard' && rating.tier >= 2 && rating.hiddenCount >= 3) break;
  }

  return best;
}

export function computeConflictMask(board) {
  const rowCounts = new Uint8Array(90);
  const colCounts = new Uint8Array(90);
  const boxCounts = new Uint8Array(90);

  for (let i = 0; i < 81; i++) {
    const v = board[i];
    if (v >= 1 && v <= 9) {
      rowCounts[CELL_ROW[i] * 10 + v]++;
      colCounts[CELL_COL[i] * 10 + v]++;
      boxCounts[CELL_BOX[i] * 10 + v]++;
    }
  }

  const conflicts = new Uint8Array(81);
  for (let i = 0; i < 81; i++) {
    const v = board[i];
    if (v >= 1 && v <= 9) {
      if (
        rowCounts[CELL_ROW[i] * 10 + v] > 1 ||
        colCounts[CELL_COL[i] * 10 + v] > 1 ||
        boxCounts[CELL_BOX[i] * 10 + v] > 1
      ) {
        conflicts[i] = 1;
      }
    }
  }
  return conflicts;
}

export function hasConflict(board, idx, digit) {
  if (!digit) return false;
  const peers = PEERS[idx];
  for (let i = 0; i < peers.length; i++) {
    if (board[peers[i]] === digit) return true;
  }
  return false;
}

export function getValidCandidatesMask(board, idx) {
  if (board[idx] !== 0) return 0;
  let used = 0;
  const peers = PEERS[idx];
  for (let i = 0; i < peers.length; i++) {
    const v = board[peers[i]];
    if (v >= 1 && v <= 9) {
      used |= 1 << (v - 1);
    }
  }
  return ALL_MASK & ~used;
}

export function findSmartHint(board, solution, selectedIdx = -1) {
  if (selectedIdx >= 0 && selectedIdx < 81 && board[selectedIdx] !== 0 && board[selectedIdx] !== solution[selectedIdx]) {
    const r = CELL_ROW[selectedIdx] + 1;
    const c = CELL_COL[selectedIdx] + 1;
    return {
      kind: 'fix',
      idx: selectedIdx,
      digit: solution[selectedIdx],
      message: `Hint: Row ${r}, Col ${c} should be ${solution[selectedIdx]} (replaced incorrect ${board[selectedIdx]}).`
    };
  }
  for (let i = 0; i < 81; i++) {
    if (board[i] !== 0 && board[i] !== solution[i]) {
      const r = CELL_ROW[i] + 1;
      const c = CELL_COL[i] + 1;
      return {
        kind: 'fix',
        idx: i,
        digit: solution[i],
        message: `Hint: Row ${r}, Col ${c} should be ${solution[i]} (replaced incorrect ${board[i]}).`
      };
    }
  }

  for (let i = 0; i < 81; i++) {
    if (board[i] !== 0) continue;
    const mask = getValidCandidatesMask(board, i);
    if (POPCOUNT[mask] === 1) {
      const digit = bitToDigit(mask);
      const r = CELL_ROW[i] + 1;
      const c = CELL_COL[i] + 1;
      return {
        kind: 'naked-single',
        idx: i,
        digit,
        message: `Smart Hint (Naked Single): Row ${r}, Col ${c} has only one possible digit — ${digit}.`
      };
    }
  }

  for (let u = 0; u < 27; u++) {
    const unit = UNITS[u];
    for (let d = 1; d <= 9; d++) {
      const bit = 1 << (d - 1);
      let placed = false;
      let target = -1;
      let count = 0;
      for (let k = 0; k < 9; k++) {
        const idx = unit.cells[k];
        if (board[idx] === d) {
          placed = true;
          break;
        }
        if (board[idx] === 0 && (getValidCandidatesMask(board, idx) & bit)) {
          target = idx;
          count++;
          if (count > 1) break;
        }
      }
      if (!placed && count === 1 && target !== -1) {
        const r = CELL_ROW[target] + 1;
        const c = CELL_COL[target] + 1;
        return {
          kind: 'hidden-single',
          idx: target,
          digit: d,
          message: `Smart Hint (Hidden Single): In ${unit.type} ${unit.number}, ${d} can only go in Row ${r}, Col ${c}.`
        };
      }
    }
  }

  let targetIdx = (selectedIdx >= 0 && selectedIdx < 81 && board[selectedIdx] === 0)
    ? selectedIdx
    : board.findIndex((v) => v === 0);

  if (targetIdx === -1) return null;
  const r = CELL_ROW[targetIdx] + 1;
  const c = CELL_COL[targetIdx] + 1;
  return {
    kind: 'reveal',
    idx: targetIdx,
    digit: solution[targetIdx],
    message: `Reveal: Placed ${solution[targetIdx]} at Row ${r}, Col ${c}.`
  };
}
