# Build plan: self-hosted, open-source Todoist-style task manager

Single user · desktop web app + installable PWA · one VM · Cloudflare Tunnel + Access in front.
Behavior spec: [docs/feature-inventory.md](docs/feature-inventory.md).

Name: **Todontist** · Host: **todont.alenahan.net** · License: **AGPL-3.0** (no Todoist logo/colors/copy/assets anywhere).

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
- [ ] **you**: Cloudflare Tunnel `todontist`, public hostname `todont.alenahan.net` → `http://app:3000`
- [ ] **you**: Cloudflare Access app on `todont.alenahan.net` with Google + GitHub + OTP, owner-only policy, long session
  - [x] Manifest uses `crossorigin="use-credentials"` (no bypass needed) — [ ] confirm PWA install works on iOS/Android behind Access
  - [ ] Path apps later: `/ical/*` bypass (secret token), `/api/inbound-email` service auth
  - [x] Server verifies the Access JWT (issuer, AUD, signature, expiry, allowed emails, service tokens) — 10 tests
  - [x] App port bound to the Docker network only
- [x] Session-expiry detection in the client (`AccessSessionExpiredError` → "Sign in again") — queue persistence comes in Phase 3
- [ ] Backups: Litestream → Cloudflare R2 + nightly `sqlite3 .backup`, keep 21, restore drill (Phase 1, once the DB exists)
- [x] `/healthz` + Docker healthcheck — [ ] external uptime check (Uptime Kuma or Cloudflare health check)
- [x] Staging instructions documented (`docker compose -p todontist-staging`, `todont-staging.alenahan.net`)

## Phase 1 — Data model & sync protocol (server)

Done 2026-12-06 (73 tests). Notes on what changed from the original plan:
SQLite through better-sqlite3 with hand-written SQL migrations (no Drizzle); camelCase on the wire;
commands named `task_*` instead of `item_*`; reordering is an `orderKey` field on `*_update` instead of separate reorder commands.

- [x] Schema (`apps/server/src/db/migrations.ts`): ULID ids, `owner_id` on every row, `created_at`/`updated_at`/`deleted_at` (soft delete), `seq` change counter
  - [x] `projects`, `sections`, `tasks` (fractional `order_key` + `day_order_key`), `labels`, `filters`, `reminders`, `comments`, `uploads`, `completed_occurrences`, `activity`, `view_options`, `settings`, `processed_commands`, `temp_ids`
  - [ ] Later phases: `push_subscriptions` (9), `ical_tokens` (15), `api_tokens` (12), `stats_daily` (13), `templates` (8)
- [x] Seed: Inbox project + default settings on first boot
- [x] **Sync endpoint** `POST /api/v1/sync`:
  - [x] Read: `syncToken="*"` → full state (active tasks only); otherwise changes since the token, deletions included; `resourceTypes` filter; unknown/future tokens fall back to a full sync
  - [x] Write: ≤100 `commands` in order; per-command `syncStatus`; `tempIdMapping` (also across requests); each command its own transaction
  - [x] Idempotency: replayed `uuid` ⇒ "ok" + temp id mapping; bookkeeping pruned after 14 days
  - [x] Error tags: INVALID_ARGUMENT_VALUE, INVALID_COMMAND, NOT_FOUND, LIMIT_EXCEEDED, FORBIDDEN_OPERATION, NOT_IMPLEMENTED, INTERNAL_ERROR
- [x] Commands (shared zod schemas in `packages/sync`):
  - [x] `task_add/update/move/delete/complete/uncomplete/close/complete_occurrence/duplicate`
  - [x] `project_add/update/move/archive/unarchive/delete/duplicate`
  - [x] `section_add/update/move/archive/unarchive/delete/duplicate`
  - [x] `label_add/update/delete` (rename propagates to tasks), `filter_add/update/delete`
  - [x] `reminder_add/update/delete`, `comment_add/update/delete` (task or project)
  - [x] `settings_update` (nested groups merged), `view_options_set/delete`
