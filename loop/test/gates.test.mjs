// Pre-merge judgements over a real git repository (loop/lib/gates.mjs).

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { lateContract } from '../lib/gates.mjs';
import { createProc } from '../lib/proc.mjs';

const tmps = [];
after(() => tmps.forEach((t) => fs.rmSync(t, { recursive: true, force: true })));

/** A repository on `main` with one commit, and a branch `feat` that gets `commits` (each a map of files). */
function repo(commits) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-gates-'));
  tmps.push(root);
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'loop@example.com');
  git('config', 'user.name', 'loop');
  fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'init');
  git('checkout', '-q', '-b', 'feat');
  commits.forEach((files, i) => {
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
      git('add', rel);
    }
    git('commit', '-q', '-m', `c${i}`);
  });
  return createProc({ root });
}

const item = { id: 'E1-1', title: 'a screen', refs: ['AC-1.1'] };
const cfg = {};
const C = 'docs/contracts/E1-1.md';

test('a contract committed before the code is not flagged; docs before it do not count as code', () => {
  const proc = repo([{ 'docs/DECISIONS.md': 'd\n' }, { [C]: 'AC-1.1\n' }, { 'src/a.ts': 'a\n' }]);
  assert.equal(lateContract(proc, cfg, 'main', 'feat', item), null);
});

test('a contract that comes with or after the code is flagged to the reviewer', () => {
  const after = repo([{ 'src/a.ts': 'a\n' }, { [C]: 'AC-1.1\n' }]);
  assert.match(lateContract(after, cfg, 'main', 'feat', item), /was committed after the code/);
  const together = repo([{ 'src/a.ts': 'a\n', [C]: 'AC-1.1\n' }]);
  assert.match(lateContract(together, cfg, 'main', 'feat', item), /was committed together with the code/);
});

test('an item without acceptance criteria, or a missing contract, is not judged here', () => {
  const proc = repo([{ 'src/a.ts': 'a\n' }]);
  assert.equal(lateContract(proc, cfg, 'main', 'feat', { id: 'LEARN-1', title: 'retro' }), null);
  assert.equal(lateContract(proc, cfg, 'main', 'feat', item), null, 'the pre-merge check reports a missing contract');
});
