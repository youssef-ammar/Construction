import { Component, inject, signal } from '@angular/core';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { AuthService } from '../core/auth.service';
import { NotifyService } from '../core/notify.service';
import { PushService, PushSettings, PushState } from '../core/push.service';
import { UI } from '../shared/material';

/** The card of the profile where a user asks to be notified. */
@Component({
  selector: 'app-notifications',
  imports: [...UI, MatSlideToggleModule],
  template: `
    <mat-card appearance="outlined" class="h-full p-5">
      <h2 class="section">{{ 'push.title' | translate }}</h2>
      @if (state(); as s) {
        <p class="muted">{{ 'push.state.' + s | translate }}</p>
        @if (s === 'off') { <button mat-flat-button type="button" [disabled]="busy() || !settings()" (click)="enable()"><mat-icon>notifications_active</mat-icon>{{ 'push.enable' | translate }}</button> }
        @if (s === 'on') { <button mat-stroked-button type="button" [disabled]="busy()" (click)="disable()"><mat-icon>notifications_off</mat-icon>{{ 'push.disable' | translate }}</button> }
      }
      @if (settings(); as p) {
        <div class="mt-4 flex flex-col gap-3">
          @if (traites) { <mat-slide-toggle [checked]="p.traites" (change)="choose($event.checked, p.money)">{{ 'push.traites' | translate }}</mat-slide-toggle> }
          @if (owner) { <mat-slide-toggle [checked]="p.money" (change)="choose(p.traites, $event.checked)">{{ 'push.money' | translate }}</mat-slide-toggle> }
        </div>
      }
    </mat-card>`,
})
export class Notifications {
  private readonly push = inject(PushService);
  private readonly notify = inject(NotifyService);
  private readonly auth = inject(AuthService);
  /** Only what this user can be sent is offered. */
  readonly traites = this.auth.can('payments.view') && this.auth.opens('treasury');
  readonly owner = !!this.auth.me()?.isOwner;

  readonly state = signal<PushState | null>(null);
  readonly settings = signal<PushSettings | null>(null);
  readonly busy = signal(false);

  constructor() {
    void this.run(async () => {
      this.state.set(await this.push.state());
      this.settings.set(await this.push.settings());
    });
  }

  enable(): Promise<void> {
    return this.run(async () => this.state.set(await this.push.enable(this.settings()!.publicKey)));
  }

  disable(): Promise<void> {
    return this.run(async () => {
      await this.push.disable();
      this.state.set('off');
    });
  }

  choose(traites: boolean, money: boolean): Promise<void> {
    return this.run(async () => {
      await this.push.preferences(traites, money);
      this.settings.update((s) => s && { ...s, traites, money });
    });
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    try {
      await work();
    } catch (e) {
      this.notify.error(e);
    } finally {
      this.busy.set(false);
    }
  }
}
