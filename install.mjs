#!/usr/bin/env node
// Aurovia editor integration installer.
//
// Detects ~/.claude, copies hook scripts and MCP server, idempotently merges
// hook registrations into ~/.claude/settings.json with backup, stores the API
// key in ~/.aurovia, and prints verification instructions.

import fs from 'node:fs';
import path from 'node:path';
import { homedir, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HOME = homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const HOOKS_DIR = path.join(CLAUDE_DIR, 'hooks');
const MCP_SERVERS_DIR = path.join(CLAUDE_DIR, 'mcp-servers');
const CODEX_DIR = path.join(HOME, '.codex');
const CODEX_HOOKS_DIR = path.join(CODEX_DIR, 'hooks');
const CODEX_HOOKS_FILE = path.join(CODEX_DIR, 'hooks.json');
const CLAUDE_USER_CONFIG_FILE = path.join(HOME, '.claude.json');
const GEMINI_DIR = path.join(HOME, '.gemini');
const GEMINI_SETTINGS_FILE = path.join(GEMINI_DIR, 'settings.json');
const ANTIGRAVITY_MCP_FILE = path.join(GEMINI_DIR, 'antigravity', 'mcp_config.json');
const CURSOR_DIR = path.join(HOME, '.cursor');
const CURSOR_MCP_FILE = path.join(CURSOR_DIR, 'mcp.json');
const WINDSURF_DIR = path.join(HOME, '.codeium', 'windsurf');
const WINDSURF_MCP_FILE = path.join(WINDSURF_DIR, 'mcp_config.json');
const AUROVIA_MCP_DIR = path.join(HOME, '.aurovia-mcp');
const CONFIG_FILE = path.join(HOME, '.aurovia');
const SETTINGS_FILE = path.join(CLAUDE_DIR, 'settings.json');
const BACKUP_SUFFIX = `.backup.${Date.now()}`;
const ENV_MASTER = process.env.AUROVIA_ENV_MASTER || '';

const isWindows = platform() === 'win32';

function log(...msg) { console.log('[Aurovia Setup]', ...msg); }
function err(...msg) { console.error('[Aurovia Setup ERROR]', ...msg); }

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function copyFile(src, dst) {
  const content = fs.readFileSync(src, 'utf8');
  fs.writeFileSync(dst, content, 'utf8');
  if (!isWindows) {
    fs.chmodSync(dst, 0o755);
  }
}

export function readJsonConfig(file, fsApi = fs) {
  if (!fsApi.existsSync(file)) return {};

  let parsed;
  try {
    parsed = JSON.parse(fsApi.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot safely read JSON config at ${file}; no configuration was overwritten.`, { cause: error });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`JSON config at ${file} must contain an object; no configuration was overwritten.`);
  }

  return parsed;
}

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function shellQuote(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`;
}

function isAbsoluteExecutablePath(value) {
  return path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\');
}

function cleanExecutablePath(value) {
  const text = String(value || '').trim();
  const unquoted = text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))
    ? text.slice(1, -1).trim()
    : text;
  if (!unquoted) return '';
  return isAbsoluteExecutablePath(unquoted) ? unquoted : path.resolve(unquoted);
}

function psDoubleQuoteEscape(value) {
  return String(value).replace(/[`"$]/g, '`$&');
}

export function buildWindowsWorklogScript(nodePath = resolveNodeExecutable()) {
  const resolvedNode = cleanExecutablePath(nodePath) || resolveNodeExecutable();
  return `$ErrorActionPreference = "SilentlyContinue"\n& "${psDoubleQuoteEscape(resolvedNode)}" "$HOME\\.claude\\hooks\\aurovia-worklog.mjs" 2>$null\nexit 0\n`;
}

export function resolveNodeExecutable({ env = process.env, execPath = process.execPath } = {}) {
  const override = cleanExecutablePath(env?.AUROVIA_NODE_PATH);
  return override || cleanExecutablePath(execPath) || process.execPath;
}

export function resolveApiKey({ env = process.env, configText = '', envMasterText = '' } = {}) {
  const direct = env?.AUROVIA_API_KEY || env?.AUROVIA_TASKFLOW_API_KEY;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const configured = String(configText || '').match(/^\s*api_key\s*=\s*(\S+)\s*$/im)?.[1];
  if (configured?.trim()) return configured.trim();
  for (const name of ['AUROVIA_TASKFLOW_API_KEY', 'AUROVIA_API_KEY']) {
    const masterValue = String(envMasterText || '').match(new RegExp(`^\\s*${name}\\s*=\\s*(\\S+)\\s*$`, 'm'))?.[1];
    if (masterValue?.trim()) return masterValue.trim();
  }
  return '';
}

const MCP_DEPENDENCIES = [
  ['@modelcontextprotocol', 'sdk'],
  ['zod'],
];

export function mcpDependenciesAvailable(directory, fsApi = fs) {
  return MCP_DEPENDENCIES.every((parts) => fsApi.existsSync(path.join(directory, 'node_modules', ...parts)));
}

export function installMcpDependencies(directory, { spawnSyncImpl = spawnSync, platformName = platform() } = {}) {
  if (mcpDependenciesAvailable(directory)) return true;
  const npmArgs = [
    'install',
    '--omit=dev',
    '--no-package-lock',
    '--no-audit',
    '--no-fund',
    '--ignore-scripts',
  ];
  const command = platformName === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'npm';
  const args = platformName === 'win32'
    ? ['/d', '/s', '/c', 'npm.cmd', ...npmArgs]
    : npmArgs;
  try {
    const result = spawnSyncImpl(command, args, { cwd: directory, stdio: 'ignore', timeout: 120_000 });
    return result?.status === 0 && mcpDependenciesAvailable(directory);
  } catch {
    return false;
  }
}

export function focusHookCommand(scriptPath, source, nodePath = resolveNodeExecutable()) {
  return `${shellQuote(cleanExecutablePath(nodePath) || resolveNodeExecutable())} ${shellQuote(scriptPath)} --source ${source}`;
}

export function createFocusHookEntry(scriptPath, source, event, nodePath = resolveNodeExecutable()) {
  const handler = {
    type: 'command',
    command: focusHookCommand(scriptPath, source, nodePath),
    timeout: event === 'SessionEnd' ? 3 : 4,
  };
  if (event === 'PostToolUse') handler.async = true;
  return {
    matcher: '.*',
    hooks: [handler],
  };
}

function hookEntryContains(entry, scriptPath, source) {
  const handlers = Array.isArray(entry?.hooks) ? entry.hooks : [];
  const marker = `--source ${source}`;
  return handlers.some((handler) => String(handler?.command || '').includes(scriptPath) && String(handler?.command || '').includes(marker));
}

function ensureNestedHookEvent(config, event, entry, scriptPath, source) {
  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) config.hooks = {};
  const existing = config.hooks[event];
  const entries = Array.isArray(existing)
    ? [...existing]
    : (existing && typeof existing === 'object' ? [existing] : []);
  if (!entries.some((item) => hookEntryContains(item, scriptPath, source))) entries.push(entry);
  config.hooks[event] = entries;
  return config;
}

function commandEntryHasMarker(entry, marker) {
  const flatCommand = [entry?.command, ...(Array.isArray(entry?.args) ? entry.args : [])]
    .filter(Boolean)
    .join(' ');
  const nestedCommand = Array.isArray(entry?.hooks)
    ? entry.hooks.map((handler) => handler?.command).filter(Boolean).join(' ')
    : '';
  return `${flatCommand} ${nestedCommand}`.includes(marker);
}

function commandHandlerHasMarker(handler, marker) {
  const command = [handler?.command, ...(Array.isArray(handler?.args) ? handler.args : [])]
    .filter(Boolean)
    .join(' ');
  return command.includes(marker);
}

export function removeNestedCommandHook(config, event, marker) {
  const hooks = config?.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return config;
  const existing = hooks[event];
  const entries = Array.isArray(existing)
    ? existing
    : (existing && typeof existing === 'object' ? [existing] : []);
  const retained = [];
  for (const entry of entries) {
    if (Array.isArray(entry?.hooks)) {
      const handlers = entry.hooks.filter((handler) => !commandHandlerHasMarker(handler, marker));
      if (handlers.length > 0) retained.push({ ...entry, hooks: handlers });
      continue;
    }
    if (!commandEntryHasMarker(entry, marker)) retained.push(entry);
  }
  if (retained.length > 0) hooks[event] = retained;
  else delete hooks[event];
  return config;
}

export function ensureNestedCommandHook(config, event, command, marker) {
  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) config.hooks = {};
  const existing = config.hooks[event];
  const entries = Array.isArray(existing)
    ? [...existing]
    : (existing && typeof existing === 'object' ? [existing] : []);
  if (!entries.some((entry) => commandEntryHasMarker(entry, marker))) {
    entries.push({
      matcher: '.*',
      hooks: [{ type: 'command', command, timeout: 4 }],
    });
  }
  config.hooks[event] = entries;
  return config;
}

export function addClaudeFocusHooks(settings, scriptPath, source = 'claude-code', nodePath = resolveNodeExecutable()) {
  const next = settings && typeof settings === 'object' ? settings : {};
  for (const event of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd', 'SubagentStart', 'SubagentStop']) {
    ensureNestedHookEvent(next, event, createFocusHookEntry(scriptPath, source, event, nodePath), scriptPath, source);
  }
  return next;
}

export function addCodexFocusHooks(config, scriptPath, source = 'codex', nodePath = resolveNodeExecutable()) {
  const next = config && typeof config === 'object' ? config : {};
  for (const event of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd', 'SubagentStart', 'SubagentStop']) {
    ensureNestedHookEvent(next, event, createFocusHookEntry(scriptPath, source, event, nodePath), scriptPath, source);
  }
  return next;
}

export function createMcpServerEntry(serverPath, nodePath = resolveNodeExecutable(), agentSource) {
  const entry = { command: cleanExecutablePath(nodePath) || resolveNodeExecutable(), args: [serverPath] };
  if (agentSource) {
    entry.env = { AUROVIA_AGENT_SOURCE: agentSource };
  }
  return entry;
}

export function ensureMcpServerEntry(settings, serverPath, nodePath = resolveNodeExecutable(), agentSource) {
  const next = settings && typeof settings === 'object' ? settings : {};
  if (!next.mcpServers || typeof next.mcpServers !== 'object' || Array.isArray(next.mcpServers)) next.mcpServers = {};
  if (!next.mcpServers.aurovia) {
    next.mcpServers.aurovia = createMcpServerEntry(serverPath, nodePath, agentSource);
  } else if (typeof next.mcpServers.aurovia === 'object' && !Array.isArray(next.mcpServers.aurovia)) {
    // Upgrade older registrations to the current executable and installed
    // server path while preserving optional fields such as env.
    next.mcpServers.aurovia = {
      ...next.mcpServers.aurovia,
      command: cleanExecutablePath(nodePath) || resolveNodeExecutable(),
      args: [serverPath],
      ...(agentSource ? { env: { ...(next.mcpServers.aurovia.env || {}), AUROVIA_AGENT_SOURCE: agentSource } } : {}),
    };
  }
  return next;
}

export function removeLegacyMcpServerEntry(settings) {
  const servers = settings?.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers) || !Object.hasOwn(servers, 'aurovia')) {
    return settings;
  }
  delete servers.aurovia;
  if (Object.keys(servers).length === 0) delete settings.mcpServers;
  return settings;
}

