// Time collection is independent of task naming and focus-lease availability.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = process.env.AUROVIA_ACTIVITY_DIR || path.join(os.tmpdir(), 'aurovia-activity');
const API = process.env.AUROVIA_API_BASE || 'https://api.getaurovia.com';
const ALLOWED_SOURCES = new Set(['codex', 'claude-code', 'antigravity', 'gemini-cli', 'cursor', 'windsurf']);
const EVENTS = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd']);

function normalizeActivityEvent(rawEvent) {
  if (rawEvent === 'PreInvocation' || rawEvent === 'BeforeAgent') return 'UserPromptSubmit';
  if (rawEvent === 'PostInvocation' || rawEvent === 'AfterTool') return 'PostToolUse';
  if (rawEvent === 'BeforeTool') return 'PreToolUse';
  if (rawEvent === 'AfterAgent') return 'Stop';
  return rawEvent;
}

export function activityInterval(previous, event, at) {
  // A stopped session never credits the gap before the next prompt. Missing
  // lifecycle events and abandoned sessions are limited to five minutes.
  const start = previous?.active ? Math.max(previous.at, at - 300_000) : at;
  return { start: Math.min(start, at), end: at, active: !['Stop', 'SessionEnd'].includes(event) };
}

export async function queueActivity(data, source, folder, options = {}) {
  if (process.env.AUROVIA_NAMING_CHILD === '1' || data.agent_id || data.agentId) return;
  const event = normalizeActivityEvent(data.hook_event_name ?? data.hookEventName);
  const session = String(data.session_id ?? data.sessionId ?? data.conversationId ?? '').slice(0, 160);
  if (!EVENTS.has(event) || !session || !ALLOWED_SOURCES.has(source)) return;
  const skipUserFocus = options?.skipUserFocus === true;
  if (process.env.AUROVIA_USER_FOCUS_INLINE === '1') {
    return collect({ event, session, source, folder, skipUserFocus, at: Date.now() });
  }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--event'], {
    detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env: process.env,
  });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ event, session, source, folder, skipUserFocus, at: Date.now() }));
  child.unref();
}

async function collect(data) {
  if (!EVENTS.has(data.event) || !ALLOWED_SOURCES.has(data.source) || !Number.isFinite(data.at)) return;
  fs.mkdirSync(ROOT, { recursive: true });
  const id = crypto.createHash('sha256').update(`${data.source}:${data.session}`).digest('hex');
  const file = path.join(ROOT, `${id}.json`);
  const lock = `${file}.lock`;
  let handle;
  try {
    for (let i = 0; i < 100; i++) {
      try { handle = fs.openSync(lock, 'wx'); break; } catch {
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 30_000) fs.unlinkSync(lock); } catch {}
        await new Promise(r => setTimeout(r, 50));
      }
    }
    if (handle === undefined) return;
    let prior;
    try { prior = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    if (prior && data.at < prior.at) return;
    const interval = activityInterval(prior, data.event, data.at);
    const pending = prior?.pending || [];
    const date = new Date(data.at);
    const day = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    // Coalesce consecutive activity signals until the next flush.
    const last = pending[pending.length - 1];
    if (last?.day === day && last.end === interval.start && Boolean(last.skipUserFocus) === Boolean(data.skipUserFocus)) {
      last.end = interval.end;
    } else {
      pending.push({ day, start: Math.max(midnight, interval.start), end: interval.end, skipUserFocus: Boolean(data.skipUserFocus) });
    }
    const state = { at: data.at, active: interval.active, lastSent: prior?.lastSent || 0, syncOk: prior?.syncOk ?? null, pending: pending.slice(-200), source: data.source };
    fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
    if (interval.active && data.event !== 'UserPromptSubmit' && data.at - state.lastSent < 30_000) return;
    let config = '';
    if (!process.env.AUROVIA_API_KEY) config = fs.readFileSync(path.join(os.homedir(), '.aurovia'), 'utf8');
    const key = process.env.AUROVIA_API_KEY || config.match(/^\s*api_key\s*=\s*(\S+)/m)?.[1];
    if (!key) return;
    const retained = [];
    for (const span of state.pending) {
      if (data.at - span.end > 24 * 3600_000) continue;
      const body = { folder: String(data.folder || 'Unsorted').slice(0, 80), intervalStart: span.start, intervalEnd: span.end };
      let ok = true;
      // Headless automated runs (codex exec / daemons) count toward agent coding
      // time only - they must not inflate human IDE user-focus Pomodoros.
      const targets = span.skipUserFocus
        ? [[data.source, `activity:${data.source}:${span.day}:${id.slice(0,32)}`]]
        : [[data.source, `activity:${data.source}:${span.day}:${id.slice(0,32)}`], ['user-focus', `ccfocus:${span.day}`]];
      for (const [source, sessionKey] of targets) {
        try {
          const result = await fetch(`${API}/api/worklog/heartbeat`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
            body: JSON.stringify({ ...body, source, sessionKey }), signal: AbortSignal.timeout(2000),
          });
          if (!result.ok) ok = false;
        } catch { ok = false; }
      }
      if (!ok) retained.push(span);
    }
    fs.writeFileSync(file, JSON.stringify({ ...state, pending: retained, lastSent: data.at, syncOk: retained.length === 0 }), { mode: 0o600 });
  } finally {
    if (handle !== undefined) { fs.closeSync(handle); try { fs.unlinkSync(lock); } catch {} }
  }
}

if (process.argv.includes('--event')) {
  const timeout = setTimeout(() => process.exit(0), 15_000);
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  try { await collect(JSON.parse(raw)); } catch { /* Never interrupt the editor. */ }
  clearTimeout(timeout);
}
