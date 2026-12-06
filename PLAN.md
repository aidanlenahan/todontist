# Build plan: self-hosted, open-source Todoist-style task manager

Single user · desktop web app + installable PWA · one VM · Cloudflare Tunnel + Access in front.
Behavior spec: [docs/feature-inventory.md](docs/feature-inventory.md).

Name: **Todontist** · Host: **todo.alenahan.net** · License: **AGPL-3.0** (no Todoist logo/colors/copy/assets anywhere).

### Decisions made (2026-12-06)

- **Labels**: Quick Add and filters accept both `@label` and `%label`.
- **Users**: single-user, but every row carries `owner_id` so sharing could be added later.
- **Notifications**: Web Push for reminders; email for a weekly digest (and other digests), each on/off in settings.
- **Access**: Google, GitHub and email one-time PIN login methods (existing Zero Trust presets); allow only your identities.
- **Hosting**: Proxmox LXC running Ubuntu Server 24.04 with Docker inside (`nesting=1,keyctl=1`).
- **Repo**: local git first, pushed to GitHub later.

---

## 0. Decisions (proposed defaults — change before Phase 1)

| Area            | Choice                                                                                             | Why                                                         |
| --------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Language        | TypeScript everywhere (monorepo, pnpm workspaces)                                                  | shared types + shared parsers on client and server          |
| Frontend        | React 19 + Vite + TanStack Router + Zustand, Tailwind + Radix primitives, dnd-kit                  | mature DnD/virtualization ecosystem for list/board/calendar |
| PWA             | `vite-plugin-pwa` (Workbox, injectManifest)                                                        | offline shell, background sync, push                        |
| Local store     | IndexedDB via Dexie                                                                                | full offline copy of all data (single user ⇒ small dataset) |
| Backend         | Node 22 + Hono, Drizzle ORM                                                                        | small, fast, typed                                          |
| DB              | **SQLite** (WAL) on the VM + Litestream to off-box storage                                         | one user, zero ops; Postgres is overkill                    |
| Sync            | Todoist-style: `sync_token` + batched `commands[]` with `uuid` (idempotency) and `temp_id` mapping | proven model, makes offline-first straightforward           |
| Live updates    | Server-Sent Events "something changed" ping → client runs incremental sync                         | multi-device (desktop + phone) stays current                |
| Dates           | Custom NL parser (chrono-node as a base) + own recurrence engine; Temporal polyfill / date-fns-tz  | recurrence rules are the hardest, most important part       |
| Filter language | Hand-written lexer + Pratt parser (or Peggy grammar) → AST → predicate, run **on the client**      | works offline; same code tested once                        |
| Notifications   | Web Push (VAPID) from a server-side scheduler                                                      | works on desktop + installed iOS/Android PWA                |
| Deploy          | Docker Compose on the VM: `app` + `cloudflared`; systemd for restarts                              | reproducible                                                |
| Tests           | Vitest (units: parser/recurrence/filters/sync), Playwright (E2E)                                   | parsers need hundreds of table tests                        |

---

## Phase 0 — Repo, VM & infrastructure

Code side done 2026-12-06; the infrastructure steps are yours to run, following [docs/self-hosting.md](docs/self-hosting.md).

- [x] App name (Todontist), local git repo, AGPL-3.0, README — [ ] push to GitHub, [ ] full AGPL text in LICENSE, [ ] CONTRIBUTING
- [x] Monorepo layout: `apps/web`, `apps/server`, `packages/core` — `packages/sync` gets added in Phase 1
- [x] Tooling: pnpm 9, TypeScript strict, ESLint + Prettier, Vitest — [ ] Playwright (with the first real UI), [ ] Husky/lint-staged
- [x] CI (GitHub Actions): format, lint, typecheck, unit, build, Docker image → GHCR (runs once pushed)
- [x] LXC setup script (`deploy/lxc-setup.sh`: Docker, unattended-upgrades, log rotation) — [ ] **you**: create the CT (`nesting=1,keyctl=1`) and run it
- [x] Compose stack: `app` (read-only, no host ports, non-root) + `cloudflared`, data volume
- [ ] **you**: Cloudflare Tunnel `todontist`, public hostname `todo.alenahan.net` → `http://app:3000`
- [ ] **you**: Cloudflare Access app on `todo.alenahan.net` with Google + GitHub + OTP, owner-only policy, long session
  - [x] Manifest uses `crossorigin="use-credentials"` (no bypass needed) — [ ] confirm PWA install works on iOS/Android behind Access
  - [ ] Path apps later: `/ical/*` bypass (secret token), `/api/inbound-email` service auth
  - [x] Server verifies the Access JWT (issuer, AUD, signature, expiry, allowed emails, service tokens) — 10 tests
  - [x] App port bound to the Docker network only
