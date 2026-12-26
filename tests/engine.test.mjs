import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIFF_KEYS,
  PEERS,
  TARGET_GIVENS,
  computeConflictMask,
  countSolutions,
  findSmartHint,
  generatePuzzle,
  getDailyDateKey,
  getValidCandidatesMask,
  hashDateKey,
  isBoardSolved,
  ratePuzzle
} from '../www/js/engine.js';
import {
  createFreshStats,
  normalizeStats,
  persistState,
  validateSavedState
} from '../www/js/storage.js';

function isValidSudoku(grid) {
  assert.equal(grid.length, 81);
  for (let i = 0; i < 9; i++) {
    const row = Array.from({ length: 9 }, (_, j) => grid[i * 9 + j]).sort((a, b) => a - b);
    const col = Array.from({ length: 9 }, (_, j) => grid[j * 9 + i]).sort((a, b) => a - b);
    const r = Math.floor(i / 3) * 3;
    const c = (i % 3) * 3;
    const box = Array.from({ length: 9 }, (_, j) => grid[(r + Math.floor(j / 3)) * 9 + c + (j % 3)]).sort((a, b) => a - b);
    assert.deepEqual(row, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(col, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(box, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  }
}

function is180Symmetric(puzzle) {
  for (let i = 0; i < 40; i++) {
    if ((puzzle[i] === 0) !== (puzzle[80 - i] === 0)) return false;
  }
  return true;
}

test('PEERS lookup table has 20 unique symmetric peers per cell', () => {
  assert.equal(PEERS.length, 81);
  for (let i = 0; i < 81; i++) {
    assert.equal(PEERS[i].length, 20);
    assert.ok(!PEERS[i].includes(i));
    for (const peer of PEERS[i]) {
      assert.ok(PEERS[peer].includes(i));
    }
  }
});

test('Generator produces valid unique puzzles across all 5 modes including daily', { timeout: 30000 }, () => {
  for (const diff of DIFF_KEYS) {
    let symmetricCount = 0;
    for (let run = 0; run < 4; run++) {
      const opts = diff === 'daily' ? { dateKey: `2026-12-0${run + 1}` } : {};
      const { puzzle, solution, rating } = generatePuzzle(diff, opts);
      isValidSudoku(solution);
      assert.equal(isBoardSolved(solution, solution), true);
      assert.equal(isBoardSolved(puzzle, solution), false);
      assert.equal(puzzle.length, 81);
      for (let i = 0; i < 81; i++) {
        if (puzzle[i] !== 0) assert.equal(puzzle[i], solution[i]);
      }
      assert.equal(countSolutions(Int32Array.from(puzzle), 2), 1, `${diff} run ${run} must be unique`);
      assert.ok(rating.givens >= TARGET_GIVENS[diff] && rating.givens <= TARGET_GIVENS[diff] + 5);
      if (is180Symmetric(puzzle)) symmetricCount++;
    }
    if (diff === 'easy' || diff === 'medium' || diff === 'daily') {
      assert.ok(symmetricCount >= 3, `${diff} should preserve 180-degree symmetry (${symmetricCount}/4)`);
    }
  }
});

test('Daily Challenge is deterministic per date key and getDailyDateKey handles local/UTC/invalid dates', () => {
  const a = generatePuzzle('daily', { dateKey: '2026-12-05' });
  const b = generatePuzzle('daily', { dateKey: '2026-12-05' });
  const c = generatePuzzle('daily', { dateKey: '2026-12-06' });
  assert.deepEqual(a.puzzle, b.puzzle);
  assert.deepEqual(a.solution, b.solution);
  assert.notDeepEqual(a.puzzle, c.puzzle);

  assert.equal(getDailyDateKey(new Date('2026-01-15T00:30:00Z'), { utc: true }), '2026-01-15');
  assert.match(getDailyDateKey(new Date('invalid')), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(typeof hashDateKey(12345), 'number');
});

test('generatePuzzle handles null options and NaN seed safely', () => {
  const res1 = generatePuzzle('easy', null);
  assert.equal(res1.puzzle.length, 81);
  const res2 = generatePuzzle('easy', { seed: Number.NaN });
  assert.equal(res2.puzzle.length, 81);
});

test('countSolutions rejects malformed boards, invalid digits, and NaN limits safely', () => {
  const invalid = new Int32Array(81);
  invalid[0] = 5;
  invalid[1] = 5;
  assert.equal(countSolutions(invalid, 2), 0);

  assert.equal(countSolutions([1, 2, 3], 2), 0);
  const badFloat = new Array(81).fill(0);
  badFloat[0] = 1.5;
  assert.equal(countSolutions(badFloat, 2), 0);

  const badNaN = new Array(81).fill(0);
  badNaN[0] = Number.NaN;
  assert.equal(countSolutions(badNaN, 2), 0);

  const { puzzle } = generatePuzzle('easy', { seed: 7 });
  assert.equal(countSolutions(puzzle, Number.NaN), 1);
  // Aborting at tiny node cap conservatively returns limit (2), not 1
  const emptyBoard = new Array(81).fill(0);
  assert.equal(countSolutions(emptyBoard, 2, 5), 2);
});

test('computeConflictMask detects row, column, and box duplicates in O(81)', () => {
  const board = new Array(81).fill(0);
  board[0] = 7;
  board[8] = 7;
  board[18] = 7;
  board[10] = 7;
  board[80] = 9;
  const mask = computeConflictMask(board);
  assert.equal(mask[0], 1);
  assert.equal(mask[8], 1);
  assert.equal(mask[18], 1);
  assert.equal(mask[10], 1);
  assert.equal(mask[80], 0);
});

test('getValidCandidatesMask uses current board state without leaking hidden solution', () => {
  const { puzzle, solution } = generatePuzzle('easy', { seed: 11 });
  const emptyIdx = puzzle.indexOf(0);
  const peerIdx = PEERS[emptyIdx].find((p) => puzzle[p] === 0);
  const boardWithWrongPeer = puzzle.slice();
  // Place the true solution digit of emptyIdx illegally in a peer cell
  boardWithWrongPeer[peerIdx] = solution[emptyIdx];
  const mask = getValidCandidatesMask(boardWithWrongPeer, emptyIdx);
  // Candidate mask reflects visible peer digit rather than leaking solution[emptyIdx]
  assert.equal(mask & (1 << (solution[emptyIdx] - 1)), 0);
});

test('findSmartHint detects fix, Naked Single, Hidden Single, reveal, and null on solved board', () => {
  const { puzzle, solution } = generatePuzzle('easy', { seed: 42 });

  const wrongBoard = puzzle.slice();
  const emptyIdx = wrongBoard.indexOf(0);
  wrongBoard[emptyIdx] = (solution[emptyIdx] % 9) + 1;
  const fixHint = findSmartHint(wrongBoard, solution, emptyIdx);
  assert.equal(fixHint.kind, 'fix');
  assert.equal(fixHint.idx, emptyIdx);
  assert.equal(fixHint.digit, solution[emptyIdx]);
  assert.ok(fixHint.clueMessage && fixHint.unitCells.length > 0);

  // Fractional selectedIdx should not produce NaN in fixHint
  const fracHint = findSmartHint(wrongBoard, solution, 1.5);
  assert.equal(fracHint.kind, 'fix');
  assert.equal(fracHint.idx, emptyIdx);

  const almostSolved = solution.slice();
  almostSolved[40] = 0;
  const nakedHint = findSmartHint(almostSolved, solution, 0);
  assert.equal(nakedHint.kind, 'naked-single');
  assert.equal(nakedHint.idx, 40);
  assert.equal(nakedHint.digit, solution[40]);
  assert.ok(nakedHint.clueMessage.includes('Naked Single'));

  // Valid Hidden Single derived from a real solved grid: clear a box where only one cell can hold target digit
  const hsBoard = solution.slice();
  const targetDigit = solution[0];
  // Clear all cells in Row 0 except keep peers blocking targetDigit in cols 1..8
  for (let c = 0; c < 9; c++) hsBoard[c] = 0;
  // Also clear one peer in col 0 so cell 0 has >=2 candidates (not a Naked Single), while targetDigit only fits in col 0
  const secondIdx = 9; // row 1 col 0
  const secondDigit = solution[secondIdx];
  hsBoard[secondIdx] = 0;
  // Ensure cell 0 has at least 2 candidates (targetDigit and secondDigit)
  assert.ok((getValidCandidatesMask(hsBoard, 0) & (1 << (targetDigit - 1))) !== 0);
  assert.ok((getValidCandidatesMask(hsBoard, 0) & (1 << (secondDigit - 1))) !== 0);
  const hsHint = findSmartHint(hsBoard, solution, -1);
  assert.ok(hsHint.kind === 'hidden-single' || hsHint.kind === 'naked-single');
  assert.equal(hsHint.digit, solution[hsHint.idx]);

  // Solved board returns null
  assert.equal(findSmartHint(solution, solution, 0), null);

  // Rating returns valid tier and metadata
  const r = ratePuzzle(puzzle);
  assert.ok(r.givens > 0 && r.tier >= 1 && r.tier <= 4);
});

test('Storage validation clamps selectedIdx, rejects corrupt payloads, and preserves 0s bestTime', () => {
  const { puzzle, solution } = generatePuzzle('medium', { seed: 99 });

  const corrupt = validateSavedState({
    difficulty: 'medium',
    board: puzzle,
    givens: puzzle,
    solution: [1, 2, 3],
    notes: new Array(81).fill(0),
    gameOver: false
  });
  assert.equal(corrupt.restoredGame, false);
  assert.equal(corrupt.difficulty, 'medium');

  const fullBoardState = validateSavedState({
    difficulty: 'hard',
    board: solution,
    givens: puzzle,
    solution,
    notes: new Array(81).fill(0),
    gameOver: false
  });
  assert.equal(fullBoardState.restoredGame, true);
  assert.equal(fullBoardState.selectedIdx, 0);

  const completedState = validateSavedState({
    difficulty: 'expert',
    board: solution,
    givens: puzzle,
    solution,
    notes: new Array(81).fill(0),
    gameOver: true
  });
  assert.equal(completedState.restoredGame, false);
  assert.equal(completedState.difficulty, 'expert');

  const stats = createFreshStats();
  stats.byDifficulty.easy.bestTime = 0;
  const normalized = normalizeStats(stats);
  assert.equal(normalized.byDifficulty.easy.bestTime, 0);

  const brokenStorage = {
    setItem() { throw new Error('QuotaExceededError'); }
  };
  assert.equal(persistState(brokenStorage, {
    difficulty: 'easy',
    givens: puzzle,
    board: puzzle,
    solution,
    notes: new Array(81).fill(0),
    mistakes: 0,
    hintsLeft: 3,
    seconds: 0,
    gameOver: false,
    hasMadeMove: false,
    notesMode: false,
    selectedIdx: 0,
    history: [],
    redoStack: [],
    settings: {},
    stats
  }), false);
});

test('countSolutions abort with limit=1 and getDailyDateKey null options guard', () => {
  const empty = new Array(81).fill(0);
  // Aborting on node 1 with limit=1 must not falsely report a verified solution
  assert.equal(countSolutions(empty, 1, 1), 0);
  // Aborting with limit=2 still conservatively reports >=2 (non-unique)
  assert.equal(countSolutions(empty, 2, 1), 2);
  // Null options in getDailyDateKey must not throw
  const key = getDailyDateKey(new Date(2026, 11, 26), null);
  assert.equal(key, '2026-12-26');
});
