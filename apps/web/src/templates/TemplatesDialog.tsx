/**
 * Templates: a gallery (built-ins + the user's own), importing a CSV / JSON file, applying to a new
 * or an existing project; and saving / exporting a project. The user's templates are stored as
 * view options under "template:<id>" so they sync like everything else.
 */
import { useMemo, useState } from 'react';
import { ulid, type Id } from '@todontist/core';
import { dateContext } from '@todontist/client';
import { run, state } from '../actions.js';
import { useData } from '../data.js';
import { colorHex, plural } from '../format.js';
import { navigate } from '../router.js';
import { confirmDialog, Modal, promptDialog } from '../ui/dialog.js';
import { Icon } from '../ui/icons.js';
import { openSheet } from '../ui/sheet.js';
import { showToast } from '../ui/toast.js';
import { projectToTemplate, templateCommands, TemplateError } from './apply.js';
import { BUILT_INS, type GalleryTemplate } from './builtins.js';
import {
  CsvError,
  rowsFromCsv,
  rowsToCsv,
  summarize,
  templateFromJson,
  templateToJson,
  type Template,
} from './csv.js';

const PREFIX = 'template:';
let seq = 0;
const tempId = (kind: string) => `tmp-${kind}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

// ── Export / save ──────────────────────────────────────────────────────────

export function download(name: string, type: string, data: BlobPart) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const fileName = (name: string, ext: string) =>
  `${name.replace(/[\\/:*?"<>|]+/g, '').trim() || 'project'}.${ext}`;

export function exportProject(projectId: Id, format: 'csv' | 'json'): void {
  const t = projectToTemplate(state(), projectId);
  if (format === 'csv') download(fileName(t.name, 'csv'), 'text/csv;charset=utf-8', '﻿' + rowsToCsv(t.rows));
  else download(fileName(t.name, 'json'), 'application/json', templateToJson(t));
}

export async function saveAsTemplate(projectId: Id): Promise<void> {
  const t = projectToTemplate(state(), projectId);
  const name = await promptDialog({ title: 'Save as template', label: 'Template name', initial: t.name });
  if (!name) return;
  run(
    {
      type: 'view_options_set',
      args: {
        viewKey: `${PREFIX}${ulid()}`,
        options: { name, color: t.color ?? null, csv: rowsToCsv(t.rows), savedAt: new Date().toISOString() },
      },
    },
    { toast: 'Template saved', undo: false },
  );
}

function useSavedTemplates(): GalleryTemplate[] {
  const { state: s } = useData();
  return useMemo(() => {
    const out: GalleryTemplate[] = [];
    for (const v of Object.values(s.viewOptions)) {
      if (!v.viewKey.startsWith(PREFIX) || v.deletedAt) continue;
      const o = v.options as { name?: string; color?: string | null; csv?: string; savedAt?: string };
      try {
        out.push({
          id: v.viewKey,
          name: o.name || 'Template',
          color: o.color ?? undefined,
          rows: rowsFromCsv(o.csv ?? ''),
          builtIn: false,
          description: o.savedAt ? `Saved ${new Date(o.savedAt).toLocaleDateString()}` : undefined,
        });
      } catch {
        // a broken saved template is skipped
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [s.viewOptions]);
}

// ── Apply ──────────────────────────────────────────────────────────────────

/** Adds a template to a project (or a new one); returns false when it couldn't. */
export function applyTemplate(t: Template, target: { projectId: Id } | { newName: string }): boolean {
  const s = state();
  const ctx = dateContext(s.settings, new Date());
  try {
    const r = templateCommands(
      t,
      'projectId' in target
        ? {
            projectId: target.projectId,
            existingSections: Object.values(s.sections).filter(
              (x) => x.projectId === target.projectId && !x.deletedAt,
            ).length,
          }
        : { newProject: { name: target.newName, color: t.color } },
      ctx,
      tempId,
    );
    const n = summarize(t.rows);
    const ids = run(r.commands, {
      toast: 'projectId' in target ? `Added ${plural(n.tasks, 'task')}` : `Created “${target.newName}”`,
    });
    if (r.badDates.length)
      showToast({
        message: `Couldn’t read ${plural(r.badDates.length, 'date')} (${r.badDates.slice(0, 3).join(', ')}); those tasks have no date.`,
        tone: 'error',
      });
    const projectId = 'projectId' in target ? target.projectId : ids[0];
    if (projectId) navigate({ name: 'project', id: projectId });
    return true;
  } catch (e) {
    if (e instanceof TemplateError) {
      showToast({ message: e.message, tone: 'error' });
      return false;
    }
    throw e;
  }
}

// ── Dialog ─────────────────────────────────────────────────────────────────

export function openTemplates(opts: { projectId?: Id; tab?: 'gallery' | 'import' } = {}): void {
  openSheet((close) => (
    <TemplatesDialog projectId={opts.projectId} initialTab={opts.tab ?? 'gallery'} onClose={close} />
  ));
}

function TemplatesDialog({
  projectId,
  initialTab,
  onClose,
}: {
  projectId?: Id;
  initialTab: 'gallery' | 'import';
  onClose: () => void;
}) {
  const { state: s } = useData();
  const saved = useSavedTemplates();
  const [tab, setTab] = useState(initialTab);
  const [into, setInto] = useState<'new' | 'existing'>(projectId ? 'existing' : 'new');
  const [picked, setPicked] = useState<Template | null>(null);
  const [newName, setNewName] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const project = projectId ? s.projects[projectId] : null;

  const pick = (t: Template) => {
    setPicked(t);
    setNewName(t.name);
  };

  const onFile = async (f: File | undefined) => {
    setFileError(null);
    setPicked(null);
    if (!f) return;
    if (f.size > 2_000_000) return setFileError('That file is too big (over 2 MB).');
    const text = await f.text();
    const base = f.name.replace(/\.[^.]+$/, '');
    try {
      const t =
        /\.json$/i.test(f.name) || text.trimStart().startsWith('{') || text.trimStart().startsWith('[')
          ? templateFromJson(text, base)
          : { name: base, rows: rowsFromCsv(text) };
      if (!t.rows.length) return setFileError('The file has no tasks or sections.');
      pick(t);
    } catch (e) {
      if (e instanceof CsvError) setFileError(e.message);
      else throw e;
    }
  };

  const apply = () => {
    if (!picked) return;
    const ok =
      into === 'existing' && projectId
        ? applyTemplate(picked, { projectId })
        : applyTemplate(picked, { newName: newName.trim() || picked.name });
    if (ok) onClose();
  };

  const card = (t: GalleryTemplate) => {
    const n = summarize(t.rows);
    return (
      <li key={t.id}>
        <div className={`tpl-card ${picked === t ? 'on' : ''}`}>
          <button type="button" className="tpl-pick" aria-pressed={picked === t} onClick={() => pick(t)}>
            <span className="dot" style={{ background: colorHex(t.color) }} />
            <span className="tpl-name">{t.name}</span>
            <span className="tpl-desc">{t.description}</span>
            <span className="tpl-meta">
              {plural(n.tasks, 'task')}
              {n.sections ? ` · ${plural(n.sections, 'section')}` : ''}
            </span>
          </button>
          {!t.builtIn && (
            <button
              type="button"
              className="icon-btn"
              aria-label={`Delete template ${t.name}`}
              onClick={async () => {
                const ok = await confirmDialog({
                  title: 'Delete template?',
                  body: <>“{t.name}” will be removed from your templates.</>,
                  confirmLabel: 'Delete',
                  danger: true,
                });
                if (ok) {
                  if (picked === t) setPicked(null);
                  run(
                    { type: 'view_options_delete', args: { viewKey: t.id } },
                    { toast: false, undo: false },
                  );
                }
              }}
            >
              <Icon name="trash" size={16} />
            </button>
          )}
        </div>
      </li>
    );
  };

  const n = picked ? summarize(picked.rows) : null;
  return (
    <Modal label="Templates" onClose={onClose} className="dialog-large">
      <h2 className="dialog-title">Templates</h2>
      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'gallery'}
          className={`tab ${tab === 'gallery' ? 'on' : ''}`}
          onClick={() => setTab('gallery')}
        >
          Gallery
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'import'}
          className={`tab ${tab === 'import' ? 'on' : ''}`}
          onClick={() => setTab('import')}
        >
          Import a file
        </button>
      </div>

      {tab === 'gallery' ? (
        <div className="tpl-gallery">
          {saved.length > 0 && (
            <>
              <h3>Your templates</h3>
              <ul className="tpl-list">{saved.map(card)}</ul>
            </>
          )}
          <h3>Built in</h3>
          <ul className="tpl-list">{BUILT_INS.map(card)}</ul>
          {saved.length === 0 && (
            <p className="muted small">
              Save any project as a template from its menu (… → Save as template).
            </p>
          )}
        </div>
      ) : (
        <div className="tpl-import">
          <p className="muted small">
            A CSV in the original app’s template format (TYPE, CONTENT, DESCRIPTION, PRIORITY, INDENT, DATE…)
            or a JSON template exported from here.
          </p>
          <input
            type="file"
            accept=".csv,.json,text/csv,application/json"
            aria-label="Template file"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
          {fileError && (
            <p className="form-error" role="alert">
              {fileError}
            </p>
          )}
          {picked && (
            <ul className="tpl-preview">
              {picked.rows.slice(0, 12).map((r, i) => (
                <li
                  key={i}
                  className={`tpl-row tpl-${r.type}`}
                  style={r.type === 'task' ? { paddingLeft: (r.indent - 1) * 16 } : undefined}
                >
                  {r.type === 'section'
                    ? r.name
                    : r.type === 'task'
                      ? r.content
                      : r.type === 'note'
                        ? `💬 ${r.content}`
                        : `Layout: ${r.viewStyle}`}
                  {r.type === 'task' && r.date && <span className="muted small"> · {r.date}</span>}
                </li>
              ))}
              {picked.rows.length > 12 && (
                <li className="muted small">…and {picked.rows.length - 12} more rows</li>
              )}
            </ul>
          )}
        </div>
      )}

      <div className="tpl-apply">
        {project && (
          <div className="segmented" role="radiogroup" aria-label="Where">
            <button
              type="button"
              role="radio"
              aria-checked={into === 'existing'}
              className={into === 'existing' ? 'on' : ''}
              onClick={() => setInto('existing')}
            >
              Add to {project.isInbox ? 'Inbox' : project.name}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={into === 'new'}
              className={into === 'new' ? 'on' : ''}
              onClick={() => setInto('new')}
            >
              New project
            </button>
          </div>
        )}
        {into === 'new' && picked && (
          <label className="field inline">
            <span>Project name</span>
            <input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={1024} />
          </label>
        )}
      </div>
      <div className="dialog-actions">
        {n && (
          <span className="dialog-preview">
            {picked!.name}: {plural(n.tasks, 'task')}
            {n.sections ? `, ${plural(n.sections, 'section')}` : ''}
            {n.notes ? `, ${plural(n.notes, 'comment')}` : ''}
          </span>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={!picked} onClick={apply}>
          {into === 'existing' && project ? 'Add tasks' : 'Create project'}
        </button>
      </div>
    </Modal>
  );
}
