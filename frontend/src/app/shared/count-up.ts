import { Directive, ElementRef, OnDestroy, effect, inject, input } from '@angular/core';

/** Counts a whole number up to its value. Without motion, the value is simply written. */
@Directive({ selector: '[appCountUp]' })
export class CountUp implements OnDestroy {
  readonly appCountUp = input.required<number>();
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private frame = 0;

  constructor() {
    effect(() => {
      const target = this.appCountUp();
      cancelAnimationFrame(this.frame);
      const still = !target || document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== false;
      this.element.textContent = String(still ? target : 0);
      if (still) return;
      const started = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - started) / 900));
        this.element.textContent = String(Math.round(target * (1 - (1 - t) ** 3)));
        if (t < 1) this.frame = requestAnimationFrame(step);
      };
      this.frame = requestAnimationFrame(step);
    });
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.frame);
  }
}
