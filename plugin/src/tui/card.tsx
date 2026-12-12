import type { Plugin } from "@opencode/plugin/tui";
import { createEffect, createMemo, createSignal, For, on } from "solid-js";
import type { ClientState } from "../core/store";
import { activeCard, cardText, type CardText } from "../view/cards";
import { createCardController } from "./card-controller";
import { CARD_BUTTONS, type CardKeyDeps } from "./card-keys";
import type { IrlClient } from "./client";

function CardView(props: { text: () => CardText | null; selected: () => number }) {
  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <text>{props.text()?.title ?? ""}</text>
      <text> </text>
      <For each={props.text()?.lines ?? []}>{(line) => <text>{line}</text>}</For>
      <text> </text>
      <box flexDirection="row" gap={3}>
        {/* 10.4: the chosen button is marked with a sign, not by color alone. */}
        <For each={props.text()?.buttons ?? []}>{(b, i) => <text>{`${i() === props.selected() ? ">" : " "} [ ${b} ]`}</text>}</For>
      </box>
    </box>
  );
}

/**
 * Shows the cards as custom dialogs with their own buttons and keys (PA-70), while the state calls for one
 * (`activeCard`), with the keys of `cardKeyLayer`.
 * Must run inside a Solid root. Returns the dependencies of `cardKeyLayer`, which the caller registers from the top
 * level of setup (a layer created under a Solid root of the plugin's own has no keymap), and the cleanup, which closes
 * the card on screen.
 */
export function showCards(
  ctx: Plugin.Context,
  irl: IrlClient,
  state: () => ClientState | null,
  now: () => number,
): { keys: CardKeyDeps; dispose: () => void } {
  const card = createMemo(() => {
    const s = state();
    return s ? activeCard(s) : null;
  });
  const kind = createMemo(() => card()?.type ?? null);
  const [selected, setSelected] = createSignal(0);
  const text = (): CardText | null => {
    const c = card();
    const st = state()?.status;
    // A card other than Rejoin comes from a status, which carries the lab's zone and the rules.
    return c ? cardText(c, { now: now(), tz: st?.time_zone ?? "UTC", rules: st?.rules ?? state()?.rules ?? null, nextBookingStart: null }) : null;
  };

  const cards = createCardController(
    {
      show: (_k, onClose) => {
        setSelected(0);
        ctx.ui.dialog.show(() => <CardView text={text} selected={selected} />, onClose);
        ctx.ui.dialog.set({ size: "medium" });
      },
      clear: () => ctx.ui.dialog.clear(),
      later: (fn) => void setTimeout(fn, 0),
    },
    kind,
  );
  createEffect(on(kind, (k) => cards.update(k)));

  const press = async (i: number) => {
    const k = cards.shown();
    const op = k === null ? undefined : CARD_BUTTONS[k].buttons[i]?.op;
    if (k === null || op === undefined) return;
    cards.dismiss();
    const result = await irl.call(op, {});
    if (result.ok) return;
    ctx.ui.toast.show({ message: result.message, variant: "error" });
    cards.restore(k);
  };
  return { keys: { shown: cards.shown, selected, select: setSelected, press: (i) => void press(i), dismiss: cards.dismiss }, dispose: cards.dispose };
}