- [x] Business rules: 4 sub-task levels, 3 project levels, 20 sections, 300 active tasks/projects; complete parent ⇒ children; uncomplete child ⇒ ancestors (to end of list); delete cascades; Inbox can't be deleted/archived/moved/renamed; uncompletable `* ` tasks; auto-reminder for timed tasks; unknown labels auto-created
- [x] `task_close` on recurring tasks advances to the next date (Phase 2 engine)
- [x] Activity log for every mutating command with old/new values; `GET /api/v1/activity` (cursor pages)
- [x] Completion history `GET /api/v1/tasks/completed` + completed task objects `GET /api/v1/tasks/completed/objects`
- [ ] REST convenience API + personal API tokens → moved to Phase 15 (integrations)
- [x] SSE `GET /api/v1/events` → `sync` event with the new seq on every change, pings every 25 s
- [x] Attachments: `POST /api/v1/uploads` (100 MB cap), served with sandbox CSP; only images/PDF/audio/video/plain text inline, everything else downloads
- [x] Nightly SQLite backup in-app (`DATA_DIR/backups`, keep 21) — [ ] Litestream → R2 still to do
- [x] Unit tests for every command and rule, plus a replay-twice idempotency test

## Phase 2 — Core engines (`packages/core`, pure TS, heavily tested)

Done 2026-12-06 (409 new tests in `packages/core`; 485 in the repo). Code: `packages/core/src/dates/`
(civil time + zones, lexicon, grammar, recurrence, due API), `quick-add.ts`, `filter.ts`.
The server now advances recurring tasks itself (`apps/server/src/sync/recurrence.ts`).

### 2a. Natural-language date parser

- [x] Tokenizer tolerant of typos/abbreviations (`tod`, `tom`, `tmr`, `tomorow`, `mon`, `sept`, any 3+ letter prefix of a weekday/month)
- [x] Absolute: `jan 27`, `27 jan`, `27/1`, `01/27/2023`, `2023-01-27`, `27.01.2023`, `27th` (date_format setting decides D/M vs M/D; impossible readings fall back to the other order)
- [x] Relative: today/tomorrow/yesterday/tonight, `next week|month|year|<weekday>|workday`, `this/next weekend`, `later this week`, `someday`, `mid <month>`, `end of month|week|year|<month>`, `in N days/weeks/months/hours`, `+N days`, `-N days`, `N days from now`
- [x] Ordinals: `3rd friday jan`, `last fri of march`, `first day`, `last workday`, `first workday of february`
- [x] Offsets: `50 days before new year's eve`, `6 weeks before 21 Jul`, `28 days after 21 July`
- [x] Times: `at 10`, `16:00`, `7pm`, `7:30 pm`, `noon`, `midnight`, `morning/afternoon/evening/night`, `tom morning`; a bare time rolls to tomorrow once passed; `1300` rejected
- [x] Holidays (new year's day/eve, valentine's, halloween, christmas/eve) — `HOLIDAYS` in `lexicon.ts`
- [x] `no date` / `no due date`
- [x] `findDate`/`findDue` return the matched character range for highlighting; masked ranges (MASK char) are never crossed
- [x] Table-driven tests with a fixed "now" in New York, plus Tokyo/Berlin, settings variants and DST (spring-forward and fall-back)
- Decisions: a bare weekday includes today (`wed` on a Wednesday = today); `next <weekday>` is strictly after today; dates without a year roll to the next occurrence

### 2b. Recurrence engine

- [x] Grammar → rule AST (`RecurrenceRule`); `due.string` stays the source of truth and is re-parsed on completion
- [x] `every day/weekday/workday/weekend/week/month/year/quarter/hour`, `daily…yearly`, `fortnightly`, `every morning`, `every 5pm`
- [x] Intervals `every N <unit>`, `every other <unit|weekday>` (other-fri starts on the 2nd Friday), `every 3 workdays`
- [x] Lists: `every mon, fri`, `every 2, 15, 27`, `every 14 jan, 14 apr`, `every 1st wed jan, 3rd thu jul`, `every 15th workday, last workday`, `every last day`
- [x] Times incl. `every 12 hours starting at 9pm`, `every mon, fri at 20:00`
- [x] Bounds: `starting/from`, `ending/until` (inclusive), `for N weeks`; relative bounds are rewritten to absolute dates in the stored string (`every day for 3 weeks` → `every day until 2026-12-29`)
- [x] `every!` (from completion), `after N days` → from completion
- [x] `nextOccurrence(rule, current, completedAt)`: always in the future (overdue daily → today; timed → after now), weekday rules snap
- [x] Single-occurrence reschedules fall out naturally: pattern rules snap back, interval rules re-anchor on the moved date
- [x] `occurrencesBetween(rule, current, from, to)` for Upcoming/Calendar/iCal
- [x] Reset of sub-tasks on recurring completion: setting `resetSubtasksOnRecur` (default on)
- [x] Improvement: `every day except sat, sun`. Not done: mixed times per weekday
- [x] Tests for month-end clamping (31st → Feb 28 → Mar 31), leap years, fixed-zone dues across DST, workday math, days-off settings
- Known limits: `every month` from the 31st drifts to the 28th after February (same as the original); `starting dec 1` without a year means the next Dec 1

