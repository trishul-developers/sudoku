import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PEERS,
  TARGET_GIVENS,
  computeConflictMask,
  countSolutions,
  findSmartHint,
  generatePuzzle,
  getValidCandidatesMask,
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

test('Generator produces valid unique puzzles across all modes (5 runs each)', { timeout: 30000 }, () => {
  for (const diff of ['easy', 'medium', 'hard', 'expert']) {
    let symmetricCount = 0;
    for (let run = 0; run < 5; run++) {
      const { puzzle, solution, rating } = generatePuzzle(diff);
      isValidSudoku(solution);
      assert.equal(puzzle.length, 81);
      for (let i = 0; i < 81; i++) {
        if (puzzle[i] !== 0) assert.equal(puzzle[i], solution[i]);
      }
      assert.equal(countSolutions(Int32Array.from(puzzle), 2), 1, `${diff} run ${run} must be unique`);
      assert.ok(rating.givens >= TARGET_GIVENS[diff] && rating.givens <= TARGET_GIVENS[diff] + 5);
      if (is180Symmetric(puzzle)) symmetricCount++;
    }
    if (diff === 'easy' || diff === 'medium') {
      assert.ok(symmetricCount >= 4, `${diff} should preserve 180-degree symmetry (${symmetricCount}/5)`);
    }
  }
});

test('Daily Challenge is deterministic per UTC date and varies across dates', () => {
  const a = generatePuzzle('daily', { dateKey: '2026-12-05' });
  const b = generatePuzzle('daily', { dateKey: '2026-12-05' });
  const c = generatePuzzle('daily', { dateKey: '2026-12-06' });
  assert.deepEqual(a.puzzle, b.puzzle);
  assert.deepEqual(a.solution, b.solution);
  assert.notDeepEqual(a.puzzle, c.puzzle);
});

test('Invalid Sudoku board is rejected by countSolutions', () => {
  const invalid = new Int32Array(81);
  invalid[0] = 5;
  invalid[1] = 5;
  assert.equal(countSolutions(invalid, 2), 0);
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

test('getValidCandidatesMask never leaks solution when board contains wrong digits', () => {
  const board = new Array(81).fill(0);
  board[1] = 5;
  const mask = getValidCandidatesMask(board, 0);
  assert.equal(mask & (1 << 4), 0);
  assert.notEqual(mask & (1 << 0), 0);
});

test('findSmartHint detects fix, Naked Single, and Hidden Single', () => {
  const { puzzle, solution } = generatePuzzle('easy', { seed: 42 });

  const wrongBoard = puzzle.slice();
  const emptyIdx = wrongBoard.indexOf(0);
  wrongBoard[emptyIdx] = (solution[emptyIdx] % 9) + 1;
  const fixHint = findSmartHint(wrongBoard, solution, emptyIdx);
  assert.equal(fixHint.kind, 'fix');
  assert.equal(fixHint.idx, emptyIdx);
  assert.equal(fixHint.digit, solution[emptyIdx]);

  const almostSolved = solution.slice();
  almostSolved[40] = 0;
  const nakedHint = findSmartHint(almostSolved, solution, 0);
  assert.equal(nakedHint.kind, 'naked-single');
  assert.equal(nakedHint.idx, 40);
  assert.equal(nakedHint.digit, solution[40]);

  const hsBoard = new Array(81).fill(0);
  hsBoard[1] = 1; hsBoard[2] = 2; hsBoard[3] = 3; hsBoard[4] = 4; hsBoard[5] = 5; hsBoard[6] = 6;
  hsBoard[16] = 9;
  hsBoard[26] = 9;
  const hsSolution = hsBoard.slice();
  hsSolution[0] = 9;
  const hsHint = findSmartHint(hsBoard, hsSolution, -1);
  assert.equal(hsHint.kind, 'hidden-single');
  assert.equal(hsHint.idx, 0);
  assert.equal(hsHint.digit, 9);
  assert.ok(ratePuzzle(puzzle).givens > 0);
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
