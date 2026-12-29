import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { CONFIG, Config } from '../config';

export type Tx = Prisma.TransactionClient;

/** The only way to reach the database. Every unit of work is a transaction with a tenant context. */
@Injectable()
export class Database implements OnModuleDestroy {
  private readonly client: PrismaClient;

  constructor(@Inject(CONFIG) config: Config) {
    this.client = new PrismaClient({ datasourceUrl: config.databaseUrl });
  }

  /** Row-level security restricts everything inside `work` to one company. */
  tenant<T>(companyId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.company_id', ${companyId}, true)`;
      return work(tx);
    });
  }

  /** Cross-tenant access. Only for login, token refresh, password reset, platform admin and seeding. */
  system<T>(work: (tx: Tx) => Promise<T>, timeout?: number): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass', 'on', true)`;
      return work(tx);
    }, timeout ? { timeout } : undefined);
  }

  async ping(): Promise<void> {
    await this.client.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
