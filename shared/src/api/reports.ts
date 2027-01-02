import { z } from "zod";
import { REPORT_DETAILS_MAX, REPORT_TEXT_MAX } from "../report";

const time = z.iso.datetime();

/** POST /api/client/reports (D-66): what the person wrote, and the details they were shown with it. */
export const CreateReportRequest = z.object({ text: z.string().trim().min(1).max(REPORT_TEXT_MAX), details: z.string().max(REPORT_DETAILS_MAX) });
export type CreateReportRequest = z.infer<typeof CreateReportRequest>;
export const CreateReportResponse = z.object({ id: z.number().int() });
export type CreateReportResponse = z.infer<typeof CreateReportResponse>;

/** A report as its author sees it in `/records`. */
export const ReportInfo = z.object({ id: z.number().int(), created_at: time, text: z.string(), details: z.string(), done_at: time.nullable() });
export type ReportInfo = z.infer<typeof ReportInfo>;

export const AdminReport = ReportInfo.extend({ user_id: z.number().int(), display_name: z.string() });
export type AdminReport = z.infer<typeof AdminReport>;
/** GET /api/admin/reports: the open ones, then those that are done, each newest first and at most 100 in all. */
export const AdminReportsResponse = z.object({ reports: z.array(AdminReport) });
export type AdminReportsResponse = z.infer<typeof AdminReportsResponse>;
/** PUT /api/admin/reports/:id */
export const SetReportDoneRequest = z.object({ done: z.boolean() });
export type SetReportDoneRequest = z.infer<typeof SetReportDoneRequest>;
