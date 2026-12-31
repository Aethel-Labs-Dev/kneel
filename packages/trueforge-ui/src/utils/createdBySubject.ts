import type { Subject } from '../server/types.js';

/** Prefer display name; fall back to id when the host left the name empty. */
export function createdByLabel(subject: Subject): string {
  const label = subject.subjectDisplayName || subject.subjectId;
  return subject.subjectId === 'trueforge-default' && label === subject.subjectId ? 'Local user' : label;
}

export function hasCreatedBySubject(rows: readonly { createdBySubject?: Subject | undefined }[]): boolean {
  return rows.some(row => row.createdBySubject != null);
}
