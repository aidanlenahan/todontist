/**
 * Speed budget: a filter over 10,000 tasks must answer in under 50 ms (plan, Phase 17). CI machines
 * are slower and noisier, so the budget is tripled there.
 */
import { describe, expect, it } from 'vitest';
import { compileFilter, runFilter, type FilterableTask, type FilterLookup } from './filter.js';

const BUDGET_MS = process.env.CI ? 150 : 50;
// Timing budgets need a quiet machine: they run on CI, and locally with PERF=1.
const RUN = !!process.env.CI || !!process.env.PERF;

function makeTasks(n: number): { tasks: FilterableTask[]; lookup: FilterLookup } {
  const projects = new Map<string, { name: string; parentId: string | null }>();
  const sections = new Map<string, { name: string }>();
  for (let p = 0; p < 30; p++)
    projects.set(`p${p}`, {
      name: `${['Work', 'Home', 'Errands'][p % 3]!}${p}`,
      parentId: p > 20 ? 'p1' : null,
    });
  for (let s = 0; s < 120; s++)
    sections.set(`s${s}`, { name: ['To do', 'Doing', 'Routines', 'Later'][s % 4]! });
  const labels = ['calls', 'email', 'deep', 'quick', 'waiting', 'errand'];
  const tasks: FilterableTask[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2026, 11, 1 + (i % 90)));
    const date = d.toISOString().slice(0, 10);
    tasks.push({
      id: `t${i}`,
      content: `Task number ${i} about ${['invoice', 'dentist', 'report', 'groceries'][i % 4]}`,
      description: i % 7 === 0 ? 'some longer description text here' : '',
      projectId: `p${i % 30}`,
      sectionId: i % 3 ? `s${i % 120}` : null,
      parentId: i % 11 === 0 && i > 0 ? `t${i - 1}` : null,
      priority: ((i % 4) + 1) as 1 | 2 | 3 | 4,
      labels: i % 5 ? [labels[i % 6]!] : [],
      due:
        i % 3 === 0
          ? null
          : {
              date: i % 2 ? `${date}T09:30:00` : date,
              timezone: null,
              string: i % 13 === 0 ? 'every day' : '',
              lang: 'en',
              isRecurring: i % 13 === 0,
            },
      deadline: i % 17 === 0 ? { date } : null,
      createdAt: new Date(Date.UTC(2026, 10, 1 + (i % 30))).toISOString(),
    });
  }
  return { tasks, lookup: { projects, sections } };
}

const ctx = { now: '2026-12-09T15:00:00Z', timezone: 'America/New_York' };
const QUERIES = [
  'today | overdue',
  '#Work1 & p1',
  '##Work1 & !@waiting',
  '(p1 | p2) & next 7 days & !subtask',
  '/Routines* & @calls',
  'search: invoice & no date',
  'due before: +14 days & due after: -7 days, @quick, deadline before: next month',
];

describe.runIf(RUN)('filter speed with 10,000 tasks', () => {
  const { tasks, lookup } = makeTasks(RUN ? 10_000 : 0);
  for (const q of QUERIES) {
    it(`"${q}" answers in under ${BUDGET_MS} ms`, () => {
      const compiled = compileFilter(q, ctx);
      runFilter(compiled, tasks, lookup); // warm up
      const runs: number[] = [];
      for (let r = 0; r < 9; r++) {
        const t0 = performance.now();
        compileFilter(q, ctx);
        runFilter(compiled, tasks, lookup);
        runs.push(performance.now() - t0);
      }
      runs.sort((a, b) => a - b);
      expect(runs[4]!).toBeLessThan(BUDGET_MS); // median
    });
  }
});
