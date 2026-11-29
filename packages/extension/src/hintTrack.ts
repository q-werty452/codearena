/**
 * Подсказка учителя привязана к строке ученика вместе с её текстом (anchor).
 * Ученик правит файл — строки сдвигаются: ищем тот же текст поблизости.
 * Если саму строку изменили — подсказка выполнена и пропадает.
 */
export interface TrackedHint {
  /** Номер строки с 0. */
  line: number;
  /** Текст строки в момент подсказки. */
  anchor: string;
  text: string;
  /** «Предложить исправление»: какой строка была у учителя и какой должна стать. */
  fix?: { was: string; now: string };
}

/** Строка для исправления: сначала там, куда указал учитель, иначе ближайшая с тем же текстом. */
export function findFixLine(lines: string[], line: number, was: string): number {
  const want = was.trim();
  if (lines[line]?.trim() === want) return line;
  for (let d = 1; d <= 60; d++) {
    if (lines[line - d]?.trim() === want) return line - d;
    if (lines[line + d]?.trim() === want) return line + d;
  }
  return -1;
}

const NEAR = 60;

export function relocateHints(hints: TrackedHint[], lines: string[]): TrackedHint[] {
  const out: TrackedHint[] = [];
  for (const h of hints) {
    if (lines[h.line] === h.anchor) {
      out.push(h);
      continue;
    }
    let found = -1;
    for (let d = 1; d <= NEAR && found < 0; d++) {
      if (lines[h.line - d] === h.anchor) found = h.line - d;
      else if (lines[h.line + d] === h.anchor) found = h.line + d;
    }
    if (found >= 0) out.push({ ...h, line: found });
  }
  return out;
}