- [x] Session-expiry detection in the client (`AccessSessionExpiredError` → "Sign in again") — queue persistence comes in Phase 3
- [ ] Backups: Litestream → Cloudflare R2 + nightly `sqlite3 .backup`, keep 21, restore drill (Phase 1, once the DB exists)
- [x] `/healthz` + Docker healthcheck — [ ] external uptime check (Uptime Kuma or Cloudflare health check)
- [x] Staging instructions documented (`docker compose -p todontist-staging`, `todo-staging.alenahan.net`)

## Phase 1 — Data model & sync protocol (server)

- [ ] Schema (Drizzle/SQLite), all IDs = ULID strings, all rows have `updated_at`, `deleted_at` (soft delete), `version`:
  - [ ] `projects` (name, color, icon, description, parent_id, child_order, is_inbox, is_favorite, is_archived, is_collapsed, view_style)
  - [ ] `sections` (project_id, name, description, section_order, is_collapsed, is_archived)
  - [ ] `tasks` (content, description, project_id, section_id, parent_id, child_order/order_key, day_order, priority 1–4, labels JSON, due JSON {date, timezone, string, lang, is_recurring}, deadline JSON, duration JSON, is_collapsed, checked, completed_at, added_at)
  - [ ] `labels` (name unique, color, item_order, is_favorite)
  - [ ] `filters` (name, query, color, item_order, is_favorite, description)
  - [ ] `reminders` (task_id, type absolute|relative, due JSON, minute_offset, is_urgent, fired_at)
  - [ ] `comments` (task_id | project_id, content, attachment JSON, posted_at)
  - [ ] `attachments` (file on disk under `/srv/app/uploads`, mime, size, sha256)
  - [ ] `completed_occurrences` (task_id, completed_at, snapshot JSON) — so recurring completions are logged
  - [ ] `activity_log` (object_type, object_id, event_type, parent_project_id, parent_item_id, extra_data JSON, event_date)
  - [ ] `view_options` (view key → layout, grouping, sorting, direction, show_completed, calendar mode, coloring)
  - [ ] `user_settings` (single row: timezone, date_format, time_format, start_day, next_week_day, weekend_day, home_view, theme, auto_reminder, smart_date, goals, karma toggles, days_off, vacation, sidebar config, quick-add chips)
  - [ ] `push_subscriptions`, `ical_tokens`, `api_tokens`, `stats_daily` (karma/goal snapshots), `templates`
  - [ ] `sync_log` (monotonic seq per change) + `processed_commands` (uuid, result, created_at; prune > 14 days)
- [ ] Seed: Inbox project + default settings on first boot
- [ ] **Sync endpoint** `POST /api/sync`:
  - [ ] Read: `sync_token="*"` → full state; otherwise changes since seq; `resource_types` filter
  - [ ] Write: ≤100 `commands` in order; per-command `sync_status` (ok | error obj); `temp_id_mapping`; non-transactional across commands, transactional per command
  - [ ] Idempotency: skip already-processed `uuid` ⇒ "ok" + still return temp_id mapping
  - [ ] Error tags: INVALID_ARGUMENT_VALUE, ITEM_NOT_FOUND, LIMIT_EXCEEDED, etc.
