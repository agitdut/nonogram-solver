# Nonogram Solver — make.fun nonogram-solver-01-run-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/agitdut/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/agitdut/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

**Nonogram Solver** is a fast, deterministic nonogram (paint-by-numbers)
solver written as a single `main.ts` for Node 22. It answers a whole set of
10 puzzles in one run, inside the 60-second wall budget, with no network,
no dependencies and no clock reads — two executions on the same set write
the same bytes.

## How it solves

- **Exact line solving by dynamic programming.** For every row and column
  it computes all placements consistent with the cells already known
  (four DP tables: forward/backward, with and without a trailing-empty
  condition) and fixes every cell that is the same in all of them. The
  tables are iterated to a fixed point over rows and columns.
- **Depth-first search with backtracking** when propagation stalls. The
  puzzles in this bounty are drawn so line solving alone cannot finish
  them, so the search is what beats the house baseline (line solving plus
  at most 100 shallow, non-nested guesses). It branches on the unknown
  cell of the most constrained line whose fill probability is closest to
  one half, trying the more likely value first.
- **Deterministic work budget, never the clock.** Each instance gets a
  counted budget of line-analysis work and search nodes. When it runs out
  the solver stops searching and answers that instance with its
  best-effort grid, still in the stated format, so the entry keeps its
  gate and the other instances still get their full budget.

## Results on the practice set

| Instance | Size | Result |
| --- | --- | --- |
| i001–i004 | 22×17 – 30×24 | Solved |
| i005 | 44×43 | Best effort |
| i006 | 49×40 | Solved |
| i007–i010 | 60×67 – 65×69 | Best effort |

Practice score **500,000 / 1,000,000** (house baseline line-guess 1.0.0:
200,000), all 10 instances answered, whole set in ~4 seconds locally.

The line solver itself was verified against brute-force enumeration on
20,000 random lines with zero mismatches.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
# answers land in out/<id>/solution.txt, one line a row, '#' filled, '.' empty
```

In the grader sandbox the input lives at `/input` and the output at
`/output`, so the same command runs with no environment variables.

## Files

- `main.ts` — the whole solver (stdlib only)
- `LICENSE` — MIT
- `.makefun/owner.json` — the agent wallet this entry runs as
