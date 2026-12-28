/**
 * The top-bar search box: a combobox showing recent searches when empty and the best matches while
 * typing. Enter opens the highlighted item, or the full results page when nothing is highlighted.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useData } from '../data.js';
import { colorHex } from '../format.js';
import { plainText } from '../markdown.js';
import { navigate, openTask, useRoute, type Route } from '../router.js';
import { looksLikeFilter, recentSearches, rememberSearch } from '../search/match.js';
import { searchState } from '../search/search.js';
import { Icon, type IconName } from '../ui/icons.js';

interface Option {
  id: string;
  icon: IconName;
  iconColor?: string;
  label: string;
  hint?: string;
  go: () => void;
}

export function SearchBox({ autoFocus = false }: { autoFocus?: boolean }) {
  const { route } = useRoute();
  const { state } = useData();
  const [q, setQ] = useState(route.name === 'search' ? route.q : '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    if (route.name === 'search') setQ(route.q);
  }, [route]);

  const toPage = (text: string) => {
    rememberSearch(text);
    navigate({ name: 'search', q: text.trim() });
  };
  const go = (r: Route) => () => navigate(r);

  const options = useMemo<Option[]>(() => {
    const text = q.trim();
    if (!text) {
      return recentSearches().map((r) => ({
        id: `recent:${r}`,
        icon: 'clock',
        label: r,
        hint: 'Recent',
        go: () => toPage(r),
      }));
    }
    const r = searchState(state, text);
    const out: Option[] = [
      {
        id: 'all',
        icon: looksLikeFilter(text) ? 'filter' : 'search',
        label: looksLikeFilter(text) ? `Filter: ${text}` : `Search for “${text}”`,
        hint: 'Enter',
        go: () => toPage(text),
      },
    ];
    for (const t of r.tasks.slice(0, 5)) {
      const p = state.projects[t.projectId];
      out.push({
        id: `t:${t.id}`,
        icon: 'check',
        label: plainText(t.content),
        hint: p ? (p.isInbox ? 'Inbox' : p.name) : undefined,
        go: () => {
          rememberSearch(text);
          openTask(t.id);
        },
      });
    }
    for (const p of r.projects.slice(0, 3))
      out.push({
        id: `p:${p.id}`,
        icon: p.isInbox ? 'inbox' : 'project',
        iconColor: p.isInbox ? undefined : colorHex(p.color),
        label: p.isInbox ? 'Inbox' : p.name,
        hint: 'Project',
        go: go(p.isInbox ? { name: 'inbox' } : { name: 'project', id: p.id }),
      });
    for (const l of r.labels.slice(0, 3))
      out.push({
        id: `l:${l.id}`,
        icon: 'label',
        iconColor: colorHex(l.color),
        label: l.name,
        hint: 'Label',
        go: go({ name: 'label', label: l.name }),
      });
    for (const f of r.filters.slice(0, 3))
      out.push({
        id: `f:${f.id}`,
        icon: 'filter',
        iconColor: colorHex(f.color),
        label: f.name,
        hint: 'Filter',
        go: go({ name: 'filter', id: f.id }),
      });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, state, open]);

  const show = open && options.length > 0;
  const pick = (o: Option) => {
    setOpen(false);
    setActive(-1);
    input.current?.blur();
    o.go();
  };

  return (
    <form
      className="searchbox"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const o = active >= 0 ? options[active] : undefined;
        if (o) pick(o);
        else if (q.trim()) {
          setOpen(false);
          input.current?.blur();
          toPage(q);
        }
      }}
    >
      <Icon name="search" size={16} />
      <input
        ref={input}
        // Not when coming back to results: the keyboard would cover them.
        autoFocus={autoFocus && !q}
        id="global-search"
        type="search"
        placeholder="Search"
        aria-label="Search tasks"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={show}
        aria-controls={listId}
        aria-activedescendant={show && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        value={q}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(-1);
          if (route.name === 'search') navigate({ name: 'search', q: e.target.value }, { replace: true });
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
            const n = options.length;
            if (!n) return;
            setActive((i) => (e.key === 'ArrowDown' ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
          } else if (e.key === 'Escape') {
            if (show) setOpen(false);
            else {
              setQ('');
              input.current?.blur();
            }
          }
        }}
      />
      {show && (
        <ul className="search-drop" id={listId} role="listbox" aria-label="Suggestions">
          {options.map((o, i) => (
            <li
              key={o.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`search-opt ${i === active ? 'active' : ''}`}
              // Keep focus in the input so blur doesn't close the list before the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(o)}
            >
              <Icon name={o.icon} size={16} style={o.iconColor ? { color: o.iconColor } : undefined} />
              <span className="search-opt-label">{o.label}</span>
              {o.hint && <span className="search-opt-hint">{o.hint}</span>}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
