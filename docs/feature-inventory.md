# Feature inventory (reference spec)

What the original app does, gathered on 2026-12-06 from the official Help Center (~45 articles)
and the developer docs (API v1: Sync overview, tasks, due dates, activity log). This is the
behavioral spec that [PLAN.md](../PLAN.md) builds against. Items marked **[unverified]** were not
confirmed from a fetched page and need checking in the live app before we build them.

> Branding note: we copy behavior, not identity. Our app gets its own name, logo, colors and copy.
> No Todoist trademarks, logos or assets in the repo.

---

## 1. Core objects and limits

| Object       | Key facts                                                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task         | content (markdown), description (markdown, max 16,384 chars), priority 1–4, due, deadline, duration, labels (by name), parent, section, project, child_order, day_order, is_collapsed, checked, added_at, completed_at |
| Project      | name, color, description (max 16,383), icon, favorite, view layout, parent (max 3 nesting levels), archived, child_order. Inbox is a special undeletable project                                                       |
| Section      | name, description, order, collapsed, archived. Max **20 per project**. No labels/priorities/comments                                                                                                                   |
| Sub-task     | Max **4 indent levels** below a root task                                                                                                                                                                              |
| Label        | name, color, order, favorite. Names may contain `@ , " ( ) \| & !`                                                                                                                                                     |
| Filter       | name, color, query, description, favorite, order                                                                                                                                                                       |
| Reminder     | absolute (date/time, may recur) or relative (minutes before due). Auto-reminder setting                                                                                                                                |
| Comment      | on task or project; text + optional attachment; chronological, author-only delete                                                                                                                                      |
| Limits (Pro) | 300 active projects, 300 active tasks per project, 150-char date input                                                                                                                                                 |

### Due object (three types)

1. **Full-day**: `date = "YYYY-MM-DD"`, `timezone = null`
2. **Floating datetime**: `date = "YYYY-MM-DDTHH:MM:SS"` (no Z), follows the user's current TZ
3. **Fixed TZ**: `date = "...Z"` UTC + IANA `timezone`; used for recurrence recalculation

Every due also carries `string` (human text, the source of truth for recurrence), `lang`, `is_recurring`.

### Duration

`{amount: positive int, unit: "minute" | "day"}`. UI caps at 24h. Kept when the date is removed.
Syntax: `for 1h15m`, `from 21:00 to 22:00`, `9:30-10:00`.

### Deadline

A date-only cutoff separate from the scheduled date; informational, never moves. Quick Add `{Feb 28}`.

### Uncompletable tasks

Name starts with `* ` → no checkbox, cannot be completed; recurring ones never advance. Filter keyword `uncompletable`.

---

## 2. Views

- **Inbox** – default destination; can have sections, sort/group.
- **Today** – everything dated today across projects + an **Overdue** group with a bulk **Reschedule** button.
  Drag a task to the bottom → postponed to tomorrow. Manual order via `day_order`.
- **Upcoming** – day-by-day list starting today, scrolls up to 2 years; week strip with prev/next/today;
  per-day "Add task"; drag between days to reschedule.
- **Project view**, **Label view**, **Filter view**, **Search results**, **Completed / Activity**.
- **Layouts**: List, Board (sections = columns, "No section" column, collapsible columns),
  Calendar (week / 3-day / month; time-block by drag; drag bottom edge = duration; "No date" sidebar;
  coloring by priority/label/project; "Future occurrences" toggle), Table **[unverified details]**.
- **Display menu** per view: layout, grouping (none, date, date added, deadline, priority, label, project),
  sorting (manual, name, date, date added, deadline, priority) + direction, completed tasks toggle,
  reset. Grouping disables drag reordering. Filters/labels can't be manually ordered.
- **Date colors** (fixed): red overdue · green today (time not passed) · brown tomorrow · purple 2–7 days · none 8+.

---

## 3. Quick Add syntax

| Token                                    | Meaning                                        |
| ---------------------------------------- | ---------------------------------------------- |
| natural-language date                    | due, highlighted inline; click to un-highlight |
| `every …`                                | recurring due                                  |
| `{date}`                                 | deadline                                       |
| `#Project`                               | project (autocomplete; create if new)          |
| `/Section`                               | section (after project)                        |
| `%label` / `@label`                      | label (`@` legacy)                             |
| `p1`–`p4`                                | priority                                       |
| `!30m`, `!1hb`, `!6pm`, `!every sat 9am` | reminder(s)                                    |
| `for 45m`                                | duration                                       |
| `+Name`                                  | assignee (shared projects only — **skip**)     |

