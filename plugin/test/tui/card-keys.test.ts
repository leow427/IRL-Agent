import { expect, test } from "bun:test";
import { CARD_BUTTONS, cardId, cardKeyLayer, type CardKind, kindOf } from "../../src/tui/card-keys";
import { cardText } from "../../src/view/cards";
import { status } from "../support/status-fixtures";

/** The card layer over a card on screen, with what its keys did. */
function layer(kind: CardKind | null) {
  let selected = 0;
  const pressed: number[] = [];
  let dismissed = 0;
  const l = cardKeyLayer({
    shown: () => kind,
    selected: () => selected,
    select: (i) => void (selected = i),
    press: (i) => void pressed.push(i),
    dismiss: () => void dismissed++,
  });
  const key = (bind: string) => l.commands!.find((c) => c.bind === bind)!.run();
  return { l, key, pressed, selected: () => selected, dismissed: () => dismissed };
}

test("the card layer claims the modal mode of an open dialog, and only while a card shows", () => {
  const open = layer("still_there");
  expect(open.l.mode).toBe("modal");
  expect((open.l.enabled as () => boolean)()).toBe(true);
  expect((layer(null).l.enabled as () => boolean)()).toBe(false);
  expect(open.l.commands!.map((c) => c.bind)).toEqual(["tab", "right", "shift+tab", "left", "return", "escape", "s", "r", "c"]);
});

test("the buttons follow the cards' copy, harmless button first", () => {
  const ctx = { now: 0, tz: "UTC", rules: status().rules, nextBookingStart: null };
  for (const kind of Object.keys(CARD_BUTTONS) as CardKind[]) {
    const device = { id: 2, name: "Second laptop", platform: "macOS", enrolled_at: "2026-12-14T19:00:00Z", last_used_at: "2026-12-14T19:00:00Z", limited_until: null };
    const card = kind === "still_there" ? { type: kind, release_at: null } : kind === "here" ? { type: kind, no_show_at: null } : kind === "offer" ? { type: kind, expires_at: null } : kind === "device_notice" ? { type: kind, device } : { type: kind };
    expect(CARD_BUTTONS[kind].buttons.length).toBe(cardText(card as never, ctx).buttons.length);
  }
  expect(CARD_BUTTONS.still_there.buttons[0]!.op).toBe("still_here");
  expect(CARD_BUTTONS.rejoin.buttons[0]!.op).toBe("rejoin");
});

test("Tab and the arrows move, Enter presses the selected button", () => {
  const k = layer("rejoin");
  k.key("return");
  expect(k.pressed).toEqual([0]);
  k.key("tab");
  expect(k.selected()).toBe(1);
  k.key("right");
  expect(k.selected()).toBe(0);
  k.key("left");
  expect(k.selected()).toBe(1);
  k.key("shift+tab");
  expect(k.selected()).toBe(0);
});

test("PA-108: a letter presses a harmless button and only selects an irreversible one", () => {
  const still = layer("still_there");
  still.key("s");
  expect(still.pressed).toEqual([0]);
  still.key("r");
  expect(still.pressed).toEqual([0]);
  expect(still.selected()).toBe(1);
  still.key("return");
  expect(still.pressed).toEqual([0, 1]);

  const rejoin = layer("rejoin");
  rejoin.key("c");
  expect(rejoin.pressed).toEqual([]);
  expect(rejoin.selected()).toBe(1);
  // A letter of another card passes on.
  expect(rejoin.key("s")).toBe(false);
  expect(rejoin.pressed).toEqual([]);
});

test("Escape closes the I'm here and offer cards, but not the cards that need an answer", () => {
  for (const kind of ["here", "offer"] as const) {
    const k = layer(kind);
    k.key("escape");
    expect(k.dismissed()).toBe(1);
  }
  for (const kind of ["still_there", "rejoin"] as const) {
    const k = layer(kind);
    k.key("escape");
    expect(k.dismissed()).toBe(0);
  }
});

test("PA-112: the device notice opens on Open /devices, which opens the screen and acknowledges nothing", () => {
  expect(CARD_BUTTONS.device_notice.initial).toBe(1);
  expect(CARD_BUTTONS.device_notice.size).toBe("large");
  expect(CARD_BUTTONS.device_notice.buttons[1]).toEqual({ open: "devices" });
  expect(CARD_BUTTONS.device_notice.buttons[0]).toEqual({ op: "ack_device_notices" });
  // Every other card opens on its first, harmless button, in a medium dialog.
  for (const kind of ["still_there", "rejoin", "here", "offer"] as const) {
    expect(CARD_BUTTONS[kind].initial ?? 0).toBe(0);
    expect(CARD_BUTTONS[kind].size ?? "medium").toBe("medium");
  }
});

test("PA-111: each device notice is its own card, so a dismissal of one does not hide another", () => {
  const notice = (id: number) => ({ type: "device_notice" as const, device: { id, name: "Laptop", platform: "macOS", enrolled_at: "2026-12-14T19:00:00Z", last_used_at: "2026-12-14T19:00:00Z", limited_until: null } });
  expect(cardId(notice(2))).not.toBe(cardId(notice(3)));
  expect(kindOf(cardId(notice(2)))).toBe("device_notice");
  expect(cardId({ type: "rejoin" })).toBe("rejoin");
});
