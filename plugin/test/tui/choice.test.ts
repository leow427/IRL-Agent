import { expect, test } from "bun:test";
import { choiceKeyLayer, createChoice } from "../../src/tui/choice";

const signal = <T,>(v: T): [() => T, (n: T) => void] => [() => v, (n: T) => void (v = n)];
const text = { title: "T", lines: [], buttons: ["Yes", "No"] };

function setup() {
  const cleared: number[] = [];
  const chosen: number[] = [];
  const choice = createChoice({ createSignal: signal, clear: () => (cleared.push(1), choice.closed()) });
  const layer = choiceKeyLayer(choice);
  const key = (bind: string) => layer.commands!.find((c) => c.bind === bind)!.run();
  return { choice, layer, key, cleared, chosen };
}

test("a choice opens on its harmless button, moves with Tab and the arrows, and Enter chooses once", () => {
  const s = setup();
  const enabled = s.layer.enabled as () => boolean;
  expect(enabled()).toBe(false);
  s.choice.open({ text, initial: 1, choose: (i) => s.chosen.push(i) });
  expect(enabled()).toBe(true);
  expect(s.layer.mode).toBe("modal");
  expect(s.choice.selected()).toBe(1);
  s.key("tab");
  expect(s.choice.selected()).toBe(0);
  s.key("left");
  expect(s.choice.selected()).toBe(1);
  s.key("shift+tab");
  s.key("right");
  s.key("right");
  expect(s.choice.selected()).toBe(0);
  s.key("return");
  s.key("return");
  expect(s.chosen).toEqual([0]);
  expect(s.cleared).toHaveLength(1);
  expect(enabled()).toBe(false);
});

test("a choice the host closes, by Escape or another dialog, chooses nothing", () => {
  const s = setup();
  s.choice.open({ text, choose: (i) => s.chosen.push(i) });
  s.choice.closed();
  s.key("return");
  expect(s.chosen).toEqual([]);
  expect(s.cleared).toEqual([]);
});

test("the scroll keys move the attached area once each, and the button keys still work", () => {
  const s = setup();
  s.choice.open({ text, initial: 1, choose: (i) => s.chosen.push(i) });
  // A dialog with no scrolling area leaves the keys to the host.
  expect(s.key("down")).toBe(false);
  const moves: unknown[] = [];
  s.choice.attach({ isDestroyed: false, scrollBy: (d, unit) => void moves.push(["by", d, unit]), scrollTo: (p) => void moves.push(["to", p]) });
  // Each key is handled here, so it does not go on to the host's keys behind the dialog.
  for (const k of ["down", "up", "pagedown", "pageup", "home", "end"]) expect(s.key(k)).not.toBe(false);
  expect(moves).toEqual([
    ["by", 1, undefined],
    ["by", -1, undefined],
    ["by", 1, "viewport"],
    ["by", -1, "viewport"],
    ["to", 0],
    ["to", Number.POSITIVE_INFINITY],
  ]);
  s.key("right");
  expect(s.choice.selected()).toBe(0);
  s.key("return");
  expect(s.chosen).toEqual([0]);
  // The closed dialog's area is dropped.
  expect(s.key("down")).toBe(false);
  expect(moves).toHaveLength(6);
});

test("a dialog that replaces another, or whose area is gone, scrolls nothing", () => {
  const s = setup();
  const moves: unknown[] = [];
  const area = (isDestroyed: boolean) => ({ isDestroyed, scrollBy: (n: number) => void moves.push(n), scrollTo: (p: number) => void moves.push(p) });
  s.choice.open({ text, choose: () => {} });
  s.choice.attach(area(false));
  // The host closes the first dialog as the second opens, which draws no area.
  s.choice.closed();
  s.choice.open({ text, choose: () => {} });
  expect(s.key("down")).toBe(false);
  s.choice.attach(area(true));
  expect(s.key("down")).toBe(false);
  expect(moves).toEqual([]);
});
