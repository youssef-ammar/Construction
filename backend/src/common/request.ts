import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AccessContext } from '../access/access-context';

export interface Actor {
  id: string;
  companyId: string;
  sessionId: string;
  isPlatformAdmin: boolean;
  access: AccessContext;
}

export interface Client {
  ip: string | null;
  userAgent: string | null;
}

export type AppRequest = Request & { actor?: Actor; id?: string };

export const clientOf = (request: Request): Client => ({
  ip: request.ip ?? null,
  userAgent: request.get('user-agent')?.slice(0, 300) ?? null,
});

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<AppRequest>().actor;
  if (!actor) throw new Error('CurrentActor used on a route without authentication');
  return actor;
});

export const ClientInfo = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Client => clientOf(ctx.switchToHttp().getRequest<Request>()),
);
