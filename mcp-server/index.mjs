#!/usr/bin/env node
// Aurovia MCP server.
//
// Gives a Claude Code / Codex session model-invoked tools to (a) log WHAT it is
// working on into the user's Aurovia worklog, and (b) create/list/mutate tasks
// in the dashboard. The reliable "how long" time signal comes from the
// PostToolUse hook; this MCP layer adds the semantic "what" and hands-free task
// control on top.
//
// All calls authenticate with the Aurovia API key, read from:
// - AUROVIA_API_KEY or AUROVIA_TASKFLOW_API_KEY environment variable (highest priority)
// - AUROVIA_API_BASE environment variable (defaults to https://api.getaurovia.com)
// - AUROVIA_ENV_MASTER (or AUROVIA_ENV_MASTER)
// - ~/.aurovia config file (api_key = value)

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import crypto from 'node:crypto';
import { redactSensitiveText, sanitizeText } from './security.mjs';

const API_BASE = process.env.AUROVIA_API_BASE || 'https://api.getaurovia.com';
const ENV_MASTER = process.env.AUROVIA_ENV_MASTER || '';

function readKey() {
  // Priority 1: environment variable
  const direct = process.env.AUROVIA_API_KEY || process.env.AUROVIA_TASKFLOW_API_KEY;
  if (direct) return direct.trim();

  // Priority 2: optional shared environment file when AUROVIA_ENV_MASTER is explicitly configured.
  if (ENV_MASTER) {
    for (const name of ['AUROVIA_TASKFLOW_API_KEY', 'AUROVIA_API_KEY']) {
      try {
        const txt = fs.readFileSync(ENV_MASTER, 'utf8');
        const match = txt.match(new RegExp(`^\\s*${name}\\s*=\\s*(\\S+)\\s*$`, 'm'));
        if (match?.[1]?.trim()) return match[1].trim();
      } catch { /* optional */ }
    }
  }

  // Priority 3: ~/.aurovia config file
  try {
    const configPath = path.join(homedir(), '.aurovia');
    const txt = fs.readFileSync(configPath, 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      if (line.startsWith('api_key=')) return line.slice('api_key='.length).trim();
    }
  } catch { /* ignore */ }

  return '';
}

async function api(method, path, body) {
  const key = readKey();
  if (!key) return { ok: false, status: 0, json: { error: 'No Aurovia API key configured' } };
  let res;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3_000);
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, status: 0, json: { error: redactSensitiveText(String(e?.message || e)) } };
  }
  clearTimeout(timer);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { ok: res.ok, status: res.status, json };
}

const ok = (text) => ({ content: [{ type: 'text', text: redactSensitiveText(String(text)) }] });
const fail = (r) => ok(`Failed (HTTP ${r.status}): ${redactSensitiveText(JSON.stringify(r.json))}`);

const server = new McpServer({ name: 'aurovia', version: '1.0.0' });
let currentFocus = null;

function focusTaskKey(value) {
  return crypto.createHash('sha256').update(String(value || 'focus')).digest('hex').slice(0, 18);
}

function focusSessionKey(source, taskId, taskName) {
  const supplied = process.env.AUROVIA_FOCUS_SESSION_KEY?.trim();
  if (supplied) return supplied.slice(0, 180);
  const processKey = process.env.AUROVIA_SESSION_ID?.trim() || String(process.pid);
  return `mcp:${source}:${processKey}:${focusTaskKey(taskId || taskName)}`.slice(0, 180);
}

function focusPayload(args, source, sessionKey, completeTemporary) {
  const project = sanitizeText(args.project || process.env.AUROVIA_PROJECT || 'Unsorted', 80) || 'Unsorted';
  const taskId = sanitizeText(args.taskId, 160);
  const taskName = sanitizeText(args.taskName, 220);
  const safeSessionKey = sanitizeText(sessionKey, 180);
  const body = {
    sessionKey: safeSessionKey,
    source,
    activityKind: 'agent',
    folder: project,
    project,
    taskId: taskId || undefined,
    // The API treats taskId as authoritative. Avoid sending a stale or
    // mismatched candidate alongside an id when reusing an existing lease.
    taskName: taskId ? undefined : (taskName || undefined),
    plannedSeconds: Number.isFinite(args.plannedSeconds) && args.plannedSeconds > 0 ? args.plannedSeconds : 1500,
    explicit: true,
  };
  if (completeTemporary) body.completeTemporary = true;
  return body;
}

const ALLOWED_MCP_SOURCES = new Set([
  'claude-code',
  'codex',
  'antigravity',
  'gemini-cli',
  'cursor',
  'windsurf',
  'opencode',
  'mcp',
]);

function focusSource(source) {
  const s = String(source || process.env.AUROVIA_AGENT_SOURCE || '').trim().toLowerCase();
  return ALLOWED_MCP_SOURCES.has(s) ? s : 'mcp';
}

