import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { IrlApiError } from "../api";
import type { Clock } from "../clock";
import type { ClientStorage } from "../file-storage";
import { createMemoryStore, type MemoryStore, SettingsUnreadable } from "./file";
import { applyAction, type Budgets, type MemoryAction, type Notes, NOTE_MAX, NotesFormatError, notesText } from "./notes";

export const TOOL_NAME = "remember";
export const REFUSED = "Memory is not available here.";
export const FIRST_SAVE_TOAST = "IRL Agent keeps notes about how you work, on this laptop only. Admins can't see them. /memory to view, edit or turn off.";
const INVALID = "The memory tool was called with invalid values.";
const NOT_SAVED = "The note could not be saved.";
const TOAST_KEY = "memory_toast_shown";
const IRL_PROVIDER = "irl";

const DESCRIPTION = [
  "Keeps a short note about the person you are working with, so later sessions work the way they do without being told again.",
  "Save what is likely to matter in a later session: their coding style, their conversation style, and what they are working on in this folder. Skip one-off details.",
  "When something you noted has changed, replace that note rather than adding a second one, and remove a note that is no longer true. The person may also ask you to remember or forget something.",
  `Each note is one line of at most ${NOTE_MAX} characters. Never save a password, key, token, file contents or anything about another person.`,
  "You can change only the notes you were given: the style notes and this folder's project notes. The person sees every save.",
].join(" ");

const INPUT = {
  type: "object",
  properties: {
    action: { enum: ["save", "replace", "remove"], description: "save a new note, replace an existing note, or remove one." },
    section: {
      enum: ["coding", "conversation", "project"],
      description: "coding: how they write code. conversation: how they like to be answered. project: what they are working on in this folder.",
    },
    note: { type: "string", maxLength: NOTE_MAX, description: "The new note, for save and replace." },
    old: { type: "string", description: "The existing note exactly as given, for replace and remove." },
  },
  required: ["action", "section"],
  additionalProperties: false,
} as const;

const Action: z.ZodType<MemoryAction> = z.object({
  action: z.enum(["save", "replace", "remove"]),
  section: z.enum(["coding", "conversation", "project"]),
  note: z.string().optional(),
  old: z.string().optional(),
});

const refusal = (message: string) => new IrlApiError("invalid_state", message, 409);
const NOT_THIS_ACCOUNT = "These notes belong to an account that is no longer signed in. Open /memory again.";
const SIGNED_OUT = "Sign in to IRL Agent to see your memory notes.";

/**
 * The memory of the signed-in account (memory design 5.3 to 5.5): the `remember` tool, the notes each session
 * receives, and the `/memory` actions. Nothing is read, shown or saved while the account is unknown, and every action of
 * `/memory` names the account its screen showed, so one account's notes never reach another.
 */
