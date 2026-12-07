/**
 * Add / edit a project: name, color, icon, description, parent, favorite, layout.
 * Pasting several lines into the name of a new project offers to add one project per line.
 */
import { useMemo, useState } from 'react';
import { LIMITS, type Id, type Project } from '@todontist/core';
import { projectTree, type NewCommand, type ProjectNode } from '@todontist/client';
import { run, state } from '../actions.js';
import { useData } from '../data.js';
import { COLORS, colorHex } from '../format.js';
import { navigate } from '../router.js';
import { confirmDialog, Modal } from '../ui/dialog.js';
import { openSheet } from '../ui/sheet.js';
import { showToast } from '../ui/toast.js';

type ViewStyle = Project['viewStyle'];

export function openProjectEditor(opts: { project?: Project; parentId?: Id | null } = {}): void {
  openSheet((close) => (
    <ProjectEditor project={opts.project} parentId={opts.parentId ?? null} onClose={close} />
  ));
}

/** Height of a project's sub-tree (0 for a project without sub-projects). */
function heightOf(id: Id): number {
  const kids = Object.values(state().projects).filter((p) => p.parentId === id && !p.isArchived);
  return kids.length ? 1 + Math.max(...kids.map((k) => heightOf(k.id))) : 0;
}

function ProjectEditor({
  project,
  parentId: initialParent,
  onClose,
}: {
  project?: Project;
  parentId: Id | null;
  onClose: () => void;
}) {
  const { state: s } = useData();
  const editing = !!project;
  const [name, setName] = useState(project?.name ?? '');
  const [color, setColor] = useState(project?.color ?? 'charcoal');
  const [icon, setIcon] = useState(project?.icon ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [parentId, setParentId] = useState<Id | null>(project ? project.parentId : initialParent);
  const [favorite, setFavorite] = useState(project?.isFavorite ?? false);
  const [viewStyle, setViewStyle] = useState<ViewStyle>(project?.viewStyle ?? 'list');

  // Parents that keep the tree within the depth limit (and aren't this project or inside it).
  const parents = useMemo(() => {
    const tree = projectTree(s);
    const out: { id: Id; name: string; depth: number }[] = [];
    const height = project ? heightOf(project.id) : 0;
    const walk = (nodes: ProjectNode[]) => {
      for (const n of nodes) {
        if (project && n.project.id === project.id) continue; // skips its sub-tree too
        if (n.depth + 1 + height <= LIMITS.maxProjectDepth)
          out.push({ id: n.project.id, name: n.project.name, depth: n.depth });
        walk(n.children);
      }
    };
    walk(tree.roots);
    return out;
  }, [s, project]);

  const fields = () => ({
    color,
    icon: icon.trim() || null,
    description,
    isFavorite: favorite,
    viewStyle,
  });

  const addMany = async (names: string[]) => {
    const ok = await confirmDialog({
      title: `Add ${names.length} projects?`,
      body: (
        <>
          You pasted {names.length} lines. Each becomes a project
          {parentId ? (
            <>
              {' '}
              under <strong>{s.projects[parentId]?.name}</strong>
            </>
          ) : null}
          .
        </>
      ),
      confirmLabel: `Add ${names.length} projects`,
    });
    if (!ok) return;
    run(
      names.map((n) => ({
        type: 'project_add',
        args: { name: n.slice(0, 1024), ...fields(), ...(parentId ? { parentId } : {}) },
      })) as NewCommand[],
      { toast: `${names.length} projects added` },
    );
    onClose();
  };

  const submit = () => {
    const n = name.trim();
    if (!n) return;
    if (!project) {
      const [id] = run(
        { type: 'project_add', args: { name: n, ...fields(), ...(parentId ? { parentId } : {}) } },
        { toast: false },
      );
      onClose();
      if (id) navigate({ name: 'project', id });
      return;
    }
    const patch: Record<string, unknown> = {};
    const f = fields();
    if (n !== project.name) patch.name = n;
    for (const [k, v] of Object.entries(f)) if (v !== project[k as keyof Project]) patch[k] = v;
    const cmds: NewCommand[] = [];
    if (Object.keys(patch).length) cmds.push({ type: 'project_update', args: { id: project.id, ...patch } });
    if (parentId !== project.parentId)
      cmds.push({ type: 'project_move', args: { id: project.id, parentId } });
    if (cmds.length) run(cmds, { toast: 'Project updated' });
    onClose();
  };

  const isInbox = project?.isInbox;
  return (
    <Modal label={editing ? 'Edit project' : 'Add project'} onClose={onClose} className="dialog-medium">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2 className="dialog-title">{editing ? 'Edit project' : 'Add project'}</h2>
        {!isInbox && (
          <label className="field">
            <span>Name</span>
            <div className="name-with-icon">
              <input
                className="icon-input"
                aria-label="Icon (emoji)"
                placeholder="🙂"
                value={icon}
                maxLength={8}
                onChange={(e) => setIcon(e.target.value)}
              />
              <input
                autoFocus
                value={name}
                maxLength={1024}
                onChange={(e) => setName(e.target.value)}
                onPaste={(e) => {
                  if (editing) return;
                  const lines = e.clipboardData
                    .getData('text')
                    .split(/\r?\n/)
                    .map((l) => l.trim())
                    .filter(Boolean);
                  if (lines.length > 1) {
                    e.preventDefault();
                    void addMany(lines);
                  }
                }}
              />
            </div>
          </label>
        )}
        {!isInbox && (
          <fieldset className="field">
            <legend>Color</legend>
            <div className="swatches" role="radiogroup" aria-label="Color">
              {Object.entries(COLORS).map(([id, c]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={color === id}
                  aria-label={c.name}
                  title={c.name}
                  className={`swatch ${color === id ? 'on' : ''}`}
                  style={{ background: c.hex }}
                  onClick={() => setColor(id)}
                />
              ))}
            </div>
          </fieldset>
        )}
        <label className="field">
          <span>Description</span>
          <textarea
            rows={3}
            value={description}
            maxLength={LIMITS.maxDescriptionLength}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        {!isInbox && (
          <label className="field">
            <span>Parent project</span>
            <select value={parentId ?? ''} onChange={(e) => setParentId(e.target.value || null)}>
              <option value="">No parent</option>
              {parents.map((p) => (
                <option key={p.id} value={p.id}>
                  {'  '.repeat(p.depth)}
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>Layout</span>
          <select value={viewStyle} onChange={(e) => setViewStyle(e.target.value as ViewStyle)}>
            <option value="list">List</option>
            <option value="board">Board</option>
            <option value="calendar">Calendar</option>
            <option value="table">Table</option>
          </select>
        </label>
        {!isInbox && (
          <label className="check-row">
            <input type="checkbox" checked={favorite} onChange={(e) => setFavorite(e.target.checked)} />
            Add to favorites
          </label>
        )}
        <div className="dialog-actions">
          <span className="dialog-preview" aria-hidden="true">
            {icon.trim() ? (
              <span className="project-icon">{icon.trim()}</span>
            ) : (
              <span className="dot" style={{ background: colorHex(color) }} />
            )}
            {name.trim() || (isInbox ? 'Inbox' : 'New project')}
          </span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!isInbox && !name.trim()}>
            {editing ? 'Save' : 'Add'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Project icon (emoji) or its color dot. */
export function ProjectMark({ project, large = false }: { project: Project; large?: boolean }) {
  if (project.icon) return <span className={`project-icon ${large ? 'lg' : ''}`}>{project.icon}</span>;
  return <span className={`dot ${large ? 'dot-lg' : ''}`} style={{ background: colorHex(project.color) }} />;
}

export const sectionLimitReached = (projectId: Id) => {
  const n = Object.values(state().sections).filter((x) => x.projectId === projectId && !x.deletedAt).length;
  if (n < LIMITS.maxSectionsPerProject) return false;
  showToast({
    message: `A project can have at most ${LIMITS.maxSectionsPerProject} sections`,
    tone: 'error',
  });
  return true;
};
