import { Component, computed, input } from '@angular/core';

/** A share of a whole as a circular gauge. Turns red past 100%. */
@Component({
  selector: 'app-ring',
  template: `
    <svg viewBox="0 0 120 120" aria-hidden="true">
      <defs><linearGradient id="ring-amber" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffc861" /><stop offset="1" stop-color="#ff6b3d" /></linearGradient></defs>
      <circle class="track" cx="60" cy="60" r="50" />
      <circle class="value" cx="60" cy="60" r="50" pathLength="100" [class.over]="value() > 100" [style.stroke-dasharray]="arc() + ' 100'" />
    </svg>
    <div class="gauge-text"><b dir="ltr">{{ shown() }}%</b><span>{{ label() }}</span></div>`,
  host: { class: 'gauge' },
})
export class Ring {
  readonly value = input.required<number>();
  readonly label = input('');
  readonly arc = computed(() => Math.max(0, Math.min(100, this.value())));
  readonly shown = computed(() => (this.value() > 0 && this.value() < 1 ? '<1' : String(Math.round(this.value()))));
}
