#!/usr/bin/env node
// Start the app under test on a free port and stop it again, whole process tree included.
//
// Loop sessions used to do this by hand: pick a port, start the server in the background, poll
// it, find the process with netstat and end it with taskkill. In loop-hub that was 147 server
// starts, 128 kill commands, 62 netstat calls and 36 "port in use" errors in the build sessions
// alone. One helper does it the same way every time, on Windows, macOS and Linux.
//
//   node loop/scripts/serve.mjs start --dir <folder> [--cwd <app folder>] [--ready /path]
//                                     [--marker <text>] [--timeout <s>] -- <command…>
//     Picks a free port, starts <command…> in <app folder> with PORT set to it, writes its output
//     to <folder>/serve.log and waits until http://127.0.0.1:<port><ready> answers (with <marker>
//     in the body, when given). Prints `url=http://127.0.0.1:<port>` and records the process in
//     <folder>/serve.json. Exit 1, with the end of the log, when it stops or does not answer.
//   node loop/scripts/serve.mjs stop --dir <folder>
//     Ends the process recorded in <folder>/serve.json and everything it started, then waits until
//     the port is free. Nothing recorded is not an error.
//
// <folder> is best the session's working folder under .loop/work/.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WIN = process.platform === 'win32';

export function parseArgs(argv) {
  const cut = argv.indexOf('--');
  const own = cut < 0 ? argv : argv.slice(0, cut);
  const o = { action: own[0], command: cut < 0 ? [] : argv.slice(cut + 1), ready: '/', timeout: 90 };
  for (let i = 1; i < own.length; i++) {
    const k = own[i].replace(/^--/, '');
    if (['dir', 'cwd', 'ready', 'marker', 'timeout'].includes(k)) o[k] = own[++i];
    else throw new Error(`unknown option ${own[i]}`);
  }
  o.timeout = Number(o.timeout) || 90;
  return o;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
/** POSIX: a process group with this id still has a member (its leader may have ended). */
const groupAlive = (pid) => !WIN && !!pid && pid > 1 && alive(-pid);
/** The process, or on POSIX what is left of its group. */
const running = (pid) => alive(pid) || groupAlive(pid);

/**
 * Whether <url> answers, with <marker> in its body when one is given. Settles as soon as that is
 * known, and within <ms> in any case: a page that streams without ending must not hold up start.
 */
export function answers(url, marker, ms = 5000) {
  return new Promise((resolve) => {
    let body = '';
    const done = (ok) => {
      clearTimeout(timer);
      req.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), ms);
    const req = http.get(url, (res) => {
      if (!marker) return done(true);
      res.setEncoding('utf8');
      res.on('data', (d) => {
        body = (body + d).slice(-(marker.length + 1_000_000));
        if (body.includes(marker)) done(true);
      });
      res.on('end', () => done(false));
      res.on('error', () => done(false));
    });
    req.on('error', () => done(false));
  });
}

const portFree = (port) =>
  new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    sock.once('connect', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => resolve(true));
  });

/** End a process and everything it started. */
export function killTree(pid) {
  if (!pid || pid < 2) return;
  if (WIN) {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {}
  }
}

/**
 * The process listening on <port>, on Windows. There the shell that started the server can end
 * before the server does, which leaves the server outside the recorded pid's tree. Elsewhere the
 * process group is enough: null.
 */
export function portOwner(port) {
  if (!WIN) return null;
  const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true });
  for (const line of (r.stdout || '').split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    // A listening row has no remote end. Its state word is in the system's language (LISTENING,
    // ABHÖREN, …), so it is not what is matched.
    if (f.length >= 5 && f[1].endsWith(`:${port}`) && /^(0\.0\.0\.0|\[::\]):0$/.test(f[2])) return Number(f[4]) || null;
  }
  return null;
}

/**
 * When the process started, as the system tells it, or null when there is no such process. A pid
 * alone proves nothing: after the server ended, or after a restart, the same number can belong
 * to anything. The record keeps this next to each pid, and stop signals only a pid whose start
 * still matches.
 */
export function startTime(pid) {
  if (!pid || pid < 2) return null;
  const r = WIN
    ? spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue).StartTime.ToFileTimeUtc()`], { encoding: 'utf8', windowsHide: true })
    : spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' });
  const t = (r.stdout || '').trim();
  return r.status === 0 && t ? t : null;
}

/**
 * One argument for a command line that cmd.exe reads and the program then splits the usual way:
 * as it is when it holds nothing either could take apart, else in double quotes, with a quote
 * inside and the backslashes before it escaped. Within the quotes cmd leaves & | < > ^ ( ) alone.
 */
export function winQuote(arg) {
  const a = String(arg);
  if (/^[\w\-.:\\/=@+,]+$/.test(a)) return a;
  return `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

const tail = (file, n = 30) => {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').slice(-n).join('\n');
  } catch {
    return '(no output)';
  }
};

