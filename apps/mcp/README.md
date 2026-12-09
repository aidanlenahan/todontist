# Todontist MCP server

Lets Claude (Claude Code, Claude Desktop, or any MCP client) read and change your tasks: list with
filters, add with Quick Add syntax, change, complete, comment, and look at what you've completed and
your goals. It runs on your computer (stdio) and talks to your server's REST API (`/api/v1/docs`).

## Build

```sh
pnpm install
pnpm --filter @todontist/mcp build   # → apps/mcp/dist/index.js
```

## What it needs

| Variable                                         | Value                                                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `TODONTIST_URL`                                  | Your app, e.g. `https://todo.example.com`                                                           |
| `TODONTIST_TOKEN`                                | An API token: Settings › Integrations › API tokens                                                  |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | Only behind Cloudflare Access: a service token that a Service Auth policy lets through to `/api/v1` |

The API token can read and change tasks and projects, but can't manage tokens, feeds, webhooks,
backups or imports.

## Claude Code

```sh
claude mcp add todontist \
  --env TODONTIST_URL=https://todo.example.com \
  --env TODONTIST_TOKEN=tdt_… \
  --env CF_ACCESS_CLIENT_ID=….access \
  --env CF_ACCESS_CLIENT_SECRET=… \
  -- node /path/to/todontist/apps/mcp/dist/index.js
```

## Claude Desktop

In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "todontist": {
      "command": "node",
      "args": ["/path/to/todontist/apps/mcp/dist/index.js"],
      "env": {
        "TODONTIST_URL": "https://todo.example.com",
        "TODONTIST_TOKEN": "tdt_…",
        "CF_ACCESS_CLIENT_ID": "….access",
        "CF_ACCESS_CLIENT_SECRET": "…"
      }
    }
  }
}
```

## Tools

`list_tasks` (with filter syntax), `get_task`, `add_task`, `update_task`, `complete_task`,
`reopen_task`, `delete_task`, `add_comment`, `list_projects`, `list_labels_and_filters`,
`completed_tasks`, `productivity`.