### 2c. Quick Add parser

- [x] Extracts date/recurrence, `{deadline}`, `#project`, `/section`, `%label`/`@label`, `p1–p4`, `!reminder…`, `for 45m` / `for 1h 30m` / `for 3 days`, `from 9:00 to 10:00` / `9:30-10:00` (sets start time + duration)
- [x] Leaves URLs, code spans, markdown links and email addresses alone; `ignore` ranges for un-highlighted text; smart dates can be off
- [x] Multi-word project/section/label names matched against existing ones (longest, case-insensitive); unknown names come back with `id: null`
- [x] Reminder grammar (`!30m`, `!2h30m`, `!1hb`, `!1h before`, `!0mb`, `!later`, `!6pm`, `!tmr 3pm`, `!tomorrow` (9am), `!every sat 9am`, `!every 2 hours`, several at once)
- [x] `* ` prefix ⇒ `uncompletable`
- [x] Output: clean content + fields + highlight ranges

### 2d. Filter query engine

- [x] Lexer/parser for `| & ! ( ) ,`, `\` escapes (incl. literal `\*`), `*` wildcards, case-insensitive keywords; `&` binds tighter than `|`
- [x] Predicates: today, tomorrow, yesterday, overdue/od, no date, no time, no deadline, recurring, subtask, no labels, view all, uncompletable, `search:` (content + description), p1–p4/`no priority`
- [x] Scopes: `#`, `##`, `/`, `/*`, `!/*`, `%`/`@`, wildcards
- [x] Dates: `date:`, `date before:/after:`, `due…` (falls back to deadline), `deadline…`, `created…` (past dates), bare dates/weekdays, `3 days`, `next 7 days`, `-3 days`, `+4 hours`
- [x] Comma ⇒ separate result groups (`runFilter` returns one list per group)
- [x] `FilterSyntaxError` with message, position and length
- [ ] Improvement still open: store resolved IDs next to names so renames don't break saved filters (needs the Phase 8 filter editor); `completed`/`duration` keywords

### 2e. Ordering

- [x] Fractional indexing (`order_key`, `day_order_key`) — done in Phase 1 (`packages/core/src/order.ts`)

## Phase 3 — Client data layer (offline-first)

Done 2026-12-06 (39 new tests; 524 in the repo). Code: `packages/client` (state, reducer, Dexie persistence,
transport, sync client, undo, selectors, background flush); wired into `apps/web/src/data.ts` and `sw.ts`.
The UI is still a placeholder screen (Quick Add + Today list); Phase 4 builds the real shell.

- [x] Dexie schema mirroring server tables + `pending` queue + `idMap` + `meta` (sync token, settings, failures)
- [x] Optimistic apply: a client reducer mirrors the server's command rules; the UI shows server state + pending commands, rebased after every response (project/section `*_duplicate` only take effect once the server answers)
- [x] Sync loop: on start, SSE `sync` event, focus/online/visible, every 60 s; batches ≤100; rebase; temp id → real id remapping in the queue, store and URL; backoff on network errors; a refused batch is retried one command at a time so only the bad command fails
- [x] Background Sync (`todontist-sync` tag) flushes the queue from the service worker when no window is open (Chromium only; elsewhere the queue goes next time the app opens)
- [x] Conflict policy: last writer wins on the server; commands the server refuses are rolled back locally and listed in a failures banner
- [x] Access-expiry detection & re-auth flow: queue kept, "Sign in again" navigates to `/?reauth=…` (bypasses the service worker)
- [x] Undo stack: queued commands are dropped, sent ones get inverse commands (complete, update/reschedule, move, archive, settings…); deletes are held 10 s so they can be undone; toast with Undo + `Ctrl+Z`
- [x] Derived selectors: Today/Overdue, Upcoming by day (with recurring occurrences), project tree, task tree, project view with sections, labels, filter results, sidebar counts (all memoized)

