/**
 * Project templates in the original app's CSV format (and a JSON form of the same rows).
 *
 * Columns: TYPE, CONTENT, DESCRIPTION, PRIORITY, INDENT, AUTHOR, RESPONSIBLE, DATE, DATE_LANG,
 * TIMEZONE, DURATION, DURATION_UNIT, DEADLINE, DEADLINE_LANG. TYPE is task, section, note
 * (a comment on the task above) or meta (CONTENT "view_style", DESCRIPTION list/board/…).
 * PRIORITY 1 is the highest. INDENT 1 is a top-level task. Labels ride in CONTENT as "@label".
 * Import accepts any column order and older files with fewer columns.
 */
import type { Priority } from '@todontist/core';

export const CSV_COLUMNS = [
  'TYPE',
  'CONTENT',
  'DESCRIPTION',
  'PRIORITY',
  'INDENT',
  'AUTHOR',
  'RESPONSIBLE',
  'DATE',
  'DATE_LANG',
  'TIMEZONE',
  'DURATION',
  'DURATION_UNIT',
  'DEADLINE',
  'DEADLINE_LANG',
] as const;

export type ViewStyle = 'list' | 'board' | 'calendar' | 'table';

export type TemplateRow =
  | { type: 'section'; name: string; description: string }
  | {
      type: 'task';
      content: string;
      description: string;
      priority: Priority;
      /** 1 = top level */
      indent: number;
      labels: string[];
      /** Date text as typed ("every monday", "tomorrow 9am"); empty = no date. */
      date: string;
      duration: { amount: number; unit: 'minute' | 'day' } | null;
      /** YYYY-MM-DD */
      deadline: string | null;
    }
  | { type: 'note'; content: string }
  | { type: 'meta'; viewStyle: ViewStyle };

export interface Template {
  name: string;
  description?: string;
  color?: string;
  rows: TemplateRow[];
}

// ── CSV text ───────────────────────────────────────────────────────────────

/** RFC 4180-ish: quoted fields, doubled quotes, CRLF or LF, a leading BOM. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      out.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    out.push(row);
  }
  return out;
}

const quote = (v: string) => (/[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function formatCsv(rows: string[][]): string {
  return rows.map((r) => r.map(quote).join(',')).join('\r\n') + '\r\n';
}

// ── Rows ↔ CSV records ─────────────────────────────────────────────────────

const LABEL = /(^|\s)@([^\s@#]+)/g;

/** Splits "Buy milk @errand @home" into content and labels. */
export function splitLabels(text: string): { content: string; labels: string[] } {
  const labels: string[] = [];
  const content = text
    .replace(LABEL, (_, pre: string, name: string) => {
      labels.push(name);
      return pre;
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { content, labels };
}

export class CsvError extends Error {}

/** Reads a CSV file (any column order); throws CsvError when it isn't a template. */
export function rowsFromCsv(text: string): TemplateRow[] {
  const records = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ''));
  if (!records.length) throw new CsvError('The file is empty.');
  const header = records[0]!.map((h) => h.trim().toUpperCase());
  const col = (name: string) => header.indexOf(name);
  if (col('TYPE') < 0 || col('CONTENT') < 0)
    throw new CsvError('This doesn’t look like a template: the first row needs TYPE and CONTENT columns.');
  const get = (r: string[], name: string) => {
    const i = col(name);
    return i < 0 ? '' : (r[i] ?? '').trim();
  };
  const rows: TemplateRow[] = [];
  for (const r of records.slice(1)) {
    const type = get(r, 'TYPE').toLowerCase();
    const raw = get(r, 'CONTENT');
    if (type === 'section') {
      if (raw) rows.push({ type: 'section', name: raw, description: get(r, 'DESCRIPTION') });
    } else if (type === 'task') {
      const { content, labels } = splitLabels(raw);
      if (!content) continue;
      const p = Number(get(r, 'PRIORITY'));
      const indent = Number(get(r, 'INDENT'));
      const amount = Number(get(r, 'DURATION'));
      const unit = get(r, 'DURATION_UNIT').toLowerCase() === 'day' ? 'day' : 'minute';
      const deadline = get(r, 'DEADLINE');
      rows.push({
        type: 'task',
        content,
        description: get(r, 'DESCRIPTION'),
        priority: ([1, 2, 3, 4].includes(p) ? p : 4) as Priority,
        indent: Number.isInteger(indent) && indent >= 1 ? Math.min(indent, 5) : 1,
        labels,
        date: get(r, 'DATE'),
        duration: Number.isInteger(amount) && amount > 0 ? { amount, unit } : null,
        deadline: /^\d{4}-\d{2}-\d{2}$/.test(deadline) ? deadline : null,
      });
    } else if (type === 'note') {
      if (raw) rows.push({ type: 'note', content: raw });
    } else if (type === 'meta') {
      const v = get(r, 'DESCRIPTION').toLowerCase();
      if (raw.toLowerCase() === 'view_style' && ['list', 'board', 'calendar', 'table'].includes(v))
        rows.push({ type: 'meta', viewStyle: v as ViewStyle });
    }
  }
  return rows;
}

