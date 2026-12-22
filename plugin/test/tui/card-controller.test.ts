import { expect, test } from "bun:test";
import { createCardController } from "../../src/tui/card-controller";
import type { CardId as CardKind } from "../../src/tui/card-keys";

/** A controller over a fake dialog: `hostClose` closes it as the host's own Escape does, and `runLater` runs timers. */
function setup() {
  let wanted: CardKind | null = null;
  let dialog: { kind: CardKind; onClose: () => void } | null = null;
  let mayOpen = true;
  const timers: Array<() => void> = [];
  const shows: CardKind[] = [];
  const c = createCardController(
    {
      show: (kind, onClose) => {
        shows.push(kind);
        dialog = { kind, onClose };
      },
      clear: () => {
        const d = dialog;
        dialog = null;
        d?.onClose();
      },
      mayOpen: () => mayOpen,
      later: (fn) => void timers.push(fn),
    },
    () => wanted,
  );
  const want = (k: CardKind | null) => {
    wanted = k;
    c.update(k);
  };
  const hostClose = () => {
    const d = dialog;
    dialog = null;
    d?.onClose();
  };
  const runLater = () => {
    for (const fn of timers.splice(0)) fn();
  };
  return { c, want, hostClose, runLater, allow: (v: boolean) => void (mayOpen = v), shows, dialog: () => dialog?.kind ?? null };
}

test("a card the host closes that needs an answer comes back, and a dismissable one does not", () => {
  const s = setup();
  s.want("still_there");
  expect(s.dialog()).toBe("still_there");
  s.hostClose();
  expect(s.dialog()).toBeNull();
  s.runLater();
  expect(s.dialog()).toBe("still_there");

  const o = setup();
  o.want("offer");
  o.hostClose();
  o.runLater();
  expect(o.dialog()).toBeNull();
  // It stays closed until the state changes, then shows again.
  o.want("offer");
  expect(o.dialog()).toBeNull();
  o.want(null);
  o.want("offer");
  expect(o.dialog()).toBe("offer");
});

test("the card follows the state, and a dismissed card comes back only through restore while still wanted", () => {
  const s = setup();
  s.want("here");
  s.want("rejoin");
  expect(s.shows).toEqual(["here", "rejoin"]);
  expect(s.dialog()).toBe("rejoin");
  s.c.dismiss();
  expect(s.dialog()).toBeNull();
  s.runLater();
  expect(s.dialog()).toBeNull();
  s.c.restore("rejoin");
  expect(s.dialog()).toBe("rejoin");
  s.c.dismiss();
  s.want(null);
  s.c.restore("rejoin");
  expect(s.dialog()).toBeNull();
});

test("dispose closes the card and stops a pending reopen", () => {
  const s = setup();
  s.want("still_there");
  s.c.dispose();
  expect(s.dialog()).toBeNull();
  s.runLater();
  s.want("rejoin");
  expect(s.dialog()).toBeNull();

  const p = setup();
  p.want("rejoin");
  p.hostClose();
  p.c.dispose();
  p.runLater();
  expect(p.dialog()).toBeNull();
  expect(p.shows).toEqual(["rejoin"]);
});

test("PA-111: a dismissed device notice stays closed, and a new notice for another device still shows", () => {
  const s = setup();
  s.want("device_notice:2");
  expect(s.dialog()).toBe("device_notice:2");
  // Escape on a card that needs no answer.
  s.hostClose();
  s.runLater();
  expect(s.dialog()).toBeNull();
  s.want("device_notice:2");
  expect(s.dialog()).toBeNull();
  s.want("device_notice:3");
  expect(s.dialog()).toBe("device_notice:3");
});

test("PA-428: a card that may not open yet opens at a later update", () => {
  const s = setup();
  s.allow(false);
  s.want("device_notice:7");
  expect(s.dialog()).toBeNull();
  s.allow(true);
  s.want("device_notice:7");
  expect(s.dialog()).toBe("device_notice:7");
});
