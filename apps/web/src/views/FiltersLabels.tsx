/**
 * Filters & Labels: both lists with drag to reorder, favorites, colors and counts; label and filter
 * editors (the filter editor checks the query as you type and previews what it matches).
 */
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useMemo, useState } from 'react';
import {
  compileFilter,
  FilterSyntaxError,
  keyBetween,
  runFilter,
  type Filter,
  type Id,
  type Label,
} from '@todontist/core';
import { activeTasks, byOrder, dateContext, filterView, sortedLabels } from '@todontist/client';
import { run, state } from '../actions.js';
import { useData, useNow } from '../data.js';
import { registerList, type DragData } from '../dnd.js';
import { COLORS, colorHex, plural } from '../format.js';
import { plainText } from '../markdown.js';
import { Link, navigate } from '../router.js';
import { confirmDialog, Modal } from '../ui/dialog.js';
import { Icon } from '../ui/icons.js';
import { Menu, useAnchor, type MenuEntry } from '../ui/popover.js';
import { openSheet } from '../ui/sheet.js';
import { useTitle, ViewHeader } from './common.js';

// ── Editors ────────────────────────────────────────────────────────────────

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <fieldset className="field">
      <legend>Color</legend>
      <div className="swatches" role="radiogroup" aria-label="Color">
        {Object.entries(COLORS).map(([id, c]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value === id}
            aria-label={c.name}
            title={c.name}
            className={`swatch ${value === id ? 'on' : ''}`}
            style={{ background: c.hex }}
            onClick={() => onChange(id)}
          />
        ))}
      </div>
    </fieldset>
  );
}

export function openLabelEditor(label?: Label, initialName = ''): void {
  openSheet((close) => <LabelEditor label={label} initialName={initialName} onClose={close} />);
}