export async function start(o) {
  if (!o.dir) throw new Error('--dir is required');
  if (!o.command.length) throw new Error('the command to start goes after --');
  fs.mkdirSync(o.dir, { recursive: true });
  const record = path.join(o.dir, 'serve.json');
  if (fs.existsSync(record)) await stop(o); // a server this folder started before is ended first
  const port = await freePort();
  const log = path.join(o.dir, 'serve.log');
  const out = fs.openSync(log, 'w');
  // On Windows a command like `pnpm` is a .cmd file, which only a shell starts: each argument is
  // quoted for it, so a path with a space or an & stays one argument.
  const child = spawn(WIN ? o.command.map(winQuote).join(' ') : o.command[0], WIN ? [] : o.command.slice(1), {
    cwd: o.cwd || process.cwd(),
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', out, out],
    detached: !WIN, // its own process group on POSIX, which stop ends as a whole
    shell: WIN,
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(out);
  const url = `http://127.0.0.1:${port}`;
  const rec = { pid: child.pid, pidStart: startTime(child.pid), port, url, log, command: o.command.join(' '), at: new Date().toISOString() };
  fs.writeFileSync(record, JSON.stringify(rec, null, 2));
  let exited = null;
  child.on('exit', (code) => (exited = code ?? 'signal'));
  const deadline = Date.now() + o.timeout * 1000;
  while (Date.now() < deadline) {
    if (exited !== null && !portOwner(port)) {
      // What it started may still run: on POSIX its process group outlives it, so end that.
      killTree(child.pid);
      fs.rmSync(record, { force: true });
      return { ok: false, text: `the server stopped (exit ${exited}) before it answered on ${url}. The end of ${log}:\n${tail(log)}` };
    }
    if (await answers(url + o.ready, o.marker, Math.max(1, Math.min(5000, deadline - Date.now())))) {
      const owner = portOwner(port);
      if (owner) fs.writeFileSync(record, JSON.stringify({ ...rec, owner, ownerStart: startTime(owner) }, null, 2));
      return { ok: true, url, port, pid: child.pid, log };
    }
    await sleep(300);
  }
  killTree(child.pid);
  killTree(portOwner(port));
  fs.rmSync(record, { force: true });
  return { ok: false, text: `nothing answered on ${url}${o.ready}${o.marker ? ` with "${o.marker}"` : ''} within ${o.timeout} s; it was stopped. The end of ${log}:\n${tail(log)}` };
}

export async function stop(o) {
  if (!o.dir) throw new Error('--dir is required');
  const record = path.join(o.dir, 'serve.json');
  let r;
  try {
    r = JSON.parse(fs.readFileSync(record, 'utf8'));
  } catch {
    return { ok: true, text: 'nothing was running' };
  }
  // Only what this folder started, still running as the same process: a stale record is dropped.
  // On POSIX the launcher may have ended while the server it started runs on in its group. A
  // pid is not handed out again while a group with that id has a member, so such a group is
  // still the launcher's, as long as the record is from since the machine last started.
  const sinceBoot = Date.parse(r.at) > Date.now() - os.uptime() * 1000;
  const ours = [
    [r.pid, r.pidStart],
    [r.owner, r.ownerStart],
  ]
    .filter(([pid, at]) => pid && at && (startTime(pid) === at || (sinceBoot && !alive(pid) && groupAlive(pid))))
    .map(([pid]) => pid);
  for (const pid of new Set(ours)) killTree(pid);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && (ours.some(running) || !(await portFree(r.port)))) {
    const holder = portOwner(r.port); // on Windows: the server, if a process of ours still holds the port
    if (holder && !ours.includes(holder)) break; // someone else's: not ours to end
    killTree(holder);
    await sleep(200);
  }
  fs.rmSync(record, { force: true });
  const free = await portFree(r.port);
  if (!ours.length) return { ok: true, text: `nothing of this folder was running any more${free ? '' : `; port ${r.port} is in use by another process, which was left alone`}` };
  return { ok: free, text: free ? `stopped; port ${r.port} is free` : `port ${r.port} is still in use after stopping process ${r.pid}` };
}

const USAGE = 'usage: serve.mjs start --dir <folder> [--cwd <app>] [--ready /path] [--marker text] [--timeout s] -- <command…>\n       serve.mjs stop --dir <folder>\n';

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e.message}\n${USAGE}`);
    process.exit(2);
  }
  try {
    if (o.action === 'start') {
      const r = await start(o);
      if (!r.ok) {
        process.stderr.write(r.text + '\n');
        process.exit(1);
      }
      process.stdout.write(`url=${r.url}\nport=${r.port}\npid=${r.pid}\nlog=${r.log}\n`);
      process.exit(0);
    }
    if (o.action === 'stop') {
      const r = await stop(o);
      process.stdout.write(r.text + '\n');
      process.exit(r.ok ? 0 : 1);
    }
  } catch (e) {
    process.stderr.write(`${e.message}\n${USAGE}`);
    process.exit(1);
  }
  process.stderr.write(USAGE);
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
