import { expect, test } from "bun:test";
import { z } from "zod";
import * as shared from "../src/index";
import { tolerant, type Tolerant } from "../src/tolerant";

const Schema = z.object({
  phase: z.enum(["free", "held"]),
  cards: z.array(z.discriminatedUnion("type", [z.object({ type: z.literal("a"), by: z.enum(["x", "z"]) }), z.object({ type: z.literal("b") })])).max(3),
  state: z.discriminatedUnion("state", [z.object({ state: z.literal("on"), at: z.string() }), z.object({ state: z.literal("off") })]),
  done: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), error: z.enum(["e", "g"]) })]),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  later: z.number().optional(),
  alerts: z.number().nullable().default(null),
});
const GOOD = { phase: "free", cards: [{ type: "a", by: "x" }], state: { state: "off" }, done: { ok: true }, details: { a: 1 }, later: 2, alerts: 3 };
const read = (over: object) => tolerant(Schema).parse({ ...GOOD, ...over });

test("PA-423: a tolerant reader reads what its schema reads, and turns every unknown value into unknown", () => {
  expect(read({})).toEqual(Schema.parse(GOOD) as Tolerant<z.infer<typeof Schema>>);
  expect(read({ phase: "cleaning" }).phase).toBe("unknown");
  expect(read({ cards: [{ type: "c", text: "new" }, { type: "a", by: "y" }, { type: "b", more: 1 }] }).cards).toEqual([{ type: "a", by: "unknown" }, { type: "b" }]);
  expect(read({ state: { state: "broken", at: 1 } }).state).toEqual({ state: "unknown" });
  expect(read({ done: { ok: false, error: "f" } }).done).toEqual({ ok: false, error: "unknown" });
  expect(read({ details: { a: true, b: [1], c: null } }).details).toEqual({ a: "true", b: "[1]", c: null });
  const { later: _, alerts: __, ...old } = GOOD;
  expect(tolerant(Schema).parse(old)).toMatchObject({ alerts: null });
});

test("PA-423: what is missing, of another type or a known kind with missing fields is refused, and the schema stays strict", () => {
  for (const bad of [{ phase: 1 }, { phase: undefined }, { cards: {} }, { cards: [{}] }, { cards: Array(4).fill({ type: "b" }) }, { state: { state: "on" } }, { done: { ok: "maybe" } }, { later: "2" }])
    expect(tolerant(Schema).safeParse({ ...GOOD, ...bad }).success, JSON.stringify(bad)).toBe(false);
  expect(Schema.safeParse({ ...GOOD, phase: "cleaning" }).success).toBe(false);
});

test("PA-423: every reply and event schema has a tolerant reader, and one that would not be tolerant is refused", () => {
  const replies = Object.entries(shared).filter(([name, s]) => s instanceof z.ZodType && /(Response|Event|ErrorBody)$/.test(name));
  expect(replies.length).toBeGreaterThan(40);
  for (const [name, s] of replies) expect(() => tolerant(s as z.ZodType), name).not.toThrow();
  expect(() => tolerant(z.object({ x: z.tuple([z.string()]) }))).toThrow("tuple");
});
