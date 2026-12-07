/** The "Display" button and popover in each view's header. */
import { Icon, type IconName } from '../ui/icons.js';
import { Popover, useAnchor } from '../ui/popover.js';
import {
  CHOICES,
  groupLabel,
  isCustomized,
  LAYOUT_LABEL,
  SORT_LABEL,
  type CalColor,
  type GroupBy,
  type Layout,
  type SortBy,
  type ViewKind,
  type ViewOpts,
} from './options.js';
import { resetViewOptions, setViewOptions } from './view-options.js';

const LAYOUT_ICON: Record<Layout, IconName> = {
  list: 'list',
  board: 'board',
  calendar: 'calendar',
  table: 'table',
};

export function DisplayMenu({
  viewKey,
  kind,
  opts,
  onLayout,
}: {
  viewKey: string;
  kind: ViewKind;
  opts: ViewOpts;
  /** Projects keep their layout on the project itself (viewStyle). */
  onLayout?: (l: Layout) => void;
}) {
  const m = useAnchor();
  const set = (p: Partial<ViewOpts>) => setViewOptions(viewKey, p);
  const c = CHOICES[kind];
  const custom = isCustomized(opts);
  return (
    <>
      <button
        type="button"
        className={`btn small display-btn ${custom ? 'custom' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={!!m.anchor}
        onClick={m.toggle}
        title="Display options"
      >
        <Icon name="sliders" size={16} />
        <span className="hide-narrow">Display</span>
      </button>
      {m.anchor && (
        <Popover
          anchor={m.anchor}
          onClose={m.close}
          placement="bottom-end"
          label="Display"
          className="display-pop"
        >
          <div className="display-section">
            <div className="display-label" id="dl-layout">
              Layout
            </div>
            <div className="layout-pick" role="radiogroup" aria-labelledby="dl-layout">
              {c.layouts.map((l) => (
                <button
                  key={l}
                  type="button"
                  role="radio"
                  aria-checked={opts.layout === l}
                  className={opts.layout === l ? 'on' : ''}
                  onClick={() => (onLayout ? onLayout(l) : set({ layout: l }))}
                >
                  <Icon name={LAYOUT_ICON[l]} size={18} />
                  <span>{LAYOUT_LABEL[l]}</span>
                </button>
              ))}
            </div>
          </div>

          {opts.layout !== 'calendar' && (
            <div className="display-section">
              <div className="display-label">Sort</div>
              {c.groups.length > 1 && (
                <label className="display-row">
                  <span>Grouping</span>
                  <select value={opts.groupBy} onChange={(e) => set({ groupBy: e.target.value as GroupBy })}>
                    {c.groups.map((g) => (
                      <option key={g} value={g}>
                        {groupLabel(kind, g)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="display-row">
                <span>Sorting</span>
                <select value={opts.sortBy} onChange={(e) => set({ sortBy: e.target.value as SortBy })}>
                  {c.sorts.map((s) => (
                    <option key={s} value={s}>
                      {SORT_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
              {opts.sortBy !== 'manual' && (
                <label className="display-row">
                  <span>Direction</span>
                  <select
                    value={opts.sortDir}
                    onChange={(e) => set({ sortDir: e.target.value as 'asc' | 'desc' })}
                  >
                    <option value="asc">Ascending</option>
                    <option value="desc">Descending</option>
                  </select>
                </label>
              )}
            </div>
          )}

          {opts.layout === 'calendar' && (
            <div className="display-section">
              <div className="display-label">Calendar</div>
              <label className="display-row">
                <span>Color by</span>
                <select value={opts.calColor} onChange={(e) => set({ calColor: e.target.value as CalColor })}>
                  <option value="project">Project</option>
                  <option value="priority">Priority</option>
                  <option value="label">Label</option>
                  <option value="none">None</option>
                </select>
              </label>
              <label className="display-row check">
                <span>Show future occurrences</span>
                <input
                  type="checkbox"
                  className="switch"
                  checked={opts.occurrences}
                  onChange={(e) => set({ occurrences: e.target.checked })}
                />
              </label>
            </div>
          )}

          <div className="display-section">
            <label className="display-row check">
              <span>Show completed tasks</span>
              <input
                type="checkbox"
                className="switch"
                checked={opts.showCompleted}
                onChange={(e) => set({ showCompleted: e.target.checked })}
              />
            </label>
          </div>

          <div className="display-foot">
            <button
              type="button"
              className="link small"
              disabled={!custom}
              onClick={() => {
                resetViewOptions(viewKey);
                onLayout?.('list');
              }}
            >
              Reset all
            </button>
          </div>
        </Popover>
      )}
    </>
  );
}
