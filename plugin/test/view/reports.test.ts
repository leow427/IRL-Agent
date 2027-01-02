import { expect, test } from "bun:test";
import { REPORT_TEXT_MAX } from "@irl/shared";
import { screenTextWidth } from "../../src/view/profile";
import { REPORT_LIMIT, reportLines, reportPreview, reportsView } from "../../src/view/reports";
import { rowTextWidth } from "../../src/view/table";
import { widthOf } from "../../src/view/width";

const report = (over = {}) => ({ id: 1, user_id: 2, display_name: "W".repeat(60), created_at: "2026-12-14T19:00:00Z", text: `${"long ".repeat(40)}\n${"x".repeat(200)}`, details: "IRL Agent 0.9.0", done_at: null, ...over });

test("the limit of a report's text is the service's", () => expect(REPORT_LIMIT).toBe(REPORT_TEXT_MAX));

test("the report lines fit an 80-column screen", () => {
  const view = reportsView({ reports: [report(), report({ id: 2, done_at: "2026-12-14T20:00:00Z" })] }, "America/Chicago");
  const preview = reportPreview({ text: report().text, details: "d", contact: "c".repeat(200), failure: "It failed.", sending: false });
  for (const line of [...view.header, ...reportLines(report(), null), ...preview]) expect(widthOf(line)).toBeLessThanOrEqual(screenTextWidth());
  for (const line of view.rows.flatMap((r) => r.lines)) expect(widthOf(line)).toBeLessThanOrEqual(rowTextWidth());
  expect(view.header[0]).toBe("1 report open. Times are in the lab's zone, America/Chicago.");
  expect(reportsView({ reports: [] }, null)).toEqual({ header: ["No problem reports."], rows: [] });
});
