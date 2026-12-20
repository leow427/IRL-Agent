import type { ProjectInfo } from "@irl/shared";
import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { ApiError } from "../errors";
import { appendAudit, type AuditActor, type AuditDetails } from "./audit";

export interface ProjectRow {
  id: number;
  name: string;
  active: number;
  created_at: number;
}

const NAME_TAKEN = "A project with that name already exists.";

export const toProjectInfo = (p: ProjectRow): ProjectInfo => ({ id: p.id, name: p.name, active: p.active !== 0 });

/** Sorted by name, ignoring case. */
export const listProjects = (db: Db, opts: { activeOnly: boolean }): ProjectRow[] =>
  db.all<ProjectRow>(`SELECT * FROM projects ${opts.activeOnly ? "WHERE active = 1" : ""} ORDER BY name, id`);

export const getProject = (db: Db, id: number): ProjectRow | null => db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id) ?? null;

/** PA-83: unique ignoring case. The column's NOCASE folds ASCII only, so the check here folds every script. */
function checkNameFree(db: Db, name: string, exceptId: number | null): void {
  const folded = name.toLowerCase();
  if (listProjects(db, { activeOnly: false }).some((p) => p.id !== exceptId && p.name.toLowerCase() === folded)) throw new ApiError("invalid_request", NAME_TAKEN);
}

// Names stay out of the audit log, as account names do (section 11.2).
export function createProject(ctx: ServiceContext, name: string, actor: AuditActor): ProjectRow {
  return ctx.db.transaction(() => {
    checkNameFree(ctx.db, name, null);
    const row = ctx.db.get<ProjectRow>("INSERT INTO projects (name, active, created_at) VALUES (?, 1, ?) RETURNING *", name, ctx.clock.now())!;
    appendAudit(ctx.db, ctx.clock, { actor, action: "project.created", targetKind: "project", targetId: String(row.id) });
    return row;
  });
}

/** Archiving is `active: false`; projects are never deleted (PA-83). */
export function updateProject(ctx: ServiceContext, id: number, patch: { name?: string; active?: boolean }, actor: AuditActor): ProjectRow {
  return ctx.db.transaction(() => {
    const p = getProject(ctx.db, id);
    if (!p) throw new ApiError("not_found", "Project not found.");
    const name = patch.name ?? p.name;
    const active = patch.active ?? p.active !== 0;
    if (name !== p.name) checkNameFree(ctx.db, name, id);
    ctx.db.run("UPDATE projects SET name = ?, active = ? WHERE id = ?", name, active ? 1 : 0, id);
    const details: AuditDetails = {};
    if (name !== p.name) details.name_changed = true;
    if (active !== (p.active !== 0)) details.active = active;
    appendAudit(ctx.db, ctx.clock, { actor, action: "project.updated", targetKind: "project", targetId: String(id), details });
    return getProject(ctx.db, id)!;
  });
}

/** The X-IRL-Project value as an active project's id, else null: only a canonical decimal id is read (PA-83). */
export function activeProjectId(db: Db, raw: string | undefined): number | null {
  if (raw === undefined || !/^[1-9][0-9]{0,15}$/.test(raw)) return null;
  return db.get<{ id: number }>("SELECT id FROM projects WHERE id = ? AND active = 1", Number(raw))?.id ?? null;
}

/** A booking's project as the client shows it, archived or not. */
export function projectRef(db: Db, id: number | null): { id: number; name: string } | null {
  const p = id === null ? null : getProject(db, id);
  return p ? { id: p.id, name: p.name } : null;
}

/** Every project the account's retained records name, archived ones included (section 12.3). */
export const projectsForUser = (db: Db, userId: number): ProjectRow[] =>
  db.all<ProjectRow>(
    `SELECT * FROM projects WHERE id IN (
       SELECT project_id FROM requests WHERE user_id = ?
       UNION SELECT project_id FROM daily_project_totals WHERE user_id = ?
       UNION SELECT project_id FROM turn_projects WHERE turn_id IN (SELECT id FROM turns WHERE holder_user_id = ?)
       UNION SELECT project_id FROM bookings WHERE owner_user_id = ?
     ) ORDER BY name, id`,
    userId,
    userId,
    userId,
    userId,
  );