function LabelEditor({
  label,
  initialName,
  onClose,
}: {
  label?: Label;
  initialName: string;
  onClose: () => void;
}) {
  const [name, setName] = useState(label?.name ?? initialName);
  const [color, setColor] = useState(label?.color ?? 'charcoal');
  const [favorite, setFavorite] = useState(label?.isFavorite ?? false);
  const clean = name.trim().replace(/^[@%]/, '').replace(/\s+/g, '_');
  const taken = Object.values(state().labels).some(
    (l) => l.id !== label?.id && l.name.toLowerCase() === clean.toLowerCase(),
  );
  const submit = () => {
    if (!clean || taken) return;
    if (!label)
      run({ type: 'label_add', args: { name: clean, color, isFavorite: favorite } }, { toast: false });
    else {
      const patch: Record<string, unknown> = {};
      if (clean !== label.name) patch.name = clean;
      if (color !== label.color) patch.color = color;
      if (favorite !== label.isFavorite) patch.isFavorite = favorite;
      if (Object.keys(patch).length)
        run(
          { type: 'label_update', args: { id: label.id, ...patch } },
          { toast: patch.name ? 'Label renamed on all tasks' : 'Label updated' },
        );
    }
    onClose();
  };
  return (
    <Modal label={label ? 'Edit label' : 'Add label'} onClose={onClose} className="dialog-medium">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2 className="dialog-title">{label ? 'Edit label' : 'Add label'}</h2>
        <label className="field">
          <span>Name</span>
          <input autoFocus value={name} maxLength={255} onChange={(e) => setName(e.target.value)} />
        </label>
        {taken && <p className="form-error">There’s already a label called “{clean}”.</p>}
        {label && clean && clean !== label.name && !taken && (
          <p className="muted small">
            Every task with @{label.name} will get @{clean} instead.
          </p>
        )}
        <ColorPicker value={color} onChange={setColor} />
        <label className="check-row">
          <input type="checkbox" checked={favorite} onChange={(e) => setFavorite(e.target.checked)} />
          Add to favorites
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!clean || taken}>
            {label ? 'Save' : 'Add'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function openFilterEditor(filter?: Filter): void {
  openSheet((close) => <FilterEditor filter={filter} onClose={close} />);
}

const CHEATS: [string, string][] = [
  ['today, tomorrow, overdue', 'by date'],
  ['next 7 days · -3 days', 'a range of days'],
  ['date before: next week', 'also after:, deadline:, created:'],
  ['no date · no time · no deadline', 'missing values'],
  ['p1 … p4 · no priority', 'priority'],
  ['#Work · ##Work', 'project (## includes sub-projects)'],
  ['/Meetings', 'section'],
  ['@waiting · no labels', 'labels'],
  ['search: invoice', 'text in name or description'],
  ['recurring · subtask', 'kinds of task'],
  ['& | ! ( )', 'and, or, not, grouping'],
  ['today, overdue', 'a comma makes separate lists'],
  ['#Work*', '* matches anything; \\ escapes'],
];

function FilterEditor({ filter, onClose }: { filter?: Filter; onClose: () => void }) {
  const { state: s } = useData();
  const now = useNow();
  const [name, setName] = useState(filter?.name ?? '');
  const [query, setQuery] = useState(filter?.query ?? '');
  const [description, setDescription] = useState(filter?.description ?? '');
  const [color, setColor] = useState(filter?.color ?? 'charcoal');
  const [favorite, setFavorite] = useState(filter?.isFavorite ?? false);
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 200);
    return () => clearTimeout(t);
  }, [query]);

  const check = useMemo(() => {
    const q = debounced.trim();
    if (!q) return null;
    try {
      const compiled = compileFilter(q, dateContext(s.settings, now));
      const lookup = {
        projects: new Map(
          Object.values(s.projects).map((p) => [p.id, { name: p.name, parentId: p.parentId }]),
        ),
        sections: new Map(Object.values(s.sections).map((x) => [x.id, { name: x.name }])),
      };
      return { ok: true as const, groups: runFilter(compiled, activeTasks(s), lookup) };
    } catch (e) {
      if (e instanceof FilterSyntaxError) return { ok: false as const, error: e };
      throw e;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, s.tasks, s.projects, s.sections, s.settings]);

  const valid = !!name.trim() && !!query.trim() && check?.ok === true && debounced === query;
  const submit = () => {
    if (!valid) return;
    const fields = { name: name.trim(), query: query.trim(), description, color, isFavorite: favorite };
    if (!filter) {
      const [id] = run({ type: 'filter_add', args: fields }, { toast: false });
      onClose();
      if (id) navigate({ name: 'filter', id });
      return;
    }
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) if (v !== filter[k as keyof Filter]) patch[k] = v;
    if (Object.keys(patch).length)
      run({ type: 'filter_update', args: { id: filter.id, ...patch } }, { toast: 'Filter updated' });
    onClose();
  };

  const err = check && !check.ok ? check.error : null;
  return (
    <Modal label={filter ? 'Edit filter' : 'Add filter'} onClose={onClose} className="dialog-large">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2 className="dialog-title">{filter ? 'Edit filter' : 'Add filter'}</h2>
        <div className="filter-editor">
          <div>
            <label className="field">
              <span>Name</span>
              <input autoFocus value={name} maxLength={1024} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>Query</span>
              <textarea
                className={`query-input ${err ? 'invalid' : ''}`}
                rows={3}
                spellCheck={false}
                value={query}
                maxLength={1024}
                aria-invalid={!!err}
                aria-describedby="query-status"
                placeholder="(today | overdue) & #Work"
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div id="query-status" className="query-status" role="status">
              {err ? (
                <span className="form-error">
                  {err.message}
                  {debounced.trim() && (
                    <code className="query-mark">
                      {debounced.slice(0, err.position)}
                      <mark>
                        {debounced.slice(err.position, err.position + Math.max(1, err.length)) || ' '}
                      </mark>
                      {debounced.slice(err.position + Math.max(1, err.length))}
                    </code>
                  )}
                </span>
              ) : check?.ok ? (
                <span className="ok">
                  <Icon name="check" size={14} />{' '}
                  {check.groups.length > 1
                    ? `${check.groups.length} lists: ${check.groups.map((g) => g.tasks.length).join(' + ')} tasks`
                    : `Matches ${plural(check.groups[0]?.tasks.length ?? 0, 'task')}`}
                </span>
              ) : null}
            </div>
            {check?.ok && (
              <ul className="filter-preview">
                {check.groups
                  .flatMap((g) => g.tasks)
                  .slice(0, 6)
                  .map((t) => (
                    <li key={t.id}>{plainText(t.content)}</li>
                  ))}
              </ul>
            )}
            <label className="field">
              <span>Description</span>
              <input value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
            <ColorPicker value={color} onChange={setColor} />
            <label className="check-row">
              <input type="checkbox" checked={favorite} onChange={(e) => setFavorite(e.target.checked)} />
              Add to favorites
            </label>
          </div>
          <details className="cheats" open>
            <summary>Query cheat sheet</summary>
            <dl>
              {CHEATS.map(([code, what]) => (
                <div key={code}>
                  <dt>
                    <button
                      type="button"
                      className="cheat-code"
                      title="Add to the query"
                      onClick={() =>
                        setQuery((q) =>
                          q.trim() ? `${q.trim()} & ${code.split(/ [·…] /)[0]}` : code.split(/ [·…] /)[0]!,
                        )
                      }
                    >
                      {code}
                    </button>
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!valid}>
            {filter ? 'Save' : 'Add'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────

type Row = { id: Id; kind: 'label' | 'filter'; orderKey: string };

function useSortableList(listId: string, rows: Row[], update: (id: Id, orderKey: string) => void) {
  useEffect(
    () =>
      registerList(listId, {
        items: () => rows.map((r) => ({ id: r.id, kind: 'item' as const, depth: 0, parentId: null })),
        maxDepth: 0,
        nesting: false,
        onDrop: (id, p) => {
          const at = (x: string | null) => (x ? (rows.find((r) => r.id === x)?.orderKey ?? null) : null);
          const key = keyBetween(at(p.beforeId), at(p.afterId));
          if (key !== rows.find((r) => r.id === id)?.orderKey) update(id, key);
        },
      }),
    [listId, rows, update],
  );
}

export function FiltersLabelsView() {
  const { state: s } = useData();
  const now = useNow();
  useTitle('Filters & Labels');
  const filters = useMemo(() => Object.values(s.filters).sort(byOrder), [s.filters]);
  const labels = sortedLabels(s.labels);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of activeTasks(s))
      for (const l of t.labels) m.set(l.toLowerCase(), (m.get(l.toLowerCase()) ?? 0) + 1);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.tasks]);
  const known = new Set(labels.map((l) => l.name.toLowerCase()));
  const loose = [...counts.keys()].filter((k) => !known.has(k)).sort();
  const looseName = (lower: string) =>
    activeTasks(s)
      .flatMap((t) => t.labels)
      .find((l) => l.toLowerCase() === lower) ?? lower;

  const filterRows = useMemo(
    () => filters.map((f) => ({ id: f.id, kind: 'filter' as const, orderKey: f.orderKey })),
    [filters],
  );
  const labelRows = useMemo(
    () => labels.map((l) => ({ id: l.id, kind: 'label' as const, orderKey: l.orderKey })),
    [labels],
  );
  useSortableList('fl:filters', filterRows, (id, orderKey) =>
    run({ type: 'filter_update', args: { id, orderKey } }, { toast: false }),
  );
  useSortableList('fl:labels', labelRows, (id, orderKey) =>
    run({ type: 'label_update', args: { id, orderKey } }, { toast: false }),
  );

  return (
    <>
      <ViewHeader title="Filters & Labels" />
      <section className="fl-section">
        <header className="group-head">
          <h2>Filters</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Add filter"
            onClick={() => openFilterEditor()}
          >
            <Icon name="plus" size={16} />
          </button>
        </header>
        {filters.length === 0 && (
          <p className="muted">No filters yet. A filter is a saved search, like “today & @calls”.</p>
        )}
        <SortableContext
          id="fl:filters"
          items={filters.map((f) => f.id)}
          strategy={verticalListSortingStrategy}
        >
          <ul className="fl-list">
            {filters.map((f) => {
              const v = filterView(s, f.query, now);
              const n = v.ok ? v.groups.reduce((sum, g) => sum + g.tasks.length, 0) : null;
              return (
                <FlRow
                  key={f.id}
                  id={f.id}
                  listId="fl:filters"
                  label={f.name}
                  to={{ name: 'filter', id: f.id }}
                  icon="filter"
                  color={f.color}
                  count={n}
                  extra={<code className="query">{f.query}</code>}
                  favorite={f.isFavorite}
                  onFavorite={() =>
                    run(
                      { type: 'filter_update', args: { id: f.id, isFavorite: !f.isFavorite } },
                      { toast: false },
                    )
                  }
                  menu={[
                    { label: 'Edit…', icon: 'edit', onSelect: () => openFilterEditor(f) },
                    {
                      label: 'Duplicate',
                      icon: 'copy',
                      onSelect: () =>
                        run({
                          type: 'filter_add',
                          args: {
                            name: `${f.name} (copy)`,
                            query: f.query,
                            color: f.color,
                            description: f.description,
                          },
                        }),
                    },
                    'separator',
                    {
                      label: 'Delete',
                      icon: 'trash',
                      danger: true,
                      onSelect: async () => {
                        const ok = await confirmDialog({
                          title: 'Delete filter?',
                          body: <>The filter “{f.name}” will be deleted. Your tasks stay as they are.</>,
                          confirmLabel: 'Delete',
                          danger: true,
                        });
                        if (ok) run({ type: 'filter_delete', args: { id: f.id } });
                      },
                    },
                  ]}
                />
              );
            })}
          </ul>
        </SortableContext>
      </section>

      <section className="fl-section">
        <header className="group-head">
          <h2>Labels</h2>
          <button type="button" className="icon-btn" aria-label="Add label" onClick={() => openLabelEditor()}>
            <Icon name="plus" size={16} />
          </button>
        </header>
        {labels.length === 0 && loose.length === 0 && (
          <p className="muted">No labels yet. Type @name when adding a task, or add one here.</p>
        )}
        <SortableContext
          id="fl:labels"
          items={labels.map((l) => l.id)}
          strategy={verticalListSortingStrategy}
        >
          <ul className="fl-list">
            {labels.map((l) => (
              <FlRow
                key={l.id}
                id={l.id}
                listId="fl:labels"
                label={l.name}
                to={{ name: 'label', label: l.name }}
                icon="label"
                color={l.color}
                count={counts.get(l.name.toLowerCase()) ?? 0}
                favorite={l.isFavorite}
                onFavorite={() =>
                  run(
                    { type: 'label_update', args: { id: l.id, isFavorite: !l.isFavorite } },
                    { toast: false },
                  )
                }
                menu={[
                  { label: 'Edit…', icon: 'edit', onSelect: () => openLabelEditor(l) },
                  'separator',
                  {
                    label: 'Delete',
                    icon: 'trash',
                    danger: true,
                    onSelect: async () => {
                      const ok = await confirmDialog({
                        title: 'Delete label?',
                        body: (
                          <>
                            @{l.name} will be removed from{' '}
                            {plural(counts.get(l.name.toLowerCase()) ?? 0, 'open task')}. Completed tasks keep
                            it.
                          </>
                        ),
                        confirmLabel: 'Delete',
                        danger: true,
                      });
                      if (ok) run({ type: 'label_delete', args: { id: l.id } });
                    },
                  },
                ]}
              />
            ))}
          </ul>
        </SortableContext>
        {loose.length > 0 && (
          <>
            <h3 className="fl-sub">Used on tasks, not set up yet</h3>
            <ul className="fl-list">
              {loose.map((lower) => {
                const name = looseName(lower);
                return (
                  <li key={lower} className="fl-row">
                    <Link to={{ name: 'label', label: name }} className="fl-item">
                      <Icon name="label" />
                      <span className="nav-label">{name}</span>
                      <span className="nav-count">{counts.get(lower) || ''}</span>
                    </Link>
                    <button
                      type="button"
                      className="link small"
                      onClick={() => openLabelEditor(undefined, name)}
                    >
                      Set up
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
    </>
  );
}

function FlRow({
  id,
  listId,
  label,
  to,
  icon,
  color,
  count,
  extra,
  favorite,
  onFavorite,
  menu,
}: {
  id: Id;
  listId: string;
  label: string;
  to: Parameters<typeof Link>[0]['to'];
  icon: 'label' | 'filter';
  color: string;
  count: number | null;
  extra?: React.ReactNode;
  favorite: boolean;
  onFavorite: () => void;
  menu: MenuEntry[];
}) {
  const sortable = useSortable({ id, data: { kind: 'column', listId, label } satisfies DragData });
  const m = useAnchor();
  return (
    <li
      ref={sortable.setNodeRef}
      className={`fl-row ${sortable.isDragging ? 'dragging' : ''}`}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
    >
      <button
        type="button"
        className="icon-btn fl-grip"
        aria-label={`Reorder ${label}`}
        {...sortable.attributes}
        {...sortable.listeners}
      >
        <Icon name="grip" size={16} />
      </button>
      <Link to={to} className="fl-item">
        <Icon name={icon} style={{ color: colorHex(color) }} />
        <span className="nav-label">{label}</span>
        {extra}
        {count !== null ? (
          <span className="nav-count">{count || ''}</span>
        ) : (
          <Icon name="warn" size={16} title="This filter has a problem" />
        )}
      </Link>
      <button
        type="button"
        className={`icon-btn fl-fav ${favorite ? 'on' : ''}`}
        aria-pressed={favorite}
        aria-label={favorite ? `Remove ${label} from favorites` : `Add ${label} to favorites`}
        onClick={onFavorite}
      >
        <Icon name="star" size={16} />
      </button>
      <button type="button" className="icon-btn" aria-label={`${label} actions`} onClick={m.toggle}>
        <Icon name="dots" size={16} />
      </button>
      {m.anchor && (
        <Menu
          anchor={m.anchor}
          onClose={m.close}
          label={`${label} actions`}
          placement="bottom-end"
          items={menu}
        />
      )}
    </li>
  );
}
