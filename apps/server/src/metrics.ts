/**
 * Minimal Prometheus metrics (text format 0.0.4) without a client library: counters and a
 * request-duration histogram, plus gauges read from the database on scrape.
 */
import { currentSeq, type DB } from './db/database.js';

type Labels = Record<string, string>;
const key = (name: string, labels: Labels) =>
  `${name}{${Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, '_')}"`)
    .join(',')}}`;

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

export class Metrics {
  private counters = new Map<string, number>();
  private help = new Map<string, string>();
  private hist = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
  readonly started = Date.now();

  inc(name: string, labels: Labels = {}, by = 1, help?: string): void {
    if (help) this.help.set(name, help);
    const k = key(name, labels);
    this.counters.set(k, (this.counters.get(k) ?? 0) + by);
  }

  observe(seconds: number): void {
    BUCKETS.forEach((b, i) => {
      if (seconds <= b) this.hist.buckets[i]!++;
    });
    this.hist.sum += seconds;
    this.hist.count++;
  }

  render(db: DB): string {
    const out: string[] = [];
    const byName = new Map<string, string[]>();
    for (const [k, v] of this.counters) {
      const name = k.slice(0, k.indexOf('{'));
      (byName.get(name) ?? byName.set(name, []).get(name)!).push(`${k.replace('{}', '')} ${v}`);
    }
    for (const [name, lines] of byName) {
      out.push(`# HELP ${name} ${this.help.get(name) ?? name}`, `# TYPE ${name} counter`, ...lines);
    }
    out.push(
      '# HELP todontist_http_request_duration_seconds Time to answer API requests',
      '# TYPE todontist_http_request_duration_seconds histogram',
      ...BUCKETS.map(
        (b, i) => `todontist_http_request_duration_seconds_bucket{le="${b}"} ${this.hist.buckets[i]}`,
      ),
      `todontist_http_request_duration_seconds_bucket{le="+Inf"} ${this.hist.count}`,
      `todontist_http_request_duration_seconds_sum ${this.hist.sum.toFixed(6)}`,
      `todontist_http_request_duration_seconds_count ${this.hist.count}`,
    );
    const gauge = (name: string, help: string, value: number) =>
      out.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, `${name} ${value}`);
    const one = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    gauge(
      'todontist_uptime_seconds',
      'Seconds since the server started',
      Math.round((Date.now() - this.started) / 1000),
    );
    gauge(
      'todontist_tasks_open',
      'Open tasks',
      one('SELECT COUNT(*) n FROM tasks WHERE checked = 0 AND deleted_at IS NULL'),
    );
    gauge(
      'todontist_tasks_total',
      'Tasks, completed included',
      one('SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL'),
    );
    gauge('todontist_sync_seq', 'Latest sync sequence number', currentSeq(db));
    gauge(
      'todontist_db_bytes',
      'Database size',
      one('SELECT page_count * page_size n FROM pragma_page_count(), pragma_page_size()'),
    );
    gauge(
      'todontist_webhooks_failing',
      'Webhooks with failed deliveries',
      one('SELECT COUNT(*) n FROM webhooks WHERE failures > 0'),
    );
    return out.join('\n') + '\n';
  }
}