export function createMemory(d: {
  dataDir: string;
  clock: Clock;
  budgets: Budgets;
  storage: ClientStorage;
  userId(): number | null;
  /** The session's folder and whether it is a root session, or null when it cannot be read. */
  session(sessionID: string): Promise<{ root: boolean; directory: string } | null>;
  toast(message: string): void;
  /** Publishes the switch of the signed-in account in the client state. */
  enabled(on: boolean): void;
}) {
  const stores = new Map<number, MemoryStore>();
  const storeFor = (userId: number) => stores.get(userId) ?? stores.set(userId, createMemoryStore(d.dataDir, userId, d.clock)).get(userId)!;
  /** The notes each session read, with the account and the revision they were read at (memory design 5.5). */
  const sessions = new Map<string, { userId: number; revision: number; notes: string | null }>();
  /** The provider of each session's last model call, from the `context` hook: a tool call does not name it. */
  const providers = new Map<string, string>();
  /** Sessions whose turn an automation's prompt started (S-27). */
  const automated = new Set<string>();
  /** The prompts that OpenCode has not delivered yet, by their message ID (PA-409). */
  const undelivered = new Map<string, { sessionID: string; automation: boolean }>();
  const session = (id: string) => d.session(id).catch(() => null);

  /** The signed-in account's switch, or off when no account is known or the switch cannot be read. */
  async function settings(userId: number | null) {
    const s = userId === null ? null : await storeFor(userId).settings().catch(() => null);
    d.enabled(s?.enabled ?? false);
    return s;
  }

  async function firstSave(userId: number): Promise<void> {
    const shown = await d.storage.get(TOAST_KEY);
    const accounts = Array.isArray(shown) ? shown : [];
    if (accounts.includes(userId)) return;
    await d.storage.set(TOAST_KEY, [...accounts, userId]);
    d.toast(FIRST_SAVE_TOAST);
  }

  const tool: Plugin.ToolInfo<typeof INPUT> = {
    name: TOOL_NAME,
    description: DESCRIPTION,
    input: INPUT,
    options: { codemode: false },
    async execute(input, call) {
      const refused = { content: REFUSED };
      if (call.codemode || call.automation || automated.has(call.sessionID) || providers.get(call.sessionID) !== IRL_PROVIDER) return refused;
      const userId = d.userId();
      // The session read this account's notes with memory on, so the agent saves into the notes it was given.
      if (userId === null || sessions.get(call.sessionID)?.userId !== userId) return refused;
      const info = await session(call.sessionID);
      if (!info?.root || !(await settings(userId))?.enabled) return refused;
      const parsed = Action.safeParse(input);
      if (!parsed.success) return { content: INVALID };
      let result = "";
      try {
        const r = await storeFor(userId).update((n) => {
          const applied = applyAction(n, parsed.data, info.directory, d.budgets);
          if ("error" in applied) return applied;
          result = applied.result;
          return applied.notes;
        });
        if ("error" in r) return { content: r.error };
      } catch {
        return { content: NOT_SAVED };
      }
      await firstSave(userId).catch(() => {});
      return { content: result };
    },
  };

  /** Runs a `/memory` change for the account the screen showed. A refusal becomes the message the TUI shows. */
  async function change(userId: number, fn: (m: MemoryStore) => Promise<{ error: string } | unknown>): Promise<Record<string, never>> {
    if (d.userId() !== userId) throw refusal(NOT_THIS_ACCOUNT);
    const r = await fn(storeFor(userId));
    if (r !== null && typeof r === "object" && "error" in r) throw refusal(String(r.error));
    return {};
  }
  const edit = (m: MemoryStore, fn: (n: Notes) => Notes | { error: string }) => m.update(fn, { revise: true });
  const act = (a: MemoryAction, folder: string | undefined) => (n: Notes) => {
    const r = applyAction(n, a, folder ?? "", d.budgets);
    return "error" in r ? r : r.notes;
  };

  return {
    tool,
    onPrompt(e: { sessionID: string; messageID: string; metadata?: Record<string, unknown> }): void {
      undelivered.set(e.messageID, { sessionID: e.sessionID, automation: e.metadata?.automation !== undefined });
    },
    /** A prompt has reached the agent, and the turn is its sender's from here on (D-54). */
    delivered(messageID: string): void {
      const p = undelivered.get(messageID);
      if (p === undefined) return;
      undelivered.delete(messageID);
      if (p.automation) automated.add(p.sessionID);
      else automated.delete(p.sessionID);
    },
    /** A waiting prompt was taken back. */
    cancelled: (messageID: string) => void undelivered.delete(messageID),
    /** Every model call records its provider, so the tool can tell an IRL session's call. */
    onModelCall(sessionID: string, providerID: string): void {
      providers.set(sessionID, providerID);
    },
    /**
     * For an IRL model call: the notes part, and whether the tool stays offered. The notes are read once per session,
     * and again after a `/memory` change in any window. A switch turned off removes both at once.
     */
    async context(sessionID: string): Promise<{ notes: string | null; tool: boolean }> {
      const userId = d.userId();
      const s = await settings(userId);
      if (userId === null || !s?.enabled) {
        sessions.delete(sessionID);
        return { notes: null, tool: false };
      }
      const info = await session(sessionID);
      let kept = sessions.get(sessionID);
      if (kept?.userId !== userId || kept.revision !== s.revision) {
        // A file that does not parse stays so until the person fixes it. Any other failure may pass, so it is not kept:
        // this request goes without notes and without the tool, and the next reads them again.
        const notes = await storeFor(userId)
          .read()
          .catch((e: unknown) => (e instanceof NotesFormatError ? null : undefined));
        if (notes === undefined) return { notes: null, tool: false };
        kept = { userId, revision: s.revision, notes: notes && notesText(notes, info?.directory ?? null) };
        // A session that cannot be read for a moment gets the style notes now and its folder's notes later.
        if (info !== null) sessions.set(sessionID, kept);
        else sessions.delete(sessionID);
      }
      return { notes: kept.notes, tool: info?.root === true && !automated.has(sessionID) };
    },
    /** Publishes the switch of the account now signed in. */
    refresh: () => settings(d.userId()).then(() => {}),
    /** `/memory`: the notes and the switch of the signed-in account. A file that does not parse is named, not shown. */
    async show(): Promise<{ user_id: number; enabled: boolean; notes: Notes | null; problem: string | null; budgets: Budgets }> {
      const userId = d.userId();
      if (userId === null) throw refusal(SIGNED_OUT);
      const m = storeFor(userId);
      const { enabled } = await m.settings().catch((e: unknown) => Promise.reject(e instanceof SettingsUnreadable ? refusal(e.message) : e));
      d.enabled(enabled);
      try {
        return { user_id: userId, enabled, notes: await m.read(), problem: null, budgets: d.budgets };
      } catch (e) {
        if (e instanceof NotesFormatError) return { user_id: userId, enabled, notes: null, problem: e.message, budgets: d.budgets };
        throw e;
      }
    },
    edit: (userId: number, section: MemoryAction["section"], folder: string | undefined, old: string, note: string) =>
      change(userId, (m) => edit(m, act({ action: "replace", section, old, note }, folder))),
    remove: (userId: number, section: MemoryAction["section"], folder: string | undefined, note: string) =>
      change(userId, (m) => edit(m, act({ action: "remove", section, old: note }, folder))),
    clearProject: (userId: number, folder: string) =>
      change(userId, (m) =>
        edit(m, (n) => {
          const projects = Object.assign(Object.create(null) as Notes["projects"], n.projects);
          delete projects[folder];
          return { ...n, projects };
        }),
      ),
    forget: (userId: number) => change(userId, (m) => m.forget()),
    toggle: (userId: number, on: boolean) =>
      change(userId, async (m) => {
        const r = await m.setEnabled(on);
        if (r === undefined) d.enabled(on);
        return r;
      }),
  };
}

export type Memory = ReturnType<typeof createMemory>;
