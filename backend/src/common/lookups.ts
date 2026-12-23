import type { Project } from '@prisma/client';
import type { Tx } from './database/database';
import { todayIn } from './dates';
import { conflict, notFound } from './errors';

export const fullName = (p: { firstName: string; lastName: string }): string => `${p.firstName} ${p.lastName}`;

export async function companyToday(tx: Tx, companyId: string): Promise<string> {
  return todayIn((await tx.company.findUniqueOrThrow({ where: { id: companyId } })).timezone);
}

/** Every write under a project goes through this: archived projects are read-only. */
export async function writableProject(tx: Tx, projectId: string): Promise<Project> {
  const project = await tx.project.findUnique({ where: { id: projectId } });
  if (!project) throw notFound();
  if (project.archivedAt) throw conflict('ARCHIVED', 'Restore the project before editing it');
  return project;
}
