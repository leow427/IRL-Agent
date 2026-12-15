/** A slash command of the TUI part, also listed in the command palette. */
export interface Command {
  id: string;
  /** The name typed after `/`. A command without one is in the palette only. */
  slash?: string;
  title: string;
}

/** Plain data with no JSX, so tests read it without OpenTUI. Each task that adds a screen adds its command here. */
export const COMMANDS: Command[] = [
  { id: "profile", slash: "profile", title: "IRL: Your profile" },
  { id: "memory", slash: "memory", title: "IRL: Your memory notes" },
  // PA-84: asks the folder's project again.
  { id: "project", title: "IRL: Change this folder's project" },
];