Also: Down-arrow opens description, paste multiple lines → offer to create one task per line,
paste a file → task with attachment, configurable chips (Settings › Quick Add), "Show description" toggle.
Smart date recognition can be toggled off.

### Reminder shortcut grammar

`!30m` (30 min from now), `!2h30m`, `!0mb` (at due), `!1hb`/`!1h before`, `!later` (~4h, floored to hour),
`!6pm`, `!tmr 3pm`, `!Mon 9am`, `!tomorrow` (9am), `!every 5pm`, `!every sat 9am`, `!every 2 hours`,
multiple: `!11am !1hb !3hb`.

---

## 4. Natural-language dates

- `today/tod`, `tomorrow/tom`, `yesterday`, `next week` (setting), `next month`, `next year` (Jan 1),
  `next <weekday>`, `this weekend`/`next weekend` (setting), `later this week`, `someday` (+2 months),
  `mid January` (15th), `end of month`, `3rd friday jan`, `27th`, `jan 27`, `27 jan`, `27/1`,
  `01/27/2023`, `2023-01-27` (date-format setting decides D/M vs M/D).
- Times: `at 10`, `16:00`, `7pm`, `noon`, `in the morning` 9:00, `afternoon` 12:00, `evening` 19:00,
  `tom night` 22:00. `6pm` alone = today, or tomorrow if passed. `1300` NOT accepted.
- Relative: `in 5 days`, `+5 days`, `in 3 weeks`, `in 2 hours`, `50 days before new year's eve`,
  `6 weeks before 21 Jul`, `28 days after 21 July`.
- Holidays: new year day, valentine, halloween, new year eve.
- `no date` / `no due date` clears.

## 5. Recurring dates

- Basics: `every day/daily`, `every weekday/workday`, `every week/weekly`, `every month/monthly`,
  `every year/yearly`, `every quarter`, `every hour`, `every 12 hours starting at 9pm`.
- Lists: `every mon, fri at 20:00`, `every 2, 15, 27`, `every 14 jan, 14 apr`,
  `every 15th workday, first workday, last workday`, `every 1st wed jan, 3rd thu jul`, `every last workday at 3pm`.
- Intervals: `every 3 months`, `every other week`, `every other fri` (starts on the _second_ Friday), `every 3 workday`.
- Bounds: `starting aug 3` / `from`, `ending aug 3` / `until` (inclusive), `for 3 weeks`, `from 10 May until 20 May`.
- `every` = next from scheduled date; `every!` = next from completion date; `after 10 days` → `every! 10 days`.
- Completing late: next date must be in the future (skip forward); weekday-pinned rules snap to the next matching day.
- Postpone = jump to next future occurrence. Rescheduling a single occurrence: absolute patterns snap back
  after completion, relative patterns (`every 12 days`) count from the rescheduled date.
- Choosing a date in the picker changes only the next occurrence; typing in the date field replaces the rule.
- Completing a recurring parent can optionally reset its sub-tasks.
- Unsupported (we can match or exceed): mixed times per day, `every day except …`.

## 6. Filter query language

- Operators: `|` OR, `&` AND, `!` NOT, `( )`, `,` (multiple lists in one view), `\` escape, `*` wildcard.
- Keywords: `today`, `tomorrow`, `overdue/od`, `no date`, `no time`, `no deadline`, `recurring`,
  `subtask`, `no labels`, `view all`, `uncompletable`, `search: words`, `p1`–`p4`/`No priority`.
- Scoping: `#Proj`, `##Proj` (with children), `#*Work`, `/Section`, `!/*`, `/*Work*`, `%label`/`@label`, `%home*`.
- Dates (same grammar for `date`, `due` (falls back to deadline), `deadline`, `created`):
  `date: Jan 3`, `date before: +4 hours`, `date after: next week`, `3 days`/`next 3 days`, `-3 days`,
  `date: yesterday, today`, `first day`, weekday names.
- Not supported: completed tasks, comments, durations, `this week`.
- Evaluated when opened (no live refresh); renaming a project breaks queries (we can do better: store IDs).

## 7. Keyboard shortcuts (web/desktop)

