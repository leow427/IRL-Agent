import type { Plugin } from "@opencode/plugin/tui";
import type { ScrollBoxRenderable } from "@opentui/core";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import type { ClientState } from "../core/store";
import { activeCard, cardText, type CardText } from "../view/cards";
import { createCardController } from "./card-controller";
import { CARD_BUTTONS, type CardKeyDeps, cardId, kindOf } from "./card-keys";
import type { IrlClient } from "./client";
import { modal } from "./screen";

/** A card's text and buttons. A text with a scrolling area draws it after its lines and gives it to `scrollRef`. */
export function CardView(props: { text: () => CardText | null; selected: () => number; scrollRef?: (r: ScrollBoxRenderable) => void }) {
  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <text>{props.text()?.title ?? ""}</text>
      <text> </text>
      <For each={props.text()?.lines ?? []}>{(line) => <text>{line}</text>}</For>
      {/* Not keyed, so the area and its place are kept when the terminal's height changes. No scroll bar: it would
          take a column of the 74, and the text says when it scrolls. */}
      <Show when={props.text()?.scroll}>
        {(scroll) => (
          <scrollbox height={scroll().rows} scrollbarOptions={{ visible: false }} ref={(r: ScrollBoxRenderable) => props.scrollRef?.(r)}>
            <For each={scroll().lines}>{(line) => <text>{line}</text>}</For>
          </scrollbox>
        )}
      </Show>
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
 * level of setup (a layer created under a Solid root of the plugin's own has no keymap), `update`, which the caller also
 * runs on each state so the card follows it where effects do not run, and the cleanup, which closes the card on screen.
 */
export function showCards(
  ctx: Plugin.Context,
  irl: IrlClient,
  state: () => ClientState | null,
  now: () => number,
  open: (command: string) => void,
): { keys: CardKeyDeps; update: () => void; dispose: () => void } {
  const card = () => {
    const s = state();
    return s ? activeCard(s) : null;
  };
  const id = () => {
    const c = card();
    return c ? cardId(c, irl.folder()) : null;
  };
  const [selected, setSelected] = createSignal(0);
  const text = (): CardText | null => {
    const c = card();
    const st = state()?.status;
    // A card other than Rejoin comes from a status, which carries the lab's zone and the rules.
    return c ? cardText(c, { now: now(), tz: st?.time_zone ?? "UTC", rules: st?.rules ?? null }) : null;
  };

  const cards = createCardController(
    {
      show: (k, onClose) => {
        const c = CARD_BUTTONS[kindOf(k)];
        setSelected(c.initial ?? 0);
        ctx.ui.dialog.show(() => <CardView text={text} selected={selected} />, onClose);
        ctx.ui.dialog.set({ size: c.size ?? "medium" });
      },
      clear: () => ctx.ui.dialog.clear(),
      // PA-428: a device notice is not urgent, so it takes no dialog's place, nor what is typed there.
      mayOpen: (k) => kindOf(k) !== "device_notice" || !modal(ctx),
      later: (fn) => void setTimeout(fn, 0),
    },
    id,
  );
  createEffect(on(id, (k) => cards.update(k)));
  const shown = () => {
    const k = cards.shown();
    return k === null ? null : kindOf(k);
  };

  const press = async (i: number) => {
    const k = cards.shown();
    const button = k === null ? undefined : CARD_BUTTONS[kindOf(k)].buttons[i];
    if (k === null || button === undefined) return;
    // "Release it now" ends the turn that the card is about, and no later one.
    const input = button.op === "release" ? { turn_started_at: state()?.status?.machine.turn?.started_at } : {};
    cards.dismiss();
    if (button.open !== undefined) return open(button.open);
    if (button.op === undefined) return;
    const result = await irl.call(button.op, input);
    if (result.ok) return;
    ctx.ui.toast.show({ message: result.message, variant: "error" });
    cards.restore(k);
  };
  return { keys: { shown, selected, select: setSelected, press: (i) => void press(i), dismiss: cards.dismiss }, update: () => cards.update(id()), dispose: cards.dispose };
}
