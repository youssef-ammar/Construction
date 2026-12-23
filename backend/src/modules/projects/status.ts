import type { ProjectStatusValue } from './dto';

/** Allowed project status changes. COMPLETED and CANCELLED can only be reopened deliberately. */
export const TRANSITIONS: Record<ProjectStatusValue, readonly ProjectStatusValue[]> = {
  PLANNING: ['PENDING_APPROVAL', 'CANCELLED'],
  PENDING_APPROVAL: ['PLANNING', 'ACTIVE', 'CANCELLED'],
  ACTIVE: ['ON_HOLD', 'DELAYED', 'COMPLETED', 'CANCELLED'],
  ON_HOLD: ['ACTIVE', 'CANCELLED'],
  DELAYED: ['ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'],
  COMPLETED: ['ACTIVE'],
  CANCELLED: ['PLANNING'],
};

/** Leaving PENDING_APPROVAL for ACTIVE is an approval, not an ordinary edit. */
export const isApproval = (from: ProjectStatusValue, to: ProjectStatusValue): boolean =>
  from === 'PENDING_APPROVAL' && to === 'ACTIVE';
