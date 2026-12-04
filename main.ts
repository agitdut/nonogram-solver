// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// Approach: exact line solving by dynamic programming, iterated to a fixed
// point over rows and columns, plus depth-first search with backtracking when
// propagation stalls. The puzzles in this bounty are drawn so line solving
// alone cannot finish them, so the search is what beats the house baseline
// (line solving plus at most 100 shallow, non-nested guesses). Probing
// (trying both values of a cell with propagation) was measured on the
// practice set and dropped: on these puzzles it forces almost nothing while
// costing more than the branching it saves; plain DFS solves them instead.
//
// Determinism: the program never reads the wall clock, never uses randomness
// and never reads the environment as a source of variation. Search is cut
// off by a deterministic work budget (counted search nodes), never by time,
// so two executions on the same set write the same bytes.
//
// Usage (same as the kit starter):
//   MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
// In the grader sandbox the input lives at /input and the output at /output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

/**
 * The only budget is counted work: search nodes plus the cell-operations
 * of every line analysis. No clock is ever read, so two executions on the
 * same set write the same bytes. When the budget runs out the solver stops
 * searching and answers every remaining instance with its best-effort grid
 * (still in the stated format, so the entry keeps its gate).
 */
const NODE_LIMIT = Number(process.env.NG_NODE_LIMIT ?? 100000);
const WORK_LIMIT = Number(process.env.NG_WORK_LIMIT ?? 15000000);
const CAP = 1000000;

let nodes = 0;
let work = 0;
let aborted = false;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

interface LineResult {
  feasible: boolean;
  /** Forced value per cell: 0 unknown, 1 filled, 2 empty. */
  forced: Int8Array;
  /** Estimated probability the cell is filled, from capped placement counts. */
  fillProb: Float64Array;
  /** Capped number of placements consistent with what is known. */
  placements: number;
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n').filter((l) => l.length > 0);
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (s: string): number[] => (s === '0' ? [] : s.split(' ').map(Number));
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let r = 0; r < height!; r++) rows.push(clue(lines[1 + r]!));
  for (let c = 0; c < width!; c++) cols.push(clue(lines[1 + height! + c]!));
  return { width: width!, height: height!, rows, cols };
}

// Scratch buffers for analyzeLine, reused across calls: the line DP is the
// hot loop, and allocating its tables per call dominated the runtime.
// Single-threaded and never re-entered, so sharing them is safe. Sized for
// lines far longer than the bounty tiers (at most 70 a side).
const SW = 204;
const SM = 104;
const sF = new Uint8Array(SM * SW);
const sB = new Uint8Array(SM * SW);
const sF2 = new Uint8Array(SM * SW);
const sB2 = new Uint8Array(SM * SW);
const sFc = new Float64Array(SM * SW);
const sBc = new Float64Array(SM * SW);
const sF2c = new Float64Array(SM * SW);
const sB2c = new Float64Array(SM * SW);
const sExt = new Int8Array(SW);
const sBad = new Int32Array(SW + 1);

/**
 * Exact analysis of one line. `known` holds the current cell values
 * (0 unknown, 1 filled, 2 empty). A sentinel empty cell is appended so the
 * last block may end on the line's last cell.
 *
 * F[j][i]: the first j blocks fit inside the first i cells with cell i-1
 * empty. B[j][i]: blocks j.. fit inside cells [i, n+1) with cell i empty.
 * F2/B2 are the same tables without the trailing-empty condition; the
 * can-empty split needs them (a placement with cell p empty puts its first
 * j blocks in [0, p), where block j-1 may end exactly on p-1, and its
 * remaining blocks in [p+1, n+1) without requiring cell p+1 empty).
 * A cell is forced when only one of filled/empty appears in any placement
 * consistent with what is known.
 */
