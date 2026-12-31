import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsString, Matches, MaxLength } from 'class-validator';
import * as webpush from 'web-push';
import { Authenticated } from '../../access/decorators';
import { loadAccess } from '../../access/load-access';
import { CONFIG, Config } from '../../common/config';
import { Database } from '../../common/database/database';
import { addDays, fromDay, toDay, todayIn } from '../../common/dates';
import { fullName } from '../../common/lookups';
import { Actor, CurrentActor } from '../../common/request';
import { Message, Reminder, When, moneyMessage, reminderMessage } from './messages';

/** Only the push services of the browsers: the server must not be made to call any address it is given. */
export const PUSH_ENDPOINT = /^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)\//i;

export class SubscribeDto {
  @Matches(PUSH_ENDPOINT) @MaxLength(1000) endpoint: string;
  @IsString() @MaxLength(200) p256dh: string;
  @IsString() @MaxLength(100) auth: string;
}
export class UnsubscribeDto { @IsString() @MaxLength(1000) endpoint: string; }
export class NotifyPreferencesDto {
  @IsBoolean() traites: boolean;
  @IsBoolean() money: boolean;
}

/** From this hour, on the company's own clock, the day's reminder goes out. */
const MORNING = 8;
const EVERY = 10 * 60_000;

/** Money that has just moved, as far as a notification tells it. */
export interface Moved { direction: 'IN' | 'OUT'; amount: string; party?: string | null; projectId?: string | null }

export const hourIn = (timeZone: string, now: Date): number =>
  Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));