// Log what you're working on (the semantic layer over the time signal)
server.tool(
  'aurovia_log_work',
  'Record what you are currently working on in the user\'s Aurovia dashboard. Attributes a short summary to a project/stream for today. Use the project folder or stream name (e.g. "MyApp", "API"); unknown names land in Unsorted.',
  {
    project: z.string().describe('Project folder or Aurovia stream name'),
    summary: z.string().describe('Short note on what you worked on'),
    source: z.enum(['claude-code', 'codex', 'antigravity', 'gemini-cli', 'cursor', 'windsurf', 'opencode', 'mcp']).optional().describe('Agent client source identifier'),
  },
  async ({ project, summary, source }) => {
    const safeProject = sanitizeText(project, 80) || 'Unsorted';
    const safeSummary = sanitizeText(summary, 500);
    const resolvedSource = focusSource(source);
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const r = await api('POST', '/api/worklog/heartbeat', {
      sessionKey: `${resolvedSource}:${safeProject}:${today}`,
      folder: safeProject,
      source: resolvedSource,
      summary: safeSummary,
    });
    return r.ok ? ok(`Logged to "${r.json.stream}" (${resolvedSource}).`) : fail(r);
  },
);

// Create a task
server.tool(
  'aurovia_add_task',
  'Add a task to the user\'s Aurovia dashboard. It appears the next time they open an Aurovia tab.',
  {
    name: z.string().describe('Task title'),
    project: z.string().optional().describe('Stream name (e.g. "Frontend") to file it into; omit for Inbox'),
    description: z.string().optional().describe('Long description / method / steps'),
    priority: z.enum(['p0', 'p1', 'p2']).optional(),
    tag: z.enum(['feat', 'fix', 'mktg']).optional(),
    section: z.enum(['today', 'inbox']).optional(),
  },
  async (args) => {
    const safeArgs = {
      ...args,
      name: sanitizeText(args.name, 220),
      project: args.project === undefined ? undefined : sanitizeText(args.project, 80),
      description: args.description === undefined ? undefined : sanitizeText(args.description, 2_000),
    };
    const r = await api('POST', '/api/taskflow-inbox', safeArgs);
    return r.ok ? ok(`Added "${args.name}"${args.project ? ` to ${args.project}` : ''}. (pending ${r.json.pending_total})`) : fail(r);
  },
);

// List tasks
server.tool(
  'aurovia_list_tasks',
  'List the user\'s current Aurovia tasks (id, name, project, priority). Use the ids with aurovia_update_task.',
  { includeDone: z.boolean().optional() },
  async ({ includeDone }) => {
    const r = await api('GET', `/api/agent/tasks${includeDone ? '?includeDone=true' : ''}`);
    if (!r.ok) return fail(r);
    const tasks = Array.isArray(r.json.tasks) ? r.json.tasks : [];
    const lines = tasks.map((t) => `${t.done ? '[x]' : '[ ]'} ${t.priority} ${t.name}  (id=${t.id}, project=${t.project || 'inbox'})`);
    return ok(lines.length ? `${tasks.length} task(s):\n${lines.join('\n')}` : 'No tasks.');
  },
);

// Mutate a task (complete / edit / delete / archive)
server.tool(
  'aurovia_update_task',
  'Complete, uncomplete, edit, or archive an existing Aurovia task by id (get ids from aurovia_list_tasks).',
  {
    taskId: z.string(),
    op: z.enum(['complete', 'uncomplete', 'archive', 'edit']),
    name: z.string().optional(),
    description: z.string().optional(),
    priority: z.enum(['p0', 'p1', 'p2']).optional(),
    tag: z.enum(['feat', 'fix', 'mktg']).optional(),
    project: z.string().optional(),
    section: z.enum(['today', 'inbox']).optional(),
  },
  async ({ taskId, op, ...rest }) => {
    const cmd = { op, taskId: sanitizeText(taskId, 160) };
    for (const [k, v] of Object.entries(rest)) {
      if (v === undefined) continue;
      cmd[k] = typeof v === 'string' ? sanitizeText(v, k === 'description' ? 2_000 : 220) : v;
    }
    const r = await api('POST', '/api/agent/tasks/commands', { commands: [cmd] });
    return r.ok ? ok(`Queued ${op} for ${taskId}. Applies on next Aurovia tab focus.`) : fail(r);
  },
);

