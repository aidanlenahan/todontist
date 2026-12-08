/** The buttons under the task name in Quick Add (Settings › Quick Add chooses which and their order). */
import type { IconName } from '../ui/icons.js';

export const QUICK_ADD_CHIPS = {
  date: { label: 'Date', icon: 'calendar' },
  deadline: { label: 'Deadline', icon: 'deadline' },
  priority: { label: 'Priority', icon: 'flag' },
  reminders: { label: 'Reminders', icon: 'alarm' },
  labels: { label: 'Labels', icon: 'label' },
  duration: { label: 'Duration', icon: 'hourglass' },
  attachment: { label: 'Attachment', icon: 'attach' },
} as const satisfies Record<string, { label: string; icon: IconName }>;

export type ChipId = keyof typeof QUICK_ADD_CHIPS;

export const chipOrder = (chips: string[]): ChipId[] =>
  chips.filter((c): c is ChipId => Object.hasOwn(QUICK_ADD_CHIPS, c));