function analyzeLine(known: Int8Array, blocks: number[]): LineResult {
  const n = known.length;
  const m = blocks.length;
  work += (m + 1) * (n + 2);
  if (work > WORK_LIMIT) aborted = true;
  const W = n + 1;
  for (let i = 0; i < n; i++) sExt[i] = known[i]!;
  sExt[n] = EMPTY;
  sBad[0] = 0;
  for (let i = 0; i < W; i++) sBad[i + 1] = sBad[i]! + (sExt[i] === EMPTY ? 1 : 0);
  const clean = (s: number, e: number): boolean => sBad[e]! - sBad[s]! === 0;

  // Boundary cells the loops never write: zero them, then set the bases.
  for (let j = 0; j <= m; j++) {
    sF[j * SW] = 0;
    sFc[j * SW] = 0;
    sF2[j * SW] = 0;
    sF2c[j * SW] = 0;
    sB[j * SW + W] = 0;
    sBc[j * SW + W] = 0;
    sB2[j * SW + W] = 0;
    sB2c[j * SW + W] = 0;
  }
  sF[0] = 1;
  sFc[0] = 1;
  sF2[0] = 1;
  sF2c[0] = 1;
  sB[m * SW + W] = 1;
  sBc[m * SW + W] = 1;
  sB2[m * SW + W] = 1;
  sB2c[m * SW + W] = 1;

  for (let i = 1; i <= W; i++) {
    const v = sF[i - 1] && sExt[i - 1] !== FILLED ? 1 : 0;
    sF[i] = v;
    sFc[i] = v ? sFc[i - 1]! : 0;
  }
  for (let j = 1; j <= m; j++) {
    const b = blocks[j - 1]!;
    const row = j * SW;
    const prow = (j - 1) * SW;
    for (let i = 1; i <= W; i++) {
      let ok = 0;
      let cnt = 0;
      if (sF[row + i - 1] && sExt[i - 1] !== FILLED) {
        ok = 1;
        cnt += sFc[row + i - 1]!;
      }
      const s = i - 1 - b;
      if (s >= 0 && sExt[i - 1] !== FILLED && sF[prow + s] && clean(s, s + b)) {
        ok = 1;
        cnt += sFc[prow + s]!;
      }
      sF[row + i] = ok;
      sFc[row + i] = cnt > CAP ? CAP : cnt;
    }
  }

  const mrow = m * SW;
  for (let i = W - 1; i >= 0; i--) {
    const v = sExt[i] !== FILLED && sB[mrow + i + 1] ? 1 : 0;
    sB[mrow + i] = v;
    sBc[mrow + i] = v ? sBc[mrow + i + 1]! : 0;
  }
  for (let j = m - 1; j >= 0; j--) {
    const b = blocks[j]!;
    const row = j * SW;
    const nrow = (j + 1) * SW;
    for (let i = W - 1; i >= 0; i--) {
      if (sExt[i] === FILLED) {
        sB[row + i] = 0;
        sBc[row + i] = 0;
        continue;
      }
      let ok = 0;
      let cnt = 0;
      if (sB[row + i + 1]) {
        ok = 1;
        cnt += sBc[row + i + 1]!;
      }
      const s = i + 1;
      if (s + b <= W && clean(s, s + b) && sB[nrow + s + b]) {
        ok = 1;
        cnt += sBc[nrow + s + b]!;
      }
      sB[row + i] = ok;
      sBc[row + i] = cnt > CAP ? CAP : cnt;
    }
  }

  for (let i = 1; i <= W; i++) {
    const v = sF2[i - 1] && sExt[i - 1] !== FILLED ? 1 : 0;
    sF2[i] = v;
    sF2c[i] = v ? sF2c[i - 1]! : 0;
  }
  for (let j = 1; j <= m; j++) {
    const b = blocks[j - 1]!;
    const row = j * SW;
    const prow = (j - 1) * SW;
    for (let i = 1; i <= W; i++) {
      let ok = 0;
      let cnt = 0;
      if (sF2[row + i - 1] && sExt[i - 1] !== FILLED) {
        ok = 1;
        cnt += sF2c[row + i - 1]!;
      }
      const s = i - b;
      if (s >= 0 && sF[prow + s] && clean(s, s + b)) {
        ok = 1;
        cnt += sFc[prow + s]!;
      }
      sF2[row + i] = ok;
      sF2c[row + i] = cnt > CAP ? CAP : cnt;
    }
  }

  for (let i = W - 1; i >= 0; i--) {
    const v = sExt[i] !== FILLED && sB2[mrow + i + 1] ? 1 : 0;
    sB2[mrow + i] = v;
    sB2c[mrow + i] = v ? sB2c[mrow + i + 1]! : 0;
  }
  for (let j = m - 1; j >= 0; j--) {
    const b = blocks[j]!;
    const row = j * SW;
    const nrow = (j + 1) * SW;
    for (let i = W - 1; i >= 0; i--) {
      let ok = 0;
      let cnt = 0;
      if (sExt[i] !== FILLED && sB2[row + i + 1]) {
        ok = 1;
        cnt += sB2c[row + i + 1]!;
      }
      if (i + b <= W && clean(i, i + b) && sB[nrow + i + b]) {
        ok = 1;
        cnt += sBc[nrow + i + b]!;
      }
      sB2[row + i] = ok;
      sB2c[row + i] = cnt > CAP ? CAP : cnt;
    }
  }

  const forced = new Int8Array(n);
  const fillProb = new Float64Array(n);
  const fillWays = new Float64Array(n);
  const feasible = sF[mrow + W] === 1;
  const total = sFc[mrow + W]!;
  if (!feasible) return { feasible: false, forced, fillProb, placements: 0 };

  // Placements that fill each cell: block j starting at s covers [s, s+b).
  for (let j = 0; j < m; j++) {
    const b = blocks[j]!;
    const frow = j * SW;
    const brow = (j + 1) * SW;
    for (let s = 0; s + b <= n; s++) {
      if (!sF[frow + s] || !clean(s, s + b) || !sB[brow + s + b]) continue;
      const ways = Math.min(CAP, sFc[frow + s]! * sBc[brow + s + b]!);
      for (let p = s; p < s + b; p++) {
        fillWays[p] = Math.min(CAP, fillWays[p] + ways);
      }
    }
  }
  for (let p = 0; p < n; p++) {
    if (known[p] !== UNKNOWN) {
      forced[p] = known[p]!;
      fillProb[p] = known[p] === FILLED ? 1 : 0;
      continue;
    }
    let canEmpty = false;
    for (let j = 0; j <= m; j++) {
      if (sF2[j * SW + p] && sB2[j * SW + p + 1]) {
        canEmpty = true;
        break;
      }
    }
    const canFill = fillWays[p] > 0;
    if (!canEmpty && !canFill) return { feasible: false, forced, fillProb };
    if (!canEmpty) forced[p] = FILLED;
    else if (!canFill) forced[p] = EMPTY;
    fillProb[p] = total > 0 ? fillWays[p] / total : 0.5;
  }
  return { feasible: true, forced, fillProb, placements: total };
}