- [ ] Commands (mirror the reference API so the mental model is familiar):
  - [ ] `item_add`, `item_update`, `item_move`, `item_delete`, `item_complete`, `item_uncomplete`, `item_close`, `item_update_date_complete`, `item_reorder` (order_key), `item_update_day_orders`, `item_duplicate`
  - [ ] `project_add/update/move/reorder/archive/unarchive/delete/duplicate`
  - [ ] `section_add/update/move/reorder/archive/unarchive/delete/duplicate`
  - [ ] `label_add/update/delete/update_orders`, `label_rename` (renames on all tasks)
  - [ ] `filter_add/update/delete/update_orders`
  - [ ] `reminder_add/update/delete`, `note_add/update/delete`, `project_note_*`
  - [ ] `user_settings_update`, `view_options_set`
- [ ] Business rules server-side: nesting limits (4 sub-task levels, 3 project levels, 20 sections), complete parent ⇒ complete children, uncomplete child ⇒ uncomplete ancestors, delete cascade, uncompleted task → end of list, Inbox undeletable
- [ ] Activity log written for every mutating command (with old/new values in `extra_data`)
- [ ] REST convenience API (`/api/v1/tasks`, `/projects`, …) for scripts/integrations + personal API token (bypass Access via service token)
- [ ] SSE `/api/events` → emits `{seq}` on change
- [ ] Attachments: `POST /api/uploads` (multipart, size cap e.g. 100 MB, mime sniffing), served with `Content-Disposition` and auth
- [ ] Unit tests for every command + rule; property test that replaying commands twice is idempotent

## Phase 2 — Core engines (`packages/core`, pure TS, heavily tested)

### 2a. Natural-language date parser

- [ ] Tokenizer tolerant of typos/abbreviations (`tod`, `tom`, `tmr`, `mon`, `sept`)
- [ ] Absolute: `jan 27`, `27 jan`, `27/1`, `01/27/2023`, `2023-01-27`, `27th` (respect date_format setting for D/M vs M/D)
- [ ] Relative: today/tomorrow/yesterday, `next week|month|year|<weekday>`, `this/next weekend`, `later this week`, `someday`, `mid <month>`, `end of month`, `in N days/weeks/months/hours`, `+N days`
- [ ] Ordinals: `3rd friday jan`, `first day`, `last workday`
- [ ] Offsets: `50 days before new year's eve`, `6 weeks before 21 Jul`, `28 days after 21 July`
- [ ] Times: `at 10`, `16:00`, `7pm`, `noon`, `midnight`, `morning/afternoon/evening/night`, `tom morning`; bare `6pm` rolls to tomorrow if passed
- [ ] Holidays list (new year day, valentine, halloween, new year eve) — extensible
- [ ] `no date` / `no due date`
- [ ] Returns `{due, matchedRange}` so the UI can highlight & un-highlight the matched text
- [ ] 300+ table-driven tests with a fixed "now" and timezone matrix (incl. DST transitions)

### 2b. Recurrence engine

