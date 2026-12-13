# DevRelay Local MCP Server Setup

DevRelay ships a lightweight, offline-first stdio JSON-RPC 2.0 MCP server (`packages/mcp/dist/bin.js`) exposing 10 compact, project-scoped tools:
- `get_project_status`, `get_current_goal`, `get_next_task`, `get_project_context`, `get_constraints`, `get_verification`
- `report_progress`, `create_checkpoint`, `record_decision`, `complete_task`

## Running Locally
```powershell
npm run build:packages
$env:DEVRELAY_PROJECT_ROOT = "C:\path\to\your\project"
node C:\Users\daveh\Favorites\DevRelay\packages\mcp\dist\bin.js
```

## Codex Configuration (`codex mcp add` or `~/.codex/config.toml`)
```powershell
codex mcp add devrelay -- node C:/Users/daveh/Favorites/DevRelay/packages/mcp/dist/bin.js
```
```toml
[mcp_servers.devrelay]
command = "node"
args = ["C:/Users/daveh/Favorites/DevRelay/packages/mcp/dist/bin.js"]
```

## Gemini CLI Configuration (`~/.gemini/settings.json`)
```json
{
  "mcpServers": {
    "devrelay": {
      "command": "node",
      "args": ["C:/Users/daveh/Favorites/DevRelay/packages/mcp/dist/bin.js"]
    }
  }
}
```

## Claude Code Configuration (`.mcp.json`)
```json
{
  "mcpServers": {
    "devrelay": {
      "command": "node",
      "args": ["C:/Users/daveh/Favorites/DevRelay/packages/mcp/dist/bin.js"]
    }
  }
}
```

## Gemini Neon & Generic Agents (Manual Fallback)
When an agent does not expose a direct MCP or automation API, run:
```powershell
devrelay handoff --from codex --to gemini-neon --budget 1000
```
and paste the generated compact prompt from `.devrelay/handoffs/`.
