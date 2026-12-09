/**
 * How action buttons fit their labels. A label is never cut ("…") and never shrunk. A row of buttons is laid out by what each
 * label needs (so "Cancel" can be narrower than "Report issue"), then:
 *   1. all buttons fit side by side, with their icons      -> one row
 *   2. they fit side by side once the icons are dropped    -> one row, no icons
 *   3. they still do not fit                               -> stacked, one full-width button per line
 * A single button (or a stacked one) drops its icon when that makes the label fit on one line; a label that is wider than the
 * whole button even then (a very long branch name at the largest system font) wraps onto a second line. Wrapping is the last
 * resort, cutting never happens. Widths come from the app's button font itself (Inter Bold), so the choice is the same on
 * Android, iOS and web.
 */

/** Label size of ManagerActionButton. */
export const BUTTON_FONT_SIZE = 15;
/**
 * Button labels follow the system font size up to 2x (Android's largest setting is 2.0 on Android 14+; iOS accessibility sizes
 * go beyond). The layout makes room (narrower neighbours, no icons, stacking) instead of shrinking the text.
 */
export const BUTTON_MAX_FONT_SCALE = 2;
/** ManagerActionButton: 16 on each side. */
export const BUTTON_HORIZONTAL_PADDING = 32;
/** An 18px icon and the 8px gap after it. */
export const BUTTON_ICON_SPACE = 26;
/** A few px of slack so a label that just fits is never cut by rounding on a device. */
const SAFETY = 6;

/**
 * Advance widths of Inter Bold in thousandths of an em, read from node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf
 * (tests/button_layout.mjs checks them against the font file). Kerning is ignored, so measured widths are a little high (safe).
 */
const INTER_BOLD_ADVANCE: Record<string, number> = {
  ' ': 237, '!': 338, '"': 552, '#': 649, $: 655, '%': 1016, '&': 672, "'": 339, '(': 377, ')': 377, '*': 559, '+': 679,
  ',': 334, '-': 468, '.': 334, '/': 388, '0': 674, '1': 431, '2': 630, '3': 646, '4': 676, '5': 622, '6': 649, '7': 582,
  '8': 651, '9': 649, ':': 334, ';': 343, '<': 679, '=': 679, '>': 679, '?': 560, '@': 1016, A: 747, B: 662, C: 740, D: 722,
  E: 607, F: 587, G: 750, H: 747, I: 281, J: 584, K: 719, L: 565, M: 932, N: 762, O: 771, P: 648, Q: 777, R: 657, S: 655,
  T: 667, U: 732, V: 747, W: 1038, X: 738, Y: 731, Z: 664, '[': 377, '\\': 388, ']': 377, '^': 487, _: 476, '`': 365, a: 581,
  b: 630, c: 588, d: 630, e: 596, f: 398, g: 632, h: 623, i: 271, j: 271, k: 580, l: 271, m: 913, n: 623, o: 613, p: 630,
  q: 630, r: 407, s: 560, t: 366, u: 623, v: 600, w: 850, x: 580, y: 602, z: 573, '{': 469, '|': 372, '}': 469, '~': 679,
  '₱': 715, '·': 334, '…': 1002, '’': 311, '‘': 311, '–': 500, '—': 1000, '×': 679, '“': 540, '”': 532,
};
/** A character not in the table counts as wide as "M" (never too narrow). */
const UNKNOWN_ADVANCE = 932;

/** Width in dp of a button label at the given system font scale (capped like the label itself). */
export function buttonLabelWidth(label: string, fontScale = 1): number {
  let units = 0;
  for (const ch of label) units += INTER_BOLD_ADVANCE[ch] ?? UNKNOWN_ADVANCE;
  return (units / 1000) * BUTTON_FONT_SIZE * Math.min(Math.max(fontScale, 1), BUTTON_MAX_FONT_SCALE);
}

/**
 * A button whose label is not ManagerActionButton's (AppButton: 16px system bold, 1px border). `fontFactor` is a safe upper
 * bound for the system font against Inter Bold (Roboto / San Francisco bold are not wider than 1.08x Inter Bold).
 */
export type ButtonMetrics = { fontSize: number; fontFactor: number; padding: number };
export const MANAGER_BUTTON_METRICS: ButtonMetrics = { fontSize: BUTTON_FONT_SIZE, fontFactor: 1, padding: BUTTON_HORIZONTAL_PADDING };

/** The narrowest a button can be and still show its label on one line. */
export function buttonMinWidth(
  label: string,
  options: { icon?: boolean; fontScale?: number; metrics?: ButtonMetrics } = {},
): number {
  const metrics = options.metrics ?? MANAGER_BUTTON_METRICS;
  const text = buttonLabelWidth(label, options.fontScale) * (metrics.fontSize / BUTTON_FONT_SIZE) * metrics.fontFactor;
  return Math.ceil(text + metrics.padding + (options.icon ? BUTTON_ICON_SPACE : 0) + SAFETY);
}

/**
 * How one button shows its label in the width it has: with its icon on one line, or without the icon on one line, or (the label
 * alone is wider than the button) wrapped. Never "…" and never smaller text.
 */
export function fitButtonLabel(
  label: string,
  width: number,
  options: { icon?: boolean; fontScale?: number; metrics?: ButtonMetrics } = {},
): { showIcon: boolean; singleLine: boolean } {
  if (options.icon && buttonMinWidth(label, { ...options, icon: true }) <= width) return { showIcon: true, singleLine: true };
  if (buttonMinWidth(label, { ...options, icon: false }) <= width) return { showIcon: false, singleLine: true };
  return { showIcon: false, singleLine: false };
}

export type ButtonRowPlan = {
  mode: 'row' | 'stack';
  /** True when the icons were dropped so the row fits. */
  dropIcons: boolean;
  /** Each button's starting width in a row (the rest of the row is shared out). Empty when stacked. */
  basis: number[];
  /** False when a label is wider than the whole row even stacked and without its icon: that button wraps (never "…"). */
  fits: boolean;
};

export function planButtonRow({
  width,
  gap = 10,
  fontScale = 1,
  buttons,
}: {
  width: number;
  gap?: number;
  fontScale?: number;
  buttons: Array<{ label: string; icon?: boolean; metrics?: ButtonMetrics }>;
}): ButtonRowPlan {
  const gaps = gap * Math.max(0, buttons.length - 1);
  const withIcons = buttons.map((button) => buttonMinWidth(button.label, { icon: button.icon, fontScale, metrics: button.metrics }));
  if (withIcons.reduce((sum, w) => sum + w, 0) + gaps <= width) {
    return { mode: 'row', dropIcons: false, basis: withIcons, fits: true };
  }
  const noIcons = buttons.map((button) => buttonMinWidth(button.label, { fontScale, metrics: button.metrics }));
  if (buttons.some((button) => button.icon) && noIcons.reduce((sum, w) => sum + w, 0) + gaps <= width) {
    return { mode: 'row', dropIcons: true, basis: noIcons, fits: true };
  }
  // stacked: every button is full width; each one keeps its icon unless its own label needs that room (fitButtonLabel)
  return { mode: 'stack', dropIcons: false, basis: [], fits: noIcons.every((w) => w <= width) };
}
