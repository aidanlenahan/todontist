/** Toolbar for multi-selected tasks (X, Ctrl/Shift+click). */
import { useEffect } from 'react';
import { completeTasks, deleteTasks, duplicateTasks } from '../actions.js';
import { useData } from '../data.js';
import { clearSelection, pruneSelection, useSelection } from '../selection.js';
import { Icon, type IconName } from '../ui/icons.js';
import { openTaskPopover, type TaskPopoverKind } from './TaskMenu.js';

export function SelectionBar() {
  const sel = useSelection();
  const { state } = useData();
  useEffect(() => pruneSelection((id) => !!state.tasks[id] && !state.tasks[id]!.checked), [state.tasks]);
  if (!sel.selected.size) return null;
  const ids = [...sel.selected];
  const pop = (kind: TaskPopoverKind) => (e: { currentTarget: HTMLElement }) =>
    openTaskPopover(kind, e.currentTarget, ids);
  const btn = (icon: IconName, label: string, onClick: (e: { currentTarget: HTMLElement }) => void) => (
    <button type="button" className="selbar-btn" onClick={onClick} title={label} aria-label={label}>
      <Icon name={icon} size={17} />
      <span>{label}</span>
    </button>
  );
  return (
    <div className="selbar" role="toolbar" aria-label={`${ids.length} selected tasks`}>
      <span className="selbar-count">{ids.length} selected</span>
      {btn('done', 'Complete', () => {
        completeTasks(ids);
        clearSelection();
      })}
      {btn('calendar', 'Date', pop('schedule'))}
      {btn('move', 'Move', pop('move'))}
      {btn('flag', 'Priority', pop('priority'))}
      {btn('label', 'Labels', pop('labels'))}
      {btn('copy', 'Duplicate', () => duplicateTasks(ids))}
      {btn('dots', 'More', pop('menu'))}
      {btn('trash', 'Delete', async () => {
        if (await deleteTasks(ids)) clearSelection();
      })}
      <button
        type="button"
        className="icon-btn"
        aria-label="Clear selection"
        title="Clear (Esc)"
        onClick={clearSelection}
      >
        <Icon name="close" size={17} />
      </button>
    </div>
  );
}
