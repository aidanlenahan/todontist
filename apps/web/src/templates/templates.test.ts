import { describe, expect, it } from 'vitest';
import type { DataState } from '@todontist/client';
import { emptyState } from '@todontist/client';
import { DEFAULT_SETTINGS } from '@todontist/sync';
import { parseDue, type DateContext } from '@todontist/core';
import { dateContext } from '@todontist/client';
import { dueText, projectToTemplate, templateCommands, TemplateError } from './apply.js';
import { BUILT_INS } from './builtins.js';
import {
  CsvError,
  parseCsv,
  rowsFromCsv,
  rowsToCsv,
  splitLabels,
  templateFromJson,
  type TemplateRow,
} from './csv.js';

const ctx: DateContext = dateContext(
  { ...DEFAULT_SETTINGS, timezone: 'UTC' },
  new Date('2026-12-07T12:00:00Z'),
);
let seq = 0;
const tmp = (k: string) => `tmp-${k}-${seq++}`;

describe('csv text', () => {
  it('parses quotes, doubled quotes, newlines in fields, CRLF and a BOM', () => {
    expect(parseCsv('﻿a,"b,c","say ""hi""",\r\n"multi\nline",x\n')).toEqual([
      ['a', 'b,c', 'say "hi"', ''],
      ['multi\nline', 'x'],
    ]);
  });
  it('splits labels out of content', () => {
    expect(splitLabels('Buy milk @errand @home_stuff today')).toEqual({
      content: 'Buy milk today',
      labels: ['errand', 'home_stuff'],
    });
    expect(splitLabels('email a@b.com').labels).toEqual([]);
  });
});

describe('csv rows', () => {
  const file = `TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE,DURATION,DURATION_UNIT,DEADLINE,DEADLINE_LANG
meta,view_style,board,,,,,,,,,,,
task,Plan trip @travel,"Where to, and when",1,1,me,,every friday,en,UTC,30,minute,2026-12-24,en
task,Book hotel,,4,2,,,,,,,,,
note,Use the points,,,,,,,,,,,,

section,Packing,Bring less,,,,,,,,,,,
task,Socks,,9,7,,,,,,,,,
`;
  it('reads the original format', () => {
    const rows = rowsFromCsv(file);
    expect(rows).toEqual<TemplateRow[]>([
      { type: 'meta', viewStyle: 'board' },
      {
        type: 'task',
        content: 'Plan trip',
        description: 'Where to, and when',
        priority: 1,
        indent: 1,
        labels: ['travel'],
        date: 'every friday',
        duration: { amount: 30, unit: 'minute' },
        deadline: '2026-12-24',
      },
      {
        type: 'task',
        content: 'Book hotel',
        description: '',
        priority: 4,
        indent: 2,
        labels: [],
        date: '',
        duration: null,
        deadline: null,
      },
      { type: 'note', content: 'Use the points' },
      { type: 'section', name: 'Packing', description: 'Bring less' },
      expect.objectContaining({ content: 'Socks', priority: 4, indent: 5 }) as TemplateRow,
    ]);
  });
  it('accepts older files with fewer columns in another order', () => {
    const rows = rowsFromCsv('CONTENT,TYPE,INDENT,PRIORITY\nWater plants,task,1,2\n');
    expect(rows[0]).toMatchObject({ content: 'Water plants', priority: 2, indent: 1, date: '' });
  });
  it('rejects files that are not templates', () => {
    expect(() => rowsFromCsv('name,age\nbob,3\n')).toThrow(CsvError);
    expect(() => rowsFromCsv('')).toThrow(CsvError);
  });
  it('round-trips through CSV and JSON', () => {
    const rows = rowsFromCsv(file);
    expect(rowsFromCsv(rowsToCsv(rows))).toEqual(rows);
    const t = templateFromJson(JSON.stringify({ name: 'Trip', rows }), 'x');
    expect(t).toMatchObject({ name: 'Trip', rows });
    expect(templateFromJson(JSON.stringify(rows), 'Fallback').name).toBe('Fallback');
    expect(() => templateFromJson('{nope', 'x')).toThrow(CsvError);
  });
  it('has valid built-in templates', () => {
    expect(BUILT_INS.length).toBeGreaterThanOrEqual(4);
    for (const t of BUILT_INS) {
      expect(t.rows.some((r) => r.type === 'task')).toBe(true);
      const r = templateCommands(t, { newProject: { name: t.name } }, ctx, tmp);
      expect(r.badDates).toEqual([]);
    }
  });
});

describe('export dates', () => {
  const due = (date: string, string: string, isRecurring = false) => ({
    date,
    timezone: null,
    string,
    lang: 'en',
    isRecurring,
  });
  it('writes one-off dates as absolute dates and keeps recurring rules', () => {
    expect(dueText(due('2026-12-08', 'tomorrow'))).toBe('Dec 8 2026');
    expect(dueText(due('2026-12-08T09:30:00', 'tomorrow 9:30'))).toBe('Dec 8 2026 09:30');
    expect(dueText(due('2026-12-08', 'every day', true))).toBe('every day');
    const d = parseDue(dueText(due('2027-01-05T17:00:00', 'x')), ctx);
    expect(d && 'due' in d && d.due.date).toBe('2027-01-05T17:00:00');
  });
});

