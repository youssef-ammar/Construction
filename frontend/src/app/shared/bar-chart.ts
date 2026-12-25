import { Component, ElementRef, OnDestroy, effect, inject, input, viewChild } from '@angular/core';
import { BarController, BarElement, CategoryScale, Chart, LinearScale, Tooltip } from 'chart.js';
import { LanguageService } from '../core/language.service';
import { ThemeService } from '../core/theme.service';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip);

/** One measure across categories: horizontal bars in a single hue, with a table for screen readers. */
@Component({
  selector: 'app-bar-chart',
  template: `
    <div [style.height.px]="labels().length * 34 + 40" class="relative"><canvas #canvas aria-hidden="true"></canvas></div>
    <table class="sr-only">
      <caption>{{ title() }}</caption>
      <tbody>@for (l of labels(); track $index) { <tr><th scope="row">{{ l }}</th><td>{{ values()[$index] }}{{ suffix() }}</td></tr> }</tbody>
    </table>`,
})
export class BarChart implements OnDestroy {
  readonly title = input.required<string>();
  readonly labels = input.required<string[]>();
  readonly values = input.required<number[]>();
  readonly max = input<number>();
  readonly suffix = input('');
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly theme = inject(ThemeService);
  private readonly language = inject(LanguageService);
  private chart?: Chart;

  constructor() {
    effect(() => {
      const dark = this.theme.dark();
      const rtl = this.language.current() === 'ar';
      const [ink, grid, bar, tip] = dark ? ['#9b9aa6', '#24262f', '#f59e2f', '#2a2c36'] : ['#66646d', '#eeebe4', '#d9720f', '#16171c'];
      const font = { family: "'Inter Variable', 'IBM Plex Sans Arabic', system-ui, sans-serif", size: 12 };
      this.chart?.destroy();
      this.chart = new Chart(this.canvas().nativeElement, {
        type: 'bar',
        data: { labels: this.labels(), datasets: [{ label: this.title(), data: this.values(), backgroundColor: bar, hoverBackgroundColor: bar, borderRadius: 8, borderSkipped: 'start', maxBarThickness: 18 }] },
        options: {
          indexAxis: 'y',
          maintainAspectRatio: false,
          animation: false,
          plugins: { tooltip: { rtl, backgroundColor: tip, padding: 10, cornerRadius: 8, displayColors: false, titleFont: font, bodyFont: font, callbacks: { label: (c) => `${c.parsed.x}${this.suffix()}` } } },
          scales: {
            x: { beginAtZero: true, max: this.max(), reverse: rtl, grid: { color: grid }, border: { display: false }, ticks: { color: ink, font, precision: 0 } },
            y: { position: rtl ? 'right' : 'left', grid: { display: false }, border: { display: false }, ticks: { color: ink, font } },
          },
        },
      });
    });
  }

  ngOnDestroy(): void {
    this.chart?.destroy();
  }
}