- [ ] Grammar → internal rule AST (don't serialize to RRULE; keep the original `string` as source of truth, AST cached)
- [ ] `every day/weekday/workday/week/month/year/quarter/hour`, `daily…yearly`
- [ ] Intervals `every N <unit>`, `every other <unit|weekday>` (other-fri starts on the 2nd Friday)
- [ ] Lists: weekdays `every mon, fri`, month days `every 2, 15, 27`, dates `every 14 jan, 14 apr`, ordinals `every 1st wed jan, 3rd thu jul`, workdays `every 15th workday, last workday`
- [ ] Times incl. `every 12 hours starting at 9pm`, `every mon, fri at 20:00`
- [ ] Bounds: `starting/from`, `ending/until` (inclusive), `for N weeks`
- [ ] `every!` (from completion), `after N days` → `every! N days`
- [ ] `nextOccurrence(rule, scheduledDate, completedAt, now)` with "must be in the future" skip-forward and weekday snap
- [ ] Postpone = next future occurrence; single-occurrence reschedule semantics (absolute rules snap back, relative rules re-anchor)
- [ ] `occurrencesBetween(rule, from, to)` for Upcoming/Calendar "future occurrences" and iCal
- [ ] Optional reset of sub-tasks on recurring completion
- [ ] Improvement over original (optional): `every day except sat`, mixed times per weekday
- [ ] 300+ tests including month-end (31st → Feb), leap years, DST, workday math

### 2c. Quick Add parser

- [ ] Extract tokens from a single line: date/recurrence, `{deadline}`, `#project`, `/section`, `%label`/`@label`, `p1–p4`, `!reminder…`, `for 45m` / `from 9:00 to 10:00` duration
- [ ] Escaping / ignoring tokens inside URLs and code spans
- [ ] Multi-word project/section/label names resolved against existing names (longest match), create-if-missing flag
- [ ] Reminder shortcut grammar (`!30m`, `!1hb`, `!0mb`, `!later`, `!6pm`, `!tmr 3pm`, `!every sat 9am`, multiple)
- [ ] `* ` prefix ⇒ uncompletable
- [ ] Output: clean content + structured fields + highlight ranges for the editor

### 2d. Filter query engine

- [ ] Lexer/parser for `| & ! ( ) ,`, `\` escapes, `*` wildcards, case-insensitive keywords
- [ ] Predicates: today, tomorrow, overdue/od, no date, no time, no deadline, recurring, subtask, no labels, view all, uncompletable, `search:`, p1–p4/`No priority`
- [ ] Scopes: `#`, `##`, `/`, `!/*`, `%`/`@`, wildcards
- [ ] Date family: `date:`, `date before:/after:`, `due…` (fallback to deadline), `deadline…`, `created…`; values via 2a parser incl. `+4 hours`, `-3 days`, `next 5 days`, `first day`
- [ ] Comma ⇒ multiple result groups shown as separate lists
- [ ] Friendly error messages with position for the filter editor
- [ ] Improvements: store resolved IDs alongside names so renames don't break filters; optionally support `completed`/`duration` keywords
- [ ] Tests mirroring every documented example

### 2e. Ordering

- [ ] Fractional indexing (`order_key`) for tasks/sections/projects/labels/filters; separate day-order keys for Today/Upcoming

## Phase 3 — Client data layer (offline-first)

- [ ] Dexie schema mirroring server tables + `pending_commands` queue + `meta(sync_token)`
- [ ] Optimistic apply: every UI action = command(s) applied locally (via the same reducer code as server where possible) then queued
- [ ] Sync loop: on start, on SSE ping, on focus/online, every N s while visible; batch ≤100 commands; rebase local pending changes on top of server state; temp_id → real id remapping in store + URLs
- [ ] Workbox Background Sync to flush queue when the PWA was closed (Android/desktop; iOS best-effort)
- [ ] Conflict policy: last-writer-wins per field (single user ⇒ rare); log conflicts
- [ ] Access-expiry detection & re-auth flow (see Phase 0)
- [ ] Undo stack: inverse commands for complete, delete (soft, 10 s grace), move, reschedule, reorder (toast with Undo + `Ctrl+Z`)
- [ ] Derived selectors: Today, Overdue, Upcoming by day, project tree, label lists, filter results (memoized), counts for sidebar

## Phase 4 — App shell & navigation (web)

- [ ] Layout: collapsible sidebar (`M`), top bar (search, quick add, notifications, settings, sync status), main view, right-side/modal task detail
- [ ] Sidebar: Search, Inbox, Today, Upcoming, Filters & Labels, Completed/Activity, Favorites, Projects tree (drag reorder + nest, collapse, counts, color dots, archived toggle)
- [ ] Routing with deep links: `/app/today`, `/app/project/:id`, `/app/task/:id`, `/app/label/:name`, `/app/filter/:id`, `/app/upcoming?date=`; back/forward (`Ctrl+[`/`]`)
- [ ] Theming: light/dark/auto + several accent themes; CSS variables; respect `prefers-reduced-motion`
- [ ] Responsive: sidebar becomes drawer < 768px; bottom nav + FAB on mobile
- [ ] Toast system (undo), confirm dialogs, empty states with illustrations (original art)
- [ ] Accessibility: full keyboard paths, ARIA for tree/list/grid, focus rings, screen-reader announcements for DnD

## Phase 5 — Tasks: list, editing, detail

- [ ] Task row: checkbox colored by priority (ring style), content with rendered markdown & links, date chip (color rules), deadline chip, duration, recurring icon, labels, comment count, sub-task count `n/m`, section/project breadcrumb in cross-project views
- [ ] Inline add at bottom/top (`A`/`Shift+A`), `Enter` saves + new below, `Shift+Enter`, `Ctrl+Enter` above
- [ ] Inline edit (`Ctrl+E`), Quick Add highlighting while typing, autocomplete popovers for `#`, `/`, `%`, `@`, `!`
- [ ] Task detail view (modal/side panel): content, description (markdown editor), project/section picker, date scheduler, deadline, duration, priority, labels, reminders, sub-tasks (add/reorder/complete, "show completed"), comments + attachments, activity for this task, prev/next task (`Ctrl+↑/↓`)
- [ ] Complete animation + sound (setting); recurring completion advances date and logs occurrence; `Shift+click` = complete forever
- [ ] Sub-tasks: indent/outdent (`Ctrl+]`/`[`, drag horizontally), collapse (`Shift+E`), 4-level limit, completing parent completes children
- [ ] Drag & drop: reorder, into/out of sections, onto sidebar project (move), onto sub-task position; keyboard DnD (`Shift+Space`)
- [ ] Multi-select (`X`, Ctrl/Shift+click) + toolbar: move, duplicate, delete, priority, date, labels, complete
- [ ] Context menu (`.`/right-click): copy link, copy as markdown, duplicate, move, priority, schedule shortcuts (today/tomorrow/weekend/next week/no date/postpone), delete
- [ ] Uncompletable `* ` tasks render without checkbox
- [ ] Paste multiple lines ⇒ "add N tasks?" ; paste file ⇒ task with attachment
- [ ] Markdown: bold/italic/strike/code/links in content; full GFM in description/comments (sanitized)

## Phase 6 — Scheduler & date UI

- [ ] Scheduler popover: NL input field with live preview ("Fri Dec 11 · every week"), quick picks (Today, Tomorrow, This weekend, Next week, Postpone, No date), mini month calendar with per-day load bars colored by project, time picker, duration, repeat menu (presets + Custom builder: based on scheduled/completed, every N unit, on days, ends)
- [ ] Deadline picker (same component, date only)
- [ ] Reminders panel: "Date & time" vs "Before task" tabs, recurring reminders, list/remove
- [ ] Date chip color rules + relative labels ("Tomorrow 9:00", "Fri", "Dec 20", "Overdue: 3 days")
- [ ] Respect settings: time format 12/24h, date format, start of week, next-week & weekend days

## Phase 7 — Views

- [ ] **Inbox** (sections allowed)
- [ ] **Today**: overdue group + bulk Reschedule, today list with manual day-order, drag-to-bottom postpone, completed toggle
- [ ] **Upcoming**: sticky week strip (prev/next/today, day click scrolls), infinite day list up to 2 years, per-day add, drag between days, overdue on top with Reschedule, future recurring occurrences (calendar)
- [ ] **Project**: sections with add-section hover line, section menu (rename, description, move, duplicate, copy link, archive, delete), collapsed sections, project header menu
- [ ] **Label view** & **Filter view** (comma groups as separate lists)
- [ ] **Display menu** per view: layout, grouping, sorting + direction, completed toggle, reset; persisted per view in `view_options`
- [ ] **Board layout**: section columns, "No section" column, add per column, collapse column, drag cards/columns; board grouped by date/priority/label in Today/Upcoming/filters
- [ ] **Calendar layout**: month / week / 3-day; all-day lane; time grid with drag-to-schedule, drag bottom edge for duration, click empty slot = quick add 30 min; "No date" sidebar; multi-select drag; coloring by priority/label/project; deadline chips; future occurrences toggle; Plan sidebar (overdue + unscheduled)
- [ ] **Table layout** (columns: task, project, section, date, deadline, priority, labels, duration; sortable) — verify original's details first
- [ ] **Completed / Activity**: completed tasks list with project/date filters, uncomplete; activity log with event type filter & date range
- [ ] Print view (`Ctrl+P`) → clean list layout

## Phase 8 — Projects, sections, labels, filters management

- [ ] Project CRUD: name, color palette (20 named colors), icon/emoji, description, favorite, parent (3 levels), layout; archive/unarchive/delete with confirms; duplicate; copy link
- [ ] Pasting multiple lines into new-project name ⇒ multiple projects
- [ ] Section CRUD incl. move to another project, duplicate, archive (shows tasks as completed), 20-section limit
- [ ] Filters & Labels page: lists with drag reorder, favorites, colors, counts; label rename propagates; delete label (keep on completed tasks); filter editor with live syntax validation, preview results, help cheat-sheet
- [ ] Templates: save project as template (JSON + CSV), apply template to new/existing project, template gallery (yours + a few built-ins you write)
- [ ] CSV import/export per project (original's column format so exports from the old app can be imported)

## Phase 9 — Reminders & notifications

- [ ] Server scheduler (in-process tick every 30 s, or `node-cron`) computing due reminders: absolute, relative to due time, recurring, auto-reminder default, reminder per recurring occurrence
- [ ] Web Push via VAPID (`web-push` lib); subscription management UI per device; actions in notification: **Complete**, **Snooze 10 min / 1 h**, **Open**
- [ ] iOS: PWA must be installed to Home Screen (iOS 16.4+) — onboarding hint
- [ ] Optional channels: email (SMTP / Resend), ntfy.sh or Pushover as a fallback for reliability
- [ ] Daily digest / morning overview / evening review notifications (configurable time)
- [ ] Notification history panel (in-app inbox)
- [ ] Note: "urgent" alarm-style reminders can't be done from a PWA — out of scope (ntfy high-priority is the closest)

## Phase 10 — Search & command palette

- [ ] Search (`/`, `F`, `Ctrl+F`): SQLite FTS5 on server for completed/archived + client-side index (MiniSearch) for active data offline; result groups: Tasks, Descriptions, Projects, Sections, Comments, Labels, Filters; recent searches (5); "search completed tasks"
- [ ] Command palette (`Ctrl+K`): jump to any view/project/label/filter, run actions (new project, toggle theme, open settings, sync now), fuzzy match
- [ ] Search query can also accept filter syntax (improvement)

## Phase 11 — Keyboard shortcuts

- [ ] Central keymap registry (scopes: global, list, task detail, board, calendar, upcoming) with conflict checks
- [ ] Implement every shortcut in inventory §7 incl. `G`/`O` chords
- [ ] `?` overlay listing shortcuts; optional remapping in settings

## Phase 12 — Settings

- [ ] General: home view, timezone (auto-detect + manual), date format, time format, start of week, next-week day, weekend day, smart date recognition, language (English only at first; keep strings in i18n files)
- [ ] Theme, sidebar (show/hide views, task counts), Quick Add (chips visibility/order, action labels, show description)
- [ ] Reminders (auto-reminder lead time, channels), Notifications (digest, morning/evening), Productivity (goals, karma on/off, days off, vacation mode, celebrations), Sound
- [ ] Integrations: iCal URLs (account + per project, regenerate), email-in addresses, API tokens (create/revoke)
- [ ] Backups: list, download, create now, restore (upload)
- [ ] Data: export everything (JSON + CSV zip), import from original app, danger zone (wipe)

## Phase 13 — Productivity & Karma

- [ ] Daily/weekly goals, streaks (current + longest), days off & vacation respected
- [ ] Productivity panel: progress ring in header, 7-day bars by project, 4-week breakdown, total completed
- [ ] Karma: points rules (add, complete on time, use features, goals, streaks; penalty for ≥5-day overdue), levels, trend graph — compute nightly into `stats_daily`
- [ ] Goal-reached celebration

## Phase 14 — PWA specifics

- [ ] Manifest: name, icons (maskable), theme colors, `display: standalone`, shortcuts (Quick add, Today, Upcoming), `share_target` (share text/URL from phone → new task)
- [ ] Service worker: precache shell, runtime cache for attachments, offline fallback, update prompt ("New version — reload")
- [ ] Install prompts / instructions (Android, iOS, desktop Chrome/Edge)
- [ ] Mobile UX: swipe right = complete, swipe left = schedule, long-press = multi-select, pull-to-refresh, bottom-sheet task detail, FAB quick add, safe-area insets
- [ ] App badge (Badging API) with today/overdue count
- [ ] Desktop: installed PWA window; global quick-add hotkey isn't possible from a PWA → optional tiny Tauri/Electron wrapper later

## Phase 15 — Integrations

- [ ] **Migration from the original app** (do early, right after Phase 1–2, to dogfood with real data): use the official API v1 with your personal token → import projects, sections, tasks (incl. recurring due strings, deadlines, durations, order), labels, filters, comments, attachments (download), reminders, completed history where available; dry-run report; idempotent re-run
- [ ] iCal feed (`/ical/<token>.ics`): all-day vs timed vs duration, recurring expansion (RRULE where expressible, else expanded instances), completed removed, per-project feeds
- [ ] Email-to-task: Cloudflare Email Routing → Email Worker → `POST /api/inbound-email` (service token); per-project addresses (`tasks+<project-token>@<domain>`); subject → task with Quick Add parsing (`<date …>`, `@label`, `p1`), body/attachments → comment
- [ ] Browser extension (MV3, Chrome/Firefox): add current page/selection as task via API token + Access service token
- [ ] REST API docs (OpenAPI) for your own scripts; optional webhooks
- [ ] Optional: MCP server exposing your tasks to Claude
- [ ] Optional: Google Calendar two-way sync (later)

## Phase 16 — Optional AI features (Claude API, later)

- [ ] Voice capture: Web Speech API / Whisper → text → Claude extracts multiple tasks with fields (preview before adding)
- [ ] Natural language → filter query ("filter assist")
- [ ] Screenshot/text → tasks
- [ ] Break a task into sub-tasks

## Phase 17 — Quality, security, ops

- [ ] E2E Playwright suites: quick add, recurrence completion, drag reorder, offline queue → reconnect, filter views, board, calendar
- [ ] Load test with 10k tasks (virtualized lists, filter speed < 50 ms)
- [ ] Security: Access JWT verification, CSP, sanitize markdown (DOMPurify), upload type/size limits, no secrets in client, rate limit inbound email/API, dependency audit (Renovate)
- [ ] Observability: structured logs (pino), error tracking (self-hosted GlitchTip or Sentry), `/metrics`
- [ ] Backup restore drill documented and tested
- [ ] Release process: tagged images, `docker compose pull && up -d`, DB migrations run on boot with automatic pre-migration backup
- [ ] Docs: user guide (quick add, dates, filters cheat-sheet), self-hosting guide (tunnel + Access setup)

---

## Milestones

| #   | Milestone                       | Contains                                                                                        | "Done" means                                                            |
| --- | ------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| M1  | Skeleton online                 | Phase 0, Phase 1 basics, empty shell behind Access                                              | `https://tasks.<domain>` loads only for you; CI green                   |
| M2  | Usable daily driver (list-only) | Phases 1–5, 2a–2d, Today/Inbox/Project/Upcoming list, Quick Add, migration import               | You can import your current data and stop using the original for a week |
| M3  | Offline PWA + reminders         | Phases 3, 9, 14                                                                                 | Install on phone, works offline, push reminders arrive                  |
| M4  | Power features                  | Board/Calendar layouts, Display menu, filters & labels UI, search, palette, shortcuts, settings | Feature parity with what you use today                                  |
| M5  | Long tail                       | Productivity/Karma, templates, CSV, iCal, email-in, extension, activity                         | Parity with the inventory (minus collab)                                |
| M6  | Extras                          | AI features, desktop wrapper, Google Calendar sync                                              | Nice to have                                                            |

## Prioritization from your current usage

Pulled read-only from your account on 2026-12-06: Pro plan, 7 projects (no nesting), **23 sections** (heavy section use → Board layout and section management matter early), 23 labels, 2 filters (`assigned to: me`, `/routines*` — section wildcard), US/Eastern timezone, week starts Sunday, daily goal 8 / weekly 40.
⇒ M2 must include sections, section-wildcard filters, labels, recurring tasks and a migration that keeps section order, goals and week-start settings.

## Open questions

All resolved; see "Decisions made" at the top.
