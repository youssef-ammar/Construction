import { Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';

export interface Tower { id?: string; name: string; progress: number }

/** Stable pseudo-random number from a string, so a project always looks the same. */
const seed = (text: string) => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

const HALF = 30, DEPTH = 15, FLOOR = 12, GROUND = 196;
const points = (...p: number[][]) => p.map((xy) => xy.join(',')).join(' ');

/** Isometric geometry of one floor, or of a whole volume, standing on `base`. */
function block(cx: number, base: number, height: number, half = HALF, depth = DEPTH) {
  const top = base - height;
  return {
    left: points([cx - half, base - depth], [cx, base], [cx, top], [cx - half, top - depth]),
    right: points([cx, base], [cx + half, base - depth], [cx + half, top - depth], [cx, top]),
    roof: points([cx, top], [cx + half, top - depth], [cx, top - depth * 2], [cx - half, top - depth]),
  };
}

/** Each project is a building filled to its real progress: solid is built, dashed is still to do. */
@Component({
  selector: 'app-skyline',
  imports: [RouterLink],
  template: `
    <ul class="skyline">
      @for (t of models(); track $index) {
        <li>
          <svg viewBox="0 0 100 210" aria-hidden="true">
            <polygon class="plot" [attr.points]="plot" />
            @if (t.ghost; as g) {
              <g class="ghost"><polygon [attr.points]="g.left" /><polygon [attr.points]="g.right" /><polygon [attr.points]="g.roof" /></g>
            }
            @for (f of t.floors; track $index) {
              <g class="floor" [style.--i]="$index">
                <polygon class="l" [attr.points]="f.block.left" /><polygon class="r" [attr.points]="f.block.right" />
                <path class="win" [attr.d]="f.windows" />
                @if ($last) { <polygon class="t" [attr.points]="f.block.roof" /> }
              </g>
            }
            @if (t.crane !== null) {
              <g class="crane" [style.--i]="t.floors.length">
                <path [attr.d]="'M50 ' + t.crane + 'v-34 M36 ' + (t.crane - 34) + 'h56 M50 ' + (t.crane - 44) + 'L88 ' + (t.crane - 34) + ' M50 ' + (t.crane - 44) + 'v10'" />
                <g class="hook"><path [attr.d]="'M80 ' + (t.crane - 34) + 'v16'" /><rect x="76" [attr.y]="t.crane - 18" width="8" height="6" /></g>
              </g>
            }
          </svg>
          @if (captions()) {
            @if (t.id) {
              <a class="caption" [routerLink]="['/projects', t.id, 'plan']"><b dir="ltr">{{ t.progress }}%</b><span>{{ t.name }}</span></a>
            }
          }
        </li>
      }
    </ul>`,
})
export class Skyline {
  readonly towers = input.required<Tower[]>();
  readonly captions = input(true);
  readonly plot = points([50, GROUND + 9], [94, GROUND - 13], [50, GROUND - 35], [6, GROUND - 13]);

  readonly models = computed(() =>
    this.towers().map((t) => {
      const total = 7 + (seed(t.name) % 5);
      const built = t.progress > 0 ? Math.max(1, Math.round((total * Math.min(t.progress, 100)) / 100)) : 0;
      const floors = Array.from({ length: built }, (_, i) => {
        const y = GROUND - i * FLOOR;
        return {
          block: block(50, y, FLOOR - 1),
          windows: `M${50 - 24} ${y - 16}l8 4 M${50 - 12} ${y - 10}l8 4 M${50 + 4} ${y - 6}l8 -4 M${50 + 16} ${y - 12}l8 -4`,
        };
      });
      const top = GROUND - built * FLOOR;
      return {
        ...t, floors,
        ghost: built < total ? block(50, top, (total - built) * FLOOR) : null,
        crane: built < total ? top - DEPTH : null,
      };
    }),
  );
}

/** Decorative cover for a project card: a small district drawn from the project's reference. */
@Component({
  selector: 'app-project-art',
  template: `
    <svg [attr.viewBox]="'0 0 ' + art().width + ' ' + art().height" preserveAspectRatio="xMidYMax slice" aria-hidden="true" [style.--h]="art().hue">
      <rect class="sky" [attr.width]="art().width" [attr.height]="art().height" />
      <circle class="sun" [attr.cx]="art().sun" cy="34" r="18" />
      <path class="grid" [attr.d]="art().grid" />
      @for (b of art().buildings; track $index) {
        <polygon class="l" [attr.points]="b.left" /><polygon class="r" [attr.points]="b.right" /><polygon class="t" [attr.points]="b.roof" />
      }
    </svg>`,
  host: { class: 'art' },
})
export class ProjectArt {
  readonly seed = input.required<string>();
  /** A panorama for the project's banner; otherwise the compact card cover. */
  readonly wide = input(false);
  readonly art = computed(() => {
    let n = seed(this.seed()) || 1;
    const next = (max: number) => (n = (n * 48271) % 2147483647) % max;
    const hue = [28, 14, 200, 162, 258, 340][next(6)];
    const [width, height, count] = this.wide() ? [1100, 230, 17] : [320, 120, 5];
    const sun = 40 + next(width - 80);
    const buildings = Array.from({ length: count }, (_, i) =>
      block(58 + i * ((width - 100) / (count - 0.5)) + next(14) - 7, height - 8 + (i % 2) * 8, 24 + next(i % 3 === 2 ? 66 : 48), 17 + next(8), 10));
    const grid = Array.from({ length: Math.ceil(width / 80) + 3 }, (_, i) => `M${(i - 1) * 80} ${height}l120 -60M${(i - 1) * 80} ${height}l-120 -60`).join('');
    return { hue, sun, width, height, grid, buildings };
  });
}