// Status: measured time per stream today / this week
server.tool(
  'aurovia_status',
  'Show how much time has been logged per Aurovia stream today and this week (from Claude Code / Codex sessions).',
  {},
  async () => {
    const r = await api('GET', '/api/worklog/summary');
    if (!r.ok) return fail(r);
    const today = r.json.todayMinutesByStream || {};
    const week = r.json.weekMinutesByStream || {};
    const fmt = (m) => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${k}: ${v}m`).join('\n') || '  (none)';
    return ok(`Today:\n${fmt(today)}\n\nThis week:\n${fmt(week)}`);
  },
);

server.tool(
  'aurovia_focus_start',
  'Start or reuse a focused Aurovia task lease. Omit taskId to let Aurovia match or create the task from taskName.',
  {
    taskName: z.string().optional().describe('Sanitized task title to match or create'),
    taskId: z.string().optional().describe('Existing open Aurovia task id'),
    project: z.string().optional().describe('Project or stream alias'),
    plannedSeconds: z.number().int().nonnegative().optional(),
    sessionKey: z.string().optional().describe('Stable focus lease key; reused for pause/finish'),
    source: z.enum(['codex', 'claude-code', 'antigravity', 'gemini-cli', 'cursor', 'windsurf', 'opencode', 'mcp']).optional(),
  },
  async (args) => {
    const safeArgs = {
      ...args,
      taskName: sanitizeText(args.taskName, 220),
      taskId: sanitizeText(args.taskId, 160),
      project: sanitizeText(args.project, 80),
    };
    if (!safeArgs.taskId && !safeArgs.taskName) return ok('No focus started: provide taskId or taskName.');
    const source = focusSource(safeArgs.source);
    const sessionKey = safeArgs.sessionKey?.trim() || focusSessionKey(source, safeArgs.taskId, safeArgs.taskName);
    const body = focusPayload(safeArgs, source, sessionKey, false);
    const r = await api('POST', '/api/agent/focus/start-or-create', body);
    if (!r.ok) return fail(r);
    if (r.json?.skipped) {
      return ok(`No focus started (${r.json.reason || 'skipped'}). Provide a more specific taskName or an existing taskId.`);
    }
    const taskId = r.json?.taskId || r.json?.task?.id || r.json?.focus?.taskId || safeArgs.taskId;
    currentFocus = { ...safeArgs, source, sessionKey, taskId };
    return ok(`Focus started${safeArgs.taskName ? ` on "${safeArgs.taskName}"` : ''}. (session ${sessionKey})`);
  },
);

server.tool(
  'aurovia_focus_status',
  'Show the current MCP focus lease and open Aurovia tasks. This is read-only.',
  {},
  async () => {
    const query = currentFocus?.sessionKey ? `?sessionKey=${encodeURIComponent(currentFocus.sessionKey)}` : '';
    const r = await api('GET', `/api/agent/focus/status${query}`);
    if (!r.ok) return fail(r);
    const leases = Array.isArray(r.json.leases) ? r.json.leases : (r.json.lease ? [r.json.lease] : []);
    const current = currentFocus
      ? `Current lease: ${currentFocus.taskId || currentFocus.taskName || 'unnamed'} (${currentFocus.sessionKey})`
      : 'Current lease: none in this MCP process';
    const lines = leases.slice(0, 20).map((lease) => `${lease.taskId} ${lease.taskName || ''}${lease.project ? ` [${lease.project}]` : ''} (${lease.state})`);
    return ok(`${current}\nFocus leases: ${leases.length}${lines.length ? `\n${lines.join('\n')}` : ''}`);
  },
);

server.tool(
  'aurovia_focus_pause',
  'Pause the current Aurovia task focus lease.',
  {
    sessionKey: z.string().optional(),
    taskId: z.string().optional(),
    taskName: z.string().optional(),
    project: z.string().optional(),
    plannedSeconds: z.number().int().nonnegative().optional(),
    source: z.enum(['codex', 'claude-code', 'antigravity', 'gemini-cli', 'cursor', 'windsurf', 'opencode', 'mcp']).optional(),
  },
  async (args) => {
    const focus = currentFocus || args;
    const source = focusSource(args.source || focus.source);
    const sessionKey = args.sessionKey?.trim() || focus.sessionKey || focusSessionKey(source, args.taskId || focus.taskId, args.taskName || focus.taskName);
    const body = focusPayload({ ...focus, ...args }, source, sessionKey, false);
    const r = await api('POST', '/api/agent/focus/pause', body);
    if (!r.ok) return fail(r);
    if (currentFocus) currentFocus = { ...currentFocus, paused: true };
    return ok('Focus paused.');
  },
);

server.tool(
  'aurovia_focus_finish',
  'Finish the current Aurovia task focus lease and complete temporary focus bookkeeping.',
  {
    sessionKey: z.string().optional(),
    taskId: z.string().optional(),
    taskName: z.string().optional(),
    project: z.string().optional(),
    plannedSeconds: z.number().int().nonnegative().optional(),
    source: z.enum(['codex', 'claude-code', 'antigravity', 'gemini-cli', 'cursor', 'windsurf', 'opencode', 'mcp']).optional(),
  },
  async (args) => {
    const focus = currentFocus || args;
    const source = focusSource(args.source || focus.source);
    const sessionKey = args.sessionKey?.trim() || focus.sessionKey || focusSessionKey(source, args.taskId || focus.taskId, args.taskName || focus.taskName);
    const body = focusPayload({ ...focus, ...args }, source, sessionKey, true);
    const r = await api('POST', '/api/agent/focus/finish', body);
    if (!r.ok) return fail(r);
    currentFocus = null;
    return ok('Focus finished.');
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