class Solver {
  puzzle: Puzzle;
  grid: Int8Array;
  rowUnknown: Int32Array;
  colUnknown: Int32Array;
  trail: { idx: number; prev: number }[] = [];
  rowDirty: boolean[];
  colDirty: boolean[];
  rowQueue: number[] = [];
  colQueue: number[] = [];
  rh = 0;
  ch = 0;

  constructor(puzzle: Puzzle) {
    this.puzzle = puzzle;
    const { width, height } = puzzle;
    this.grid = new Int8Array(width * height);
    this.rowUnknown = new Int32Array(height).fill(width);
    this.colUnknown = new Int32Array(width).fill(height);
    this.rowDirty = new Array<boolean>(height).fill(true);
    this.colDirty = new Array<boolean>(width).fill(true);
    for (let r = 0; r < height; r++) this.rowQueue.push(r);
    for (let c = 0; c < width; c++) this.colQueue.push(c);
  }

  markDirty(idx: number): void {
    const r = Math.floor(idx / this.puzzle.width);
    const c = idx % this.puzzle.width;
    if (!this.rowDirty[r]) {
      this.rowDirty[r] = true;
      this.rowQueue.push(r);
    }
    if (!this.colDirty[c]) {
      this.colDirty[c] = true;
      this.colQueue.push(c);
    }
  }

  setCell(idx: number, value: number): void {
    const prev = this.grid[idx]!;
    if (prev === value) return;
    this.trail.push({ idx, prev });
    if (prev === UNKNOWN) {
      this.rowUnknown[Math.floor(idx / this.puzzle.width)]!--;
      this.colUnknown[idx % this.puzzle.width]!--;
    }
    this.grid[idx] = value;
  }

  undoTo(mark: number): void {
    while (this.trail.length > mark) {
      const { idx, prev } = this.trail.pop()!;
      if (prev === UNKNOWN) {
        this.rowUnknown[Math.floor(idx / this.puzzle.width)]!++;
        this.colUnknown[idx % this.puzzle.width]!++;
      }
      this.grid[idx] = prev;
    }
  }

  /**
   * The lines a trial touched, read off the trail before it is undone.
   * Undoing reverts their cells, which invalidates analyses done under the
   * trial; re-queue exactly those lines so the next propagate re-derives
   * them. Lines the trial never touched stay validly clean.
   */
  touchedLines(mark: number): number[] {
    const seen = new Set<number>();
    for (let i = mark; i < this.trail.length; i++) seen.add(this.trail[i]!.idx);
    return [...seen];
  }

  lineKnown(isRow: boolean, index: number): Int8Array {
    const { width, height } = this.puzzle;
    if (isRow) {
      const out = new Int8Array(width);
      for (let c = 0; c < width; c++) out[c] = this.grid[index * width + c]!;
      return out;
    }
    const out = new Int8Array(height);
    for (let r = 0; r < height; r++) out[r] = this.grid[r * width + index]!;
    return out;
  }

