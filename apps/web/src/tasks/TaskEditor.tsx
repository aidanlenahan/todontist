/**
 * The task name editor used by Quick Add, inline add and inline edit: live Quick Add highlighting,
 * chips for what was recognised (click × to keep a word as plain text), autocomplete for
 * # project, / section, @ or % label and ! reminder, an optional description, and multi-line paste.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { QuickAddResult, Range } from '@todontist/core';
import { useData } from '../data.js';
import { colorHex } from '../format.js';
import { confirmDialog } from '../ui/dialog.js';
import { Icon, type IconName } from '../ui/icons.js';
import type { QuickAddDefaults } from '../ui-state.js';
import { parseInput } from './add.js';
import { buttonTypes, QuickAddActions } from './QuickAddActions.js';

export interface EditorSubmit {
  text: string;
  parsed: QuickAddResult;
  description: string;
  /** Picked with the Attachment button (only with `allowAttachments`). */
  files: File[];
}

interface Suggestion {
  key: string;
  label: string;
  insert: string;
  hint?: string;
  color?: string;
  icon: IconName;
}

const TRIGGER = /(^|\s)([#/@%!])([^#/@%!\n]{0,40})$/;

const REMINDER_PRESETS: { insert: string; label: string }[] = [
  { insert: '0mb', label: 'At time of task' },
  { insert: '10mb', label: '10 minutes before' },
  { insert: '30mb', label: '30 minutes before' },
  { insert: '1hb', label: '1 hour before' },
  { insert: '1d before', label: '1 day before' },
  { insert: 'tomorrow', label: 'Tomorrow 9 AM' },
  { insert: 'later', label: 'Later today' },
];

const CHIP_ICON: Record<string, IconName> = {
  date: 'calendar',
  deadline: 'deadline',
  project: 'hash',
  section: 'section',
  label: 'label',
  priority: 'flag',
  reminder: 'alarm',
  duration: 'hourglass',
};

export function TaskEditor({
  initialText = '',
  initialDescription = '',
  defaults,
  submitLabel = 'Add task',
  placeholder = 'Task name',
  onSubmit,
  onCancel,
  keepOpen = false,
  autoFocus = true,
  footerStart,
  onPasteLines,
  onPasteFiles,
  allowAttachments = false,
}: {
  initialText?: string;
  initialDescription?: string;
  defaults?: QuickAddDefaults;
  submitLabel?: string;
  placeholder?: string;
  onSubmit: (r: EditorSubmit) => void;
  onCancel: () => void;
  /** Clear and stay open after submitting (adding several tasks in a row). */
  keepOpen?: boolean;
  autoFocus?: boolean;
  /** Left side of the footer; a function gets the live parse (e.g. to show a typed #Project). */
  footerStart?: ReactNode | ((parsed: QuickAddResult) => ReactNode);
  /** Pasting several lines: add one task per line. */
  onPasteLines?: (lines: string[]) => void;
  /** Pasting files: add a task per file with the file attached. */
  onPasteFiles?: (files: File[]) => void;
  /** Show the Attachment button; the files come with onSubmit. */
  allowAttachments?: boolean;
}) {
  const { state } = useData();
  const [text, setText] = useState(initialText);
  const [description, setDescription] = useState(initialDescription);
  const [showDesc, setShowDesc] = useState(!!initialDescription || state.settings.quickAdd.showDescription);
  const [ignore, setIgnore] = useState<Range[]>([]);
  const [caret, setCaret] = useState(initialText.length);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);

  // Ignored ranges only survive while their text is unchanged.
  const liveIgnore = useMemo(() => ignore.filter((r) => r.end <= text.length), [ignore, text.length]);
  const parsed = useMemo(() => parseInput(text, state, liveIgnore), [text, state, liveIgnore]);

  useEffect(() => {
    if (!autoFocus) return;
    const el = ref.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);

  // ── Autocomplete ──────────────────────────────────────────────────────
  const suggestions = useMemo((): { start: number; items: Suggestion[] } | null => {
    if (dismissedAt === caret) return null;
    const m = TRIGGER.exec(text.slice(0, caret));
    if (!m) return null;
    const trigger = m[2]!;
    const query = m[3]!.toLowerCase();
    const start = caret - m[3]!.length - 1;
    const match = (name: string) => name.toLowerCase().includes(query);
    let items: Suggestion[] = [];
    if (trigger === '#') {
      items = Object.values(state.projects)
        .filter((p) => !p.isArchived && match(p.isInbox ? 'Inbox' : p.name))
        .map((p) => ({
          key: p.id,
          label: p.isInbox ? 'Inbox' : p.name,
          insert: `#${p.isInbox ? 'Inbox' : p.name}`,
          color: colorHex(p.color),
          icon: 'hash',
        }));
    } else if (trigger === '/') {
      const pid = parsed.project?.id ?? defaults?.projectId;
      items = Object.values(state.sections)
        .filter((s) => !s.isArchived && (!pid || s.projectId === pid) && match(s.name))
        .map((s) => ({
          key: s.id,
          label: s.name,
          insert: `/${s.name}`,
          hint: pid ? undefined : state.projects[s.projectId]?.name,
          icon: 'section',
        }));
    } else if (trigger === '@' || trigger === '%') {
      items = Object.values(state.labels)
        .filter((l) => match(l.name))
        .map((l) => ({
          key: l.id,
          label: l.name,
          insert: `${trigger}${l.name}`,
          color: colorHex(l.color),
          icon: 'label',
        }));
      if (query && !items.some((i) => i.label.toLowerCase() === query))
        items.push({
          key: 'new',
          label: `Create “${m[3]}”`,
          insert: `${trigger}${m[3]!.trim()}`,
          icon: 'plus',
        });
    } else if (trigger === '!') {
      items = REMINDER_PRESETS.filter((r) => match(r.label) || r.insert.startsWith(query)).map((r) => ({
        key: r.insert,
        label: r.label,
        insert: `!${r.insert}`,
        hint: `!${r.insert}`,
        icon: 'alarm',
      }));
    }
    // Close once the typed name is complete and nothing else matches (lets "#Work stuff" finish).
    if (!items.length) return null;
    return { start, items: items.slice(0, 8) };
  }, [text, caret, state, parsed.project, defaults?.projectId, dismissedAt]);

  const [navigated, setNavigated] = useState(false);
  useEffect(() => {
    setActive(0);
    setNavigated(false);
  }, [suggestions?.start, suggestions?.items.length]);

  const choose = (s: Suggestion) => {
    if (!suggestions) return;
    const before = text.slice(0, suggestions.start);
    const after = text.slice(caret);
    const next = `${before}${s.insert} ${after.replace(/^\s+/, '')}`;
    const pos = before.length + s.insert.length + 1;
    setText(next);
    setCaret(pos);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  };

  // Single values with a button of their own show there; the rest (project, labels, reminders…) here.
  const onButtons = new Set(buttonTypes(state.settings.quickAdd.chips));
  const recognised = parsed.highlights.filter((h) => !onButtons.has(h.type));

  // ── Submit ────────────────────────────────────────────────────────────
  const submit = () => {
    if (!parsed.content.trim()) return;
    onSubmit({ text, parsed, description: description.trim(), files });
    if (keepOpen) {
      setText('');
      setDescription('');
      setFiles([]);
      setIgnore([]);
      setCaret(0);
      ref.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions) {
      if (e.key === 'ArrowDown') {
        setNavigated(true);
        setActive((a) => (a + 1) % suggestions.items.length);
        e.preventDefault();
        return;
      }
      if (e.key === 'ArrowUp') {
        setNavigated(true);
        setActive((a) => (a - 1 + suggestions.items.length) % suggestions.items.length);
        e.preventDefault();
        return;
      }
      const pick = suggestions.items[active]!;
      // Enter submits when the name is already typed out in full (or would only create a new label).
      const typed = text.slice(suggestions.start, caret).toLowerCase();
      const complete = pick.key === 'new' || pick.insert.toLowerCase() === typed;
      if (e.key === 'Tab' || (e.key === 'Enter' && (!complete || navigated))) {
        choose(pick);
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape') {
        setDismissedAt(caret);
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (e.key === 'ArrowDown' && ref.current?.selectionStart === text.length) {
      e.preventDefault();
      setShowDesc(true);
      requestAnimationFrame(() => descRef.current?.focus());
    }
  };

  const onPaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (onPasteFiles && e.clipboardData.files.length) {
      e.preventDefault();
      onPasteFiles([...e.clipboardData.files]);
      return;
    }
    const pasted = e.clipboardData.getData('text/plain');
    const lines = pasted
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').trim())
      .filter(Boolean);
    if (lines.length < 2) return;
    e.preventDefault();
    if (!onPasteLines) {
      setText(text.slice(0, caret) + lines.join(' ') + text.slice(caret));
      return;
    }
    const ok = await confirmDialog({
      title: `Add ${lines.length} tasks?`,
      body: 'Each line becomes its own task.',
      confirmLabel: `Add ${lines.length} tasks`,
    });
    if (ok) onPasteLines(lines);
    else setText(text.slice(0, caret) + lines.join(' ') + text.slice(caret));
  };

  return (
    <div className="editor">
      <div className="editor-input">
        <Mirror text={text} parsed={parsed} placeholder={placeholder} />
        <textarea
          ref={ref}
          // Sized by the mirror underneath (absolutely positioned over it).
          rows={1}
          data-autofocus={autoFocus || undefined}
          value={text}
          aria-label="Task name"
          aria-autocomplete="list"
          aria-expanded={!!suggestions}
          aria-controls={suggestions ? 'editor-suggestions' : undefined}
          aria-activedescendant={suggestions ? `sugg-${active}` : undefined}
          spellCheck
          onChange={(e) => {
            setText(e.target.value.replace(/\n/g, ' '));
            setCaret(e.target.selectionStart);
            setDismissedAt(null);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onPaste={(e) => void onPaste(e)}
        />
        {suggestions && (
          <ul className="suggestions" id="editor-suggestions" role="listbox">
            {suggestions.items.map((s, i) => (
              <li
                key={s.key}
                id={`sugg-${i}`}
                role="option"
                aria-selected={i === active}
                className={i === active ? 'active' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(s);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <Icon name={s.icon} size={15} style={s.color ? { color: s.color } : undefined} />
                <span>{s.label}</span>
                {s.hint && <span className="muted small">{s.hint}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {showDesc && (
        <textarea
          ref={descRef}
          className="editor-desc"
          rows={2}
          placeholder="Description"
          aria-label="Description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              submit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
        />
      )}
      {recognised.length > 0 && (
        <div className="editor-chips" aria-label="Recognised">
          {recognised.map((h) => (
            <span key={`${h.start}-${h.type}`} className={`chip hl-${h.type}`}>
              <Icon name={CHIP_ICON[h.type] ?? 'label'} size={13} />
              {h.text}
              <button
                type="button"
                className="chip-x"
                aria-label={`Keep “${h.text}” as text`}
                title="Keep as text"
                onClick={() => setIgnore((ig) => [...ig, { start: h.start, end: h.end }])}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <QuickAddActions
        text={text}
        parsed={parsed}
        onKeepAsText={(h) => setIgnore((ig) => [...ig, { start: h.start, end: h.end }])}
        onText={(next) => {
          setText(next);
          setCaret(next.length);
          requestAnimationFrame(() => {
            ref.current?.focus();
            ref.current?.setSelectionRange(next.length, next.length);
          });
        }}
        files={allowAttachments ? files : undefined}
        onFiles={allowAttachments ? setFiles : undefined}
      />
      <div className="editor-foot">
        <div className="editor-foot-start">
          {typeof footerStart === 'function' ? footerStart(parsed) : footerStart}
        </div>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={!parsed.content.trim()} onClick={submit}>
          {submitLabel}
        </button>
      </div>
    </div>
  );
}

/** The text with recognised parts highlighted, drawn under a transparent textarea. */
function Mirror({
  text,
  parsed,
  placeholder,
}: {
  text: string;
  parsed: QuickAddResult;
  placeholder: string;
}) {
  if (!text)
    return (
      <div className="editor-mirror placeholder" aria-hidden="true">
        {placeholder}
      </div>
    );
  const parts: ReactNode[] = [];
  let at = 0;
  for (const h of parsed.highlights) {
    if (h.start < at) continue;
    if (h.start > at) parts.push(text.slice(at, h.start));
    parts.push(
      <mark key={h.start} className={`hl hl-${h.type}`}>
        {text.slice(h.start, h.end)}
      </mark>,
    );
    at = h.end;
  }
  parts.push(text.slice(at) + '​');
  return (
    <div className="editor-mirror" aria-hidden="true">
      {parts}
    </div>
  );
}