@Injectable()
export class PushService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Push');
  private timers: NodeJS.Timeout[] = [];
  /** Replaced in tests, which have no push service to talk to. */
  transport: typeof webpush.sendNotification = webpush.sendNotification;

  constructor(private readonly db: Database, @Inject(CONFIG) private readonly config: Config) {}

  onApplicationBootstrap(): void {
    if (!this.config.production) return;
    // A sleeping free server catches up as soon as something wakes it.
    const run = () => void this.remind().catch((e: unknown) => this.logger.error(`Reminders failed: ${String(e)}`));
    this.timers = [setTimeout(run, 10_000), setInterval(run, EVERY)];
    this.timers.forEach((t) => t.unref());
  }

  onModuleDestroy(): void {
    this.timers.forEach((t) => clearTimeout(t));
  }

  settings(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: actor.id } });
      return { publicKey: (await this.keys()).publicKey, traites: user.notifyTraites, money: user.notifyMoney };
    });
  }

  async subscribe(actor: Actor, dto: SubscribeDto): Promise<void> {
    // A phone notifies whoever signed in on it last, even from another company.
    await this.db.system((tx) => tx.pushSubscription.deleteMany({ where: { endpoint: dto.endpoint } }));
    await this.db.tenant(actor.companyId, (tx) => tx.pushSubscription.create({ data: { ...dto, companyId: actor.companyId, userId: actor.id } }));
  }

  async unsubscribe(actor: Actor, endpoint: string): Promise<void> {
    await this.db.tenant(actor.companyId, (tx) => tx.pushSubscription.deleteMany({ where: { endpoint, userId: actor.id } }));
  }

  async preferences(actor: Actor, dto: NotifyPreferencesDto): Promise<void> {
    await this.db.tenant(actor.companyId, (tx) => tx.user.update({ where: { id: actor.id }, data: { notifyTraites: dto.traites, notifyMoney: dto.money } }));
  }

  /**
   * Tells the owner that somebody else recorded money. Called after the money is saved; it never
   * waits for the push service and never fails the request.
   */
  money(actor: Actor, m: Moved): void {
    void this.tellOwner(actor, m).catch((e: unknown) => this.logger.error(`Money notification failed: ${String(e)}`));
  }

  async tellOwner(actor: Actor, m: Moved): Promise<void> {
    const found = await this.db.tenant(actor.companyId, async (tx) => ({
      currency: (await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } })).currency,
      by: fullName(await tx.user.findUniqueOrThrow({ where: { id: actor.id } })),
      project: m.projectId ? (await tx.project.findUnique({ where: { id: m.projectId }, select: { name: true } }))?.name : null,
      owners: await tx.user.findMany({
        where: { id: { not: actor.id }, status: 'ACTIVE', notifyMoney: true, roles: { some: { role: { key: 'company_owner' } } } },
        include: { pushSubscriptions: true },
      }),
    }));
    const amount = Number(m.amount).toFixed(3);
    const about = [m.party, found.project].filter(Boolean).join(' · ');
    for (const owner of found.owners) {
      await this.send(actor.companyId, owner.pushSubscriptions, moneyMessage(owner.language, { direction: m.direction, amount, by: found.by, about }, found.currency));
    }
  }

  /** One message each morning with the traites that need attention, once per company and day. */
  async remind(now = new Date()): Promise<void> {
    const companies = await this.db.system((tx) => tx.company.findMany({ select: { id: true, timezone: true, currency: true, remindedOn: true } }));
    for (const company of companies) {
      const today = todayIn(company.timezone, now);
      if (hourIn(company.timezone, now) < MORNING || toDay(company.remindedOn) === today) continue;
      await this.remindCompany(company.id, company.currency, today);
    }
  }

  private async remindCompany(companyId: string, currency: string, today: string): Promise<void> {
    const found = await this.db.tenant(companyId, async (tx) => {
      // Claimed first, so that two runs never send the same reminder.
      const { count } = await tx.company.updateMany({
        where: { id: companyId, OR: [{ remindedOn: null }, { remindedOn: { not: fromDay(today) } }] },
        data: { remindedOn: fromDay(today) },
      });
      if (!count) return null;
      const on = (days: number) => fromDay(addDays(today, days));
      const open = { voidedAt: null, settledOn: null };
      const [pay, receive, promised, users] = await Promise.all([
        // Late ones are said once, the day after.
        tx.moneyDue.findMany({ where: { ...open, direction: 'PAY', dueDate: { in: [on(-1), on(0), on(1), on(7)] } }, orderBy: { dueDate: 'asc' } }),
        tx.moneyDue.findMany({ where: { ...open, direction: 'RECEIVE', dueDate: on(0) } }),
        // A client's traite entered as revenue is a payment with a due date.
        tx.payment.findMany({ where: { voidedAt: null, direction: 'IN', method: 'TRAITE', dueDate: on(0) }, include: { project: { select: { name: true } } } }),
        tx.user.findMany({ where: { status: 'ACTIVE', notifyTraites: true, pushSubscriptions: { some: {} } }, include: { pushSubscriptions: true } }),
      ]);
      const when = (day: string): When => (day < today ? 'late' : day === today ? 'today' : day === addDays(today, 1) ? 'tomorrow' : 'week');
      const items: Reminder[] = [
        ...pay.map((d) => ({ when: when(toDay(d.dueDate)!), party: d.party, amount: d.amount.toFixed(3) })),
        ...receive.map((d) => ({ when: 'receive' as const, party: d.party, amount: d.amount.toFixed(3) })),
        ...promised.map((p) => ({ when: 'receive' as const, party: p.party ?? p.project?.name ?? '—', amount: p.amount.toFixed(3) })),
      ];
      const to = [];
      for (const user of items.length ? users : []) {
        const access = await loadAccess(tx, user.id);
        if (!access.can('payments.view')) continue;
        if (access.pages && !('treasury' in access.pages)) continue;
        to.push({ language: user.language, subscriptions: user.pushSubscriptions, amounts: !access.pages || access.pages.treasury === true });
      }
      return { items, to };
    });
    for (const user of found?.to ?? []) {
      await this.send(companyId, user.subscriptions, reminderMessage(user.language, found!.items, currency, user.amounts));
    }
  }

  private async send(companyId: string, subscriptions: { id: string; endpoint: string; p256dh: string; auth: string }[], message: Message): Promise<void> {
    if (!subscriptions.length) return;
    const keys = await this.keys();
    for (const s of subscriptions) {
      try {
        await this.transport({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(message), {
          vapidDetails: { subject: this.config.appUrl.startsWith('https:') ? this.config.appUrl : `mailto:${this.config.mailFrom}`, ...keys },
          TTL: 24 * 60 * 60,
          timeout: 10_000,
        });
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        // The phone withdrew: stop writing to it.
        if (status === 404 || status === 410) await this.db.tenant(companyId, (tx) => tx.pushSubscription.deleteMany({ where: { id: s.id } }));
        else this.logger.warn(`Notification not delivered (${status ?? String(e)})`);
      }
    }
  }

  private async keys(): Promise<{ publicKey: string; privateKey: string }> {
    return this.db.system(async (tx) => {
      // Two first requests may both arrive here; only one pair is kept.
      if (!(await tx.pushKey.count())) await tx.pushKey.createMany({ data: [{ id: 1, ...webpush.generateVAPIDKeys() }], skipDuplicates: true });
      const { publicKey, privateKey } = await tx.pushKey.findUniqueOrThrow({ where: { id: 1 } });
      return { publicKey, privateKey };
    });
  }
}

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Authenticated() @Get()
  settings(@CurrentActor() a: Actor) { return this.push.settings(a); }

  @Authenticated() @Post('subscribe') @HttpCode(204)
  subscribe(@CurrentActor() a: Actor, @Body() dto: SubscribeDto) { return this.push.subscribe(a, dto); }

  @Authenticated() @Post('unsubscribe') @HttpCode(204)
  unsubscribe(@CurrentActor() a: Actor, @Body() dto: UnsubscribeDto) { return this.push.unsubscribe(a, dto.endpoint); }

  @Authenticated() @Put('preferences') @HttpCode(204)
  preferences(@CurrentActor() a: Actor, @Body() dto: NotifyPreferencesDto) { return this.push.preferences(a, dto); }
}
