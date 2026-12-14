/** The text that introduces the profile in the agent's system instructions. */
const PROFILE_PREAMBLE = "The person's profile file. It tells you who you are working with.";

/** What the IRL model receives at each call of a session: the accepted profile, then the notes (PA-72). */
export function buildContext(o: { profile: string | null; notes: string | null }): Array<{ type: "text"; text: string }> {
  return [
    ...(o.profile === null ? [] : [{ type: "text" as const, text: `${PROFILE_PREAMBLE}\n\n${o.profile}` }]),
    // Task 10 frames the notes.
    ...(o.notes === null ? [] : [{ type: "text" as const, text: o.notes }]),
  ];
}
