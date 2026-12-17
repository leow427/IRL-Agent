import type { ProjectInfo } from "@irl/shared";
import { SCREEN_TEXT_WIDTH } from "./profile";
import { cutName, wrapText } from "./width";

export const ADMIN_ONLY = "Only admins can open the admin screens.";
export const ADMIN_SIGNED_OUT = "Sign in to IRL Agent to open the admin screens.";

/**
 * PA-85: `/admin` lists only the screens that exist. The service checks the role on every call (section 8.2). `role` is
 * null while no account is known.
 */
export function adminMenu(role: "staff" | "admin" | null): string[] {
  if (role !== "admin") return [role === null ? ADMIN_SIGNED_OUT : ADMIN_ONLY, "", "Escape: back"];
  return [
    "Admin screens",
    "",
    "> Projects",
    "",
    ...wrapText("People, devices, bookings, usage, hardware, settings, the audit log and the system screen arrive in a later version.", SCREEN_TEXT_WIDTH),
    "",
    "Enter: open · Escape: back",
  ];
}

/** The Projects screen (PA-83): every project, active or archived in words, the `selected` one marked with `>`. */
export function projectsView(list: ProjectInfo[], selected: number): string[] {
  const rows = list.map((p, i) => `${i === selected ? ">" : " "} ${cutName(p.name, 60)} · ${p.active ? "active" : "archived"}`);
  return ["Projects", "", ...(rows.length > 0 ? rows : ["No projects yet."]), "", "Up and Down: select · a: add · r: rename · x: archive or restore", "Escape: back"];
}

/** PA-83: the longest project name. */
export const PROJECT_NAME_MAX = 60;

/** The prompts of the Projects screen. */
export const PROJECT_PROMPTS = {
  add: { title: "Add a project", description: "A name of 1 to 60 characters, not used by another project." },
  rename: { title: "Rename the project", description: "A name of 1 to 60 characters, not used by another project." },
  tooLong: "A project name holds at most 60 characters.",
} as const;
