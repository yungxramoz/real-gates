- `pnpm check` (the gate wiring check, then format, lint and types with `vp check`, then the unit
  tests with coverage) and `pnpm build` must pass.
- New logic gets unit tests. Never lower a coverage threshold in `gates/test.ts`; the ratchet only
  goes up and the runner refuses a PR that lowers it. Nothing raises it for you: when the coverage
  `pnpm check` measured is more than one point above a threshold, raise that threshold to the
  measured value, rounded down to a whole number, in the same PR. A floor far below the real
  coverage lets it fall unnoticed (an earlier run sat at 80/70 while measuring 96/93).
- Settings for the build go into `vite.config.ts`. Leave `lint`, `fmt` and `test` there as they
  are imported: `scripts/check-gates.mjs` fails when one is left out, overridden or changed.
