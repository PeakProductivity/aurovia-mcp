# Aurovia editor integration

[![Aurovia MCP Server](https://glama.ai/mcp/servers/PeakProductivity/aurovia-mcp/badge)](https://glama.ai/mcp/servers/PeakProductivity/aurovia-mcp)

Automatically log your coding time and manage tasks from Claude Code, OpenAI Codex, Antigravity, Gemini CLI, Cursor, Windsurf, or any MCP-compatible IDE.

## Supported Agents & Editors

`node install.mjs` automatically detects and registers the Aurovia MCP server (and lifecycle hooks where supported) for every installed client on your machine:

- **Claude Code** (`~/.claude/settings.json` hooks + `~/.claude.json` MCP)
- **OpenAI Codex** (`~/.codex/hooks.json` hooks + MCP)
- **Antigravity** (`~/.gemini/antigravity/mcp_config.json` MCP)
- **Gemini CLI** (`~/.gemini/settings.json` MCP)
- **Cursor** (`~/.cursor/mcp.json` MCP)
- **Windsurf** (`~/.codeium/windsurf/mcp_config.json` MCP)

## What It Does

- **Time Tracking**: Shared lifecycle hooks record separate Codex and Claude Code session intervals independently of task creation. Stop closes the interval; the next prompt does not credit the idle gap. Missing events are capped at five minutes.
- **User Focus**: The same intervals feed one daily shared bucket so concurrent sessions do not multiply personal tracked time. This is inferred agent-assisted work, not proof of keyboard attention. Automatic Pomodoros use completed blocks of the configured focus duration.
- **Task Focus**: Starts, renews, pauses, and finishes a task lease from Claude Code and Codex lifecycle hooks
- **Project Routing**: Automatic task matching stays inside the session's project. Explicit project metadata, execution directories, and Claude file edits under `Projects/<repo>` can change that session's project. The binding survives later prompts without affecting other sessions. File reads cannot redirect a known project. Unknown attachment folders wait for a project signal instead of borrowing a task from another stream.
- **Task Titles**: A hidden background Codex CLI call summarizes the redacted request and previous task into a short action and subject. It uses the existing Codex sign-in and supported default model, runs without user configuration or persistent session history, and has a 45-second deadline. Brief continuations reuse the current task. Naming failures hold task creation and record a diagnostic instead of copying the prompt. Full requests remain in task descriptions.
- **Task Management**: Create, list, complete, and update tasks in your Aurovia dashboard from code
- **MCP Server**: Provides tools for agents and AI tools to interact with Aurovia

## Quick Start (macOS, Linux, or Windows)

Automatic title summaries require a signed-in Codex CLI, including when the work is done in Claude Code. On Windows the hook finds the npm-installed native executable. Set `AUROVIA_CODEX_PATH` to an absolute native executable path for other installations. The naming child sets `AUROVIA_NAMING_CHILD=1` to prevent recursive bridge activity. Prompt submission returns immediately. New prompts and SessionEnd invalidate obsolete naming jobs; Stop lets naming finish but leaves the resulting task paused.

Review and trust changed hooks in the client before relying on tracking. Installing files alone does not establish that the running client invokes them. The dashboard caches same-user, same-day totals and distinguishes loading, signed-out and failed sync from a successful zero. The API must support interval heartbeats before installing these hooks. Delayed or out-of-order delivery is conservatively deduplicated and can undercount; historical hours are not reconstructed from guesses.

Project names and stream IDs are matched as whole identities, not overlapping words. Cached tasks and inherited subagent tasks must belong to the same project. A chat that still reports an old folder and supplies no new project signal cannot be reassigned reliably from a vague prompt. Existing tasks are not bulk-moved by this repair. Run `node tools/focus-project-routing-contract.mjs` from the repository root for offline routing regression checks for both clients; `AUROVIA_FOCUS_HOOK` can select an installed hook for the same checks.

1. **Install the extension** (if you haven't already):
   - Visit [getaurovia.com](https://getaurovia.com)
   - Click "Get App" to install from Chrome Web Store

2. **Generate an API key**:
   - Open any tab, press Ctrl+K to open Command Center
   - Go to Settings > API Access
   - Click "Generate New Key"
   - Copy your key

3. **Run the setup from this package**. The installer reads `AUROVIA_API_KEY` or
   `AUROVIA_TASKFLOW_API_KEY`, an existing `~/.aurovia` key, or an explicit
   `AUROVIA_ENV_MASTER` file when set. This keeps the key out of shell arguments.
   Do not pass an API key as a command-line argument:
   ```bash
   AUROVIA_API_KEY="YOUR_KEY" npx -y github:PeakProductivity/aurovia-mcp
   ```

   The installer writes an absolute Node executable into the generated Claude
   Code and Codex hook commands and MCP registration, so GUI launches do not
   depend on the shell `PATH`. To choose a different Node binary, set
   `AUROVIA_NODE_PATH` to its absolute path before setup:
   ```bash
   # macOS/Linux
   AUROVIA_NODE_PATH=/usr/local/bin/node node install.mjs
   # PowerShell
   $env:AUROVIA_NODE_PATH = 'C:\Program Files\nodejs\node.exe'; node install.mjs
   ```

4. **Review and trust the hooks**. Newly changed user hooks can be skipped by
   Claude Code or Codex until you review and trust them in the client's `/hooks`
   interface. The installer prepares the files and registrations, but this
   review is still required.

5. **Verify it works**:
   ```bash
   # macOS/Linux
   curl -H "X-API-Key: ${AUROVIA_API_KEY}" https://api.getaurovia.com/api/worklog/summary
   # PowerShell
   curl.exe -H "X-API-Key: $env:AUROVIA_API_KEY" https://api.getaurovia.com/api/worklog/summary
   ```
   Use an environment key for this check so the key does not enter shell history.
   You should see your today/week time breakdown.

## What Gets Sent

When you use Claude Code or Codex with this integration, the following data is sent to Aurovia:

- **Folder name** derived from your working directory (e.g., "Frontend", "API")
- **Session duration** (work time only, capped at 5 minutes per post, idle-adjusted)
- **Source** (`claude-code`, `codex`, `antigravity`, `gemini-cli`, `cursor`, `windsurf`, `opencode`, `user-focus`, or `mcp`)
- **Task text** when you create/update tasks via MCP tools
- **A bounded, best-effort-redacted task candidate** from a prompt when a focus lease is explicitly started. Aurovia `auro_live_` and `auro_test_` keys, plus common credential formats, are removed before a candidate is persisted or sent. Do not paste secrets into prompts because redaction cannot guarantee removal of every secret format.

The bridge does not send by default:
- Code content, file diffs, or terminal output
- Full file paths
- Commit messages, Git history, or repo documentation (optional project briefs are strictly **opt-in** via `AUROVIA_ENABLE_BRIEF_SYNC=1` or `enable_brief_sync=true` in `~/.aurovia`)
- API keys or secrets. Candidate redaction is best effort, not a security boundary.

See [Aurovia Privacy Policy](https://getaurovia.com/privacy) for details.

## Files Installed

On an existing Claude Code installation, this package updates:

- **hooks/aurovia-worklog.mjs** + **aurovia-worklog.sh**: Passive time tracker (PostToolUse hook)
- **hooks/aurovia-task-focus.mjs**: Shared fail-open task-focus and human-engagement bridge for Claude Code and Codex
- **mcp-server/**: MCP server for task management and work logging tools
- **~/.claude/settings.json**: Automatically updated with hook registrations
- **~/.claude.json**: Updated with the user-level MCP server registration used by Claude Code

The installer migrates an older Aurovia MCP entry out of `~/.claude/settings.json`. It leaves every unrelated setting and MCP server unchanged.
It also removes the retired Claude-only `aurovia-userfocus` registration because
the shared task-focus hook now records human prompt focus for both clients.

On an existing Codex installation, it updates `~/.codex/` with:

- **hooks/aurovia-task-focus.mjs**: Shared fail-open task-focus bridge
- **hooks.json**: Idempotent UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd, SubagentStart, and SubagentStop registrations

Claude Code and Codex agent work is separated through their `SubagentStart`
and `SubagentStop` events. Ordinary Codex tool events do not reliably carry
`agent_id`, so the bridge does not guess an agent identity for them.

Your API key is stored in `~/.aurovia` config file (readable only by you).

## Using the MCP Tools

### Automatic task names

The background namer uses the signed-in Codex CLI's supported default model,
not a pinned model that may be unavailable. It returns a short action/subject
title; the redacted request stays in the description. Editor control messages
such as `Wait` and `/handoff` do not create tasks. Vague follow-ups reuse their
same-project task when the namer can identify it.

If naming fails, task creation is held rather than copying prompt text into a
title. Work-time collection remains independent. The latest bounded diagnostic
is in the focus state directory's `naming-status.log`. Set
`AUROVIA_TASK_NAMING_STRICT=1` when directly diagnosing `generateTaskSummary` to
throw on failure. No API-key or paid-provider fallback is used. The naming CLI
disables hooks, host skill discovery, plugins, memory and shell tools.

Verify the source with `npm test --prefix packages/integration`. The live smoke
uses a localhost task API fixture, so it cannot alter real tasks:
`node tools/task-title-live-smoke.mjs`. Set `AUROVIA_FOCUS_HOOK` to verify an exact
installed hook, and `AUROVIA_TITLE_SOURCE=claude-code` for the Claude path.

Once the MCP server is registered, it exposes these agent-invoked tools in Claude Code and other MCP clients. They are not shell commands:

- `aurovia_log_work`: Log what you are working on.
- `aurovia_add_task`: Add a task to your dashboard.
- `aurovia_list_tasks`: List tasks.
- `aurovia_update_task`: Complete or edit a task.
- `aurovia_status`: Check today and this week's time summary.
- `aurovia_focus_start`, `aurovia_focus_status`, `aurovia_focus_pause`, and `aurovia_focus_finish`: Control task focus.

## Uninstall

To remove this integration:

1. Remove the Aurovia hook files from `~/.claude/hooks/` and, if Codex was
   installed, `~/.codex/hooks/aurovia-task-focus.mjs`.

2. Edit `~/.claude/settings.json` and remove the Aurovia entries from `hooks`.
   Edit `~/.claude.json` and remove the `aurovia` entry from `mcpServers`.
   Edit `~/.codex/hooks.json` and remove the Aurovia entries from `hooks`.

3. Optionally, delete `~/.aurovia`:
   ```bash
   rm ~/.aurovia
   ```

The existing passive hook entries may be retained if another integration uses
them. Remove only entries that point at Aurovia files.

## Support

- Mission Control & Agents Guide: [getaurovia.com/agents](https://getaurovia.com/agents)
- Docs: [getaurovia.com/docs/claude-code](https://getaurovia.com/docs/claude-code)
- Email: support@getaurovia.com

## License

MIT
