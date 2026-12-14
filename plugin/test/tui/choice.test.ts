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
