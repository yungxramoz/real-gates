// loop/scripts/serve.mjs: the app under test starts on a free port and stops with its whole tree.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'serve.mjs');
const tmps = [];
after(() => tmps.forEach((t) => fs.rmSync(t, { recursive: true, force: true })));
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-serve-'));
  tmps.push(d);
  return d;
};
const run = (...args) => spawnSync(process.execPath, [SERVE, ...args], { encoding: 'utf8', timeout: 60_000 });
const listening = (port) =>
  new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });

// A server that also starts a child of its own: stop must end both.
const SERVER = `import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.writeFileSync('child.pid', String(child.pid));
http.createServer((req, res) => res.end('hello from the build under test')).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('listening on ' + process.env.PORT));
`;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

test('start answers on a free port with the marker, and stop ends the server and what it started', async () => {
  const app = tmp();
  const dir = path.join(tmp(), 'work');
  fs.writeFileSync(path.join(app, 'server.mjs'), SERVER);
  const s = run('start', '--dir', dir, '--cwd', app, '--marker', 'build under test', '--', 'node', 'server.mjs');
  assert.equal(s.status, 0, s.stderr);
  const port = Number(s.stdout.match(/^port=(\d+)$/m)[1]);
  assert.match(s.stdout, new RegExp(`^url=http://127\\.0\\.0\\.1:${port}$`, 'm'));
  assert.ok(await listening(port));
  assert.match(fs.readFileSync(path.join(dir, 'serve.log'), 'utf8'), /listening on/);
  const child = Number(fs.readFileSync(path.join(app, 'child.pid'), 'utf8'));
  assert.ok(alive(child));

  const t = run('stop', '--dir', dir);
  assert.equal(t.status, 0, t.stdout + t.stderr);
  assert.match(t.stdout, new RegExp(`port ${port} is free`));
  assert.equal(await listening(port), false);
  for (let i = 0; i < 25 && alive(child); i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal(alive(child), false, 'the server\'s own child is gone too');
  assert.equal(fs.existsSync(path.join(dir, 'serve.json')), false);
  assert.match(run('stop', '--dir', dir).stdout, /nothing was running/);
});

test('a server that dies before it answers fails start with the end of its log', () => {
  const app = tmp();
  fs.writeFileSync(path.join(app, 'bad.mjs'), "console.error('Error: missing build, run the build first'); process.exit(3);\n");
  const s = run('start', '--dir', path.join(tmp(), 'w'), '--cwd', app, '--timeout', '20', '--', 'node', 'bad.mjs');
  assert.equal(s.status, 1);
  assert.match(s.stderr, /stopped \(exit 3\) before it answered/);
  assert.match(s.stderr, /missing build, run the build first/);
});

test('without a command or a folder it says how to use it', () => {
  assert.equal(run('start', '--dir', tmp()).status, 1);
  assert.equal(run('nonsense').status, 2);
});

// A page that streams and never ends: the marker decides, and the timeout holds either way.
const STREAMING = `import http from 'node:http';
http.createServer((req, res) => {
  res.write(process.env.FIRST || '');
  setInterval(() => res.write('still going '), 50);
}).listen(Number(process.env.PORT), '127.0.0.1');
`;

test('a page that streams without ending is ready once the marker came, and never outlasts the timeout', async () => {
  const app = tmp();
  fs.writeFileSync(path.join(app, 'stream.mjs'), STREAMING);
  const dir = path.join(tmp(), 'w');
  const t0 = Date.now();
  const never = run('start', '--dir', dir, '--cwd', app, '--marker', 'not on this page', '--timeout', '3', '--', 'node', 'stream.mjs');
  assert.equal(never.status, 1, never.stdout + never.stderr);
  assert.match(never.stderr, /nothing answered .* within 3 s/);
  assert.ok(Date.now() - t0 < 20_000, `start took ${Date.now() - t0} ms`);

  process.env.FIRST = 'the build under test';
  try {
    const s = run('start', '--dir', dir, '--cwd', app, '--marker', 'build under test', '--timeout', '20', '--', 'node', 'stream.mjs');
    assert.equal(s.status, 0, s.stderr);
  } finally {
    delete process.env.FIRST;
    run('stop', '--dir', dir);
  }
});

test('a stale record never ends a process this folder did not start', async () => {
  const { spawn } = await import('node:child_process');
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  try {
    const dir = tmp();
    const write = (rec) => fs.writeFileSync(path.join(dir, 'serve.json'), JSON.stringify({ port: 1, url: 'http://127.0.0.1:1', ...rec }));
    // the pid is reused by an unrelated process: no start time, or another one, is recorded
    for (const rec of [{ pid: other.pid }, { pid: other.pid, pidStart: 'long ago' }, { pid: 99999999, owner: other.pid, ownerStart: '1' }]) {
      write(rec);
      const t = run('stop', '--dir', dir);
      assert.equal(t.status, 0, t.stdout + t.stderr);
      assert.match(t.stdout, /nothing of this folder was running any more/);
      assert.ok(alive(other.pid), `the unrelated process survives ${JSON.stringify(rec)}`);
      assert.equal(fs.existsSync(path.join(dir, 'serve.json')), false, 'the stale record is dropped');
    }
  } finally {
    other.kill();
  }
});

// POSIX only: there the launcher's process group outlives it and can be ended. On Windows a
// child outlives its parent outside any tree taskkill can still find once the root is gone.
test('a launcher that exits before it answers takes what it started with it', { skip: process.platform === 'win32' }, async () => {
  const app = tmp();
  fs.writeFileSync(
    path.join(app, 'launcher.mjs'),
    "import { spawn } from 'node:child_process';\nimport fs from 'node:fs';\nconst c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\nfs.writeFileSync('child.pid', String(c.pid));\nsetTimeout(() => process.exit(3), 300);\n",
  );
  const s = run('start', '--dir', path.join(tmp(), 'w'), '--cwd', app, '--timeout', '20', '--', 'node', 'launcher.mjs');
  assert.equal(s.status, 1);
  assert.match(s.stderr, /stopped \(exit 3\)/);
  const child = Number(fs.readFileSync(path.join(app, 'child.pid'), 'utf8'));
  for (let i = 0; i < 25 && alive(child); i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal(alive(child), false, 'the launcher\'s child is gone too');
});

test('a server whose launcher ended after it answered is still stopped, through its group or the port owner', async () => {
  const app = tmp();
  fs.writeFileSync(
    path.join(app, 'launcher.mjs'),
    "import { spawn } from 'node:child_process';\nimport fs from 'node:fs';\nconst c = spawn(process.execPath, ['server.mjs'], { stdio: 'inherit' });\nfs.writeFileSync('server.pid', String(c.pid));\nsetTimeout(() => process.exit(0), 1500);\n",
  );
  fs.writeFileSync(path.join(app, 'server.mjs'), SERVER);
  const dir = path.join(tmp(), 'w');
  const s = run('start', '--dir', dir, '--cwd', app, '--marker', 'build under test', '--', 'node', 'launcher.mjs');
  assert.equal(s.status, 0, s.stderr);
  const port = Number(s.stdout.match(/^port=(\d+)$/m)[1]);
  const launcher = Number(s.stdout.match(/^pid=(\d+)$/m)[1]);
  for (let i = 0; i < 50 && alive(launcher); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(launcher), false, 'the launcher has ended');
  assert.ok(await listening(port), 'its server still answers');
  const t = run('stop', '--dir', dir);
  assert.equal(t.status, 0, t.stdout + t.stderr);
  // On Windows the server can end with its launcher by itself; then there is nothing left to stop.
  // Either way nothing may answer afterwards: a server stop missed would still be listening.
  assert.match(t.stdout, new RegExp(`port ${port} is free|nothing of this folder was running`));
  assert.equal(await listening(port), false);
});

test('a path with a space or an & stays one argument, on Windows through its shell too', async () => {
  const app = path.join(tmp(), 'my app & co');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, 'server.mjs'), SERVER);
  const dir = path.join(tmp(), 'w');
  const s = run('start', '--dir', dir, '--cwd', app, '--marker', 'build under test', '--', 'node', path.join(app, 'server.mjs'));
  try {
    assert.equal(s.status, 0, s.stderr);
  } finally {
    run('stop', '--dir', dir);
  }
});
