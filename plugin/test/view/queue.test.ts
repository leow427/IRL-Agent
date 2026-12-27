import { expect, test } from "bun:test";
import { queueScreen } from "../../src/view/queue";
import { widthOf } from "../../src/view/width";
import { at, holder, MIN, NOW, status } from "../support/status-fixtures";

const entries = (names: string[], you = -1) => names.map((n, i) => ({ position: i + 1, display_name: n, you: i === you, offered: false }));
const busy = (holder: string, people: string[], you = -1) =>
  status({
    machine: {
      state: "held",
      holder: { display_name: holder },
      turn: { kind: "walk_up", started_at: at(-10 * MIN) },
      phase: "walk_up",
      free_at: at(15 * MIN),
    },
    queue: { entries: entries(people, you), your_position: you < 0 ? null : you + 1 },
    next_booking: { id: 1, owner: { display_name: "Person C" }, yours: false, start_at: at(135 * MIN), end_at: at(195 * MIN) },
  });

test("the queue screen lists the holder, the line with positions and the next booking", () => {
  expect(queueScreen(busy("Person A", ["Person B", "Person C"], 0), NOW)).toEqual([
    "The machine and its queue · times in the lab's zone, America/Chicago",
    "",
    "Person A holds the machine until 2:00 PM.",
    "",
    "Waiting:",
    "  1. Person B (you)",
    "  2. Person C",
    "",
    "Booked next: Person C, 4:00 PM to 5:00 PM.",
    "",
    "l: leave the queue · Escape: back",
  ]);
  // Not in line: j joins.
  const free = queueScreen(status(), NOW);
  expect(free).toContain("Nobody holds the machine.");
  expect(free).toContain("Nobody is waiting.");
  expect(free).toContain("Nothing is booked next.");
  expect(free.at(-1)).toBe("j: join the queue · Escape: back");
  // The caller's own turn, and a booking of the caller's next.
  const mine = status({
    machine: { state: "held", held_by_you: true, holder: { display_name: "Person B" }, turn: { kind: "booked", started_at: at(-10 * MIN) }, phase: "booked", free_at: at(75 * MIN) },
    next_booking: { id: 2, owner: { display_name: "Person B" }, yours: true, start_at: at(135 * MIN), end_at: at(195 * MIN) },
  });
  const lines = queueScreen(mine, NOW);
  expect(lines).toContain("You hold the machine, booked until 3:00 PM.");
  expect(lines).toContain("Booked next: you, 4:00 PM to 5:00 PM.");
  expect(lines.at(-1)).toBe("Escape: back");
  // An offer and a reservation are named.
  expect(queueScreen(status({ machine: { phase: "offered", offer: { to_you: false, display_name: "Person C", expires_at: null } } }), NOW)).toContain(
    "The machine is offered to Person C.",
  );
  expect(
    queueScreen(status({ machine: { phase: "reserved", reserved: { booking_id: 3, owner: { display_name: "Person C" }, yours: false, no_show_at: null, end_at: at(60 * MIN) } } }), NOW),
  ).toContain("The machine is reserved for Person C until 2:45 PM.");
  expect(queueScreen(null, NOW)).toEqual(["The queue cannot be shown: the lab service cannot be reached, or you are", "not signed in.", "", "Escape: back"]);
});

test("no queue line is wider than 80 columns with 80-character names", () => {
  const long = (c: string) => c.repeat(80);
  const s = busy(long("A"), [long("B"), long("C")], 1);
  s.next_booking!.owner.display_name = long("D");
  const lines = queueScreen(s, NOW);
  for (const l of lines) expect(widthOf(l)).toBeLessThanOrEqual(80);
  // The name is cut, never the words and times after it.
  expect(lines.some((l) => l.startsWith("  1. BBB") && l.endsWith("…"))).toBe(true);
  expect(lines.some((l) => l.startsWith("  2. CCC") && l.endsWith("… (you)"))).toBe(true);
  expect(lines.some((l) => l.startsWith("AAA") && l.endsWith("… holds the machine until 2:00 PM."))).toBe(true);
  expect(lines.some((l) => l.startsWith("Booked next: DDD") && l.endsWith("…, 4:00 PM to 5:00 PM."))).toBe(true);
  const reserved = status({ machine: { phase: "reserved", reserved: { booking_id: 3, owner: { display_name: long("E") }, yours: false, no_show_at: null, end_at: at(60 * MIN) } } });
  expect(queueScreen(reserved, NOW).some((l) => l.endsWith("… until 2:45 PM."))).toBe(true);
  const offered = status({ machine: { phase: "offered", offer: { to_you: false, display_name: long("F"), expires_at: null } } });
  for (const l of queueScreen(offered, NOW)) expect(widthOf(l)).toBeLessThanOrEqual(80);
});

test("PA-423: without a phase or a status that this client knows, the screen says so and offers no place", () => {
  const MISMATCH = "The versions of this client and the lab service do not match. Start irl again, or run irl-update.";
  const drawn = queueScreen(status({ machine: { phase: "unknown" } }), NOW).join("\n").replaceAll("\n", " ");
  expect(drawn).toContain(`What the machine does is not known. ${MISMATCH}`);
  expect(drawn).not.toContain("j: join");
  expect(queueScreen(null, NOW, true).join(" ")).toStartWith(`The queue cannot be shown. ${MISMATCH}`);
});

test("S-21: with several seats every holder is listed with the time they are expected to finish", () => {
  const holders = [
    holder("Person A", { free_at: at(15 * MIN), free_at_may_move: true }),
    holder("Person B", { you: true, kind: "booked", free_at: at(75 * MIN) }),
    holder("W".repeat(80)),
  ];
  const drawn = (machine: Parameters<typeof status>[0] extends infer T ? NonNullable<T> extends { machine?: infer M } ? M : never : never) =>
    queueScreen(status({ machine: { capacity: 4, holders, ...machine } }), NOW).slice(2, -5);
  const list = ["3 of 4 seats in use:", "  Person A until 2:00 PM or later", "  Person B (you), booked until 3:00 PM", `  ${"W".repeat(19)}…`];
  const own = { state: "held" as const, held_by_you: true, holder: { display_name: "Person B" }, phase: "booked" as const };
  expect(drawn(own)).toEqual([...list, ""]);
  const last = (m: Parameters<typeof drawn>[0]) => drawn(m)[4];
  expect(last({ phase: "offered", offer: { to_you: true, display_name: "Person B", expires_at: null } })).toBe("A seat is offered to you.");
  expect(last({ phase: "reserved", reserved: { booking_id: 3, owner: { display_name: "Person C" }, yours: false, no_show_at: null, end_at: at(60 * MIN) } })).toBe("A seat is reserved for Person C until 2:45 PM.");
  expect(last({ phase: "handover" })).toBe("A seat is changing hands.");
  expect(drawn({ phase: "maintenance", holders: [] })[0]).toBe("The machine is down for maintenance.");
  expect(drawn({ holders: [] })[0]).toBe("0 of 4 seats in use.");
  expect(drawn({ phase: "unknown", holders: [] }).join(" ")).toContain("What the machine does is not known.");
  // A free seat can be joined for, and one seat keeps its sentence.
  expect(queueScreen(status({ machine: { capacity: 4, holders } }), NOW).at(-1)).toBe("j: join the queue · Escape: back");
  expect(drawn({ capacity: 1, state: "held", holder: { display_name: "Person A" }, holders: holders.slice(0, 1), free_at: at(15 * MIN) })[0]).toBe("Person A holds the machine until 2:00 PM.");
});
