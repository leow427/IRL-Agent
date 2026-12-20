import { expect, test } from "bun:test";
import { openTestDb } from "../support/test-db";

test("migration 0008: a viewer has one unused link, removal takes the links and sessions along, and an id is never reused", () => {
  const { db, cleanup } = openTestDb();
  const add = () => db.run("INSERT INTO viewers (name, created_at) VALUES ('Person A', 0)").lastInsertRowid;
  const link = (viewer: number, hash: string) => db.run("INSERT INTO viewer_links (viewer_id, token_hash, expires_at) VALUES (?, ?, 1)", viewer, hash);
  const id = add();
  link(id, "a");
  expect(() => link(id, "b")).toThrow("UNIQUE");
  for (const hash of ["s1", "s2"]) db.run("INSERT INTO viewer_sessions (token_hash, viewer_id, last_visit_at) VALUES (?, ?, 0)", hash, id);
  expect(() => link(99, "c")).toThrow("FOREIGN KEY");

  db.run("DELETE FROM viewers WHERE id = ?", id);
  expect(db.all("SELECT * FROM viewer_links")).toEqual([]);
  expect(db.all("SELECT * FROM viewer_sessions")).toEqual([]);
  expect(add()).toBe(id + 1);
  cleanup();
});
