#!/usr/bin/env node
// Compatibility launcher for already-running Claude sessions.
import { queueActivity } from './aurovia-activity.mjs';
const POST_TIMEOUT_MS = 3_000;

function done() { process.exit(0); }

async function readStdin() {
  try {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    return raw;
  } catch { return ''; }
}

async function main() {
  // Hard wall-clock guard: if anything stalls, exit so the session never waits.
  setTimeout(done, POST_TIMEOUT_MS + 1500).unref();

  const raw = await readStdin();
  let data = {};
  try { data = JSON.parse(raw); } catch { /* ignore */ }

  // Compatibility for already-running Claude sessions whose hook list still
  // includes this launcher. Both paths share the same activity state/throttle.
  const activeFolder = String(data.cwd || data.workingDirectory || '').split(/[\\/]+/).filter(Boolean).pop() || 'Unsorted';
  await queueActivity({ ...data, hook_event_name: data.hook_event_name || 'PostToolUse' }, 'claude-code', activeFolder);
  return done();
}

main().catch(done);
