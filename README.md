# Todontist

A self-hosted, single-user task manager (web app + installable PWA) with the depth of the big
commercial to-do apps: natural-language dates, recurring tasks, Quick Add syntax, sections, labels,
a filter query language, list/board/calendar layouts, reminders and offline use.

Independent project; not affiliated with or endorsed by Doist or Todoist.

- Build plan: [PLAN.md](PLAN.md)
- Behavior spec: [docs/feature-inventory.md](docs/feature-inventory.md)
- Hosting (Proxmox LXC + Cloudflare Tunnel + Access): [docs/self-hosting.md](docs/self-hosting.md)

## Layout

```
apps/server     Hono API (Node 22), verifies Cloudflare Access JWTs, serves the web build
apps/web        React + Vite client (PWA)
packages/core   Shared domain model and rules (later: date parser, recurrence, filters, Quick Add)
deploy/         Docker Compose (app + cloudflared), LXC setup script
```

## Develop

Requires Node 22 and pnpm (`corepack enable`).

```bash
pnpm install
AUTH_MODE=dev pnpm --filter @todontist/server dev   # API on :3000 (no auth, local only)
pnpm --filter @todontist/web dev                    # UI on :5173, proxies /api
pnpm test && pnpm lint && pnpm typecheck
```

No local Node? Run the checks in Docker:

```bash
docker run --rm -v "$PWD:/repo" -w /repo node:22 sh -c "corepack enable && pnpm install && pnpm test"
```

## License

[AGPL-3.0-only](LICENSE)
