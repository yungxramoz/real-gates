// Headless Claude Code sessions: one per step, isolated from the machine they run on.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { binary } from './proc.mjs';
import { READ_ONLY_PHASES } from '../guard/core.mjs';

export const UNATTENDED = 'You are running unattended inside the real-gates loop (loop/run.mjs). Nobody will answer questions: never ask, decide and report. Your full instructions are in .loop/current-task.md.';
const LIMIT_RE = /usage limit|hit your (?:session |weekly |5-hour )?limit|limit (?:reached|will reset)|out of (?:extra )?usage|rate[_ ]limit(?:ed)?/i;
const TRANSIENT_RE = /overloaded|529|internal server error|\b50[0-4]\b|ECONNRESET|ETIMEDOUT|socket hang up|network error|fetch failed/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (v, n = 140) => (typeof v === 'string' ? v : JSON.stringify(v) || '').replace(/\s+/g, ' ').slice(0, n);

/** The steps that open the deployed site, and so may need the deployment-protection bypass secret. */
const DEPLOYED_SITE_PHASES = new Set(['accept', 'packet']);

/**
 * The environment for one phase. The runner's own child processes ('script') keep everything. An
 * agent session loses what only the runner needs: every post-merge database URL, the names in
 * `sessionEnvDeny`, and the deploy bypass secret outside the steps that open the deployed site.
 * A session that holds the dev database URL can write to the database from a shell command, which
 * no command pattern reliably catches.
 */
export function sessionEnv(env, cfg, phase) {
  const out = { ...env };
  if (phase === 'script') return out;
  const deny = new Set([...(cfg.postMerge || []).map((s) => s?.dbUrlEnv), ...(cfg.sessionEnvDeny || [])].filter(Boolean));
  const bypass = cfg.deploy?.bypassSecretEnv;
  if (bypass && !DEPLOYED_SITE_PHASES.has(phase)) deny.add(bypass);
  const lower = new Set([...deny].map((k) => k.toLowerCase()));
  // Windows environment names are case-insensitive.
  for (const k of Object.keys(out)) if (deny.has(k) || (process.platform === 'win32' && lower.has(k.toLowerCase()))) delete out[k];
  return out;
}

/** The argv for one session. Never --bare (it skips hooks, so the guard would silently stop). */
export function sessionArgs(cfg, { prompt, phase, model, schema, settingsFile, mcpConfig }) {
  const a = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--settings', settingsFile];
  a.push('--setting-sources', 'project,local', '--strict-mcp-config');
  if (mcpConfig) a.push('--mcp-config', mcpConfig);
  a.push('--permission-mode', cfg.permissionMode, '--permission-prompts', 'none');
  a.push('--max-budget-usd', String(cfg.budgets.maxUsdPerSession));
  a.push('--append-system-prompt', UNATTENDED);
  if (model) a.push('--model', model);
  // A read-only step keeps Write and Edit for its notes, probes and evidence: the guard holds them
  // to .loop/work/, .loop/shots/ and .loop/reviews/. Without them every probe script became a shell
  // here-document, which the guard reads as redirects (loop-hub: 49 denials for working around it).
  if (READ_ONLY_PHASES.has(phase)) a.push('--disallowedTools', 'NotebookEdit');
  if (schema) a.push('--json-schema', JSON.stringify(schema));
  return a;
}

