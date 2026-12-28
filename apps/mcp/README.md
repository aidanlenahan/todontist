# Todontist MCP server

Two ways to run it:

- **Local (stdio)**: `dist/index.js` on your computer, for Claude Code / Claude Desktop. Below.
- **Remote (Streamable HTTP)**: `dist/http.js`, the `mcp` service in `deploy/compose.yaml`, for MCP
  clients that run in someone else's cloud (Meta Muse, claude.ai connectors) and for tailnet devices
  (kindle-dash). See [Remote](#remote).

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

- **Tasks**: `list_tasks` (with filter syntax), `get_task`, `add_task`, `update_task`, `update_tasks`
  (reschedule, move or set the priority of up to 100 at once), `complete_task`, `reopen_task`,
  `delete_task`, `add_comment`, `search_comments`.
- **Projects**: `list_projects`, `add_project`, `update_project`, `list_sections`, `add_section`.
- **The rest**: `list_labels_and_filters`, `completed_tasks`, `productivity`.

There is one prompt, **Weekly review** (`weekly_review`): it looks back at the week, then suggests what to
reschedule or drop.

## Remote

The `mcp` service runs next to the app and calls it on the internal Docker network. It serves:

| Path            | What                                                                  |
| --------------- | --------------------------------------------------------------------- |
| `POST /mcp`     | MCP over Streamable HTTP (stateless, JSON responses)                  |
| `ANY /api/v1/*` | The REST API, passed through for tailnet callers with their own token |
| `GET /healthz`  | Liveness                                                              |

### Who gets in

```
AI client (Muse, claude.ai) ──HTTPS──▶ Cloudflare Access (Managed OAuth) ──tunnel──▶ mcp:8787 ──▶ app:3000
tailnet device (kindle-dash) ──HTTP, Bearer tdt_…──▶ <tailscale ip>:8787 ─────────────────────┘
```

- **Through Cloudflare Access.** Access signs the user in (Google, GitHub, email PIN: the same
  policies as the app) and sends `Cf-Access-Jwt-Assertion`. The gateway checks it again (team domain,
  `MCP_ACCESS_AUD`, `ACCESS_ALLOWED_EMAILS` or `MCP_ALLOWED_SERVICE_TOKENS`). It then acts with its own
  API token, `MCP_GATEWAY_TOKEN`.
- **On the tailnet.** `Authorization: Bearer tdt_…`, a personal API token. The gateway asks the app
  whether the token is good before serving anything, then acts with it. Only these callers get the
  `/api/v1` pass-through.

API tokens can read and change tasks and projects. They can't manage tokens, feeds, webhooks,
backups or imports.

### Cloudflare setup (once)

1. **Tunnel**: Zero Trust › Networks › Tunnels › `todontist` › Public hostnames › add
   `todont-mcp.alenahan.net` → `HTTP` → `mcp:8787`.
2. **Access application**: Access › Applications › Add › Self-hosted, domain
   `todont-mcp.alenahan.net`, with the same allow policies as the app. Keep it separate from the app's
   own application: Managed OAuth changes how Access answers non-browser clients.
   - Advanced settings › **Managed OAuth**: on. Allow the redirect URIs your clients use. Set a short
     access token lifetime (15 min) and a longer grant session (1–2 weeks).
   - Copy the application's **AUD** into `MCP_ACCESS_AUD`.
   - Optional: a Service Auth policy and service token for clients that send fixed headers
     (`CF-Access-Client-Id` / `CF-Access-Client-Secret`) instead of OAuth. Put its client ID in
     `MCP_ALLOWED_SERVICE_TOKENS`.
3. **Gateway token**: in the app, Settings › Integrations › API tokens › create one named `mcp-gateway`,
   and put it in `MCP_GATEWAY_TOKEN`.
4. `./release.sh` (or `docker compose up -d --build mcp`).

The MCP URL to give clients is `https://todont-mcp.alenahan.net/mcp`. The client opens a browser
window for the Access login, the first time and whenever the grant session runs out.

Until `MCP_ACCESS_AUD` is set, the gateway takes tailnet tokens only and refuses Access JWTs.

### Tailnet setup

Set `MCP_TAILNET_BIND` to the host's Tailscale IP (`tailscale ip -4`) so port 8787 is published there
and nowhere else, then `docker compose up -d mcp`. Tailnet callers use `http://<that ip>:8787`.
Claude Code on a tailnet machine:

```sh
claude mcp add --transport http todontist http://100.127.43.84:8787/mcp \
  --header "Authorization: Bearer tdt_…"
```
