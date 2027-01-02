import type { ProjectInfo } from "@irl/shared";
import type { Role } from "../core/replies";
import type { ClientState } from "../core/store";
import { cutName, widthOf } from "./width";

export const ADMIN_ONLY = "Only admins can open the admin screens.";
export const ADMIN_SIGNED_OUT = "Sign in to IRL Agent to open the admin screens.";

export type AdminScreenId = "people" | "devices" | "bookings" | "projects" | "usage" | "hardware" | "settings" | "audit" | "system" | "viewers" | "reports";

/** The screens of `/admin` in section 10.2's order, those of later releases last (PA-216). */
export const ADMIN_SCREENS: Array<{ id: AdminScreenId; title: string }> = [
  { id: "people", title: "People" },
  { id: "devices", title: "Devices" },
  { id: "bookings", title: "Bookings" },
  { id: "projects", title: "Projects" },
  { id: "usage", title: "Usage" },
  { id: "hardware", title: "Hardware" },
  { id: "settings", title: "Settings" },
  { id: "audit", title: "Audit log" },
  { id: "system", title: "System" },
  { id: "viewers", title: "Viewers" },
  { id: "reports", title: "Problem reports" },
];

/** The key that opens a screen: its place in `ADMIN_SCREENS`, the tenth's being 0, and `p` for the problem reports, which no digit is left for. */
export const screenKey = (id: AdminScreenId): string => (id === "reports" ? "p" : String((ADMIN_SCREENS.findIndex((s) => s.id === id) + 1) % 10));

/** The open alerts no admin has read (PA-330): 0 for staff, and while no status is known. */
export const unreadAlerts = (s: ClientState | null): number => (s?.account?.role === "admin" ? (s.status?.alerts ?? 0) : 0);

/** The line at the top of the menu and of every admin screen but System while alerts are unread, or an empty one. */
export function alertBanner(s: ClientState | null): string {
  const n = unreadAlerts(s);
  if (n === 0) return "";
  return n === 1 ? "1 alert is unread. Open System (9) to read it." : `${n} alerts are unread. Open System (9) to read them.`;
}

/**
 * PA-216: `/admin` lists the `registered` screens, the `selected` one marked with `>`. The service checks the role on
 * every call (section 8.2). `role` is null while no account is known.
 */
export function adminMenu(role: Role | null, registered: ReadonlySet<AdminScreenId>, selected = 0): string[] {
  if (role !== "admin") return [role === null ? ADMIN_SIGNED_OUT : ADMIN_ONLY, "", "Escape: back"];
  return [
    "Admin screens",
    "",
    ...ADMIN_SCREENS.filter((s) => registered.has(s.id)).map((s, i) => `${i === selected ? ">" : " "} ${screenKey(s.id)}  ${s.title}`),
    "",
    "Up and Down: select · Enter, or a screen's key: open · Escape: back",
  ];
}

/** The name the service gives a disabled account once its own is removed (section 11.2). */
const REMOVED_NAME = "Removed account";

/**
 * The accounts' names by id, at most `max` columns wide. A name that several accounts share, or that replaces a removed
 * one, carries the account's id, which is never cut off. `noun` is what the id is of.
 */
export function accountNames(people: Iterable<readonly [number, string]>, max = Infinity, noun = "account"): Map<number, string> {
  const cut = [...people].map(([id, name]) => ({ id, name, shown: cutName(name, max) }));
  const count = new Map<string, number>();
  for (const p of cut) count.set(p.shown, (count.get(p.shown) ?? 0) + 1);
  return new Map(
    cut.map(({ id, name, shown }) => {
      if (count.get(shown) === 1 && name !== REMOVED_NAME) return [id, shown];
      const suffix = ` (${noun} ${id})`;
      return [id, cutName(name, max - widthOf(suffix)) + suffix];
    }),
  );
}

/** The Projects screen (PA-83): every project, active or archived in words, the `selected` one marked with `>`. */
export function projectsView(list: ProjectInfo[], selected: number): string[] {
  const rows = list.map((p, i) => `${i === selected ? ">" : " "} ${cutName(p.name, 60)} · ${p.active ? "active" : "archived"}`);
  return ["Projects", "", ...(rows.length > 0 ? rows : ["No projects yet."]), "", "Up and Down: select · a: add · n: rename · x: archive or restore", "r: refresh · Escape: back"];
}

/** PA-83: the longest project name. */
export const PROJECT_NAME_MAX = 60;

/** The prompts of the Projects screen. */
export const PROJECT_PROMPTS = {
  add: { title: "Add a project", description: "A name of 1 to 60 characters, not used by another project." },
  rename: { title: "Rename the project", description: "A name of 1 to 60 characters, not used by another project." },
  tooLong: "A project name holds at most 60 characters.",
} as const;
