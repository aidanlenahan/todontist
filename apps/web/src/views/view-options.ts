/** Reading and saving a view's display options (synced through `view_options`). */
import { run, state } from '../actions.js';
import { useData } from '../data.js';
import { DEFAULTS, normalizeOptions, type ViewKind, type ViewOpts } from './options.js';

function stored(viewKey: string): Record<string, unknown> | undefined {
  return Object.values(state().viewOptions).find((v) => v.viewKey === viewKey && !v.deletedAt)?.options;
}

export function useViewOptions(viewKey: string, kind: ViewKind): ViewOpts {
  const { state: s } = useData();
  const raw = Object.values(s.viewOptions).find((v) => v.viewKey === viewKey && !v.deletedAt)?.options;
  return normalizeOptions(raw, kind);
}

/** Saves a change; only values that differ from the defaults are kept. */
export function setViewOptions(viewKey: string, patch: Partial<ViewOpts>): void {
  const next: Record<string, unknown> = { ...stored(viewKey), ...patch };
  for (const k of Object.keys(next) as (keyof ViewOpts)[]) if (next[k] === DEFAULTS[k]) delete next[k];
  if (!Object.keys(next).length) return resetViewOptions(viewKey);
  run({ type: 'view_options_set', args: { viewKey, options: next } }, { toast: false, undo: false });
}

export function resetViewOptions(viewKey: string): void {
  if (!stored(viewKey)) return;
  run({ type: 'view_options_delete', args: { viewKey } }, { toast: false, undo: false });
}
