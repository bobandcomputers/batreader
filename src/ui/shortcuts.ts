import { wrapText } from '../reader/layout.js';
import { truncVisual, visualWidth } from '../util/text.js';
import { padRow } from './overlay.js';
import { t } from './theme.js';

export type ShortcutGroup = [string, [string, string][]];

/** Count wrapped rows so paging reaches every shortcut on a narrow terminal. */
export function shortcutRows(groups: ShortcutGroup[], width: number): string[] {
  const keyWidth = Math.max(...groups.flatMap(([, keys]) => keys.map(([key]) => visualWidth(key)))) + 2;
  const stacked = width - keyWidth < 18;
  const indent = stacked ? 2 : keyWidth;
  const lines: string[] = [];
  for (const [group, keys] of groups) {
    if (lines.length) lines.push('');
    lines.push(t.label(truncVisual(group, width)));
    for (const [key, description] of keys) {
      if (stacked) lines.push(t.highlight(truncVisual(key, width)));
      wrapText(description, Math.max(2, width - indent)).forEach((line, i) => {
        const label = !stacked && i === 0 ? key : '';
        lines.push(t.highlight(padRow(label, indent)) + t.text(line));
      });
    }
  }
  return lines;
}