## Phase 4 — App shell & navigation (web)

Done 2026-12-07 (22 new tests; 546 in the repo). Lean stack instead of the Phase 0 table: plain CSS variables,
a small typed router (`apps/web/src/router.ts`), the sync client through `useSyncExternalStore`, dnd-kit,
marked + DOMPurify. Default look: calm neutral with a teal accent.

- [x] Layout: collapsible sidebar (`M`), top bar (search, quick add, notifications, settings, sync status), main view, task detail as a centered modal
- [x] Sidebar: Search, Inbox, Today, Upcoming, Filters & Labels, Completed (+ Activity log), Favorites (projects, labels, filters), Projects tree (drag to reorder and nest, collapse, counts, color dots, archived toggle, project menu)
- [x] Routing with deep links: `/app/today`, `/app/inbox`, `/app/project/:id`, `/app/task/:id` (modal over the view it was opened from), `/app/label/:name`, `/app/filter/:id`, `/app/upcoming?date=`, `/app/search?q=`, `/app/completed`, `/app/activity`; back/forward (`Ctrl+[`/`]`); `Ctrl+1–4`; home view from settings
- [x] Theming: light/dark/auto + 8 accents, stored in `settings.theme` as `mode:accent` and cached for first paint; CSS variables; `prefers-reduced-motion`
- [x] Responsive: sidebar becomes a drawer < 768px; bottom nav + FAB on mobile
- [x] Toast system (undo), confirm/prompt dialogs on `<dialog>`, empty states with original SVG art
- [x] Accessibility: skip link, tree/treeitem roles, focus rings, `aria-current`, live toasts, screen-reader announcements for drag and drop — full keyboard paths finish in Phase 5/11
- [x] Timezone is taken from the browser while the setting is still the default (UTC)
- Placeholders until their phases: notifications popover (9), settings popover has theme/time format/counts/sound only (12), search is a plain client-side match (10)

## Phase 5 — Tasks: list, editing, detail

Done 2026-12-07. Code: `apps/web/src/tasks/` (TaskList, TaskRow, TaskEditor, TaskModal, TaskMenu, pickers,
SelectionBar, keys), `actions.tsx`, `dnd.tsx`, `selection.ts`. Lists render flat (depth = indentation) so one
sortable list covers sub-tasks and sections.

- [x] Task row: checkbox ring colored by priority, inline markdown + links, date chip (overdue/today/tomorrow/this week/later colors), deadline chip, duration, recurring icon, labels (link to label view), comment count, sub-task count `n/m`, project/section crumb in cross-project views, hover actions (edit, date, comments, more)
- [x] Inline add at the end of each group / top (`A`/`Shift+A`), "Add task above/below", "Add sub-task"; `Enter` saves and opens the next editor right below; `Esc` closes
- [x] Inline edit (`Ctrl+E`); Quick Add highlighting while typing (mirror under a transparent textarea), chips with × to keep a word as text, autocomplete for `#`, `/`, `@`/`%`, `!` (Enter accepts unless the name is already typed out; Tab always accepts)
- [x] Task detail modal: name + description (markdown; click to edit), project/section, date (quick picks + typed date), deadline, duration, priority, labels, reminders (typed: `30m before`, `fri 9am`…), sub-tasks (add, reorder, nest, complete, show completed), comments (markdown, edit, delete) + attachments (button, paste, drop), activity for the task, prev/next (`Ctrl+↑/↓`), deep link opens over the task's project
- [x] Complete animation + sound (setting); recurring tasks advance (`task_close`); `Shift+click` = complete forever
- [x] Sub-tasks: indent/outdent (`Ctrl+]`/`[` on the focused task, otherwise back/forward), drag sideways, collapse (`Shift+E`), 4-level limit (drag is clamped; indent shows a toast)
- [x] Drag & drop: reorder, across section headers, sideways to nest, onto a sidebar project or the Inbox (moves the selection if the task is in it); Today keeps a manual day order; keyboard drag (`Shift+Space`, arrows, `Space`)
- [x] Multi-select (`X`, Ctrl/Shift+click) + toolbar: complete, date, move, priority, labels, duplicate, more, delete
- [x] Context menu (`.`/right-click/⋯): open, add above/below/sub-task, date shortcuts (today/tomorrow/weekend/next week/postpone/no date/pick), priority, labels, move, indent/outdent, duplicate, copy link, copy as Markdown, complete / complete forever / reopen, delete (confirm)
- [x] Task shortcuts: `J/K`/arrows, `Enter`, `Ctrl+E`, `E`, `T`, `Shift+T`, `1–4`, `Y`, `L`, `V`, `.`, `X`, `Shift+Delete`, `Ctrl+Shift+C`
- [x] Uncompletable `* ` tasks render without a checkbox
- [x] Paste multiple lines ⇒ "Add N tasks?"; paste a file ⇒ task named after it with the file attached
- [x] Markdown: inline in names; full GFM in descriptions/comments; DOMPurify, links open in a new tab
- Section header menu (rename, duplicate, archive, delete) is in; the rest of section management stays in Phase 7/8

