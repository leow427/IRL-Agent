import { expect, test } from "bun:test";
import { createSignal } from "solid-js";
import type { CallResult, RpcOps } from "../../src/rpc-ops";
import { createSignInForm, signInKeyLayer } from "../../src/tui/sign-in-form";
import { SIGN_IN_UNDER_WAY } from "../../src/view/greeting";

function form(answer: (input: unknown) => CallResult<RpcOps["sign_in"]["output"]> = () => ({ ok: true, output: { display_name: "Person A", first_device: true } })) {
  const sent: unknown[] = [];
  const done: unknown[] = [];
  const opens: boolean[] = [];
  let release: () => void = () => {};
  let gate: Promise<void> | null = null;
  const f = createSignInForm({
    createSignal,
    submit: async (input) => {
      sent.push(input);
      if (gate) await gate;
      return answer(input);
    },
    done: (output, open) => void (done.push(output), opens.push(open)),
  });
  const hold = () => (gate = new Promise((r) => (release = r)));
  return { f, sent, done, opens, hold, release: () => release() };
}

test("D-51: Tab moves between the two inputs and Enter submits both, with the code only when one was typed", async () => {
  const { f, sent, done } = form();
  f.open();
  const layer = signInKeyLayer(f);
  const key = (bind: string) => layer.commands!.find((c) => c.bind === bind)!.run();
  expect(layer.mode).toBe("modal");
  expect((layer.enabled as () => boolean)()).toBe(true);
  expect(f.field()).toBe(0);
  key("tab");
  expect(f.field()).toBe(1);
  key("shift+tab");
  expect(f.field()).toBe(0);
  f.input(0, "0000000");
  f.input(1, "  ");
  // PA-112: Enter in the student ID line moves to the code line, and Enter there submits.
  await key("return");
  expect(sent).toEqual([]);
  expect(f.field()).toBe(1);
  await key("return");
  expect(sent).toEqual([{ student_id: "0000000" }]);
  expect(done).toEqual([{ display_name: "Person A", first_device: true }]);
  expect(f.isOpen()).toBe(false);
  expect((layer.enabled as () => boolean)()).toBe(false);
});

test("a refusal shows the service's own words and keeps the dialog open to try again", async () => {
  let n = 0;
  const { f, sent, done } = form(() => (n++ === 0 ? { ok: false, code: "enrollment_failed", message: "Enrollment failed." } : { ok: true, output: { display_name: "Person A", first_device: false } }));
  f.open();
  f.input(0, "0000000");
  f.input(1, "ABC123");
  await f.submit();
  expect(f.error()).toBe("Enrollment failed.");
  expect(f.isOpen()).toBe(true);
  await f.submit();
  expect(sent).toEqual([
    { student_id: "0000000", code: "ABC123" },
    { student_id: "0000000", code: "ABC123" },
  ]);
  expect(done.length).toBe(1);
  expect(f.error()).toBeNull();
});

test("an empty student ID or a second Enter while waiting sends nothing more, and reopening starts empty", async () => {
  const { f, sent, hold, release } = form();
  f.open();
  await f.submit();
  expect(sent).toEqual([]);
  f.input(0, "0000000");
  hold();
  const first = f.submit();
  await f.submit();
  release();
  await first;
  expect(sent.length).toBe(1);
  f.open();
  f.input(1, "ABC123");
  await f.submit();
  expect(sent.length).toBe(1);
  // Closed by Escape: the values are forgotten.
  f.closed();
  expect(f.isOpen()).toBe(false);
});

test("PA-112: Enter in the empty student ID line does nothing, and the input's own Enter after the layer's sends once", async () => {
  const { f, sent } = form();
  f.open();
  await f.enter(0);
  expect(f.field()).toBe(0);
  f.input(0, "0000000");
  // One Enter in the ID line, seen by the key layer and then by the input itself: it only moves.
  await f.enter(f.field());
  await f.enter(0);
  expect(f.field()).toBe(1);
  expect(sent).toEqual([]);
  f.input(1, "ABC123");
  await Promise.all([f.enter(f.field()), f.enter(1)]);
  expect(sent).toEqual([{ student_id: "0000000", code: "ABC123" }]);
});

test("PA-429: a sign-in that answers after its dialog closed says so, also once the dialog is open again", async () => {
  for (const again of [false, true]) {
    const { f, opens, hold, release } = form();
    f.open();
    f.input(0, "0000000");
    hold();
    const sending = f.submit();
    f.closed();
    if (again) f.open();
    release();
    await sending;
    expect(opens).toEqual([false]);
    expect(f.isOpen()).toBe(again);
  }
});

test("Enter in a form opened again says that the first try is under way, and shows its refusal", async () => {
  const { f, sent, hold, release } = form(() => ({ ok: false, code: "enrollment_failed", message: "Enrollment failed." }));
  f.open();
  f.input(0, "0000000");
  hold();
  const first = f.submit();
  f.closed();
  f.open();
  f.input(0, "0000001");
  await f.submit();
  // A second try beside the first could add two devices.
  expect(sent.length).toBe(1);
  expect(f.error()).toBe(SIGN_IN_UNDER_WAY);
  release();
  await first;
  expect(f.error()).toBe("Enrollment failed.");
  await f.submit();
  expect(sent).toEqual([{ student_id: "0000000" }, { student_id: "0000001" }]);
});
