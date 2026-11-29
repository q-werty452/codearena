import { describe, expect, it } from "vitest";
import { applyPatch, diffText } from "./textPatch.ts";

const roundTrip = (a: string, b: string) => {
  const p = diffText(a, b);
  expect(applyPatch(a, p)).toBe(b);
  return p;
};

describe("показ файла кусочками", () => {
  it("вставка буквы — правка из одного символа", () => {
    const p = roundTrip("<p>Привет</p>", "<p>Привет!</p>");
    expect(p).toEqual({ at: 9, del: 0, ins: "!" });
  });
  it("удаление, замена, вставка в начало и в конец", () => {
    roundTrip("abcdef", "abef");
    roundTrip("abcdef", "abXYef");
    roundTrip("abc", "zabc");
    roundTrip("abc", "abcz");
    roundTrip("", "новый файл");
    roundTrip("всё удалили", "");
    roundTrip("same", "same");
  });
  it("повторяющиеся символы и эмодзи не ломаются", () => {
    roundTrip("aaaa", "aaaaa");
    roundTrip("<li></li>\n<li></li>", "<li></li>\n<li></li>\n<li></li>");
    roundTrip("ok 😀 ok", "ok 😁 ok");
    roundTrip("😀😀", "😀😁😀");
  });
  it("большой файл и правка в середине — маленькая правка", () => {
    const big = "<p>строка</p>\n".repeat(2000);
    const next = big.slice(0, 13000) + "<b>новое</b>" + big.slice(13000);
    const p = roundTrip(big, next);
    expect(p.ins.length).toBeLessThan(20);
    expect(JSON.stringify(p).length).toBeLessThan(80);
  });
  it("правка не к тому тексту — null (нужен файл целиком)", () => {
    expect(applyPatch("abc", { at: 2, del: 5, ins: "x" })).toBeNull();
  });
});
