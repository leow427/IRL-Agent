import { afterEach, beforeEach, expect, test } from "bun:test";
import { createViewer, issueViewerLink, linkWorks, openLink, removeViewer, signedIn, VIEWER_LINK_TTL_MS, visit } from "../../src/identity/viewers";
import { createTestContext } from "../support/harness";

const SETUP = { kind: "setup" } as const;
let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

test("only hashes of links and sessions are stored, and the audit log holds neither the link nor the name", () => {
  const { viewer, token } = createViewer(t.ctx, "Person A", SETUP);
  const session = openLink(t.ctx, token, null)!;
  const second = issueViewerLink(t.ctx, viewer.id, SETUP).token;
  visit(t.ctx, session);
  // The lengths of 16 and 32 random bytes in base64url.
  expect(token).toMatch(/^[\w-]{22}$/);
  expect(session).toMatch(/^[\w-]{43}$/);
  expect(second).not.toBe(token);

  const tables = t.ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
  expect(tables).toContain("viewer_sessions");
  for (const table of tables) {
    const rows = JSON.stringify(t.ctx.db.all(`SELECT * FROM "${table}"`));
    for (const secret of [token, second, session]) expect(rows).not.toContain(secret);
  }
  expect(t.ctx.db.all("SELECT token_hash FROM viewer_links UNION ALL SELECT token_hash FROM viewer_sessions")).toEqual([
    { token_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    { token_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
  ]);

  removeViewer(t.ctx, viewer.id, SETUP);
  const audit = t.ctx.db.all<Record<string, unknown>>("SELECT action, actor_kind, target_kind, target_id, details FROM audit_log WHERE action LIKE 'viewer.%' ORDER BY id");
  const entry = (action: string, actor = "setup") => ({ action, actor_kind: actor, target_kind: "viewer", target_id: String(viewer.id), details: "{}" });
  expect(audit).toEqual([
    entry("viewer.created"),
    entry("viewer.link_issued"),
    entry("viewer.link_used", "system"),
    entry("viewer.link_issued"),
    entry("viewer.removed"),
  ]);
});

test("a new link ends the viewer's earlier unused one", () => {
  const a = createViewer(t.ctx, "Person A", SETUP);
  const b = createViewer(t.ctx, "Person B", SETUP);
  const next = issueViewerLink(t.ctx, a.viewer.id, SETUP);
  expect(linkWorks(t.ctx, a.token)).toBe(false);
  expect(openLink(t.ctx, a.token, null)).toBeNull();
  // Another viewer's link is left alone.
  expect([next.token, b.token].map((x) => linkWorks(t.ctx, x))).toEqual([true, true]);
  expect(visit(t.ctx, openLink(t.ctx, next.token, null)!)).toEqual({ viewerId: a.viewer.id, name: "Person A" });
});

test("a link works for 7 days, and not at the moment it expires", () => {
  const { token, expiresAt } = createViewer(t.ctx, "Person A", SETUP);
  expect(expiresAt).toBe(t.clock.now() + 7 * 86_400_000);
  expect(VIEWER_LINK_TTL_MS).toBe(7 * 86_400_000);
  t.clock.advance(VIEWER_LINK_TTL_MS - 1);
  expect(linkWorks(t.ctx, token)).toBe(true);
  t.clock.advance(1);
  expect(linkWorks(t.ctx, token)).toBe(false);
  expect(openLink(t.ctx, token, null)).toBeNull();
});

test("another sign-in from the same browser ends its earlier session, and a failed one does not", () => {
  const { viewer, token } = createViewer(t.ctx, "Person A", SETUP);
  const first = openLink(t.ctx, token, null)!;
  expect(openLink(t.ctx, token, first)).toBeNull();
  expect(signedIn(t.ctx, first)).toBe(true);
  const second = openLink(t.ctx, issueViewerLink(t.ctx, viewer.id, SETUP).token, first)!;
  expect([first, second].map((s) => signedIn(t.ctx, s))).toEqual([false, true]);
});

test("a sign-in that fails halfway leaves the link unused", () => {
  const { token } = createViewer(t.ctx, "Person A", SETUP);
  t.ctx.db.exec("CREATE TRIGGER no_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'no audit'); END");
  expect(() => openLink(t.ctx, token, null)).toThrow("no audit");
  t.ctx.db.exec("DROP TRIGGER no_audit");
  expect(t.ctx.db.all("SELECT * FROM viewer_sessions")).toEqual([]);
  expect(openLink(t.ctx, token, null)).not.toBeNull();
});
