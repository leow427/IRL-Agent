import type { ServiceContext } from "../context";
import { normalizeStudentId } from "../identity/student-id";
import { createUser, findActiveUserByStudentId, listUsers, type Role } from "../identity/users";
import { appendAudit } from "../records/audit";

// Format PA-56, behavior PA-57.
export const ROSTER_HEADER = ["display_name", "student_id", "role"];
export const ROSTER_MAX_BYTES = 1_048_576;
export const ROSTER_MAX_ROWS = 1000;

export interface RosterRow {
  line: number;
  displayName: string;
  /** Normalized. */
  studentId: string;
  role: Role;
}

export type RosterErrorReason = "header" | "columns" | "quoting" | "display_name" | "student_id" | "role" | "duplicate_in_file" | "name_in_use" | "too_large";

/** A line number and a reason, never a field value. */
export interface RosterError {
  line: number;
  reason: RosterErrorReason;
}

export interface RosterReport {
  rowsRead: number;
  createdStaff: number;
  createdAdmin: number;
  alreadyPresent: number;
  adminUserIds: number[];
  errors: RosterError[];
  dryRun: boolean;
}

const oneSpaced = (name: string) => name.trim().replace(/\s+/g, " ");
/** Whether two names are one apart from case, accents and the number of spaces. */
export const sameName = (a: string, b: string): boolean => oneSpaced(a).localeCompare(oneSpaced(b), undefined, { sensitivity: "base" }) === 0;

/** Comma-separated fields, each trimmed, optionally wrapped in double quotes with "" for a quote; null on bad quoting. */
function splitFields(line: string): string[] | null {
  const fields: string[] = [];
  let i = 0;
  for (;;) {
    while (line[i] === " " || line[i] === "\t") i++;
    let field = "";
    if (line[i] === '"') {
      i++;
      for (;;) {
        if (i >= line.length) return null; // unclosed, or a field that spans lines
        if (line[i] === '"') {
          if (line[i + 1] !== '"') break;
          i++;
        }
        field += line[i++];
      }
      field = field.trim();
      i++;
      while (line[i] === " " || line[i] === "\t") i++;
      if (i < line.length && line[i] !== ",") return null;
    } else {
      const end = line.indexOf(",", i);
      field = line.slice(i, end === -1 ? line.length : end).trim();
      if (field.includes('"')) return null;
      i = end === -1 ? line.length : end;
    }
    fields.push(field);
    if (i >= line.length) return fields;
    i++; // the comma
  }
}

export function parseRoster(text: string): { rows: RosterRow[]; errors: RosterError[] } {
  const tooLarge = { rows: [], errors: [{ line: 0, reason: "too_large" as const }] };
  if (Buffer.byteLength(text, "utf8") > ROSTER_MAX_BYTES) return tooLarge;
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((content, i) => ({ line: i + 1, content }))
    .filter((l) => l.content.trim() !== "");
  const [header, ...data] = lines;
  const headerFields = header && splitFields(header.content);
  if (!headerFields || headerFields.map((f) => f.toLowerCase()).join(",") !== ROSTER_HEADER.join(",")) {
    return { rows: [], errors: [{ line: header?.line ?? 1, reason: "header" }] };
  }
  if (data.length > ROSTER_MAX_ROWS) return tooLarge;

  const errors: RosterError[] = [];
  const valid: RosterRow[] = [];
  for (const { line, content } of data) {
    const reason = ((): RosterErrorReason | RosterRow => {
      const fields = splitFields(content);
      if (!fields) return "quoting";
      if (fields.length !== ROSTER_HEADER.length) return "columns";
      const [displayName, rawId, rawRole] = fields as [string, string, string];
      // The same bounds as createUser. U+FFFD means the file was not UTF-8 (Excel's plain CSV is ANSI), so the name is garbled.
      if (displayName.length < 1 || displayName.length > 80 || displayName.includes("\uFFFD")) return "display_name";
      const studentId = normalizeStudentId(rawId);
      if (studentId === null) return "student_id";
      const role = rawRole.toLowerCase();
      if (role !== "staff" && role !== "admin") return "role";
      return { line, displayName, studentId, role };
    })();
    if (typeof reason === "string") errors.push({ line, reason });
    else valid.push(reason);
  }
  const seen = new Map<string, number>();
  for (const r of valid) seen.set(r.studentId, (seen.get(r.studentId) ?? 0) + 1);
  const rows: RosterRow[] = [];
  for (const r of valid) {
    if (seen.get(r.studentId)! > 1) errors.push({ line: r.line, reason: "duplicate_in_file" });
    else rows.push(r);
  }
  errors.sort((a, b) => a.line - b.line);
  return { rows, errors };
}

