import type { ArtifactAccessGrant, ArtifactAccessSubject, Subject } from '../server/types.js';
import { createdByLabel } from '../utils/createdBySubject.js';

export type ArtifactShareOwner = {
  id: string;
  displayName: string;
};

export function isUserGrantFor(subjectId: string) {
  return (grant: ArtifactAccessGrant) => grant.subjectType === 'user' && grant.subjectId === subjectId;
}

export function ownerFromSubject(subject: Subject | undefined): ArtifactShareOwner | undefined {
  if (subject == null) return undefined;
  return { id: subject.subjectId, displayName: createdByLabel(subject) };
}

export function toUserSubjects({
  users,
  role,
}: {
  users: { id: string }[];
  role: ArtifactAccessSubject['role'];
}): ArtifactAccessSubject[] {
  return users.map(user => ({ subjectType: 'user', subjectId: user.id, role }));
}