export function pathsReferToSameFile(left, right, realpathImpl = fs.realpathSync) {
  if (!left || !right) return false;
  try {
    return realpathImpl(left) === realpathImpl(right);
  } catch {
    return path.resolve(left) === path.resolve(right);
  }
}

function isMainModule() {
  return pathsReferToSameFile(process.argv[1], __filename);
}

function removeMcpEntry(config) {
  if (!config || typeof config !== 'object' || !config.mcpServers || typeof config.mcpServers !== 'object') {
    return config;
  }
  const next = { ...config, mcpServers: { ...config.mcpServers } };
  delete next.mcpServers.aurovia;
  return next;
}

function runUninstall() {
  log('Removing Aurovia integration entries...');
  const removeIfExists = (file) => {
    try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch { /* ignore */ }
  };

  if (fs.existsSync(HOOKS_DIR)) {
    for (const f of ['aurovia-worklog.mjs', 'aurovia-worklog.sh', 'aurovia-worklog.ps1', 'aurovia-task-focus.mjs', 'aurovia-activity.mjs']) {
      removeIfExists(path.join(HOOKS_DIR, f));
    }
  }
  if (fs.existsSync(CODEX_HOOKS_DIR)) {
    for (const f of ['aurovia-task-focus.mjs', 'aurovia-activity.mjs']) {
      removeIfExists(path.join(CODEX_HOOKS_DIR, f));
    }
  }

  const updateJsonSafe = (file, transform) => {
    if (!fs.existsSync(file)) return;
    const current = readJsonConfig(file);
    fs.copyFileSync(file, file + BACKUP_SUFFIX);
    writeJson(file, transform(current));
    log(`Updated ${file} (backup saved)`);
  };

  updateJsonSafe(SETTINGS_FILE, (cfg) => {
    let next = removeLegacyMcpServerEntry(cfg);
    for (const ev of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd', 'SubagentStart', 'SubagentStop']) {
      next = removeNestedCommandHook(next, ev, 'aurovia-');
    }
    return next;
  });
  updateJsonSafe(CLAUDE_USER_CONFIG_FILE, removeMcpEntry);
  updateJsonSafe(CODEX_HOOKS_FILE, (cfg) => {
    let next = cfg;
    for (const ev of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd', 'SubagentStart', 'SubagentStop']) {
      next = removeNestedCommandHook(next, ev, 'aurovia-');
    }
    return next;
  });
  updateJsonSafe(GEMINI_SETTINGS_FILE, removeMcpEntry);
  updateJsonSafe(ANTIGRAVITY_MCP_FILE, removeMcpEntry);
  updateJsonSafe(CURSOR_MCP_FILE, removeMcpEntry);
  updateJsonSafe(WINDSURF_MCP_FILE, removeMcpEntry);

  log('Aurovia hooks and MCP entries removed. Delete ~/.aurovia manually if you also want to remove your saved API key.');
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--uninstall') {
    runUninstall();
    return;
  }
  // Prefer environment/configuration so the key never needs to appear in
  // shell history or process arguments.
  if (process.argv.length > 2) {
    err('Do not pass an API key as a command-line argument. Set AUROVIA_API_KEY/AUROVIA_TASKFLOW_API_KEY, configure ~/.aurovia, or run with --uninstall.');
    process.exit(1);
  }
  let configText = '';
  try { configText = fs.readFileSync(CONFIG_FILE, 'utf8'); } catch { /* optional */ }
  let envMasterText = '';
  if (ENV_MASTER) {
    try { envMasterText = fs.readFileSync(ENV_MASTER, 'utf8'); } catch { /* optional */ }
  }
  const apiKey = resolveApiKey({ env: process.env, configText, envMasterText });
  if (!apiKey) {
    console.log('\nAurovia editor integration setup\n');
    console.log('To get your API key:');
    console.log('  1. Open Aurovia (new tab)');
    console.log('  2. Press Ctrl+K to open Command Center');
    console.log('  3. Go to Settings > API Access');
    console.log('  4. Click "Generate New Key"');
    console.log('  5. Set AUROVIA_API_KEY or AUROVIA_TASKFLOW_API_KEY in the environment, or save it in ~/.aurovia\n');
    err('No API key found. Set AUROVIA_API_KEY/AUROVIA_TASKFLOW_API_KEY, configure ~/.aurovia, or use the environment file.');
    process.exit(1);
  }

  const hasClaude = fs.existsSync(CLAUDE_DIR);
  const hasCodex = fs.existsSync(CODEX_DIR);
  const hasGemini = fs.existsSync(GEMINI_DIR);
  const hasAntigravity = fs.existsSync(path.join(GEMINI_DIR, 'antigravity'));
  const hasCursor = fs.existsSync(CURSOR_DIR);
  const hasWindsurf = fs.existsSync(WINDSURF_DIR);

  if (!hasClaude && !hasCodex && !hasGemini && !hasAntigravity && !hasCursor && !hasWindsurf) {
    err('No supported AI coding client detected (~/.claude, ~/.codex, ~/.gemini, ~/.cursor, or ~/.codeium/windsurf).');
    process.exit(1);
  }

  const srcHooksDir = path.join(__dirname, 'hooks');
  const srcMcpDir = path.join(__dirname, 'mcp-server');
  const srcSecurityFile = path.join(__dirname, 'security.mjs');

  if (!fs.existsSync(srcHooksDir) || !fs.existsSync(srcMcpDir) || !fs.existsSync(srcSecurityFile)) {
    err(`Integration files not found. Expected hooks at ${srcHooksDir}, mcp-server at ${srcMcpDir}, and security module at ${srcSecurityFile}`);
    process.exit(1);
  }

  // Validate every existing JSON config before copying or writing anything.
  // If one is malformed, the installer stops without changing the install.
  let settings = hasClaude ? readJsonConfig(SETTINGS_FILE) : {};
  let claudeUserConfig = hasClaude ? readJsonConfig(CLAUDE_USER_CONFIG_FILE) : {};
  let codexHooks = hasCodex ? readJsonConfig(CODEX_HOOKS_FILE) : {};
  let geminiSettings = hasGemini ? readJsonConfig(GEMINI_SETTINGS_FILE) : {};
  let antigravityMcp = hasAntigravity ? readJsonConfig(ANTIGRAVITY_MCP_FILE) : {};
  let cursorMcp = hasCursor ? readJsonConfig(CURSOR_MCP_FILE) : {};
  let windsurfMcp = hasWindsurf ? readJsonConfig(WINDSURF_MCP_FILE) : {};

  log('Installing Aurovia integration...\n');
  const nodeExecutable = resolveNodeExecutable();

  // Create directories only for clients that are already installed.
  if (hasClaude) {
    ensureDir(HOOKS_DIR);
    ensureDir(MCP_SERVERS_DIR);
    copyFile(srcSecurityFile, path.join(CLAUDE_DIR, 'security.mjs'));
    copyFile(srcSecurityFile, path.join(MCP_SERVERS_DIR, 'security.mjs'));
  }
  if (hasCodex) {
    ensureDir(CODEX_HOOKS_DIR);
    copyFile(srcSecurityFile, path.join(CODEX_DIR, 'security.mjs'));
  }
  log(`Directories ready`);

  if (hasClaude) {
    // Keep the passive agent worklog hook and install the shared focus bridge.
    // Human prompt tracking now lives in the shared bridge for both clients.
    copyFile(path.join(srcHooksDir, 'aurovia-worklog.mjs'), path.join(HOOKS_DIR, 'aurovia-worklog.mjs'));
    copyFile(path.join(srcHooksDir, 'aurovia-task-focus.mjs'), path.join(HOOKS_DIR, 'aurovia-task-focus.mjs'));
    copyFile(path.join(srcHooksDir, 'aurovia-activity.mjs'), path.join(HOOKS_DIR, 'aurovia-activity.mjs'));
  }
  if (hasCodex) {
    copyFile(path.join(srcHooksDir, 'aurovia-task-focus.mjs'), path.join(CODEX_HOOKS_DIR, 'aurovia-task-focus.mjs'));
    copyFile(path.join(srcHooksDir, 'aurovia-activity.mjs'), path.join(CODEX_HOOKS_DIR, 'aurovia-activity.mjs'));
  }

  // Copy shell launcher scripts
  if (hasClaude && isWindows) {
    // For Windows, use PowerShell wrappers with the resolved absolute Node binary
    const psWorklog = buildWindowsWorklogScript(nodeExecutable);
    fs.writeFileSync(path.join(HOOKS_DIR, 'aurovia-worklog.ps1'), psWorklog, 'utf8');
  } else if (hasClaude) {
    copyFile(
      path.join(srcHooksDir, 'aurovia-worklog.sh'),
      path.join(HOOKS_DIR, 'aurovia-worklog.sh')
    );
  }

  log(`Hook scripts copied`);

  // Copy MCP server files into a client-neutral directory (or ~/.claude/mcp-servers/aurovia when Claude exists)
  const dstMcpDir = hasClaude ? path.join(MCP_SERVERS_DIR, 'aurovia') : path.join(AUROVIA_MCP_DIR, 'aurovia');
  const mcpParentDir = path.dirname(dstMcpDir);
  ensureDir(mcpParentDir);
  copyFile(srcSecurityFile, path.join(mcpParentDir, 'security.mjs'));
  ensureDir(dstMcpDir);
  copyFile(srcSecurityFile, path.join(dstMcpDir, 'security.mjs'));
  copyFile(path.join(srcMcpDir, 'index.mjs'), path.join(dstMcpDir, 'index.mjs'));
  copyFile(path.join(srcMcpDir, 'package.json'), path.join(dstMcpDir, 'package.json'));
  if (fs.existsSync(path.join(srcMcpDir, 'README.md'))) {
    copyFile(path.join(srcMcpDir, 'README.md'), path.join(dstMcpDir, 'README.md'));
  }
  const mcpReady = installMcpDependencies(dstMcpDir);
  if (mcpReady) {
    log(`MCP server ready at ${dstMcpDir}`);
  } else {
    log('MCP dependencies are unavailable. Hooks remain installed; MCP registration was skipped.');
  }

  // Save API key to ~/.aurovia
  fs.writeFileSync(CONFIG_FILE, `api_key=${apiKey}\n`, 'utf8');
  if (!isWindows) {
    fs.chmodSync(CONFIG_FILE, 0o600);
  }
  log(`API key saved to ${CONFIG_FILE} (readable by you only)`);

  if (hasClaude) {
    settings = addClaudeFocusHooks(settings, path.join(HOOKS_DIR, 'aurovia-task-focus.mjs'), 'claude-code', nodeExecutable);
    settings = removeNestedCommandHook(settings, 'UserPromptSubmit', 'aurovia-userfocus');
  }

  if (hasClaude) {
    // Keep the passive agent worklog registration. Human prompt focus is part
    // of aurovia-task-focus, so remove its old Claude-only duplicate above.
    const shellCmd = isWindows ? 'pwsh' : 'bash';
    const hookExt = isWindows ? 'ps1' : 'sh';

    const worklogPath = path.join(HOOKS_DIR, `aurovia-worklog.${hookExt}`);
    const worklogCommand = `${shellCmd}${isWindows ? ' -NoProfile -File ' : ' '}${shellQuote(worklogPath)}`;
    settings = removeNestedCommandHook(settings, 'PostToolUse', 'aurovia-worklog');

    if (mcpReady) claudeUserConfig = ensureMcpServerEntry(
      claudeUserConfig,
      path.join(dstMcpDir, 'index.mjs'),
      nodeExecutable,
    );
    if (mcpReady) settings = removeLegacyMcpServerEntry(settings);
  }

  if (hasClaude) {
    if (fs.existsSync(SETTINGS_FILE)) {
      fs.copyFileSync(SETTINGS_FILE, SETTINGS_FILE + BACKUP_SUFFIX);
      log(`Backed up settings.json to settings.json${BACKUP_SUFFIX}`);
    }
    writeJson(SETTINGS_FILE, settings);
    log(`Updated ${SETTINGS_FILE} with hook registrations`);
  }

  if (hasClaude && mcpReady) {
    if (fs.existsSync(CLAUDE_USER_CONFIG_FILE)) {
      fs.copyFileSync(CLAUDE_USER_CONFIG_FILE, CLAUDE_USER_CONFIG_FILE + BACKUP_SUFFIX);
      log(`Backed up .claude.json to .claude.json${BACKUP_SUFFIX}`);
    }
    writeJson(CLAUDE_USER_CONFIG_FILE, claudeUserConfig);
    log(`Updated ${CLAUDE_USER_CONFIG_FILE} with the user-level Aurovia MCP registration`);
  }

  if (hasCodex) {
    codexHooks = addCodexFocusHooks(codexHooks, path.join(CODEX_HOOKS_DIR, 'aurovia-task-focus.mjs'), 'codex', nodeExecutable);
    if (fs.existsSync(CODEX_HOOKS_FILE)) {
      fs.copyFileSync(CODEX_HOOKS_FILE, CODEX_HOOKS_FILE + BACKUP_SUFFIX);
      log(`Backed up hooks.json to hooks.json${BACKUP_SUFFIX}`);
    }
    writeJson(CODEX_HOOKS_FILE, codexHooks);
    log(`Updated ${CODEX_HOOKS_FILE} with lifecycle hooks`);
  }

  const mcpEntryPath = path.join(dstMcpDir, 'index.mjs');
  if (mcpReady && hasGemini) {
    geminiSettings = ensureMcpServerEntry(geminiSettings, mcpEntryPath, nodeExecutable, 'gemini-cli');
    if (fs.existsSync(GEMINI_SETTINGS_FILE)) {
      fs.copyFileSync(GEMINI_SETTINGS_FILE, GEMINI_SETTINGS_FILE + BACKUP_SUFFIX);
    }
    writeJson(GEMINI_SETTINGS_FILE, geminiSettings);
    log(`Updated ${GEMINI_SETTINGS_FILE} with Aurovia MCP server`);
  }

  if (mcpReady && hasAntigravity) {
    antigravityMcp = ensureMcpServerEntry(antigravityMcp, mcpEntryPath, nodeExecutable, 'antigravity');
    if (fs.existsSync(ANTIGRAVITY_MCP_FILE)) {
      fs.copyFileSync(ANTIGRAVITY_MCP_FILE, ANTIGRAVITY_MCP_FILE + BACKUP_SUFFIX);
    }
    writeJson(ANTIGRAVITY_MCP_FILE, antigravityMcp);
    log(`Updated ${ANTIGRAVITY_MCP_FILE} with Aurovia MCP server`);
  }

  if (mcpReady && hasCursor) {
    cursorMcp = ensureMcpServerEntry(cursorMcp, mcpEntryPath, nodeExecutable, 'cursor');
    if (fs.existsSync(CURSOR_MCP_FILE)) {
      fs.copyFileSync(CURSOR_MCP_FILE, CURSOR_MCP_FILE + BACKUP_SUFFIX);
    }
    writeJson(CURSOR_MCP_FILE, cursorMcp);
    log(`Updated ${CURSOR_MCP_FILE} with Aurovia MCP server`);
  }

  if (mcpReady && hasWindsurf) {
    windsurfMcp = ensureMcpServerEntry(windsurfMcp, mcpEntryPath, nodeExecutable, 'windsurf');
    if (fs.existsSync(WINDSURF_MCP_FILE)) {
      fs.copyFileSync(WINDSURF_MCP_FILE, WINDSURF_MCP_FILE + BACKUP_SUFFIX);
    }
    writeJson(WINDSURF_MCP_FILE, windsurfMcp);
    log(`Updated ${WINDSURF_MCP_FILE} with Aurovia MCP server`);
  }

  // Print honest completion status (never claim full success when MCP failed)
  const hasHookClient = hasClaude || hasCodex;
  console.log('\n' + '='.repeat(60));
  if (mcpReady) {
    console.log('Setup Complete!');
  } else if (hasHookClient) {
    console.log('Setup Partially Complete (Hooks installed; MCP skipped)');
  } else {
    console.log('Setup Incomplete (MCP dependency installation failed)');
  }
  console.log('='.repeat(60) + '\n');

  if (!mcpReady && !hasHookClient) {
    err('Could not install MCP dependencies and no hook-capable client (Claude Code / Codex) was detected. Check npm network access and retry.');
    process.exit(1);
  }

  const activeClients = [
    hasClaude ? 'Claude Code' : '',
    hasCodex ? 'Codex' : '',
    hasAntigravity ? 'Antigravity' : '',
    hasGemini ? 'Gemini CLI' : '',
    hasCursor ? 'Cursor' : '',
    hasWindsurf ? 'Windsurf' : '',
  ].filter(Boolean).join(', ');
  console.log(`Task focus hook files and registrations are ready for ${activeClients}. Review and trust the changed hooks in the client's /hooks interface before relying on them.\n`);

  console.log('Verify it works:');
  console.log('  Verify the API connection with your API key using the worklog summary endpoint.\n');

  if (hasClaude && mcpReady) {
    console.log('MCP registration is ready in Claude Code after hook review/trust:');
    console.log('  - aurovia_log_work: log work summary');
    console.log('  - aurovia_add_task: create task');
    console.log('  - aurovia_list_tasks: view tasks');
    console.log('  - aurovia_update_task: complete/edit task');
    console.log('  - aurovia_status: see time summary');
    console.log('  - aurovia_focus_start/status/pause/finish: control task focus\n');
  } else if (hasClaude) {
    console.log('MCP was not registered because its dependencies were unavailable. The lifecycle hook files remain ready for review.\n');
  }

  console.log('To uninstall, see: https://getaurovia.com/docs/claude-code#uninstall\n');
}

if (isMainModule()) {
  main().catch(e => {
    err(e.message);
    process.exit(1);
  });
}