/** All or nothing, in one transaction. In a dry run the same lookups run and nothing is written. */
export function importRoster(ctx: ServiceContext, rows: RosterRow[], opts: { dryRun: boolean }): RosterReport {
  const run = (): RosterReport => {
    const report: RosterReport = { rowsRead: rows.length, createdStaff: 0, createdAdmin: 0, alreadyPresent: 0, adminUserIds: [], errors: [], dryRun: opts.dryRun };
    // PA-438: a known name with another ID is a person whose ID was corrected on one side only. A second account would
    // split them, or let the holder of the wrong ID in.
    const active = listUsers(ctx.db).filter((u) => u.status === "active");
    for (const row of rows) {
      if (!findActiveUserByStudentId(ctx, row.studentId) && active.some((u) => sameName(u.display_name, row.displayName))) report.errors.push({ line: row.line, reason: "name_in_use" });
    }
    if (report.errors.length > 0) return report;
    for (const row of rows) {
      // Left unchanged: name and role changes go through the admin API (PA-57).
      if (findActiveUserByStudentId(ctx, row.studentId)) {
        report.alreadyPresent++;
        continue;
      }
      if (row.role === "admin") report.createdAdmin++;
      else report.createdStaff++;
      if (opts.dryRun) continue;
      const user = createUser(ctx, { displayName: row.displayName, studentId: row.studentId, role: row.role }, { kind: "setup" });
      if (user.role === "admin") report.adminUserIds.push(user.id);
    }
    if (!opts.dryRun) {
      appendAudit(ctx.db, ctx.clock, {
        actor: { kind: "setup" },
        action: "setup.roster_imported",
        details: { rows_read: report.rowsRead, created_staff: report.createdStaff, created_admin: report.createdAdmin, already_present: report.alreadyPresent },
      });
    }
    return report;
  };
  return opts.dryRun ? run() : ctx.db.transaction(run);
}

/** Counts, line numbers, reasons and admin account ids only. */
export function formatRosterReport(r: RosterReport): string {
  const out = [r.dryRun ? "Dry run: nothing was written." : "Roster import.", `rows read: ${r.rowsRead}`];
  if (r.errors.length > 0) {
    for (const e of r.errors) out.push(`line ${e.line}: ${e.reason}`);
    if (r.errors.some((e) => e.reason === "name_in_use")) {
      out.push(
        "name_in_use: an active account has this name and another student ID. If it is the same person, correct the ID in the file or on the People screen. " +
          "If not, take the row out and add them on the People screen. Do not change the name.",
      );
    }
    out.push(`Nothing was imported: ${r.errors.length} ${r.errors.length === 1 ? "problem" : "problems"} found. Fix the file and run the command again.`);
    return out.join("\n") + "\n";
  }
  out.push(`${r.dryRun ? "would create" : "created"}: ${r.createdStaff} staff, ${r.createdAdmin} admin`, `already present: ${r.alreadyPresent}`);
  for (const id of r.adminUserIds) {
    // D-40: an admin always enrolls with a code, and a code lasts only 10 minutes, so none is issued here.
    out.push(`Admin account ${id} needs a one-time code before enrolling: run issue-code --config <path> --user ${id} when the person is ready.`);
  }
  return out.join("\n") + "\n";
}
