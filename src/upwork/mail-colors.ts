/**
 * Colors in an email (PLAN.md §4 part E, 2026-12-19): the swap list (every color the email uses, change one and it
 * changes everywhere) and the readability check. Free: no AI.
 */

/** #rgb / #rrggbb / rgb(r, g, b) → #rrggbb (lower case); null: not a color. */
export function normalColor(value: string): string | null {
  const text = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/.exec(text);
  if (rgb) {
    const hex = rgb.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0'));
    return `#${hex.join('')}`;
  }
  return null;
}

const COLOR = /#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*[\d.]+\s*)?\)/gi;

/** Every color the HTML uses, the most used first. */
export function colorsIn(html: string): Array<{ color: string; count: number }> {
  const counts = new Map<string, number>();
  for (const match of html.matchAll(COLOR)) {
    const color = normalColor(match[0]);
    if (color) counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([color, count]) => ({ color, count }));
}

/** The HTML with each color in `map` (#rrggbb → #rrggbb) changed, whatever way it was written. */
export function recolor(html: string, map: Record<string, string>): string {
  const wanted = new Map<string, string>();
  for (const [from, to] of Object.entries(map)) {
    const a = normalColor(from);
    const b = normalColor(to);
    if (a && b && a !== b) wanted.set(a, b);
  }
  if (!wanted.size) return html;
  return html.replace(COLOR, (found) => wanted.get(normalColor(found) ?? '') ?? found);
}

const channel = (value: number) => {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function luminance(color: string): number {
  const hex = normalColor(color) ?? '#000000';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
}

/** The WCAG contrast ratio of two colors (1–21). */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
}