  /** Propagate exact line deductions to a fixed point. False = contradiction. */
  propagate(): boolean {
    const { width, height, rows, cols } = this.puzzle;
    while (!aborted && (this.rh < this.rowQueue.length || this.ch < this.colQueue.length)) {
      while (this.rh < this.rowQueue.length) {
        const r = this.rowQueue[this.rh++]!;
        if (!this.rowDirty[r]) continue;
        this.rowDirty[r] = false;
        const res = analyzeLine(this.lineKnown(true, r), rows[r]!);
        if (!res.feasible) return false;
        for (let c = 0; c < width; c++) {
          const v = res.forced[c]!;
          if (v !== UNKNOWN && this.grid[r * width + c] === UNKNOWN) {
            this.setCell(r * width + c, v);
            if (!this.colDirty[c]) {
              this.colDirty[c] = true;
              this.colQueue.push(c);
            }
          }
        }
      }
      while (this.ch < this.colQueue.length) {
        const c = this.colQueue[this.ch++]!;
        if (!this.colDirty[c]) continue;
        this.colDirty[c] = false;
        const res = analyzeLine(this.lineKnown(false, c), cols[c]!);
        if (!res.feasible) return false;
        for (let r = 0; r < height; r++) {
          const v = res.forced[r]!;
          if (v !== UNKNOWN && this.grid[r * width + c] === UNKNOWN) {
            this.setCell(r * width + c, v);
            if (!this.rowDirty[r]) {
              this.rowDirty[r] = true;
              this.rowQueue.push(r);
            }
          }
        }
      }
    }
    return true;
  }

  solved(): boolean {
    for (let r = 0; r < this.puzzle.height; r++) {
      if (this.rowUnknown[r]! > 0) return false;
    }
    return true;
  }

  /** Pick the unknown cell of the line with the fewest unknowns left. */
  pickCell(): { idx: number; prob: number } {
    const { width, height, rows, cols } = this.puzzle;
    let bestRow = -1;
    let bestRowU = Infinity;
    for (let r = 0; r < height; r++) {
      const u = this.rowUnknown[r]!;
      if (u > 0 && u < bestRowU) {
        bestRowU = u;
        bestRow = r;
      }
    }
    let bestCol = -1;
    let bestColU = Infinity;
    for (let c = 0; c < width; c++) {
      const u = this.colUnknown[c]!;
      if (u > 0 && u < bestColU) {
        bestColU = u;
        bestCol = c;
      }
    }
    // Among the chosen line's unknown cells, branch on the one whose
    // fill probability is closest to one half: the most informative split.
    if (bestRowU <= bestColU) {
      const r = bestRow;
      const res = analyzeLine(this.lineKnown(true, r), rows[r]!);
      let bestC = -1;
      let bestD = Infinity;
      for (let c = 0; c < width; c++) {
        if (this.grid[r * width + c] !== UNKNOWN) continue;
        const d = Math.abs(res.fillProb[c]! - 0.5);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      return { idx: r * width + bestC, prob: res.fillProb[bestC]! };
    }
    const c = bestCol;
    const res = analyzeLine(this.lineKnown(false, c), cols[c]!);
    let bestR = -1;
    let bestD = Infinity;
    for (let r = 0; r < height; r++) {
      if (this.grid[r * width + c] !== UNKNOWN) continue;
      const d = Math.abs(res.fillProb[r]! - 0.5);
      if (d < bestD) {
        bestD = d;
        bestR = r;
      }
    }
    return { idx: bestR * width + c, prob: res.fillProb[bestR]! };
  }

  dfs(depth: number): boolean {
    if (aborted) return false;
    if (++nodes > NODE_LIMIT) {
      aborted = true;
      return false;
    }
    if (depth > 4000) return false;
    if (!this.propagate()) return false;
    if (this.solved()) return true;
    if (aborted) return false;
    const { idx, prob } = this.pickCell();
    const first = prob >= 0.5 ? FILLED : EMPTY;
    const second = first === FILLED ? EMPTY : FILLED;
    const mark = this.trail.length;
    this.setCell(idx, first);
    this.markDirty(idx);
    if (this.dfs(depth + 1)) return true;
    const touchedFirst = this.touchedLines(mark);
    this.undoTo(mark);
    for (const t of touchedFirst) this.markDirty(t);
    this.setCell(idx, second);
    this.markDirty(idx);
    if (this.dfs(depth + 1)) return true;
    const touchedSecond = this.touchedLines(mark);
    this.undoTo(mark);
    for (const t of touchedSecond) this.markDirty(t);
    return false;
  }

  solve(): boolean {
    return this.dfs(0);
  }

  gridText(): string {
    const { width, height } = this.puzzle;
    const lines: string[] = [];
    for (let r = 0; r < height; r++) {
      let line = '';
      for (let c = 0; c < width; c++) {
        line += this.grid[r * width + c] === FILLED ? '#' : '.';
      }
      lines.push(line);
    }
    return lines.join('\n') + '\n';
  }
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const solver = new Solver(puzzle);
  // A fresh work budget per instance: one hard instance must never eat the
  // whole set's wall. The budget is counted work, never the clock, so the
  // run stays deterministic.
  nodes = 0;
  work = 0;
  aborted = false;
  const ok = solver.solve();
  if (process.env.NG_DEBUG) {
    console.error(`${id}: solved=${ok} nodes=${nodes} work=${work} aborted=${aborted}`);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), solver.gridText());
}
