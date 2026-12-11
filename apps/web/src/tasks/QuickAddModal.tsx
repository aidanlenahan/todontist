/** Quick Add (Q, the + button, the mobile FAB). */
import type { NewCommand } from '@todontist/client';
import type { QuickAddResult } from '@todontist/core';
import { run, state } from '../actions.js';
import { useData } from '../data.js';
import { colorHex } from '../format.js';
import { uploadFile } from '../api.js';
import { Modal } from '../ui/dialog.js';
import { dismissToast, showToast } from '../ui/toast.js';
import { Icon } from '../ui/icons.js';
import { closeQuickAdd, useUi, type QuickAddDefaults } from '../ui-state.js';
import { addCommands, parseInput } from './add.js';
import { TaskEditor } from './TaskEditor.js';

export function QuickAddModal() {
  const { quickAdd } = useUi();
  if (!quickAdd.open) return null;
  return (
    <Modal label="Quick add" onClose={closeQuickAdd} className="quick-add-modal">
      <TaskEditor
        defaults={quickAdd.defaults}
        initialText={quickAdd.defaults?.text}
        initialDescription={quickAdd.defaults?.description}
        placeholder="e.g. Water the plants every sat 9am #Home p2"
        footerStart={(parsed) => <Place defaults={quickAdd.defaults} parsed={parsed} />}
        onCancel={closeQuickAdd}
        allowAttachments
        onSubmit={({ parsed, description, files }) => {
          const r = addCommands(parsed, state(), { defaults: quickAdd.defaults, description });
          if (r && files.length) void addWithFiles(r.commands, r.taskId, files);
          else if (r) run(r.commands, { toast: 'Task added' });
          closeQuickAdd();
        }}
        onPasteLines={(lines) => {
          addLines(lines, quickAdd.defaults);
          closeQuickAdd();
        }}
        onPasteFiles={(files) => {
          void addFileTasks(files, quickAdd.defaults);
          closeQuickAdd();
        }}
      />
    </Modal>
  );
}

/** Uploads the files, then adds the task with one comment per file (all at once, so it can be undone). */
async function addWithFiles(commands: NewCommand[], taskId: string, files: File[]): Promise<void> {
  const id = showToast({
    message: `Uploading ${files.length > 1 ? `${files.length} files` : files[0]!.name}…`,
    timeout: 0,
  });
  try {
    const uploaded = [];
    for (const f of files) uploaded.push(await uploadFile(f));
    run(
      [
        ...commands,
        ...uploaded.map((attachment): NewCommand => ({
          type: 'comment_add',
          args: { taskId, content: '', attachment },
        })),
      ],
      { toast: 'Task added' },
    );
  } catch (e) {
    // Don't lose the task: add it without the files.
    run(commands, { toast: false });
    showToast({ message: `Task added, but the upload failed: ${(e as Error).message}`, tone: 'error' });
  } finally {
    dismissToast(id);
  }
}

/** One task per pasted file, named after the file, with the file attached as a comment. */
export async function addFileTasks(files: File[], defaults?: QuickAddDefaults): Promise<void> {
  const id = showToast({
    message: `Uploading ${files.length > 1 ? `${files.length} files` : files[0]!.name}…`,
    timeout: 0,
  });
  try {
    for (const f of files) {
      const attachment = await uploadFile(f);
      const s = state();
      const r = addCommands(parseInput(f.name, s, [{ start: 0, end: f.name.length }]), s, { defaults });
      if (!r) continue;
      run([...r.commands, { type: 'comment_add', args: { taskId: r.taskId, content: '', attachment } }], {
        toast: 'Task added with attachment',
      });
    }
  } catch (e) {
    showToast({ message: `Upload failed: ${(e as Error).message}`, tone: 'error' });
  } finally {
    dismissToast(id);
  }
}

export function addLines(lines: string[], defaults?: QuickAddDefaults): void {
  const s = state();
  const cmds = lines.flatMap((line) => addCommands(parseInput(line, s), s, { defaults })?.commands ?? []);
  run(cmds, { toast: `${lines.length} tasks added` });
}

function Place({ defaults, parsed }: { defaults?: QuickAddDefaults; parsed?: QuickAddResult }) {
  const { state: s } = useData();
  // A typed #Project (or /Section) wins over where Quick Add was opened.
  const typed = parsed?.project;
  if (typed && !typed.id) {
    return (
      <span className="editor-place">
        <span className="dot" />
        {typed.name} (new)
      </span>
    );
  }
  const p = typed?.id
    ? s.projects[typed.id]
    : defaults?.projectId
      ? s.projects[defaults.projectId]
      : Object.values(s.projects).find((x) => x.isInbox);
  if (!p) return null;
  const typedSection = parsed?.section?.id ? s.sections[parsed.section.id] : null;
  const sec = typedSection ?? (!typed && defaults?.sectionId ? s.sections[defaults.sectionId] : null);
  return (
    <span className="editor-place">
      {p.isInbox ? (
        <Icon name="inbox" size={15} />
      ) : (
        <span className="dot" style={{ background: colorHex(p.color) }} />
      )}
      {p.isInbox ? 'Inbox' : p.name}
      {sec && ` / ${sec.name}`}
    </span>
  );
}
