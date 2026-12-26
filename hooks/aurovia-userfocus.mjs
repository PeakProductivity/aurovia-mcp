#!/usr/bin/env node
// Aurovia user-engaged-time heartbeat ("deep work" auto-pomodoros).
//
// Fired by the Claude Code UserPromptSubmit hook (see ~/.claude/settings.json),
// so it fires ONLY when the human submits a prompt - never on the agent's own
// autonomous tool calls. That distinguishes "you driving" (deep work) from
// "the agent churning" (the PostToolUse coding heartbeat, source=claude-code).
//
// All sessions on this machine share ONE bucket per local day
// (sessionKey = ccfocus:<YYYY-MM-DD>), so the server's idle-capped accrual
// measures your WALL-CLOCK active time, not the sum of parallel sessions. The
// dashboard converts those minutes into auto-pomodoros (workMinutes each).
//
// Design rules: never block the session, never throw, always exit 0.

import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

const API_BASE = process.env.AUROVIA_API_BASE || 'https://api.getaurovia.com';
const POST_TIMEOUT_MS = 3_000;

function done() { process.exit(0); }

async function readStdin() {
  try {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    return raw;
  } catch { return ''; }
}

function readApiKey() {
  // Priority 1: environment variable
  if (process.env.AUROVIA_API_KEY) {
    return process.env.AUROVIA_API_KEY.trim();
  }

  // Priority 2: ~/.aurovia config file
  try {
    const configPath = path.join(homedir(), '.aurovia');
    const content = fs.readFileSync(configPath, 'utf8');
    const match = content.match(/^\s*api_key\s*=\s*(.+?)\s*$/m);
    if (match) return match[1].trim();
  } catch { /* ignore */ }

  return '';
}

function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function main() {
  // Hard wall-clock guard: if anything stalls, exit so the session never waits.
  setTimeout(done, POST_TIMEOUT_MS + 1500).unref();

  const raw = await readStdin();
  let data = {};
  try { data = JSON.parse(raw); } catch { /* ignore */ }

  const cwd = String(data.cwd || data.workingDirectory || process.cwd() || '').trim();
  const folder = cwd ? (cwd.split(/[\\/]+/).filter(Boolean).pop() || '') : '';

  const key = readApiKey();
  if (!key) return done();

  // One shared row per local day → wall-clock union of all sessions' activity.
  const sessionKey = `ccfocus:${localDateKey()}`;

  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), POST_TIMEOUT_MS);
    await fetch(`${API_BASE}/api/worklog/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
      body: JSON.stringify({ sessionKey, folder, source: 'user-focus' }),
      signal: ac.signal,
    }).catch(() => {});
    clearTimeout(t);
  } catch { /* ignore */ }
  return done();
}

main().catch(done);
