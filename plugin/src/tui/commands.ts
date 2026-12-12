/** A slash command of the TUI part, also listed in the command palette. */
export interface Command {
  id: string;
  /** The name typed after `/`. */
  slash: string;
  title: string;
}

/** Plain data with no JSX, so tests read it without OpenTUI. Each task that adds a screen adds its command here. */
export const COMMANDS: Command[] = [];
