import { expect, test } from "bun:test";
import { REPORT_DETAILS_MAX, reportDetails } from "../src/report";

const base = { version: "0.9.0", opencode: "2.5.1", platform: "darwin", release: "27.0.0", arch: "arm64", env: { TERM_PROGRAM: "Apple_Terminal" }, failures: null };

test("the details name the versions, the system and the terminal", () => {
  expect(reportDetails(base)).toBe(
    ["IRL Agent 0.9.0, OpenCode 2.5.1", "macOS, Darwin 27.0.0 (arm64)", "Terminal: Apple_Terminal", "No failed contact with the lab service is on record."].join("\n"),
  );
  const windows = reportDetails({ ...base, platform: "win32", env: { WT_SESSION: "1b2c", TMUX: "/tmp/x" }, more: ["OpenCode starts: no (exit code 1)"] });
  expect(windows.split("\n").slice(1, 4)).toEqual(["Windows 27.0.0 (arm64)", "Terminal: Windows Terminal in tmux", "OpenCode starts: no (exit code 1)"]);
  expect(reportDetails({ ...base, env: {} })).toContain("Terminal: unknown");
  expect(reportDetails({ ...base, env: { TERM_PROGRAM: "tmux", TMUX: "/tmp/x" } })).toContain("Terminal: tmux\n");
});

test("only the newest lines that have the form of a failed contact are taken over", () => {
  const good = (n: number) => `2026-12-31T10:00:${String(n).padStart(2, "0")}.000Z GET /api/client/bookings/:id ECONNREFUSED`;
  const failures = ["cut off line", "2026-12-31T10:00:00.000Z my prompt text", ...Array.from({ length: 30 }, (_, i) => good(i)), "2026-12-31T10:00:59.000Z GET /home/me/a secret plan x", ""].join("\n");
  const lines = reportDetails({ ...base, failures }).split("\n");
  expect(lines[3]).toBe("Failed contacts with the lab service, times in UTC:");
  expect(lines.slice(4)).toEqual(Array.from({ length: 20 }, (_, i) => good(i + 10)));
});

test("a terminal cannot bring other text or more than the limit into the details", () => {
  const details = reportDetails({ ...base, env: { TERM_PROGRAM: `a\nb/c@d${"x".repeat(9000)}` }, failures: `2026-12-31T10:00:00.000Z POST /v1/chat/completions ${"c".repeat(64)}\n`.repeat(500) });
  expect(details).not.toMatch(/[@]|b\/c/);
  expect(details.split("\n")).toHaveLength(24);
  expect(details.length).toBeLessThan(REPORT_DETAILS_MAX);
});
