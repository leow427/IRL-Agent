import type { ProjectListResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import { PROJECT_PICKER } from "../view/profile";
import type { IrlClient } from "./client";
import type { Question } from "./questions";

/**
 * Section 11.4 and PA-84: asks which IRL project the folder's work is for, with "Not an IRL project" last, and stores
 * the answer. The list is read first, and only then is the question queued, so the queue opens the dialog at once,
 * right after it has checked that no other dialog is on screen. Escape stores nothing, so the folder is asked again at
 * the next client run. A list that cannot be read is named in a toast, and nothing is asked. The folder's own instance
 * takes the answer, as it keeps what it asked.
 */
export async function pickProject(ctx: Plugin.Context, irl: IrlClient, directory: string, ask: (q: Question) => void): Promise<void> {
  const error = (message: string) => ctx.ui.toast.show({ message, variant: "error" });
  const list = await irl.call("projects", {});
  if (!list.ok) return error(list.message);
  const { projects } = list.output as ProjectListResponse;
  ask(async (done) => {
    const choice = await ctx.ui.dialog.select<number | null>({
      title: PROJECT_PICKER.title,
      options: [...projects.map((p) => ({ title: p.name, value: p.id })), { title: PROJECT_PICKER.none, value: null }],
    });
    done();
    if (choice === undefined) return;
    const set = await irl.call("set_project", { directory, project_id: choice }, directory);
    if (!set.ok) error(set.message);
  });
}