export function rowsToCsv(rows: TemplateRow[]): string {
  const blank = () => Object.fromEntries(CSV_COLUMNS.map((c) => [c, ''])) as Record<string, string>;
  const out: string[][] = [[...CSV_COLUMNS]];
  const push = (r: Record<string, string>) => out.push(CSV_COLUMNS.map((c) => r[c] ?? ''));
  for (const row of rows) {
    const r = blank();
    switch (row.type) {
      case 'meta':
        Object.assign(r, { TYPE: 'meta', CONTENT: 'view_style', DESCRIPTION: row.viewStyle });
        break;
      case 'section':
        Object.assign(r, { TYPE: 'section', CONTENT: row.name ?? '', DESCRIPTION: row.description ?? '' });
        break;
      case 'note':
        Object.assign(r, { TYPE: 'note', CONTENT: row.content ?? '' });
        break;
      case 'task':
        Object.assign(r, {
          TYPE: 'task',
          CONTENT: [row.content ?? '', ...(row.labels ?? []).map((l) => `@${l}`)].join(' '),
          DESCRIPTION: row.description ?? '',
          PRIORITY: String(row.priority ?? 4),
          INDENT: String(row.indent ?? 1),
          DATE: row.date ?? '',
          DATE_LANG: row.date ? 'en' : '',
          DURATION: row.duration ? String(row.duration.amount) : '',
          DURATION_UNIT: row.duration ? row.duration.unit : '',
          DEADLINE: row.deadline ?? '',
          DEADLINE_LANG: row.deadline ? 'en' : '',
        });
        break;
    }
    push(r);
  }
  return formatCsv(out);
}

/** A JSON template file: `{ "name", "color"?, "rows": [...] }` (also accepts a bare row array). */
export function templateFromJson(text: string, fallbackName: string): Template {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CsvError('The file isn’t valid JSON.');
  }
  const obj = (Array.isArray(data) ? { rows: data } : data) as Partial<Template>;
  if (!obj || !Array.isArray(obj.rows)) throw new CsvError('The JSON file has no "rows".');
  // Round-trip through CSV so the rows get the same validation (and defaults) as a CSV import.
  const rows = rowsFromCsv(rowsToCsv(obj.rows.filter((r) => r && typeof r === 'object') as TemplateRow[]));
  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : fallbackName,
    color: typeof obj.color === 'string' ? obj.color : undefined,
    description: typeof obj.description === 'string' ? obj.description : undefined,
    rows,
  };
}

export const templateToJson = (t: Template) => JSON.stringify({ version: 1, ...t }, null, 2);

export function summarize(rows: TemplateRow[]): { sections: number; tasks: number; notes: number } {
  return {
    sections: rows.filter((r) => r.type === 'section').length,
    tasks: rows.filter((r) => r.type === 'task').length,
    notes: rows.filter((r) => r.type === 'note').length,
  };
}
