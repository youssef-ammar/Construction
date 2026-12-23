import { SetMetadata } from '@nestjs/common';
import type { Permission } from './catalog';

export type Rule =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'platform' }
  | { kind: 'company'; permission: Permission }
  | { kind: 'project'; permission: Permission; param: string };

export const RULE = 'access:rule';
const rule = (value: Rule) => SetMetadata(RULE, value);

export const Public = () => rule({ kind: 'public' });
export const Authenticated = () => rule({ kind: 'authenticated' });
export const PlatformAdmin = () => rule({ kind: 'platform' });
export const RequirePermission = (permission: Permission) => rule({ kind: 'company', permission });
/** Checked against the project id in the route parameter `param`. */
export const ProjectPermission = (permission: Permission, param = 'id') => rule({ kind: 'project', permission, param });
