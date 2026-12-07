/** Project actions for the sidebar and the project header. */
import type { Project } from '@todontist/core';
import { copyText, run, state } from '../actions.js';
import { absoluteUrl, navigate, useRoute } from '../router.js';
import { exportProject, openTemplates, saveAsTemplate } from '../templates/TemplatesDialog.js';
import { confirmDialog } from '../ui/dialog.js';
import type { MenuEntry } from '../ui/popover.js';
import { openProjectEditor } from './ProjectEditor.js';

export async function addProject(parentId: string | null = null): Promise<void> {
  openProjectEditor({ parentId });
}

/** Template / CSV entries shared by every project's menu (Inbox included). */
function templateItems(p: Project): MenuEntry[] {
  return [
    { label: 'Save as template', icon: 'copy', onSelect: () => void saveAsTemplate(p.id) },
    {
      label: 'Import from template or CSV…',
      icon: 'down',
      onSelect: () => openTemplates({ projectId: p.id }),
    },
    { label: 'Export as CSV', icon: 'up', onSelect: () => exportProject(p.id, 'csv') },
    { label: 'Export as JSON', icon: 'up', onSelect: () => exportProject(p.id, 'json') },
  ];
}

export function projectMenuItems(p: Project, opts: { onCurrent: boolean }): MenuEntry[] {
  if (p.isInbox)
    return [
      { label: 'Edit…', icon: 'edit', onSelect: () => openProjectEditor({ project: p }) },
      {
        label: 'Copy link',
        icon: 'link',
        onSelect: () => void copyText(absoluteUrl({ name: 'inbox' }), 'Link copied'),
      },
      'separator',
      ...templateItems(p),
    ];
  const items: MenuEntry[] = [
    { label: 'Edit…', icon: 'edit', onSelect: () => openProjectEditor({ project: p }) },
    {
      label: p.isFavorite ? 'Remove from favorites' : 'Add to favorites',
      icon: 'star',
      onSelect: () =>
        run({ type: 'project_update', args: { id: p.id, isFavorite: !p.isFavorite } }, { toast: false }),
    },
    { label: 'Add sub-project', icon: 'plus', onSelect: () => void addProject(p.id) },
    {
      label: 'Duplicate',
      icon: 'copy',
      onSelect: () => run({ type: 'project_duplicate', args: { id: p.id } }),
    },
    {
      label: 'Copy link',
      icon: 'link',
      onSelect: () => void copyText(absoluteUrl({ name: 'project', id: p.id }), 'Link copied'),
    },
    'separator',
    ...templateItems(p),
    'separator',
  ];
  if (p.isArchived) {
    items.push({
      label: 'Unarchive',
      icon: 'archive',
      onSelect: () => run({ type: 'project_unarchive', args: { id: p.id } }),
    });
  } else {
    items.push({
      label: 'Archive',
      icon: 'archive',
      onSelect: async () => {
        const ok = await confirmDialog({
          title: 'Archive project?',
          body: (
            <>
              Archive <strong>{p.name}</strong> and its sub-projects? You can unarchive them later.
            </>
          ),
          confirmLabel: 'Archive',
        });
        if (ok) run({ type: 'project_archive', args: { id: p.id } });
      },
    });
  }
  items.push({
    label: 'Delete',
    icon: 'trash',
    danger: true,
    onSelect: async () => {
      const ok = await confirmDialog({
        title: 'Delete project?',
        body: (
          <>
            <strong>{p.name}</strong> will be deleted with all its tasks and sub-projects.
          </>
        ),
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      run({ type: 'project_delete', args: { id: p.id } });
      if (opts.onCurrent) navigate({ name: 'inbox' }, { replace: true });
    },
  });
  return items;
}

/** Whether the current route shows project `id`. */
export function useOnProject(id: string): boolean {
  const { route } = useRoute();
  return route.name === 'project' && route.id === id;
}

export const inboxId = () => Object.values(state().projects).find((p) => p.isInbox)?.id ?? null;