/** Skill names in the owner's personal skills folder: none of them may load in a loop session. */
export function userSkillNames(env = process.env) {
  const dir = env.LOOP_USER_SKILLS_DIR || path.join(os.homedir(), '.claude', 'skills');
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

/** MCP server names the repo's own .mcp.json declares. */
export function repoMcpServers(root) {
  try {
    return Object.keys(JSON.parse(fs.readFileSync(path.join(root, '.mcp.json'), 'utf8')).mcpServers || {});
  } catch {
    return [];
  }
}

/**
 * What in a session's init event did not come from the repository. On the original run a build
 * session loaded ten personal plugins, hundreds of skills and personal mail and drive connectors.
 */
export function isolationProblems(init, { userSkills = [], repoSkills = [], repoMcp = [] } = {}) {
  if (!init) return ['the session sent no init event, so its isolation cannot be checked'];
  const p = [];
  for (const pl of init.plugins || []) if (pl?.path !== 'builtin') p.push(`plugin "${pl?.name}" (${pl?.path}) is loaded — only built-in plugins may run in the loop`);
  for (const m of init.mcp_servers || []) {
    const name = typeof m === 'string' ? m : m?.name;
    if (!repoMcp.includes(name)) p.push(`MCP server "${name}" is loaded but not declared in the repo's .mcp.json`);
  }
  const personal = new Set(userSkills.filter((s) => !repoSkills.includes(s)));
  for (const s of init.skills || []) if (personal.has(typeof s === 'string' ? s : s?.name)) p.push(`personal skill "${s}" is loaded`);
  if (init.memory_paths?.auto) p.push(`auto memory is on (${init.memory_paths.auto}) — the loop must only learn through committed files`);
  return p;
}

/** Reset time from a usage-limit message: "|1767225600" epoch, or "resets 3am". */
export function parseReset(text) {
  const epoch = String(text).match(/\|(\d{10})\b/);
  if (epoch) return Number(epoch[1]) * 1000;
  const m = String(text).match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!m) return null;
  let h = Number(m[1]);
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  const d = new Date();
  d.setHours(h, Number(m[2] || 0), 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function killTree(child) {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else child.kill('SIGKILL');
  } catch {}
}

/**
 * One headless session. ctx: { cfg, root, paths, env(phase, item), log, nextSessionNumber(), stopFile }.
 * Returns { ok, text, structured, init, isError, limited, resetAt, transient, timedOut, stalled, sleptMs, cost, turns, log, code }.
 */
export function runClaudeOnce(ctx, { prompt, phase, item, timeoutMin, model, schema }) {
  return new Promise((resolve) => {
    ctx.beforeSession?.(phase, item); // fresh guard snapshot and settings for every session
    const startedAt = Date.now();
    const n = String(ctx.nextSessionNumber()).padStart(3, '0');
    const logFile = path.join(ctx.paths.logs, `${n}-${item?.id || 'x'}-${phase}.jsonl`);
    fs.mkdirSync(ctx.paths.logs, { recursive: true });
    const out = fs.createWriteStream(logFile);
    const mcp = path.join(ctx.root, '.mcp.json');
    const args = sessionArgs(ctx.cfg, { prompt, phase, model, schema, settingsFile: ctx.paths.settings, mcpConfig: fs.existsSync(mcp) ? mcp : null });
    const bin = binary('claude', ctx.envBase || process.env);
    ctx.log(`▶ ${phase} · ${item?.id || ''} · session ${n} · ${path.relative(ctx.root, logFile)}`);
    const child = spawn(bin.cmd, [...bin.pre, ...args], { cwd: ctx.root, env: ctx.env(phase, item?.id), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = '';
    let stderr = '';
    let final = null;
    let answer = null; // the latest result that carries the structured answer
    let turns = 0;
    let init = null;
    let alarm = null;
    let timedOut = false;
    let stalled = false;
    let sleptMs = 0;
    // The session's time is its active time. A clock tick that comes far too late means the machine
    // was asleep: that gap is not the session's, so it moves the deadline instead of using it up
    // (loop-hub lost 12 h, four sessions and an acceptance round to nights the machine slept). A
    // session that prints nothing at all for `idleMin` of active time is stuck, not working: Claude
    // Code reports progress during a long tool call, so silence that long ends it early.
    const t = ctx.cfg.timeouts || {};
    const tickMs = t.tickMs ?? 10_000;
    const sleepGapMs = t.sleepGapMs ?? 60_000;
    const idleMs = (t.idleMin ?? 30) * 60_000;
    let deadline = startedAt + timeoutMin * 60_000;
    let lastTick = startedAt;
    let lastOutput = startedAt;
    const timer = setInterval(() => {
      const now = Date.now();
      const late = now - lastTick - tickMs;
      lastTick = now;
      if (late > sleepGapMs) {
        sleptMs += late;
        deadline += late;
        lastOutput += late;
        ctx.log(`☾ the machine was asleep for about ${Math.round(late / 60_000)} min — that time does not count against the session`);
      }
      if (now > deadline) {
        timedOut = true;
        ctx.log(`⏱ session timed out after ${timeoutMin} min of active time — killing it`);
      } else if (now - lastOutput > idleMs) {
        stalled = true;
        ctx.log(`⏱ session printed nothing for ${Math.round(idleMs / 60_000)} min of active time — it is stuck, killing it`);
      } else return;
      clearInterval(timer);
      killTree(child);
    }, tickMs);
    const forbidden = (ctx.cfg.guard?.forbiddenRefs || []).filter(Boolean);
    child.stdout.on('data', (chunk) => {
      lastOutput = Date.now();
      out.write(chunk);
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          if (LIMIT_RE.test(line)) stderr += '\n' + line;
          continue;
        }
        if (ev.type === 'system' && ev.subtype === 'init') init = ev;
        if (ev.type === 'assistant' && ev.message?.content) {
          for (const c of ev.message.content) {
            if (c.type === 'text' && c.text?.trim()) ctx.log('   │ ' + short(c.text.trim().split('\n')[0], 160));
            if (c.type === 'tool_use') {
              const inp = c.input || {};
              ctx.log(`   ▸ ${c.name}: ${short(inp.command || inp.file_path || inp.pattern || inp.query || inp.description || inp, 120)}`);
              if (forbidden.some((r) => JSON.stringify(inp).includes(r))) alarm = `tool ${c.name} referenced a forbidden project`;
            }
          }
        }
        if (ev.type === 'result') {
          // A session can send several results: a background task that finishes after the answer
          // wakes it again, and that later result has no structured output. Cost is cumulative,
          // turns are per result, and the answer is the latest result that carries one.
          final = ev;
          turns += Number(ev.num_turns) || 0;
          if (ev.structured_output != null) answer = ev;
        }
      }
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    child.on('error', (e) => (stderr += String(e)));
    child.on('close', (code) => {
      clearInterval(timer);
      out.end();
      if (stderr) fs.writeFileSync(logFile.replace(/\.jsonl$/, '.stderr.log'), stderr);
      const text = (answer || final)?.result || '';
      const isError = !final || final.is_error || final.subtype !== 'success' || code !== 0;
      // An error is read from the result that ended the session, not from an earlier answer.
      const errText = `${isError ? final?.result || '' : ''}\n${stderr}`;
      const limited = isError && LIMIT_RE.test(errText);
      const transient = isError && !limited && TRANSIENT_RE.test(errText);
      ctx.log(`■ ${phase} · ${item?.id || ''} · exit ${code}${final ? ` · ${final.subtype} · ${turns} turns` : ''}${final?.total_cost_usd ? ` · ~$${final.total_cost_usd.toFixed(2)}` : ''}${limited ? ' · USAGE LIMIT' : ''}`);
      if (alarm) {
        fs.mkdirSync(path.dirname(ctx.paths.stop), { recursive: true });
        fs.writeFileSync(ctx.paths.stop, `Stopped by run.mjs: ${alarm} (session ${n}).\n`);
        ctx.log(`!!! ${alarm} — wrote .loop/STOP`);
      }
      const res = { ok: !isError, text, structured: answer?.structured_output ?? null, init, isError, limited, resetAt: limited ? parseReset(errText) : null, transient, timedOut, stalled, sleptMs, cost: final?.total_cost_usd, turns: final ? turns : undefined, durationMs: Date.now() - startedAt, log: logFile, code };
      try {
        ctx.afterSession?.(res, phase, item); // integrity: harness unchanged, base and production unmoved
      } catch (e) {
        ctx.log(`!!! after-session check failed: ${e.message}`);
        fs.writeFileSync(ctx.paths.stop, `Stopped by run.mjs: the after-session check could not run (${e.message}).\n`);
      }
      resolve(res);
    });
  });
}

/** A session with usage-limit sleeps and up to three transient retries. `gaveUp` after the max wait. */
export async function runClaude(ctx, opts) {
  let waitedMs = 0;
  let transientTries = 0;
  const minSleep = ctx.cfg.usageLimit.minSleepMs ?? 60_000;
  for (;;) {
    const r = await runClaudeOnce(ctx, opts);
    if (r.limited) {
      ctx.uncountSession?.(); // a session that hit the limit did no work
      const until = r.resetAt ? r.resetAt + 3 * 60_000 : Date.now() + ctx.cfg.usageLimit.sleepMin * 60_000;
      const ms = Math.max(minSleep, Math.min(until - Date.now(), 6 * 3600_000));
      waitedMs += ms;
      if (waitedMs > ctx.cfg.usageLimit.maxWaitHours * 3600_000) return { ...r, gaveUp: true };
      ctx.onLimit?.(ms, opts);
      await ctx.sleepUnlessStopped(ms);
      if (ctx.stopRequested()) return { ...r, gaveUp: true };
      continue;
    }
    if (r.transient && transientTries < 3) {
      transientTries++;
      ctx.log(`↻ transient API error — retrying (${transientTries}/3)`);
      await ctx.sleepUnlessStopped(Math.max(minSleep, Math.min(120_000, minSleep * 2)));
      continue;
    }
    return r;
  }
}

export { sleep };
