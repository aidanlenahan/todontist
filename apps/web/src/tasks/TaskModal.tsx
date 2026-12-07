/** Task detail as a modal over the current view (route /app/task/:id). */
import { useData } from '../data.js';
import { renderBlock } from '../markdown.js';
import { closeTask } from '../router.js';
import { Modal } from '../ui/dialog.js';
import { EmptyState } from '../ui/empty.js';
import { Icon } from '../ui/icons.js';
import { ProjectCrumb, TaskCheckbox, TaskContent } from './TaskRow.js';

export function TaskModal({ id }: { id: string }) {
  const { state, synced } = useData();
  const task = state.tasks[id];
  return (
    <Modal label={task ? 'Task' : 'Task not found'} onClose={() => closeTask()} className="task-modal">
      <div className="task-modal-head">
        {task && <ProjectCrumb task={task} />}
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => closeTask()}>
          <Icon name="close" />
        </button>
      </div>
      {!task ? (
        synced ? (
          <EmptyState art="search" title="This task doesn’t exist">
            It may have been deleted or completed.
          </EmptyState>
        ) : (
          <p className="muted">Loading…</p>
        )
      ) : (
        <div className="task-detail-body">
          <div className="detail-title">
            <TaskCheckbox task={task} />
            <h2>
              <TaskContent task={task} />
            </h2>
          </div>
          {task.description && (
            <div className="markdown" dangerouslySetInnerHTML={{ __html: renderBlock(task.description) }} />
          )}
        </div>
      )}
    </Modal>
  );
}
