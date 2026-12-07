/** Quick Add (Q, the + button, the mobile FAB). */
import { run, state } from '../actions.js';
import { useData } from '../data.js';
import { colorHex } from '../format.js';
import { Modal } from '../ui/dialog.js';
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
        placeholder="e.g. Water the plants every sat 9am #Home p2"
        footerStart={<Place defaults={quickAdd.defaults} />}
        onCancel={closeQuickAdd}
        onSubmit={({ parsed, description }) => {
          const r = addCommands(parsed, state(), { defaults: quickAdd.defaults, description });
          if (r) run(r.commands, { toast: 'Task added' });
          closeQuickAdd();
        }}
        onPasteLines={(lines) => {
          addLines(lines, quickAdd.defaults);
          closeQuickAdd();
        }}
      />
    </Modal>
  );
}

export function addLines(lines: string[], defaults?: QuickAddDefaults): void {
  const s = state();
  const cmds = lines.flatMap((line) => addCommands(parseInput(line, s), s, { defaults })?.commands ?? []);
  run(cmds, { toast: `${lines.length} tasks added` });
}

function Place({ defaults }: { defaults?: QuickAddDefaults }) {
  const { state: s } = useData();
  const p = defaults?.projectId
    ? s.projects[defaults.projectId]
    : Object.values(s.projects).find((x) => x.isInbox);
  if (!p) return null;
  const sec = defaults?.sectionId ? s.sections[defaults.sectionId] : null;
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
