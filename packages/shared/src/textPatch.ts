/**
 * Показ файла учителя по кусочкам: вместо всего файла на каждое нажатие —
 * только изменённый участок (общее начало и конец отрезаем). Набор текста
 * меняет один участок, поэтому одной правки хватает.
 */
export interface TextPatch {
  /** С какого символа (UTF-16) заменить… */
  at: number;
  /** …сколько символов… */
  del: number;
  /** …на что. */
  ins: string;
}

/** Минимальная одна правка, превращающая prev в next. */
export function diffText(prev: string, next: string): TextPatch {
  let start = 0;
  const max = Math.min(prev.length, next.length);
  while (start < max && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  // Не резать суррогатную пару пополам (эмодзи и редкие символы).
  if (start > 0 && start < max && isLowSurrogate(prev.charCodeAt(start))) start--;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
    endPrev--;
    endNext--;
  }
  if (endPrev < prev.length && isLowSurrogate(prev.charCodeAt(endPrev))) {
    endPrev++;
    endNext++;
  }
  return { at: start, del: endPrev - start, ins: next.slice(start, endNext) };
}

/** Применить правку; null — правка не подходит к тексту (рассинхрон, нужен файл целиком). */
export function applyPatch(text: string, p: TextPatch): string | null {
  if (p.at < 0 || p.del < 0 || p.at + p.del > text.length) return null;
  return text.slice(0, p.at) + p.ins + text.slice(p.at + p.del);
}

function isLowSurrogate(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}
