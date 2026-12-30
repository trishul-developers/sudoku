/* ==========================================================================
   PURE SUDOKU — BITMASK ENGINE, LOGICAL GRADER & SMART HINT SOLVER
   ========================================================================== */

export const ALL_MASK = 0x1FF; // 9 bits: 0b111111111
export const DIFF_KEYS = ['easy', 'medium', 'hard', 'expert', 'daily'];

export const TARGET_GIVENS = {
  easy: 43,
  medium: 34,
  hard: 27,
  expert: 24,
  daily: 32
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

// Precomputed 27 units (9 rows, 9 cols, 9 boxes)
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

// Reusable scratch buffers for solver DFS
const scratchRow = new Int32Array(9);
const scratchCol = new Int32Array(9);
const scratchBox = new Int32Array(9);
const scratchBoard = new Int32Array(81);

function isValidBoardLike(board) {
  return Boolean(board && typeof board.length === 'number' && board.length === 81);
}

function isValidCellVal(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 9;
}

function isValidDigit(d) {
  return typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 9;
}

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

export function getDailyDateKey(date = new Date(), options = {}) {
  const utc = Boolean(options && options.utc);
  const safeDate = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const y = utc ? safeDate.getUTCFullYear() : safeDate.getFullYear();
  const m = String((utc ? safeDate.getUTCMonth() : safeDate.getMonth()) + 1).padStart(2, '0');
  const d = String(utc ? safeDate.getUTCDate() : safeDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function hashDateKey(dateKey) {
  const str = String(dateKey ?? '');
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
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

export function isBoardSolved(board, solution) {
  if (!isValidBoardLike(board)) return false;
  if (isValidBoardLike(solution)) {
    for (let i = 0; i < 81; i++) {
      if (!isValidDigit(board[i]) || board[i] !== solution[i]) return false;
    }
    return true;
  }
  for (let i = 0; i < 81; i++) {
    if (!isValidDigit(board[i])) return false;
  }
  const conflicts = computeConflictMask(board);
  for (let i = 0; i < 81; i++) {
    if (conflicts[i]) return false;
  }
  return true;
}

export function countSolutions(board, limit = 2, maxNodes = 250000) {
  if (!isValidBoardLike(board)) return 0;
  const safeLimit = Number.isInteger(limit) && limit >= 1 ? limit : 2;
  const nodeCap = Number.isInteger(maxNodes) && maxNodes >= 1 ? maxNodes : 250000;

  scratchRow.fill(0);
  scratchCol.fill(0);
  scratchBox.fill(0);
  for (let i = 0; i < 81; i++) {
    const val = board[i];
    if (!isValidCellVal(val)) return 0;
    scratchBoard[i] = val;
    if (val !== 0) {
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
  let nodes = 0;
  let aborted = false;

  function dfs() {
    if (solutions >= safeLimit || aborted) return;
    if (++nodes > nodeCap) {
      aborted = true;
      return;
    }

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
    while (m && solutions < safeLimit && !aborted) {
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
  return aborted ? (safeLimit >= 2 ? safeLimit : 0) : solutions;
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

    const localBits = [];
    while (avail) {
      const bit = avail & -avail;
      avail ^= bit;
      localBits.push(bit);
    }
    shuffleInPlace(localBits, rng);

    for (let i = 0; i < localBits.length; i++) {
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

function buildCandidateMasks(work) {
  const rowM = new Int32Array(9);
  const colM = new Int32Array(9);
  const boxM = new Int32Array(9);
  for (let i = 0; i < 81; i++) {
    const v = work[i];
    if (v >= 1 && v <= 9) {
      const bit = 1 << (v - 1);
      rowM[CELL_ROW[i]] |= bit;
      colM[CELL_COL[i]] |= bit;
      boxM[CELL_BOX[i]] |= bit;
    }
  }
  const cands = new Int32Array(81);
  for (let i = 0; i < 81; i++) {
    if (work[i] === 0) {
      cands[i] = ALL_MASK & ~(rowM[CELL_ROW[i]] | colM[CELL_COL[i]] | boxM[CELL_BOX[i]]);
    }
  }
  return cands;
}

function assignCell(work, cands, idx, bit) {
  work[idx] = bitToDigit(bit);
  cands[idx] = 0;
  const peers = PEERS[idx];
  for (let i = 0; i < peers.length; i++) {
    cands[peers[i]] &= ~bit;
  }
}

function applyLockedCandidates(work, cands) {
  let eliminated = false;

  // Pointing: digit in a box restricted to a single row or column
  for (let b = 0; b < 9; b++) {
    const boxCells = UNITS[18 + b].cells;
    for (let d = 0; d < 9; d++) {
      const bit = 1 << d;
      let rowId = -1;
      let colId = -1;
      let sameRow = true;
      let sameCol = true;
      let count = 0;
      for (let k = 0; k < 9; k++) {
        const idx = boxCells[k];
        if (work[idx] !== 0 || !(cands[idx] & bit)) continue;
        count++;
        const r = CELL_ROW[idx];
        const c = CELL_COL[idx];
        if (rowId === -1) rowId = r;
        else if (rowId !== r) sameRow = false;
        if (colId === -1) colId = c;
        else if (colId !== c) sameCol = false;
      }
      if (count < 2) continue;
      if (sameRow && rowId !== -1) {
        const rowCells = UNITS[rowId].cells;
        for (let k = 0; k < 9; k++) {
          const idx = rowCells[k];
          if (CELL_BOX[idx] !== b && (cands[idx] & bit)) {
            cands[idx] &= ~bit;
            eliminated = true;
          }
        }
      }
      if (sameCol && colId !== -1) {
        const colCells = UNITS[9 + colId].cells;
        for (let k = 0; k < 9; k++) {
          const idx = colCells[k];
          if (CELL_BOX[idx] !== b && (cands[idx] & bit)) {
            cands[idx] &= ~bit;
            eliminated = true;
          }
        }
      }
    }
  }
  if (eliminated) return true;

  // Claiming: digit in a row/col restricted to a single box
  for (let u = 0; u < 18; u++) {
    const lineCells = UNITS[u].cells;
    for (let d = 0; d < 9; d++) {
      const bit = 1 << d;
      let boxId = -1;
      let sameBox = true;
      let count = 0;
      for (let k = 0; k < 9; k++) {
        const idx = lineCells[k];
        if (work[idx] !== 0 || !(cands[idx] & bit)) continue;
        count++;
        const b = CELL_BOX[idx];
        if (boxId === -1) boxId = b;
        else if (boxId !== b) {
          sameBox = false;
          break;
        }
      }
      if (count < 2 || !sameBox || boxId === -1) continue;
      const boxCells = UNITS[18 + boxId].cells;
      const isRow = u < 9;
      const lineIdx = isRow ? u : u - 9;
      for (let k = 0; k < 9; k++) {
        const idx = boxCells[k];
        const inLine = isRow ? CELL_ROW[idx] === lineIdx : CELL_COL[idx] === lineIdx;
        if (!inLine && (cands[idx] & bit)) {
          cands[idx] &= ~bit;
          eliminated = true;
        }
      }
    }
  }
  return eliminated;
}

function applyNakedPairs(work, cands) {
  let eliminated = false;
  for (let u = 0; u < 27; u++) {
    const cells = UNITS[u].cells;
    const biCells = [];
    for (let k = 0; k < 9; k++) {
      const idx = cells[k];
      if (work[idx] === 0 && POPCOUNT[cands[idx]] === 2) {
        biCells.push(idx);
      }
    }
    for (let i = 0; i < biCells.length; i++) {
      for (let j = i + 1; j < biCells.length; j++) {
        const a = biCells[i];
        const b = biCells[j];
        if (cands[a] === cands[b]) {
          const pairMask = cands[a];
          for (let k = 0; k < 9; k++) {
            const idx = cells[k];
            if (idx !== a && idx !== b && (cands[idx] & pairMask)) {
              cands[idx] &= ~pairMask;
              eliminated = true;
            }
          }
        }
      }
    }
  }
  return eliminated;
}

function applyHiddenPairs(work, cands) {
  let eliminated = false;
  for (let u = 0; u < 27; u++) {
    const cells = UNITS[u].cells;
    const digitPos = new Int32Array(9);
    for (let d = 0; d < 9; d++) {
      const bit = 1 << d;
      let posMask = 0;
      for (let k = 0; k < 9; k++) {
        const idx = cells[k];
        if (work[idx] === 0 && (cands[idx] & bit)) {
          posMask |= 1 << k;
        }
      }
      if (POPCOUNT[posMask] === 2) digitPos[d] = posMask;
    }
    for (let d1 = 0; d1 < 9; d1++) {
      if (!digitPos[d1]) continue;
      for (let d2 = d1 + 1; d2 < 9; d2++) {
        if (digitPos[d1] === digitPos[d2]) {
          const keepMask = (1 << d1) | (1 << d2);
          const posMask = digitPos[d1];
          for (let k = 0; k < 9; k++) {
            if (posMask & (1 << k)) {
              const idx = cells[k];
              if ((cands[idx] & ~keepMask) !== 0) {
                cands[idx] &= keepMask;
                eliminated = true;
              }
            }
          }
        }
      }
    }
  }
  return eliminated;
}

function applyNakedTriples(work, cands) {
  let eliminated = false;
  for (let u = 0; u < 27; u++) {
    const cells = UNITS[u].cells;
    const triCandidates = [];
    for (let k = 0; k < 9; k++) {
      const idx = cells[k];
      const cnt = work[idx] === 0 ? POPCOUNT[cands[idx]] : 0;
      if (cnt === 2 || cnt === 3) triCandidates.push(idx);
    }
    const n = triCandidates.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const m2 = cands[triCandidates[i]] | cands[triCandidates[j]];
        if (POPCOUNT[m2] > 3) continue;
        for (let l = j + 1; l < n; l++) {
          const m3 = m2 | cands[triCandidates[l]];
          if (POPCOUNT[m3] === 3) {
            const a = triCandidates[i];
            const b = triCandidates[j];
            const c = triCandidates[l];
            for (let k = 0; k < 9; k++) {
              const idx = cells[k];
              if (idx !== a && idx !== b && idx !== c && (cands[idx] & m3)) {
                cands[idx] &= ~m3;
                eliminated = true;
              }
            }
          }
        }
      }
    }
  }
  return eliminated;
}

function applyXWing(work, cands) {
  let eliminated = false;
  for (let d = 0; d < 9; d++) {
    const bit = 1 << d;
    // Row-based X-Wing
    const rowPairs = [];
    for (let r = 0; r < 9; r++) {
      let colsMask = 0;
      for (let c = 0; c < 9; c++) {
        const idx = r * 9 + c;
        if (work[idx] === 0 && (cands[idx] & bit)) colsMask |= 1 << c;
      }
      if (POPCOUNT[colsMask] === 2) rowPairs.push([r, colsMask]);
    }
    for (let i = 0; i < rowPairs.length; i++) {
      for (let j = i + 1; j < rowPairs.length; j++) {
        if (rowPairs[i][1] === rowPairs[j][1]) {
          const r1 = rowPairs[i][0];
          const r2 = rowPairs[j][0];
          const colsMask = rowPairs[i][1];
          for (let c = 0; c < 9; c++) {
            if (!(colsMask & (1 << c))) continue;
            for (let r = 0; r < 9; r++) {
              if (r === r1 || r === r2) continue;
              const idx = r * 9 + c;
              if (work[idx] === 0 && (cands[idx] & bit)) {
                cands[idx] &= ~bit;
                eliminated = true;
              }
            }
          }
        }
      }
    }
    if (eliminated) return true;

    // Column-based X-Wing
    const colPairs = [];
    for (let c = 0; c < 9; c++) {
      let rowsMask = 0;
      for (let r = 0; r < 9; r++) {
        const idx = r * 9 + c;
        if (work[idx] === 0 && (cands[idx] & bit)) rowsMask |= 1 << r;
      }
      if (POPCOUNT[rowsMask] === 2) colPairs.push([c, rowsMask]);
    }
    for (let i = 0; i < colPairs.length; i++) {
      for (let j = i + 1; j < colPairs.length; j++) {
        if (colPairs[i][1] === colPairs[j][1]) {
          const c1 = colPairs[i][0];
          const c2 = colPairs[j][0];
          const rowsMask = colPairs[i][1];
          for (let r = 0; r < 9; r++) {
            if (!(rowsMask & (1 << r))) continue;
            for (let c = 0; c < 9; c++) {
              if (c === c1 || c === c2) continue;
              const idx = r * 9 + c;
              if (work[idx] === 0 && (cands[idx] & bit)) {
                cands[idx] &= ~bit;
                eliminated = true;
              }
            }
          }
        }
      }
    }
    if (eliminated) return true;
  }
  return false;
}

function arePeers(a, b) {
  return a !== b && (
    CELL_ROW[a] === CELL_ROW[b] ||
    CELL_COL[a] === CELL_COL[b] ||
    CELL_BOX[a] === CELL_BOX[b]
  );
}

function applyHiddenTriples(work, cands) {
  let eliminated = false;
  for (let u = 0; u < 27; u++) {
    const cells = UNITS[u].cells;
    const digitPos = new Int32Array(9);
    const eligible = [];
    for (let d = 0; d < 9; d++) {
      const bit = 1 << d;
      let posMask = 0;
      for (let k = 0; k < 9; k++) {
        const idx = cells[k];
        if (work[idx] === 0 && (cands[idx] & bit)) {
          posMask |= 1 << k;
        }
      }
      digitPos[d] = posMask;
      const cnt = POPCOUNT[posMask];
      if (cnt >= 2 && cnt <= 3) eligible.push(d);
    }
    if (eligible.length < 3) continue;
    for (let i = 0; i < eligible.length; i++) {
      for (let j = i + 1; j < eligible.length; j++) {
        for (let k = j + 1; k < eligible.length; k++) {
          const d1 = eligible[i];
          const d2 = eligible[j];
          const d3 = eligible[k];
          const unionPos = digitPos[d1] | digitPos[d2] | digitPos[d3];
          if (POPCOUNT[unionPos] !== 3) continue;
          const keepMask = (1 << d1) | (1 << d2) | (1 << d3);
          for (let pos = 0; pos < 9; pos++) {
            if (!(unionPos & (1 << pos))) continue;
            const idx = cells[pos];
            if (cands[idx] & ~keepMask) {
              cands[idx] &= keepMask;
              eliminated = true;
            }
          }
          if (eliminated) return true;
        }
      }
    }
  }
  return false;
}

function applyXYWing(work, cands) {
  const biCells = [];
  for (let i = 0; i < 81; i++) {
    if (work[i] === 0 && POPCOUNT[cands[i]] === 2) {
      biCells.push(i);
    }
  }
  if (biCells.length < 3) return false;

  let eliminated = false;
  for (let pIdx = 0; pIdx < biCells.length; pIdx++) {
    const pivot = biCells[pIdx];
    const pMask = cands[pivot];
    const bitX = pMask & -pMask;
    const bitY = pMask ^ bitX;

    const xPincers = [];
    const yPincers = [];
    for (let wIdx = 0; wIdx < biCells.length; wIdx++) {
      const w = biCells[wIdx];
      if (!arePeers(pivot, w)) continue;
      const wMask = cands[w];
      if (wMask === pMask) continue;
      const shared = wMask & pMask;
      if (shared === bitX) xPincers.push(w);
      else if (shared === bitY) yPincers.push(w);
    }

    for (let i = 0; i < xPincers.length; i++) {
      const w1 = xPincers[i];
      const bitZ = cands[w1] ^ bitX;
      for (let j = 0; j < yPincers.length; j++) {
        const w2 = yPincers[j];
        if ((cands[w2] ^ bitY) !== bitZ) continue;
        const peers = PEERS[w1];
        for (let k = 0; k < peers.length; k++) {
          const t = peers[k];
          if (t !== pivot && t !== w2 && work[t] === 0 && (cands[t] & bitZ) && arePeers(t, w2)) {
            cands[t] &= ~bitZ;
            eliminated = true;
          }
        }
        if (eliminated) return true;
      }
    }
  }
  return false;
}

function applySwordfish(work, cands) {
  let eliminated = false;
  for (let d = 0; d < 9; d++) {
    const bit = 1 << d;

    // Row-based Swordfish
    const rows = [];
    for (let r = 0; r < 9; r++) {
      let colsMask = 0;
      for (let c = 0; c < 9; c++) {
        const idx = r * 9 + c;
        if (work[idx] === 0 && (cands[idx] & bit)) colsMask |= 1 << c;
      }
      const cnt = POPCOUNT[colsMask];
      if (cnt >= 2 && cnt <= 3) rows.push([r, colsMask]);
    }
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        for (let k = j + 1; k < rows.length; k++) {
          const unionCols = rows[i][1] | rows[j][1] | rows[k][1];
          if (POPCOUNT[unionCols] !== 3) continue;
          const r1 = rows[i][0];
          const r2 = rows[j][0];
          const r3 = rows[k][0];
          for (let c = 0; c < 9; c++) {
            if (!(unionCols & (1 << c))) continue;
            for (let r = 0; r < 9; r++) {
              if (r === r1 || r === r2 || r === r3) continue;
              const idx = r * 9 + c;
              if (work[idx] === 0 && (cands[idx] & bit)) {
                cands[idx] &= ~bit;
                eliminated = true;
              }
            }
          }
          if (eliminated) return true;
        }
      }
    }

    // Column-based Swordfish
    const cols = [];
    for (let c = 0; c < 9; c++) {
      let rowsMask = 0;
      for (let r = 0; r < 9; r++) {
        const idx = r * 9 + c;
        if (work[idx] === 0 && (cands[idx] & bit)) rowsMask |= 1 << r;
      }
      const cnt = POPCOUNT[rowsMask];
      if (cnt >= 2 && cnt <= 3) cols.push([c, rowsMask]);
    }
    for (let i = 0; i < cols.length; i++) {
      for (let j = i + 1; j < cols.length; j++) {
        for (let k = j + 1; k < cols.length; k++) {
          const unionRows = cols[i][1] | cols[j][1] | cols[k][1];
          if (POPCOUNT[unionRows] !== 3) continue;
          const c1 = cols[i][0];
          const c2 = cols[j][0];
          const c3 = cols[k][0];
          for (let r = 0; r < 9; r++) {
            if (!(unionRows & (1 << r))) continue;
            for (let c = 0; c < 9; c++) {
              if (c === c1 || c === c2 || c === c3) continue;
              const idx = r * 9 + c;
              if (work[idx] === 0 && (cands[idx] & bit)) {
                cands[idx] &= ~bit;
                eliminated = true;
              }
            }
          }
          if (eliminated) return true;
        }
      }
    }
  }
  return false;
}

export function ratePuzzle(puzzle) {
  if (!isValidBoardLike(puzzle)) {
    return {
      givens: 0,
      tier: 0,
      maxTechnique: 'invalid',
      nakedCount: 0,
      hiddenCount: 0,
      lockedCount: 0,
      pairCount: 0,
      tripleCount: 0,
      xWingCount: 0,
      unsolvedBySingles: 81,
      unsolvedByLogic: 81,
      solvedLogically: false
    };
  }

  const work = new Int32Array(81);
  let empty = 0;
  let givens = 0;
  for (let i = 0; i < 81; i++) {
    const v = puzzle[i];
    if (!isValidCellVal(v)) {
      return {
        givens: 0,
        tier: 0,
        maxTechnique: 'invalid',
        nakedCount: 0,
        hiddenCount: 0,
        lockedCount: 0,
        pairCount: 0,
        tripleCount: 0,
        xWingCount: 0,
        unsolvedBySingles: 81,
        unsolvedByLogic: 81,
        solvedLogically: false
      };
    }
    work[i] = v;
    if (v === 0) empty++;
    else givens++;
  }

  const conflicts = computeConflictMask(work);
  for (let i = 0; i < 81; i++) {
    if (conflicts[i]) {
      return {
        givens,
        tier: 0,
        maxTechnique: 'invalid',
        nakedCount: 0,
        hiddenCount: 0,
        lockedCount: 0,
        pairCount: 0,
        tripleCount: 0,
        xWingCount: 0,
        unsolvedBySingles: empty,
        unsolvedByLogic: empty,
        solvedLogically: false
      };
    }
  }

  const cands = buildCandidateMasks(work);
  let nakedCount = 0;
  let hiddenCount = 0;
  let lockedCount = 0;
  let pairCount = 0;
  let tripleCount = 0;
  let xWingCount = 0;
  let xyWingCount = 0;
  let swordfishCount = 0;
  let unsolvedBySingles = -1;

  while (empty > 0) {
    let progressed = false;

    // 1. Naked Singles
    for (let i = 0; i < 81; i++) {
      if (work[i] !== 0) continue;
      const mask = cands[i];
      if (POPCOUNT[mask] === 1) {
        assignCell(work, cands, i, mask);
        empty--;
        nakedCount++;
        progressed = true;
      }
    }
    if (progressed) continue;

    // 2. Hidden Singles
    for (let u = 0; u < 27; u++) {
      const cells = UNITS[u].cells;
      for (let d = 0; d < 9; d++) {
        const bit = 1 << d;
        let target = -1;
        let count = 0;
        for (let k = 0; k < 9; k++) {
          const idx = cells[k];
          if (work[idx] !== 0) continue;
          if (cands[idx] & bit) {
            target = idx;
            count++;
            if (count > 1) break;
          }
        }
        if (count === 1 && target !== -1) {
          assignCell(work, cands, target, bit);
          empty--;
          hiddenCount++;
          progressed = true;
          break;
        }
      }
      if (progressed) break;
    }
    if (progressed) continue;

    if (unsolvedBySingles === -1) unsolvedBySingles = empty;

    // 3. Locked Candidates (Pointing / Claiming)
    if (applyLockedCandidates(work, cands)) {
      lockedCount++;
      continue;
    }

    // 4. Naked Pairs
    if (applyNakedPairs(work, cands)) {
      pairCount++;
      continue;
    }

    // 5. Hidden Pairs
    if (applyHiddenPairs(work, cands)) {
      pairCount++;
      continue;
    }

    // 6. Naked Triples
    if (applyNakedTriples(work, cands)) {
      tripleCount++;
      continue;
    }

    // 7. Hidden Triples
    if (applyHiddenTriples(work, cands)) {
      tripleCount++;
      continue;
    }

    // 8. X-Wing
    if (applyXWing(work, cands)) {
      xWingCount++;
      continue;
    }

    // 9. XY-Wing
    if (applyXYWing(work, cands)) {
      xyWingCount++;
      continue;
    }

    // 10. Swordfish
    if (applySwordfish(work, cands)) {
      swordfishCount++;
      continue;
    }

    break;
  }

  if (unsolvedBySingles === -1) unsolvedBySingles = empty;

  let tier = 1;
  let maxTechnique = 'naked-single';
  if (empty > 0) {
    tier = 4;
    maxTechnique = 'advanced';
  } else if (swordfishCount > 0) {
    tier = 4;
    maxTechnique = 'swordfish';
  } else if (xyWingCount > 0) {
    tier = 4;
    maxTechnique = 'xy-wing';
  } else if (xWingCount > 0) {
    tier = 4;
    maxTechnique = 'x-wing';
  } else if (tripleCount > 0) {
    tier = 4;
    maxTechnique = 'triple';
  } else if (pairCount > 0) {
    tier = 3;
    maxTechnique = 'pairs';
  } else if (lockedCount > 0) {
    tier = 3;
    maxTechnique = 'locked-candidates';
  } else if (hiddenCount > 0) {
    tier = 2;
    maxTechnique = 'hidden-single';
  }

  return {
    givens,
    tier,
    maxTechnique,
    nakedCount,
    hiddenCount,
    lockedCount,
    pairCount,
    tripleCount,
    xWingCount,
    xyWingCount,
    swordfishCount,
    unsolvedBySingles,
    unsolvedByLogic: empty,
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

  // Preserve 180-degree symmetry on Easy/Medium/Daily; allow final asymmetric digs on Hard/Expert
  const symSlack = targetGivens <= 27 ? 0 : 2;
  if (givens > targetGivens + symSlack) {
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

function scoreCandidateForMode(mode, rating, targetGivens) {
  const cluePenalty = Math.abs(rating.givens - targetGivens) * 8;
  const tier4Count = rating.tripleCount + rating.xWingCount + (rating.xyWingCount || 0) + (rating.swordfishCount || 0);
  const advancedCount = rating.lockedCount + rating.pairCount + tier4Count;

  if (mode === 'easy') {
    if (rating.tier === 1) return 300 - cluePenalty;
    if (rating.tier === 2 && rating.hiddenCount <= 4) return 200 - rating.hiddenCount * 10 - cluePenalty;
    return 100 - rating.tier * 30 - cluePenalty;
  }

  if (mode === 'medium') {
    if (rating.tier === 2 && rating.hiddenCount >= 4) return 340 + Math.min(rating.hiddenCount, 14) * 4 - cluePenalty;
    if (rating.tier === 2 && rating.hiddenCount >= 1) return 280 + rating.hiddenCount * 6 - cluePenalty;
    if (rating.tier === 3 && rating.solvedLogically && advancedCount <= 1) return 210 - cluePenalty;
    return 120 - Math.abs(rating.tier - 2) * 50 - cluePenalty;
  }

  if (mode === 'daily') {
    if ((rating.tier === 2 || rating.tier === 3) && rating.solvedLogically && rating.hiddenCount >= 4) {
      return 340 + Math.min(rating.hiddenCount, 10) * 3 + advancedCount * 12 - cluePenalty;
    }
    if ((rating.tier === 2 || rating.tier === 3) && rating.solvedLogically) {
      return 290 + rating.hiddenCount * 4 - cluePenalty;
    }
    return 140 - cluePenalty;
  }

  if (mode === 'hard') {
    if (rating.tier === 3 && rating.solvedLogically) {
      return 420 + advancedCount * 15 + Math.min(rating.hiddenCount, 10) * 2 - cluePenalty;
    }
    if (rating.tier === 4 && rating.solvedLogically) {
      return 310 - cluePenalty;
    }
    if (rating.tier === 2 && rating.hiddenCount >= 6) {
      return 240 + Math.min(rating.hiddenCount, 15) * 2 - cluePenalty;
    }
    return 120 - cluePenalty;
  }

  // expert: strictly prefer logically solvable Tier 4 (Triples, X-Wing, XY-Wing, Swordfish)
  if (rating.tier === 4 && rating.solvedLogically) {
    return 520 + tier4Count * 30 + advancedCount * 10 - cluePenalty;
  }
  if (rating.tier === 3 && rating.solvedLogically && rating.pairCount >= 2) {
    return 410 + rating.pairCount * 22 + advancedCount * 10 - cluePenalty;
  }
  if (rating.tier === 3 && rating.solvedLogically) {
    return 350 + rating.pairCount * 20 + advancedCount * 12 - cluePenalty;
  }
  if (rating.tier === 4) {
    return 300 - Math.min(rating.unsolvedByLogic, 20) * 4 - cluePenalty;
  }
  return 160 + rating.tier * 40 - cluePenalty;
}

export function generatePuzzle(difficulty = 'easy', options = {}) {
  const mode = DIFF_KEYS.includes(difficulty) ? difficulty : 'easy';
  const opts = options && typeof options === 'object' ? options : {};
  const targetGivens = TARGET_GIVENS[mode];

  const isDeterministic = (typeof opts.seed === 'number' && Number.isFinite(opts.seed)) || mode === 'daily';
  let seed;
  if (typeof opts.seed === 'number' && Number.isFinite(opts.seed)) {
    seed = opts.seed >>> 0;
  } else if (mode === 'daily') {
    const rawKey = typeof opts.dateKey === 'string' ? opts.dateKey.trim() : '';
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(rawKey) ? rawKey : getDailyDateKey();
    seed = hashDateKey(dateKey);
  } else {
    seed = (Date.now() ^ Math.floor(Math.random() * 0x100000000)) >>> 0;
  }

  const rng = createRNG(seed);
  const maxAttemptsMap = { easy: 6, medium: 24, daily: 20, hard: 48, expert: 80 };
  const maxAttempts = maxAttemptsMap[mode];
  const deadline = isDeterministic ? Infinity : Date.now() + 120;
  let best = null;
  let bestScore = -Infinity;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt >= 4 && Date.now() >= deadline) break;
    const solution = generateFullSolution(rng);
    const puzzle = digOnce(solution, targetGivens, rng);
    const rating = ratePuzzle(puzzle);
    const score = scoreCandidateForMode(mode, rating, targetGivens);

    if (score > bestScore) {
      bestScore = score;
      best = { puzzle, solution, rating };
    }

    if (mode === 'easy' && rating.tier === 1) break;
    if (mode === 'medium' && rating.tier === 2 && rating.hiddenCount >= 4) break;
    if (mode === 'daily' && rating.tier >= 2 && rating.tier <= 3 && rating.solvedLogically && rating.hiddenCount >= 4) break;
    if (mode === 'hard' && rating.tier === 3 && rating.solvedLogically) break;
    if (mode === 'expert' && rating.tier === 4 && rating.solvedLogically) break;
  }

  return best;
}

export function computeConflictMask(board) {
  const conflicts = new Uint8Array(81);
  if (!isValidBoardLike(board)) return conflicts;

  const rowCounts = new Uint8Array(81);
  const colCounts = new Uint8Array(81);
  const boxCounts = new Uint8Array(81);

  for (let i = 0; i < 81; i++) {
    const v = board[i];
    if (isValidDigit(v)) {
      const d = v - 1;
      rowCounts[CELL_ROW[i] * 9 + d]++;
      colCounts[CELL_COL[i] * 9 + d]++;
      boxCounts[CELL_BOX[i] * 9 + d]++;
    }
  }

  for (let i = 0; i < 81; i++) {
    const v = board[i];
    if (isValidDigit(v)) {
      const d = v - 1;
      if (
        rowCounts[CELL_ROW[i] * 9 + d] > 1 ||
        colCounts[CELL_COL[i] * 9 + d] > 1 ||
        boxCounts[CELL_BOX[i] * 9 + d] > 1
      ) {
        conflicts[i] = 1;
      }
    }
  }
  return conflicts;
}

export function hasConflict(board, idx, digit) {
  if (!isValidBoardLike(board) || !Number.isInteger(idx) || idx < 0 || idx >= 81 || !isValidDigit(digit)) {
    return false;
  }
  const peers = PEERS[idx];
  for (let i = 0; i < peers.length; i++) {
    if (board[peers[i]] === digit) return true;
  }
  return false;
}

export function getValidCandidatesMask(board, idx) {
  if (!isValidBoardLike(board) || !Number.isInteger(idx) || idx < 0 || idx >= 81) return 0;
  if (board[idx] !== 0) return 0;
  let used = 0;
  const peers = PEERS[idx];
  for (let i = 0; i < peers.length; i++) {
    const v = board[peers[i]];
    if (isValidDigit(v)) {
      used |= 1 << (v - 1);
    }
  }
  return ALL_MASK & ~used;
}

export function findSmartHint(board, solution, selectedIdx = -1) {
  if (!isValidBoardLike(board) || !isValidBoardLike(solution)) return null;
  const safeSel = Number.isInteger(selectedIdx) && selectedIdx >= 0 && selectedIdx < 81 ? selectedIdx : -1;

  if (safeSel >= 0 && board[safeSel] !== 0 && board[safeSel] !== solution[safeSel]) {
    const r = CELL_ROW[safeSel] + 1;
    const c = CELL_COL[safeSel] + 1;
    return {
      kind: 'fix',
      technique: 'Error Correction',
      idx: safeSel,
      digit: solution[safeSel],
      unitCells: [safeSel],
      clueMessage: `Check Row ${r}, Col ${c}: ${board[safeSel]} doesn't fit here. Tap Hint again to fix it.`,
      message: `Hint: Row ${r}, Col ${c} should be ${solution[safeSel]} (replaced incorrect ${board[safeSel]}).`
    };
  }
  for (let i = 0; i < 81; i++) {
    if (board[i] !== 0 && board[i] !== solution[i]) {
      const r = CELL_ROW[i] + 1;
      const c = CELL_COL[i] + 1;
      return {
        kind: 'fix',
        technique: 'Error Correction',
        idx: i,
        digit: solution[i],
        unitCells: [i],
        clueMessage: `Check Row ${r}, Col ${c}: ${board[i]} doesn't fit here. Tap Hint again to fix it.`,
        message: `Hint: Row ${r}, Col ${c} should be ${solution[i]} (replaced incorrect ${board[i]}).`
      };
    }
  }

  // 1. Naked Single
  for (let i = 0; i < 81; i++) {
    if (board[i] !== 0) continue;
    const mask = getValidCandidatesMask(board, i);
    if (POPCOUNT[mask] === 1) {
      const digit = bitToDigit(mask);
      const r = CELL_ROW[i] + 1;
      const c = CELL_COL[i] + 1;
      return {
        kind: 'naked-single',
        technique: 'Naked Single',
        idx: i,
        digit,
        unitCells: Array.from(PEERS[i]),
        clueMessage: `Naked Single: Look at Row ${r}, Col ${c} — all other digits are blocked by its peers. Tap Hint again to place it.`,
        message: `Smart Hint (Naked Single): Row ${r}, Col ${c} has only one possible digit — ${digit}.`
      };
    }
  }

  // 2. Hidden Single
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
          technique: 'Hidden Single',
          idx: target,
          digit: d,
          unitCells: Array.from(unit.cells),
          clueMessage: `Hidden Single: Look closely at ${unit.type} ${unit.number} — one digit has only a single valid spot. Tap Hint again to place it.`,
          message: `Smart Hint (Hidden Single): In ${unit.type} ${unit.number}, ${d} can only go in Row ${r}, Col ${c}.`
        };
      }
    }
  }

  // 3. Iterative logical eliminations (Locked Candidates, Pairs, Triples, X-Wing) -> Naked/Hidden Single
  const work = new Int32Array(81);
  for (let i = 0; i < 81; i++) work[i] = board[i];
  const cands = buildCandidateMasks(work);
  const techniques = [
    { kind: 'locked-candidates', name: 'Locked Candidates', fn: applyLockedCandidates },
    { kind: 'naked-pair', name: 'Naked Pair', fn: applyNakedPairs },
    { kind: 'hidden-pair', name: 'Hidden Pair', fn: applyHiddenPairs },
    { kind: 'naked-triple', name: 'Naked Triple', fn: applyNakedTriples },
    { kind: 'hidden-triple', name: 'Hidden Triple', fn: applyHiddenTriples },
    { kind: 'x-wing', name: 'X-Wing', fn: applyXWing },
    { kind: 'xy-wing', name: 'XY-Wing', fn: applyXYWing },
    { kind: 'swordfish', name: 'Swordfish', fn: applySwordfish }
  ];

  let firstTech = null;
  for (let pass = 0; pass < 12; pass++) {
    let eliminated = false;
    for (let t = 0; t < techniques.length; t++) {
      if (techniques[t].fn(work, cands)) {
        if (!firstTech) firstTech = techniques[t];
        eliminated = true;
        break;
      }
    }
    if (!eliminated) break;

    // Check for a newly forced Naked Single
    for (let i = 0; i < 81; i++) {
      if (work[i] === 0 && POPCOUNT[cands[i]] === 1) {
        const digit = bitToDigit(cands[i]);
        const r = CELL_ROW[i] + 1;
        const c = CELL_COL[i] + 1;
        return {
          kind: firstTech.kind,
          technique: firstTech.name,
          idx: i,
          digit,
          unitCells: Array.from(PEERS[i]),
          clueMessage: `${firstTech.name}: Candidate eliminations narrow Row ${r}, Col ${c} to one digit. Tap Hint again to place it.`,
          message: `Smart Hint (${firstTech.name}): After candidate elimination, Row ${r}, Col ${c} must be ${digit}.`
        };
      }
    }

    // Check for a newly forced Hidden Single across all 27 units
    for (let u = 0; u < 27; u++) {
      const unit = UNITS[u];
      for (let d = 1; d <= 9; d++) {
        const bit = 1 << (d - 1);
        let placed = false;
        let target = -1;
        let count = 0;
        for (let k = 0; k < 9; k++) {
          const idx = unit.cells[k];
          if (work[idx] === d) {
            placed = true;
            break;
          }
          if (work[idx] === 0 && (cands[idx] & bit)) {
            target = idx;
            count++;
            if (count > 1) break;
          }
        }
        if (!placed && count === 1 && target !== -1) {
          const r = CELL_ROW[target] + 1;
          const c = CELL_COL[target] + 1;
          return {
            kind: firstTech.kind,
            technique: firstTech.name,
            idx: target,
            digit: d,
            unitCells: Array.from(unit.cells),
            clueMessage: `${firstTech.name}: Candidate eliminations leave only one spot in ${unit.type} ${unit.number} (Row ${r}, Col ${c}). Tap Hint again to place it.`,
            message: `Smart Hint (${firstTech.name}): In ${unit.type} ${unit.number}, ${d} can only go in Row ${r}, Col ${c}.`
          };
        }
      }
    }
  }

  // 4. Direct Reveal Fallback (plain loop supports non-Array array-likes)
  let targetIdx = (safeSel >= 0 && board[safeSel] === 0) ? safeSel : -1;
  if (targetIdx === -1) {
    for (let i = 0; i < 81; i++) {
      if (board[i] === 0) {
        targetIdx = i;
        break;
      }
    }
  }

  if (targetIdx === -1) return null;
  const r = CELL_ROW[targetIdx] + 1;
  const c = CELL_COL[targetIdx] + 1;
  return {
    kind: 'reveal',
    technique: 'Direct Reveal',
    idx: targetIdx,
    digit: solution[targetIdx],
    unitCells: [targetIdx],
    clueMessage: `Advanced Step: Focus on Row ${r}, Col ${c}. Tap Hint again to reveal its digit.`,
    message: `Reveal: Placed ${solution[targetIdx]} at Row ${r}, Col ${c}.`
  };
}
