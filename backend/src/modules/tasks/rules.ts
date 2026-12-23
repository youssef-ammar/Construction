import type { TaskStatus } from '@prisma/client';

export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  TODO: ['IN_PROGRESS', 'BLOCKED', 'CANCELLED'],
  IN_PROGRESS: ['TODO', 'BLOCKED', 'PENDING_REVIEW', 'CANCELLED'],
  BLOCKED: ['TODO', 'IN_PROGRESS', 'CANCELLED'],
  PENDING_REVIEW: ['IN_PROGRESS', 'APPROVED'],
  APPROVED: ['COMPLETED', 'IN_PROGRESS'],
  COMPLETED: ['IN_PROGRESS'],
  CANCELLED: ['TODO'],
};

export const DONE: readonly TaskStatus[] = ['APPROVED', 'COMPLETED'];
/** Work may not move forward into these while a prerequisite is unfinished. */
export const NEEDS_DEPENDENCIES: readonly TaskStatus[] = ['IN_PROGRESS', 'PENDING_REVIEW', 'APPROVED', 'COMPLETED'];

/** Would making `task` depend on `targets` close a loop? `edges` maps a task to what it depends on. */
export function createsCycle(task: string, targets: string[], edges: ReadonlyMap<string, readonly string[]>): boolean {
  const queue = [...targets];
  const seen = new Set<string>();
  while (queue.length) {
    const current = queue.pop()!;
    if (current === task) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    queue.push(...(edges.get(current) ?? []));
  }
  return false;
}