General: `Q` quick add, `/` or `F` search, `Ctrl+K` command palette, `M` sidebar, `?` help, `Esc`, `Ctrl+Z` undo (while toast visible),
`Ctrl+1/2/3/4` Inbox/Today/Upcoming/Filters&Labels, `Ctrl+,` settings, `Ctrl+P` print.
Go chords: `G I/T/U/L/P/V/A/H`. Open chords: `O P/S/T/N`.
Tasks: `J/K`/arrows move, `Enter` open, `Ctrl+E` edit, `E` complete, `T` date, `Shift+T` remove date,
`1–4` priority, `Y` priority menu, `L` label, `C` comment, `V` move, `.` more, `X` select, `,` toolbar,
`Shift+Delete` delete, `Shift+Ctrl+C` copy link, `Ctrl+]`/`Ctrl+[` indent/outdent, `Shift+E` toggle sub-tasks,
`A`/`Shift+A` add at bottom/top, `Shift+Space` pick up → arrows → `Space` drop.
Project: `S` add section, `Shift+V` cycle layout, sort `D/P/N`, `W` more actions, `Ctrl+Alt+0` collapse all.
Upcoming/Calendar: `T` today, `Shift+←/→` week.

## 8. Task actions

Copy link, copy as text (markdown), duplicate (no comments/reminders/completed sub-tasks),
move to project/section, delete (confirm, no undo), priority, schedule, deadline, labels, reminders,
duration, comments + attachments, multi-select toolbar (move, duplicate, delete, priority, date).
Completing a parent completes sub-tasks; uncompleting a sub-task uncompletes ancestors.
Uncompleted tasks return to the end of their parent list.

## 9. Projects & sections

Create/edit (name, color, icon, description, favorite, layout), nest up to 3 levels, drag reorder,
archive/unarchive (archived excluded from search), delete, duplicate ("Copy of …", without comments/
reminders/completed), copy link, templates (save as / apply / import CSV / export CSV), project calendar feed,
email-to-project address. Sections: add (incl. hover line between), rename, description, reorder, move to
another project, duplicate, copy link, archive (tasks shown completed), delete (deletes tasks).

## 10. Comments & attachments

Task and project comments, markdown text, file attachments (images, pdf, office, zip, audio/video…),
audio comments, `@mention`/notify (collab-only — skip), author-only edit/delete.

## 11. Completed, activity, productivity

- Completed tasks toggle per view; Activity/Reporting log filterable by project, event type, date range.
- Activity events: item added/updated/completed/uncompleted/deleted/moved; note added/updated/deleted;
  project added/updated/archived/unarchived/deleted; section events. `extra_data` keeps old/new values.
- Productivity: daily goal (default 5) and weekly goal (default 25), streaks + longest streak,
  7-day bar chart by project, 4-week breakdown, goal celebrations, days off, vacation mode.
- Karma: points/levels (Beginner 0 → Enlightened 50,000+), earn for adding/completing on time/using features,
  lose for tasks ≥5 days overdue, trend graph.

## 12. Search & navigation

Search box (`/`): sections for Tasks, Descriptions, Projects, Sections, Comments, Labels, Filters;
5 recent searches; `*` wildcard; "search completed tasks" button. Command palette (`Ctrl+K`) jumps anywhere.
Back/forward history. Sidebar customization (show/hide views, task counts), favorites section.

## 13. Settings

General (home view, language, timezone, date format, time format, start of week, "next week" day, weekend day,
smart date recognition) · Theme (multiple themes + dark mode, auto) **[theme list unverified]** · Sidebar ·
Quick Add (chips, order, labels, show description) · Reminders (auto-reminder lead time, channels) ·
Notifications (daily digest, morning overview, evening review) · Productivity (goals, karma, days off,
vacation) · Integrations (iCal feed URL, API token) · Backups (daily, keep 21, download, create now) · Sound (completion tone).

## 14. Integrations worth cloning (self-hosted)

- **iCal feed** – account-wide and per-project; all-day for date-only, 1h or duration for timed; completed removed;
  recurring tasks expanded (original shows first 7 occurrences); regenerate URL to revoke.
- **Email to task** – per-project address; subject → task, body → comment; inline `<date tomorrow>`, `@label`, `p1`.
- **Browser extension** – add current page as task, right-click selection → task.
- **CSV import/export & ZIP backups.**
- **API** – REST + sync endpoints with a personal token.

## 15. Newer / AI features (optional for us)

Ramble (voice → tasks with live preview), Filter Assist (NL → filter query), Task Capture
(screenshot/text → tasks), Email Assist, AI template generation. All could be done with the Claude API later.

## 16. Out of scope for a single-user build

Sharing/collaborators, assignees (`+Name`, `assigned to:`), shared labels, workspaces/teams/folders,
roles, team templates, Comms/Automations betas, billing, plan limits, 2FA (Access covers auth).
