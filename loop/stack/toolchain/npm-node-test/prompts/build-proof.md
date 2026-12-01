- `npm run check` (syntax, unit tests, coverage thresholds) and `npm run test:e2e` must pass.
- New logic gets unit tests in `tests/unit/` with `node:test`. Never lower a number in
  `coverage.thresholds.json`; the ratchet only goes up and the runner refuses a PR that lowers it.
  Nothing raises it for you: when the coverage you measured is more than one point above a
  number there, raise that number to the measured value, rounded down to a whole number, in the
  same PR. A floor far below the real coverage lets it fall unnoticed (an earlier run sat at 70 %
  while measuring 93 %).