describe('applying templates', () => {
  it('builds sections, nested tasks, comments and dates', () => {
    const rows = rowsFromCsv(`TYPE,CONTENT,PRIORITY,INDENT,DATE
meta,view_style,,,
task,Top,2,1,tomorrow
task,Child,4,2,
task,Grandchild,4,3,nonsense date
note,A note,,,
task,Second top,4,1,
section,S,,,
task,In section,4,1,
task,Too deep jumps to 2,4,4,
`);
    const r = templateCommands({ name: 'X', rows }, { newProject: { name: 'New', color: 'red' } }, ctx, tmp);
    const types = r.commands.map((c) => c.type);
    expect(types).toEqual([
      'project_add',
      'task_add',
      'task_add',
      'task_add',
      'comment_add',
      'task_add',
      'section_add',
      'task_add',
      'task_add',
    ]);
    const [proj, top, child, grand, note, second, sec, inSec, deep] = r.commands as {
      tempId?: string;
      args: Record<string, unknown>;
    }[];
    expect(proj!.args).toEqual({ name: 'New', color: 'red' });
    expect(top!.args).toMatchObject({ content: 'Top', projectId: r.projectId, priority: 2 });
    expect((top!.args.due as { date: string }).date).toBe('2026-12-08');
    expect(child!.args.parentId).toBe(top!.tempId);
    expect(grand!.args.parentId).toBe(child!.tempId);
    expect(grand!.args.due).toBeUndefined();
    expect(r.badDates).toEqual(['nonsense date']);
    expect(note!.args).toEqual({ taskId: grand!.tempId, content: 'A note' });
    expect(second!.args.projectId).toBe(r.projectId);
    expect(inSec!.args.sectionId).toBe(sec!.tempId);
    expect(deep!.args.parentId).toBe(inSec!.tempId);
  });

  it('respects the section limit for an existing project', () => {
    const rows: TemplateRow[] = Array.from({ length: 3 }, (_, i) => ({
      type: 'section',
      name: `S${i}`,
      description: '',
    }));
    expect(() =>
      templateCommands({ name: 'x', rows }, { projectId: 'p', existingSections: 18 }, ctx, tmp),
    ).toThrow(TemplateError);
    expect(
      templateCommands({ name: 'x', rows }, { projectId: 'p', existingSections: 17 }, ctx, tmp).commands,
    ).toHaveLength(3);
  });

  it('exports a project as rows in order, with sub-tasks, sections and comments', () => {
    const s: DataState = emptyState();
    const base = { ownerId: 'u', createdAt: '2026-12-01T00:00:00Z', updatedAt: '', deletedAt: null };
    s.projects = {
      p: {
        ...base,
        id: 'p',
        name: 'Home',
        color: 'red',
        icon: null,
        description: '',
        parentId: null,
        orderKey: 'a',
        isInbox: false,
        isFavorite: false,
        isArchived: false,
        isCollapsed: false,
        viewStyle: 'board',
      },
    };
    s.sections = {
      s1: {
        ...base,
        id: 's1',
        projectId: 'p',
        name: 'Later',
        description: '',
        orderKey: 'b',
        isCollapsed: false,
        isArchived: false,
      },
    };
    const task = (id: string, p: Record<string, unknown>) => ({
      ...base,
      id,
      content: id,
      description: '',
      projectId: 'p',
      sectionId: null,
      parentId: null,
      orderKey: 'a',
      dayOrderKey: null,
      priority: 4 as const,
      labels: [],
      due: null,
      deadline: null,
      duration: null,
      isCollapsed: false,
      checked: false,
      completedAt: null,
      ...p,
    });
    s.tasks = {
      b: task('b', { orderKey: 'b', labels: ['x'] }),
      a: task('a', {
        orderKey: 'a',
        due: { date: '2026-12-20', timezone: null, string: 'Dec 20', lang: 'en', isRecurring: false },
      }),
      a1: task('a1', { parentId: 'a' }),
      done: task('done', { checked: true }),
      c: task('c', { sectionId: 's1' }),
    };
    s.comments = {
      k: { ...base, id: 'k', taskId: 'a1', projectId: null, content: 'hello', attachment: null },
    };
    const t = projectToTemplate(s as DataState, 'p');
    expect(t.name).toBe('Home');
    expect(
      t.rows.map((r) =>
        r.type === 'task' ? `${r.indent}:${r.content}` : r.type === 'section' ? `S:${r.name}` : r.type,
      ),
    ).toEqual(['meta', '1:a', '2:a1', 'note', '1:b', 'S:Later', '1:c']);
    const csv = rowsToCsv(t.rows);
    expect(csv).toContain('task,b @x,,4,1');
    expect(csv).toContain('task,a,,4,1,,,Dec 20 2026,en');
    // and it applies back cleanly
    expect(templateCommands(t, { newProject: { name: 'Copy' } }, ctx, tmp).badDates).toEqual([]);
  });
});
