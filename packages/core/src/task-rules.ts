/** A task whose content starts with "* " has no checkbox and can never be completed. */
export function isUncompletable(content: string): boolean {
  return content.startsWith('* ');
}

/** Priority as the UI shows it: API priority 1 is "p1" (highest). */
export function priorityLabel(priority: 1 | 2 | 3 | 4): `p${1 | 2 | 3 | 4}` {
  return `p${priority}`;
}
