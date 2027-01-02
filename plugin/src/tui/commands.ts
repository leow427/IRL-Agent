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
  { id: "book", slash: "book", title: "IRL: Book the machine" },
  { id: "browser", slash: "browser", title: "IRL: Book in a browser" },
  { id: "calendar", slash: "calendar", title: "IRL: The week's calendar" },
  { id: "queue", slash: "queue", title: "IRL: The queue" },
  { id: "release", slash: "release", title: "IRL: End your turn" },
  { id: "extend", slash: "extend", title: "IRL: Extend your booking" },
  { id: "records", slash: "records", title: "IRL: Your records" },
  { id: "devices", slash: "devices", title: "IRL: Your devices" },
  { id: "notice", slash: "notice", title: "IRL: The notice and the usage rules" },
  { id: "report", slash: "report", title: "IRL: Report a problem or ask for help" },
  { id: "admin", slash: "admin", title: "IRL: Admin screens" },
  // PA-84: asks the folder's project again.
  { id: "project", title: "IRL: Change this folder's project" },
];