## Phase 6 — Scheduler & date UI

Done 2026-12-07. Code: `apps/web/src/tasks/Scheduler.tsx`, `tasks/Reminders.tsx`, `ui/calendar.tsx`, `repeat.ts`.

- [x] Scheduler popover (`T`, date chip, menu, toolbar, detail): typed date with live preview, quick picks with weekday hints, month calendar (week starts on the user's start day, per-day load bars in project colors, arrow keys / PageUp/PageDown / Enter), time + duration panel, repeat menu (every day / week on X / workday / month on the Nth / year on D) and a Custom builder (every N days/workdays/weeks/months/years, weekdays, monthly by date / nth weekday / last weekday / last day, start date, time, ends never/on date, next date from scheduled or completion date) with the resulting text and next dates
- [x] Recurrence grammar: `every [N|other] week(s) on mon, fri` (core)
- [x] Deadline picker: same popover, date only (detail + "Deadline…" in the task menu)
- [x] Reminders: "Date & time" tab (typed, including repeating like `every day 8am`, or calendar + time) and "Before task" tab (preset and custom offsets; disabled while the task has no time); list + remove
- [x] Date chips: relative labels (Yesterday / Today / Tomorrow / weekday / date), time in 12h/24h, tooltips with full date, recurrence and "overdue by N days"
- [x] Settings respected and editable in the settings popover: date format (Dec 20 / 20 Dec), start of week, "next week" day, "weekend" day, time format

## Phase 7 — Views

Done 2026-12-07. Code: `apps/web/src/views/` (`Layout.tsx`, `Board.tsx`, `Calendar.tsx`, `Table.tsx`, `DisplayMenu.tsx`, `arrange.ts`, `calmath.ts`, `options.ts`).

- [x] **Inbox** (sections allowed)
- [x] **Today**: overdue group + Reschedule (quick picks or a date), manual day order, drop zone "move to tomorrow" while dragging, completed toggle
- [x] **Upcoming**: sticky week strip (start-of-week aware, prev/next/today, day click scrolls), day list loading more on scroll up to 2 years, per-day add, drag between days, overdue on top with Reschedule, future recurring occurrences
- [x] **Project**: hover line to add a section between sections, section menu (rename, description, move to project, duplicate, copy link, archive, delete), collapsed sections, project header menu (add section, print, project actions)
- [x] **Label view** & **Filter view** (comma groups as separate lists)
- [x] **Display menu** per view: layout, grouping (date/deadline/priority/label/project/sections), sorting + direction, completed toggle, reset; saved in `view_options`
- [x] **Board layout**: section columns, "No section" column, add per column, collapse column, drag cards (between and within columns, keyboard too) and section columns; columns by day/priority/label/date… in other views and groupings
- [x] **Calendar layout**: month / week / 3 days; all-day lane; time grid with drag to move, bottom edge for duration, click empty slot = add 30 min task; Plan sidebar (overdue + no date, drop there to remove the date); multi-select drag; coloring by project/priority/label; deadline chips; occurrences toggle
- [x] **Table layout** (task, project, section, date, deadline, priority, labels, duration; sortable headers; cells open pickers). Own design: the original's table details couldn't be checked.
- [x] **Completed / Activity**: project / event / object filters plus date range; reopen
- [x] Print view (`Ctrl+P`, or project menu → Print) → clean list layout

Notes: calendar drag is pointer-only (touch taps open the task; reschedule from its menu).

## Phase 8 — Projects, sections, labels, filters management

Done 2026-12-07. Code: `apps/web/src/shell/ProjectEditor.tsx`, `views/FiltersLabels.tsx`, `templates/` (`csv.ts`, `apply.ts`, `builtins.ts`, `TemplatesDialog.tsx`).

- [x] Project editor (add/edit): name, 20 named colors, emoji icon, description, favorite, parent (only parents within the 3-level limit), layout (also what the Display menu's layout changes); archive/unarchive/delete with confirms; duplicate; copy link
- [x] Pasting multiple lines into a new project's name ⇒ one project per line (after a confirm)
- [x] Sections: add (hover line, header menu, board), rename, description, move to project, duplicate, copy link, archive (completes its tasks; "Show archived sections" to unarchive/delete), 20-section limit checked before sending
- [x] Filters & Labels page: drag to reorder, favorite stars, colors, counts, edit/duplicate/delete; label editor (rename updates every task); delete label keeps it on completed tasks; labels used on tasks but not set up are listed with "Set up"; filter editor with live syntax check (error marked in the query), match count + preview, clickable cheat sheet; edit buttons in label and filter views
- [x] Templates: save a project as a template (synced, stored in `view_options` as `template:<id>`), export JSON and CSV, apply to a new or the current project, gallery (yours + 4 built-ins: weekly review, trip planning, project launch, moving home)
- [x] CSV import/export in the original's column format (TYPE, CONTENT, DESCRIPTION, PRIORITY, INDENT, AUTHOR, RESPONSIBLE, DATE, DATE_LANG, TIMEZONE, DURATION, DURATION_UNIT, DEADLINE, DEADLINE_LANG; any column order; older files with fewer columns; @labels in CONTENT; notes become comments; meta view_style). One-off dates export as absolute dates; unreadable dates on import are reported and left off.

## Phase 9 — Reminders & notifications

Done 2026-12-07. Code: `apps/server/src/notify/` (`plan.ts` pure scheduling, `service.ts` notifier, `channels.ts`), `routes/notify.ts`, web `notify.ts`, `shell/NotificationSettings.tsx`, push handlers in `sw.ts`.

- [x] In-process scheduler (30 s tick, cursor in `meta`, 30 min catch-up after downtime): absolute, relative to the task's time, repeating reminders (rung, then moved to their next time so clients see it), the automatic default reminder (server-created since Phase 6), one ring per occurrence (unique key), same-moment reminders of a task ring once
- [x] Web Push (VAPID, `web-push`): per-device subscriptions with a settings list (last used, last error, remove; expired ones dropped automatically), test button; notification actions **Complete** (recurring tasks advance), **Snooze 10 min / 1 h**, tap opens the task
- [x] iOS: install-to-Home-Screen hint when push isn't available in Safari; PNG + apple-touch icons
- [x] ntfy as off / fallback (only when no push reached a device) / always; email over SMTP (optional, `SMTP_URL`) for every reminder and daily/weekly digests
- [x] Morning overview and evening review (configurable times); daily digest email at the morning time (7:00 default); weekly summary email on a chosen day
- [x] Notification history in the bell (unread badge, mark read, complete/snooze, clear; kept 60 days)
- Out of scope: alarm-style "urgent" reminders (ntfy priority 5 is the closest). ntfy notifications only open the app (their buttons can't get through Cloudflare Access).

## Phase 10 — Search & command palette

Done 2026-12-08. Code: `apps/web/src/search/` (`match.ts` ranking/fuzzy/recents, `search.ts`), `views/SearchView.tsx`, `shell/SearchBox.tsx`, `palette/CommandPalette.tsx`, server `routes/search.ts` + FTS5 migration 3.

- [x] Search (`/`, `F`, `Ctrl+F`): word-prefix ranked search on the device (accents ignored) over tasks, descriptions, comments, projects, sections, labels, filters; search box dropdown with instant results and arrow keys; recent searches (5); completed tasks and archived projects from the server (SQLite FTS5, kept current by triggers). No extra dependency needed instead of MiniSearch.
- [x] Command palette (`Ctrl+K`, also in the settings menu for phones): views, projects (archived too), labels, filters and actions (add task/project/label/filter, templates, notification settings, sidebar, theme, sync now, print, search for…); fuzzy match with highlighting; recently used first
- [x] Queries that look like filter syntax (`#Work & p1`, `today | overdue`, `@waiting`) also show the filter's results

## Phase 11 — Keyboard shortcuts

Done 2026-12-08. Code: `apps/web/src/keymap.ts` (registry, chords, conflicts, dispatcher), `shell/ShortcutsHelp.tsx` (overlay, remapping, chord badge); handlers in `App.tsx`, `tasks/keys.ts`, `views/views.tsx`, `views/Calendar.tsx`.

- [x] Central keymap registry with scopes (global, list, project, upcoming/calendar): the most specific handler runs first and passes the key on when it doesn't apply (`T` schedules the focused task, else jumps to today in Upcoming; `Ctrl+[` outdents, else goes back). Conflict checks flag duplicates and keys that start a chord; overlaps that ship by default are allowed. The task modal keeps its own keys and opts into list keys.
- [x] Every shortcut in inventory §7, incl. `G I/T/U/L/P/V/A/H` and `O P/S/T/N` chords (1.5 s window, badge while waiting), `Ctrl+Z` undo while the toast shows, `Ctrl+,`, `C` comment, `,` toolbar, project `S`, `Shift+V`, `D/P/N` (again = manual), `W`, `Ctrl+Alt+0`, `Shift+←/→`
- [x] `?` overlay (also in the settings menu and palette): searchable, grouped; click a key to remove it, `+` to record one (single key or chord), per-shortcut and global reset. Remaps sync via view_options `keymap`; menu and palette hints follow them.

## Phase 12 — Settings

Done 2026-12-08. Code: `apps/web/src/settings/` (`Settings.tsx`, `admin-api.ts`, `chips.ts`, `zip.ts`), `tasks/QuickAddActions.tsx` + `qa-text.ts`; server `db/admin.ts`, `db/tokens.ts`, `routes/admin.ts`, migration 4 (`api_tokens`), sync epoch in `meta`.

- [x] Settings dialog (`Ctrl+,`, `O S`, gear menu › All settings, palette): General (home view, time zone with "use this device's", date/time format, start of week, next-week and weekend day, smart date recognition, completion sound, reset sub-tasks on repeat). Language is English only; strings are **not** extracted to i18n files yet (deferred until a second language is wanted).
- [x] Theme (mode + accent cards), Sidebar (show/hide each view, task counts), Quick Add: buttons under the task name (Date, Deadline, Priority, Reminders, Labels, Duration, Attachment) that write Quick Add text; which and in what order, icons-only option, always-show-description. Single values (date, deadline, priority, duration) show on their button with × = keep as text.
- [x] Reminders & notifications (same panel as before), Productivity (daily/weekly goal, days off, vacation, karma, celebrations: settings only, used in Phase 13), Keyboard shortcuts (opens the overlay)
- [x] Integrations: API tokens (create once-shown / list / revoke; SHA-256 hash stored; `Authorization: Bearer`; tokens can't reach tokens, backups or data routes). iCal feeds and email-in moved to Phase 15.
- [x] Backups: list (daily 21 + 10 others), download, back up now, restore from upload (validated, migrated in a scratch copy, copied in one transaction, safety backup first; push devices, tokens and notification history kept)
- [x] Data: export everything (server JSON incl. completed) and projects as a CSV zip; import a project (templates dialog); delete everything (typed phrase, safety backup first). After restore/wipe the sync epoch changes so every device does a full sync. Import from the original app via its API is Phase 15.
- [x] Fix: Escape in a popover no longer also closes the Quick Add / task dialog around it

## Phase 13 — Productivity & Karma ✅

- [x] Daily/weekly goals, days off & vacation respected (streaks dropped by request)
- [x] Productivity panel: progress ring in header, 7-day bars by project, 4-week breakdown, total completed
- [x] Karma: +2 complete (+1 on time), +1 add (≤10/day), +5 daily goal, +20 weekly goal, −2 per task ≥5 days overdue (not on vacation); 8 levels; 30-day trend. Computed on request from `completed_occurrences` (no nightly job needed)
- [x] Goal-reached celebration (confetti + toast, once per day/week, respects reduced motion)
- [x] Reopening a task or undoing a repeat completion un-counts it; Undo puts a reopened task back in its old place

## Phase 14 — PWA specifics ✅

- [x] Manifest: name, icons (maskable), theme colors, `display: standalone`, shortcuts (Quick add → `/app/add`, Today, Upcoming), `share_target` (GET `/app/share`; title becomes the task, links go in the description)
- [x] Service worker: precache shell + navigation fallback, cache-first runtime cache for attachments (200 files / 60 days), update prompt ("A new version is ready · Reload"; checks on focus and hourly)
- [x] Install: our own Install button where `beforeinstallprompt` exists (Settings › General and the palette), instructions for iOS and other browsers
- [x] Mobile UX: swipe right = complete, swipe left = schedule, long-press = select (then taps add to the selection), pull-to-sync, bottom-sheet task detail (drag the handle down to close), FAB hidden while selecting, safe-area insets
- [x] App badge (Badging API) with the Today count, overdue included (setting, on by default)
- [ ] Desktop: global quick-add hotkey isn't possible from a PWA → optional tiny Tauri/Electron wrapper later

## Phase 15 — Integrations ✅

- [x] **Import from Todoist** (Settings › Import & export): official API v1 + personal token (used once, never stored) → labels, filters, projects (nested, favorites, view), sections, tasks (sub-tasks, order, priority, labels, dates incl. repeats, deadlines, durations), comments with files downloaded, reminders (not location), a year of completion history (for productivity/karma). Dry-run report first (incl. repeat strings we can't parse); re-runs skip what's already imported (`import_map`). Runs as a background job (Cloudflare's 100 s limit).
- [x] iCal feed `/ical/<token>.ics` (public path, secret token; Access bypass rule needed): all-day vs timed (UTC) vs duration, repeats expanded 6 months ahead, deadlines as all-day events, completed left out; per-account and per-project feeds; reset/delete links
- [x] Email-to-task: `POST /api/v1/inbound-email` (shared secret; public path, Access service token in front); `tasks@…` → Inbox from allowed senders, `tasks+<token>@…` per project; subject with Quick Add syntax, body → description (quotes/signature stripped), attachments → comments. Cloudflare Email Worker in `workers/email-in` (deployed separately)
- [ ] Browser extension (skipped for now)
- [x] REST API for scripts (`/api/v1/tasks`, `/projects`, `/labels`, `/filters`, `/completed`, Quick Add text or fields, filter syntax), OpenAPI at `/api/v1/openapi.json`, docs at `/api/v1/docs`; webhooks (activity-log driven, HMAC-signed, retried in order, auto-off after 50 failures)
- [x] MCP server (`apps/mcp`, stdio) exposing tasks to Claude
- [ ] Optional: Google Calendar two-way sync (later)

## Phase 16 — Optional AI features (Claude API, later)

- [ ] Voice capture: Web Speech API / Whisper → text → Claude extracts multiple tasks with fields (preview before adding)
- [ ] Natural language → filter query ("filter assist")
- [ ] Screenshot/text → tasks
- [ ] Break a task into sub-tasks

## Phase 17 — Quality, security, ops ✅

- [x] E2E Playwright suites (`e2e/`, `pnpm e2e`): quick add, recurrence completion, drag reorder (mouse + keyboard), offline queue → reconnect, filter views, board, calendar, mobile swipe. Runs in CI.
- [x] Load test with 10k tasks (`e2e/run.sh --project perf`): filters < 50 ms (unit perf test); server sibling index + cheaper row conversion; gzip on the API; device copy saved after first paint; long lists draw in chunks of 200 as you scroll (instead of full virtualization).
- [x] Security: Access JWT verification, CSP, DOMPurify, upload size limit + forced download for non-inline types, rate limits (failed logins, public paths, API tokens), 10 MB JSON body cap, zod 4 / @hono/node-server 2 (audit clean except an unused transitive copy in the MCP SDK), Renovate config.
- [x] Observability: pino JSON logs with secrets masked, `/api/v1/metrics` (Prometheus), browser error reports stored on the server and listed in Settings › About (instead of GlitchTip/Sentry).
- [x] Backup restore drill: `deploy/restore-drill.sh`, documented in self-hosting §7.
- [x] Release process: `deploy/release.sh` (versioned images, keeps 5, `rollback`), migrations on boot with an automatic before-upgrade backup; an older version refuses a newer database.
- [x] Docs: `docs/user-guide.md`, `docs/self-hosting.md` (release, restore, logs/metrics/limits, email, calendar bypass).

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
