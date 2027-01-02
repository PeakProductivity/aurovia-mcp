# Aurovia MCP Server

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-peakproductivity-aurovia-mcp-12fe8ab8/badge.svg)](https://www.tensorblock.co/mcp/servers/github-peakproductivity-aurovia-mcp-12fe8ab8)

An MCP server that gives Claude Code, Codex, and other MCP clients the ability to log work and manage tasks in Aurovia.

## Usage

The integration setup registers and starts this server when its production
dependencies are available. If dependency installation is unavailable, the
installer leaves lifecycle hooks ready and skips MCP registration. You don't
need to start the server manually after a successful registration.

If you're setting up MCP servers yourself, register this in your Claude Code settings:

```json
{
  "mcpServers": {
    "aurovia": {
      "command": "node",
      "args": ["path/to/@aurovia/mcp-server/index.mjs"],
      "env": {
        "AUROVIA_API_KEY": "your-api-key",
        "AUROVIA_API_BASE": "https://api.getaurovia.com"
      }
    }
  }
}
```

## Tools

- `aurovia_log_work`: Log a work summary to your dashboard
- `aurovia_add_task`: Create a new task
- `aurovia_list_tasks`: List your tasks
- `aurovia_update_task`: Complete, edit, or delete a task
- `aurovia_status`: View time summary for today and this week
- `aurovia_focus_start`: Start or reuse a task focus lease
- `aurovia_focus_status`: View active focus leases
- `aurovia_focus_pause`: Pause the current focus lease
- `aurovia_focus_finish`: Finish the current focus lease

## Authentication

The server reads your API key from:
1. `AUROVIA_API_KEY` or `AUROVIA_TASKFLOW_API_KEY` environment variable (if set)
2. `AUROVIA_ENV_MASTER` or `AUROVIA_ENV_MASTER` (if present)
3. `~/.aurovia` config file (format: `api_key=your_key_here`)

## License

MIT
