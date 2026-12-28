# Todontist user guide

Press `?` anywhere for every keyboard shortcut (you can change them there), and `Ctrl+K` to jump to any
view, project or action.

## Adding tasks (Quick Add)

Press `Q` (or `A` to add at the end of the current list). Type the task name and any of these anywhere in
the line; recognised parts are highlighted and shown as buttons. Click a highlight to keep it as plain
text instead.

| Type                 | Means                       | Example                           |
| -------------------- | --------------------------- | --------------------------------- |
| a date               | when it's scheduled         | `tomorrow 5pm`, `fri`, `jan 27`   |
| `every …`            | repeats                     | `every mon, fri at 7am`           |
| `{date}`             | deadline                    | `{jan 5}`                         |
| `#Project`           | project                     | `#Home`                           |
| `/Section`           | section (after the project) | `#Home /Bills`                    |
| `%label` or `@label` | label                       | `%finance`                        |
| `p1` … `p4`          | priority (p1 highest)       | `p1`                              |
| `!…`                 | reminder                    | `!30mb`, `!6pm`, `!every sat 9am` |
| `for …`              | duration                    | `for 45m`, `for 1h30m`            |

Example: `Pay rent every 1st #Home /Bills %finance p1 {jan 5} for 30m`.

Down arrow opens the description. Pasting several lines offers one task per line; pasting a file makes a
task with the file attached.

### Dates

- Days: `today`, `tomorrow`/`tom`, `mon` … `sun`, `next fri`, `next week`, `this weekend`, `next month`,
  `someday`, `mid january`, `end of month`, `3rd friday jan`, `27th`, `jan 27`, `2027-01-27`.
- Times: `5pm`, `17:00`, `at 10`, `noon`, `morning` (9:00), `afternoon` (12:00), `evening` (19:00),
  `tom night` (22:00).
- Relative: `in 2 weeks`, `+5 days`, `in 3 hours`, `6 weeks before 21 jul`.
- `no date` removes the date.
- Whether `27/1` means day/month or month/day, which day weeks start on, and what "next week" and
  "weekend" mean are in Settings › General.

### Repeating

- `every day`, `every weekday`, `every week`, `every month`, `every year`, `every 3 weeks`,
  `every other sat`, `every mon, wed, fri`, `every 1st`, `every last workday at 3pm`,
  `every 3 weeks on mon, fri`.
- `every! 10 days` (or `after 10 days`) counts from when you complete it, not from the scheduled date.
- Limits: `starting aug 3`, `until aug 3`, `for 3 weeks`.
- The scheduler (`T`) has a "Custom…" builder that shows the next dates before you save.

### Reminders

`!30m` (30 minutes from now), `!30mb` (30 minutes before the task's time), `!1hb`, `!6pm`, `!tmr 3pm`,
`!every sat 9am`. Several at once: `!11am !1hb`. By default every timed task also reminds you at its time
(Settings › Reminders & notifications).

## Filters

Filters & Labels › `+` next to Filters. You can also type a filter query into search.

| Query                    | Shows                                   |
| ------------------------ | --------------------------------------- |
| `today \| overdue`       | today's and overdue tasks               |
| `#Home & p1`             | priority 1 in Home                      |
| `##Work & !subtask`      | Work and its sub-projects, no sub-tasks |
| `next 7 days & %finance` | finance tasks in the next week          |
| `no date & no labels`    | undated, unlabelled tasks               |
| `deadline: next week`    | deadlines next week                     |
| `date before: +4 hours`  | due within 4 hours                      |
| `created: -3 days`       | added in the last 3 days                |
| `recurring & no time`    | repeating tasks without a time          |
| `search: dentist`        | name contains "dentist"                 |
| `#Wo*`                   | projects starting with "Wo"             |
| `7 days, overdue`        | two lists in one view (comma)           |

Operators: `|` or, `&` and, `!` not, `( )` grouping, `,` separate lists, `*` wildcard, `\` escape.
Keywords: `today`, `tomorrow`, `overdue`, `no date`, `no time`, `no deadline`, `recurring`, `subtask`,
`no labels`, `uncompletable`, `view all`, `p1`–`p4`. Date fields: `date`, `due`, `deadline`, `created`,
each with `:`, `before:` or `after:`.

## Useful keys

| Key                  | Does                           |
| -------------------- | ------------------------------ |
| `Q` / `A`            | quick add / add at end of list |
| `/` or `Ctrl+F`      | search                         |
| `Ctrl+K`             | command palette                |
| `G` then `T`/`U`/`I` | go to Today / Upcoming / Inbox |
| `J` / `K`, `Enter`   | move between tasks, open one   |
| `E`                  | complete                       |
| `T` / `Shift+T`      | schedule / remove date         |
| `1`–`4`              | priority                       |
| `X`                  | select (then act on several)   |
| `Ctrl+Z`             | undo                           |
| `?`                  | all shortcuts                  |

## On a phone

Add the app to your Home Screen (in Safari: Share › Add to Home Screen). It then opens full screen, works
offline, and can send you reminders (iOS 16.4 or later; turn them on in Settings › Reminders &
notifications). Icons, the launch screen and the status bar are read when you add it: after an update
that changes them, remove it and add it again.

- **Tabs** at the bottom: Inbox, Today, Upcoming, Search and Browse (your projects, filters and labels).
- **Swipe** a task right to complete it, left to schedule it. **Hold** to select, or hold and move to drag.
  **Pull down** to sync.
- Dates, priorities and menus open from the bottom. Drag them down, or tap outside, to close them.
- In a calendar, **Plan** lists tasks without a date: tap one to pick its day and time.
- **Text size**: Settings › Theme & text size. It applies to that device only.

## Email, calendar and scripts

- **Calendar feed** (Settings › Integrations): subscribe to the link in Apple, Google or Outlook
  calendars. Anyone with the link can read the tasks in it; reset it if it leaks.
- **Email to task**: send an email to the address in Settings › Integrations. The subject works like
  Quick Add, the body becomes the description, attachments become comments.
- **API tokens and webhooks**: Settings › Integrations. API docs are at `/api/v1/docs`.
