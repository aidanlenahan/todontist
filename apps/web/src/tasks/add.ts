/** Turns Quick Add text (plus the place it was typed in) into commands. */
import { parseQuickAdd, parseDueDate, makeDue, type QuickAddResult, type Range } from '@todontist/core';
import { dateContext, type DataState, type NewCommand } from '@todontist/client';
import type { QuickAddDefaults } from '../ui-state.js';

export function parseInput(
  text: string,
  s: DataState,
  ignore: Range[] = [],
  now = new Date(),
): QuickAddResult {
  return parseQuickAdd(text, {
    ...dateContext(s.settings, now),
    projects: Object.values(s.projects)
      .filter((p) => !p.isArchived)
      .map((p) => ({ id: p.id, name: p.isInbox ? 'Inbox' : p.name })),
    sections: Object.values(s.sections).filter((x) => !x.isArchived),
    labels: Object.values(s.labels).map((l) => l.name),
    smartDates: s.settings.smartDateRecognition,
    ignore,
  });
}

let seq = 0;
const tempId = (kind: string) => `tmp-${kind}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export interface AddOptions {
  defaults?: QuickAddDefaults;
  /** Exact position among siblings. */
  orderKey?: string;
  dayOrderKey?: string;
  description?: string;
}

/** Commands for a new task; returns null when there's no content. `taskId` is its temp id. */
export function addCommands(
  r: QuickAddResult,
  s: DataState,
  opts: AddOptions = {},
): { commands: NewCommand[]; taskId: string } | null {
  if (!r.content.trim()) return null;
  const d = opts.defaults ?? {};
  const cmds: NewCommand[] = [];

  let projectId = r.project?.id ?? undefined;
  if (r.project && !projectId) {
    projectId = tempId('project');
    cmds.push({ type: 'project_add', args: { name: r.project.name }, tempId: projectId });
  }
  let sectionId: string | null | undefined = r.section?.id ?? undefined;
  if (r.section && !sectionId) {
    const target = projectId ?? d.projectId ?? Object.values(s.projects).find((p) => p.isInbox)?.id;
    if (target) {
      sectionId = tempId('section');
      cmds.push({
        type: 'section_add',
        args: { name: r.section.name, projectId: target },
        tempId: sectionId,
      });
    }
  }
  // Defaults apply only where the text didn't say otherwise.
  const useDefaultPlace = !projectId && !sectionId;
  const parentId = useDefaultPlace ? d.parentId : undefined;
  if (useDefaultPlace && !parentId) {
    projectId = d.projectId;
    sectionId = d.sectionId ?? undefined;
  }
  if (sectionId && projectId) {
    const sec = s.sections[sectionId];
    if (sec && sec.projectId !== projectId) sectionId = undefined;
  }

  let due = r.due;
  if (!due && !r.dueCleared && d.dueDate) {
    const p = parseDueDate(d.dueDate);
    if (p) {
      const m = d.dueTime && /^(\d{2}):(\d{2})$/.exec(d.dueTime);
      const at = m ? { date: p.local.date, time: { h: Number(m[1]), mi: Number(m[2]) } } : p.local;
      due = makeDue(at, m ? `${d.dueDate} ${d.dueTime}` : d.dueDate, false);
    }
  }
  const duration = r.duration ?? (d.duration && due ? { amount: d.duration, unit: 'minute' as const } : null);
  const labels = [...r.labels];
  if (d.label && !labels.some((l) => l.toLowerCase() === d.label!.toLowerCase())) labels.push(d.label);

  const taskId = tempId('task');
  const content = r.uncompletable && !r.content.startsWith('* ') ? `* ${r.content}` : r.content;
  cmds.push({
    type: 'task_add',
    tempId: taskId,
    args: {
      content,
      ...(opts.description ? { description: opts.description } : {}),
      ...(parentId ? { parentId } : sectionId ? { sectionId } : projectId ? { projectId } : {}),
      ...(r.priority ? { priority: r.priority } : {}),
      ...(labels.length ? { labels } : {}),
      ...(due ? { due } : {}),
      ...(r.deadline ? { deadline: { date: r.deadline } } : {}),
      ...(duration ? { duration } : {}),
      ...(opts.orderKey ? { orderKey: opts.orderKey } : {}),
      ...(opts.dayOrderKey ? { dayOrderKey: opts.dayOrderKey } : {}),
    },
  });
  for (const rem of r.reminders) {
    cmds.push({
      type: 'reminder_add',
      args:
        rem.type === 'relative'
          ? { taskId, type: 'relative', minuteOffset: rem.minuteOffset }
          : { taskId, type: 'absolute', due: rem.due },
    });
  }
  return { commands: cmds, taskId };
}
