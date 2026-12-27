import { afterEach, expect, test } from "bun:test";
import { formatLocalTime as serviceTime } from "../../../service/src/scheduler/lab-time";
import type { StatusResponse } from "../../src/core/replies";
import type { ClientState } from "../../src/core/store";
import { STATUS_LINE_WIDTH, statusLine, waitLine } from "../../src/view/status-line";
import { formatCountdown, formatDay, formatLocalTime } from "../../src/view/time";
import { cutName, fitLine, widthOf } from "../../src/view/width";
import { startTestService } from "../support/service";
import { at, holder, MIN, NOW, state, status, TZ } from "../support/status-fixtures";

const IRL_UI = { modelIsIrl: true, modelLabel: "IRL" };
const line = (s: ClientState, now = NOW) => statusLine(s, IRL_UI, now);
const withStatus = (over: Parameters<typeof status>[0]) => state({ status: status(over) });

const held = (over: Partial<StatusResponse["machine"]> = {}): Partial<StatusResponse["machine"]> => ({
  state: "held",
  holder: { display_name: "Person A" },
  turn: { kind: "walk_up", started_at: at(-10 * MIN) },
  phase: "walk_up",
  ...over,
});
const mine = (kind: "walk_up" | "booked", endsAt: string | null) => ({
  machine: { ...held({ held_by_you: true, holder: { display_name: "Person B" }, turn: { kind, started_at: at(-10 * MIN) }, phase: kind }) },
  your_turn: { kind, ends_at: endsAt, limit_at: null, quiet_release_at: null, still_here: false },
});
const waiting = (names: string[], you = false) => ({
  entries: names.map((n, i) => ({ position: i + 1, display_name: n, you: you && i === 0, offered: false })),
  your_position: you ? 1 : null,
});

test("4.6: each footer line of the architecture is produced exactly", () => {
  expect(line(withStatus({ next_booking: { id: 1, owner: { display_name: "Person A" }, yours: false, start_at: at(15 * MIN), end_at: at(75 * MIN) } }))).toBe(
    "IRL · free · nothing booked until 2:00 PM",
  );
  expect(line(withStatus(mine("booked", at(75 * MIN))))).toBe("IRL · yours, booked until 3:00 PM");
  expect(
    line(withStatus({ ...mine("walk_up", null), machine: { ...mine("walk_up", null).machine, free_at: at(14 * MIN + 32_000) }, queue: waiting(["Person C"]) })),
  ).toBe("IRL · yours · 1 person waiting, 14:32 left");
  expect(line(withStatus({ machine: held({ free_at: at(75 * MIN) }), queue: waiting(["Person B"], true) }))).toBe(
    "IRL · in use until 3:00 PM · you're 1st in line",
  );
  expect(line(state({ hold: { mode: "paused", count: 1 } }))).toBe("IRL · paused · your turn ended · press Enter to rejoin");
});

test("every row of the status line table, first match wins", () => {
  const cases: Array<[string, string]> = [
    [statusLine(state({ service: "unreachable" }), { modelIsIrl: false, modelLabel: "claude-sonnet" }, NOW), "IRL · not in use · claude-sonnet has its own terms"],
    [line(state({ service: "not_started", status: null, account: null })), "IRL · not started by the irl command"],
    [line(state({ service: "connecting", status: null })), "IRL · connecting to the lab service"],
    [line(state({ service: "signed_out", status: null, account: null })), "IRL · not signed in · send a message to sign in"],
    [line(state({ service: "client_too_old", status: null })), "IRL · update needed · start irl again or run irl-update"],
    [line(state({ service: "certificate", status: null })), "IRL · the lab's certificate was not accepted · retrying"],
    [line(state({ service: "unreachable", status: null, hold: { mode: "paused", count: 1 } })), "IRL · cannot reach the lab service · retrying"],
    [line(state({ hold: { mode: "paused", count: 1 }, status: status({ machine: { phase: "maintenance" } }) })), "IRL · paused · your turn ended · press Enter to rejoin"],
    [
      line(withStatus({ machine: { phase: "maintenance", free_at: at(135 * MIN) }, maintenance: { mode: false, block: { id: 1, start_at: at(-MIN), end_at: at(135 * MIN) } } })),
      "IRL · maintenance until 4:00 PM",
    ],
    [line(withStatus({ machine: { phase: "maintenance" }, maintenance: { mode: true, block: null } })), "IRL · maintenance"],
    [line(withStatus({ ...mine("booked", at(75 * MIN)), model: { name: "IRL", available: false } })), "IRL · model is loading or down · timers paused"],
    [line(withStatus(mine("booked", at(75 * MIN)))), "IRL · yours, booked until 3:00 PM"],
    [
      line(withStatus({ ...mine("walk_up", null), machine: { ...mine("walk_up", null).machine, free_at: at(5 * MIN) }, queue: waiting(["Person A", "Person C"]) })),
      "IRL · yours · 2 people waiting, 5:00 left",
    ],
    [
      line(withStatus({ ...mine("walk_up", at(15 * MIN)), next_booking: { id: 1, owner: { display_name: "Person A" }, yours: false, start_at: at(15 * MIN), end_at: at(75 * MIN) } })),
      "IRL · yours until 2:00 PM · booked next",
    ],
    [line(withStatus(mine("walk_up", at(15 * MIN)))), "IRL · yours until 2:00 PM · maintenance next"],
    [line(withStatus(mine("walk_up", null))), "IRL · yours · nobody waiting"],
    [
      line(withStatus({ machine: { phase: "offered", offer: { to_you: true, display_name: "Person B", expires_at: at(2 * MIN + 5_000) } } })),
      "IRL · yours to start · 2:05 left to claim",
    ],
    [
      line(
        withStatus({
          machine: { phase: "reserved", reserved: { booking_id: 1, owner: { display_name: "Person B" }, yours: true, no_show_at: at(7 * MIN), end_at: at(75 * MIN) } },
        }),
      ),
      "IRL · your booking is ready · 7:00 left to start",
    ],
    [line(withStatus({ machine: { phase: "handover", handover_until: at(4_200) } })), "IRL · changing hands · ready in 5 s"],
    [
      line(withStatus({ machine: held({ free_at: at(75 * MIN), free_at_may_move: true }), queue: waiting(["Person B", "Person C"], true) })),
      "IRL · in use until 3:00 PM or later · you're 1st in line",
    ],
    [line(withStatus({ machine: held(), queue: { entries: [], your_position: 3 } })), "IRL · in use · you're 3rd in line"],
    [line(withStatus({ machine: held({ free_at: at(75 * MIN) }) })), "IRL · in use by Person A until 3:00 PM"],
    [line(withStatus({ machine: held({ free_at: at(75 * MIN), free_at_may_move: true }) })), "IRL · in use by Person A until 3:00 PM or later"],
    [line(withStatus({ machine: held() })), "IRL · in use by Person A"],
    [
      line(
        withStatus({
          machine: { phase: "reserved", reserved: { booking_id: 1, owner: { display_name: "Person A" }, yours: false, no_show_at: at(7 * MIN), end_at: at(75 * MIN) } },
        }),
      ),
      "IRL · reserved for Person A until 3:00 PM",
    ],
    [line(withStatus({ next_booking: { id: 1, owner: { display_name: "Person A" }, yours: false, start_at: at(15 * MIN), end_at: at(75 * MIN) } })), "IRL · free · nothing booked until 2:00 PM"],
    [line(withStatus({})), "IRL · free · nothing booked"],
  ];
  for (const [actual, expected] of cases) expect(actual).toBe(expected);
  // Ordinals past the first few.
  for (const [n, word] of [[2, "2nd"], [11, "11th"], [12, "12th"], [13, "13th"], [21, "21st"], [22, "22nd"], [104, "104th"]] as const) {
    expect(line(withStatus({ machine: held(), queue: { entries: [], your_position: n } }))).toBe(`IRL · in use · you're ${word} in line`);
  }
});

test("Review Focus 4: an 80-character name or a 60-character model name never makes a line longer than 78 columns", () => {
  const long = "Person A ".repeat(9).slice(0, 80);
  const wide = "名".repeat(80);
  const model = "m".repeat(60);
  const lines: string[] = [statusLine(state(), { modelIsIrl: false, modelLabel: model }, NOW)];
  expect(lines[0]).toBe(`IRL · not in use · ${"m".repeat(40)}… has its own terms`);
  for (const name of [long, wide]) {
    const person = { display_name: name };
    lines.push(
      line(withStatus({ machine: held({ holder: person, free_at: at(75 * MIN), free_at_may_move: true }) })),
      line(withStatus({ machine: { phase: "reserved", reserved: { booking_id: 1, owner: person, yours: false, no_show_at: null, end_at: at(-13 * 60 * MIN + 75 * MIN) } } })),
      line(withStatus({ machine: held({ free_at: at(75 * MIN), free_at_may_move: true }), queue: { entries: [], your_position: 104 } })),
      line(withStatus({ ...mine("walk_up", null), machine: { ...mine("walk_up", null).machine, free_at: at(300 * MIN) }, queue: waiting(Array(120).fill(name)) })),
    );
  }
  expect(lines[1]).toBe(`IRL · in use by ${long.slice(0, 19)}… until 3:00 PM or later`);
  for (const l of lines) expect(widthOf(l)).toBeLessThanOrEqual(78);
});

const savedTz = process.env.TZ;
afterEach(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

test("Review Focus 5: times follow status.time_zone, not the laptop's", () => {
  process.env.TZ = "Asia/Tokyo";
  const s = withStatus({ machine: held({ free_at: "2026-12-14T21:00:00Z" }) });
  expect(s.status?.time_zone).toBe(TZ);
  expect(line(s)).toBe("IRL · in use by Person A until 3:00 PM");
  expect(formatLocalTime(Date.parse("2026-12-14T21:00:00Z"), TZ)).toBe("3:00 PM");
  // The copy has the service's output (S-23).
  for (let ms = NOW; ms < NOW + 24 * 60 * MIN; ms += 47 * MIN) expect(formatLocalTime(ms, TZ)).toBe(serviceTime(ms, TZ));
  // 23:30 in Chicago is already the next day in Tokyo.
  expect(formatDay(Date.parse("2026-12-15T05:30:00Z"), TZ)).toBe("Mon 14");
});

test("countdowns are m:ss, rounded up, and never negative", () => {
  expect(formatCountdown(14 * MIN + 32_000)).toBe("14:32");
  expect(formatCountdown(14 * MIN + 31_001)).toBe("14:32");
  expect(formatCountdown(75 * MIN)).toBe("75:00");
  expect(formatCountdown(-5_000)).toBe("0:00");
});

test("names and lines are cut to their width with an ellipsis", () => {
  expect(cutName("Person A")).toBe("Person A");
  expect(cutName("A".repeat(21))).toBe(`${"A".repeat(19)}…`);
  expect(cutName("名".repeat(20))).toBe(`${"名".repeat(9)}…`);
  expect(widthOf(cutName("名".repeat(20)))).toBeLessThanOrEqual(20);
  expect(fitLine("abcdef", 6)).toBe("abcdef");
  expect(fitLine("abcdefg", 6)).toBe("abcde…");
});

test("paused timers (S-22) leave no deadline, and those lines drop their time", () => {
  expect(line(withStatus(mine("booked", null)))).toBe("IRL · yours, booked");
  expect(line(withStatus({ ...mine("walk_up", null), queue: waiting(["Person A"]) }))).toBe("IRL · yours · 1 person waiting");
  expect(line(withStatus({ machine: { phase: "offered", offer: { to_you: true, display_name: "Person B", expires_at: null } } }))).toBe("IRL · yours to start");
  expect(
    line(withStatus({ machine: { phase: "reserved", reserved: { booking_id: 1, owner: { display_name: "Person B" }, yours: true, no_show_at: null, end_at: at(75 * MIN) } } })),
  ).toBe("IRL · your booking is ready");
  expect(line(withStatus({ machine: { phase: "handover", handover_until: null } }))).toBe("IRL · changing hands");
  // In contact, before the first status arrives.
  expect(line(state({ status: null }))).toBe("IRL · connecting to the lab service");
});

test("PA-108: maintenance ends at the service's free_at, through back-to-back blocks, and has no end while the switch is on", () => {
  const block = { id: 1, start_at: at(-MIN), end_at: at(75 * MIN) };
  expect(line(withStatus({ machine: { phase: "maintenance", free_at: at(135 * MIN) }, maintenance: { mode: false, block } }))).toBe("IRL · maintenance until 4:00 PM");
  expect(line(withStatus({ machine: { phase: "maintenance", free_at: null }, maintenance: { mode: true, block } }))).toBe("IRL · maintenance");
});

test("PA-108: a walk-up turn says booked next only when a booking starts at its end, and maintenance next otherwise", () => {
  const booking = (start: string) => ({ id: 1, owner: { display_name: "Person A" }, yours: false, start_at: start, end_at: at(240 * MIN) });
  // A maintenance block at 2:00 PM comes before the next booking at 3:00 PM.
  expect(line(withStatus({ ...mine("walk_up", at(15 * MIN)), next_booking: booking(at(75 * MIN)) }))).toBe("IRL · yours until 2:00 PM · maintenance next");
  // The same instant written another way still matches.
  expect(line(withStatus({ ...mine("walk_up", at(15 * MIN)), next_booking: booking(at(15 * MIN).replace(".000Z", "Z")) }))).toBe(
    "IRL · yours until 2:00 PM · booked next",
  );
});

test("PA-108: a time on another day than the lab's current day shows its day first", () => {
  // NOW is Mon 14 at 1:45 PM in the lab. Fri 18 at 2:00 PM, and Tue 15 at 12:30 AM, which is still Mon 14 in UTC.
  const fri = "2026-12-18T20:00:00Z";
  const tueEarly = "2026-12-15T06:30:00Z";
  const booking = (start: string) => ({ id: 1, owner: { display_name: "Person A" }, yours: false, start_at: start, end_at: start });
  expect(line(withStatus({ next_booking: booking(fri) }))).toBe("IRL · free · nothing booked until Fri 18, 2:00 PM");
  expect(line(withStatus({ next_booking: booking(tueEarly) }))).toBe("IRL · free · nothing booked until Tue 15, 12:30 AM");
  // 11:59 PM is still today.
  expect(line(withStatus({ next_booking: booking("2026-12-15T05:59:00Z") }))).toBe("IRL · free · nothing booked until 11:59 PM");
  expect(line(withStatus(mine("booked", tueEarly)))).toBe("IRL · yours, booked until Tue 15, 12:30 AM");
  expect(line(withStatus({ ...mine("walk_up", fri), next_booking: booking(fri) }))).toBe("IRL · yours until Fri 18, 2:00 PM · booked next");
  expect(line(withStatus({ machine: held({ free_at: tueEarly, free_at_may_move: true }), queue: waiting(["Person B"], true) }))).toBe(
    "IRL · in use until Tue 15, 12:30 AM or later · you're 1st in line",
  );
  expect(line(withStatus({ machine: { phase: "maintenance", free_at: fri }, maintenance: { mode: false, block: null } }))).toBe("IRL · maintenance until Fri 18, 2:00 PM");
  // The longest lines with a day still fit.
  const name = "W".repeat(80);
  for (const l of [
    line(withStatus({ machine: held({ holder: { display_name: name }, free_at: "2026-12-16T18:00:00Z", free_at_may_move: true }) })),
    line(withStatus({ machine: { phase: "reserved", reserved: { booking_id: 1, owner: { display_name: name }, yours: false, no_show_at: null, end_at: "2026-12-16T18:00:00Z" } } })),
    line(withStatus({ machine: held({ free_at: "2026-12-16T18:00:00Z", free_at_may_move: true }), queue: { entries: [], your_position: 104 } })),
  ]) {
    expect(l).toContain("Wed 16, 12:00 PM");
    expect(widthOf(l)).toBeLessThanOrEqual(78);
  }
});

test("PA-108: a walk-up turn whose holder has an own booking before its end says only the end", () => {
  const own = { id: 2, owner: { display_name: "Person B" }, yours: true, start_at: at(-15 * MIN + 45 * MIN), end_at: at(60 * MIN) };
  // B's own booking at 2:15 PM, and A's booking at 2:45 PM, where the service ends B's walk-up turn.
  expect(line(withStatus({ ...mine("walk_up", at(60 * MIN)), next_booking: own }))).toBe("IRL · yours until 2:45 PM");
});

test("PA-108: an offer to another person is not read as free", async () => {
  const t = startTestService();
  try {
    const a = t.user("Person A");
    const b = t.user("Person B");
    const c = t.user("Person C");
    // A joins the free machine and is offered it at once (PA-37). B joins behind A. C is not in line.
    t.setKey(a.key);
    expect((await t.api.joinQueue()).offered).toBe(true);
    t.setKey(b.key);
    await t.api.joinQueue();
    const forB = await t.api.status();
    t.setKey(c.key);
    const forC = await t.api.status();
    expect(forB.machine.phase).toBe("offered");
    const now = Date.parse(forB.now);
    expect(statusLine(state({ status: forB }), IRL_UI, now)).toBe("IRL · offered to Person A · you're 2nd in line");
    expect(statusLine(state({ status: forC }), IRL_UI, now)).toBe("IRL · offered to Person A");
  } finally {
    t.cleanup();
  }
});

test("the line of `irl run` names who has the machine and the place in line, and only while a request waits", () => {
  const hold = { mode: "waiting", count: 1 } as const;
  const inLine = { machine: held({ free_at: at(15 * MIN), free_at_may_move: true }), queue: waiting(["Person B"], true) };
  expect(waitLine(state({ hold, status: status(inLine) }), NOW)).toBe("IRL · in use by Person A until 2:00 PM or later · you're 1st in line");
  expect(waitLine(state({ hold, status: status({ ...inLine, machine: { phase: "handover", handover_until: at(40_000) } }) }), NOW)).toBe(
    "IRL · changing hands · ready in 40 s · you're 1st in line",
  );
  const offer = { display_name: "Person B", to_you: true, expires_at: at(MIN) };
  for (const s of [
    state({ status: status(inLine) }),
    state({ hold: { mode: "paused", count: 1 }, status: status(inLine) }),
    state({ hold, status: null }),
    state({ hold, status: status({ machine: held() }) }),
    // The request is sent at once on an offer, so it no longer waits.
    state({ hold, status: status({ ...inLine, machine: { phase: "offered", offer } }) }),
  ])
    expect(waitLine(s, NOW)).toBeNull();
  // PA-423: a request that waits without a status that can be read.
  expect(waitLine(state({ hold, service: "mismatch", status: null }), NOW)).toBe("IRL · client and service versions do not match · run irl-update");
  expect(waitLine(state({ service: "mismatch", status: null }), NOW)).toBeNull();
});

test("PA-330: an admin's line ends with the unread alerts when all of it fits in 78 columns", () => {
  const ADMIN = { userId: 2, displayName: "Person B", role: "admin", limitedUntil: null } as const;
  const admin = (alerts: number | null, over: Parameters<typeof status>[0] = {}) => state({ account: ADMIN, status: status({ ...over, alerts }) });
  const free = "IRL · free · nothing booked";
  for (const [n, end] of [[null, ""], [0, ""], [1, " · 1 alert"], [12, " · 12 alerts"]] as const) expect(line(admin(n))).toBe(free + end);
  // A status read before the account became staff.
  expect(line(state({ status: status({ alerts: 2 }) }))).toBe(free);
  // Another model in use does not hide it.
  const other = (modelLabel: string) => statusLine(admin(1), { modelIsIrl: false, modelLabel }, NOW);
  const full = `IRL · not in use · ${"m".repeat(31)} has its own terms · 1 alert`;
  expect(widthOf(full)).toBe(78);
  expect(other("m".repeat(31))).toBe(full);
  expect(other("m".repeat(32))).toBe(`IRL · not in use · ${"m".repeat(32)} has its own terms`);
  // `irl run` never says it.
  const waits = { machine: held(), queue: waiting(["Person B"], true) };
  expect(waitLine({ ...admin(3, waits), hold: { mode: "waiting", count: 1 } }, NOW)).toBe("IRL · in use by Person A · you're 1st in line");
});

test("PA-423: in a phase of a later release the line says who has the machine, or that the versions do not match", () => {
  const MISMATCH = "IRL · client and service versions do not match · run irl-update";
  const drawn = (over: Parameters<typeof state>[0]) => statusLine(state(over), { modelIsIrl: true, modelLabel: "IRL" }, NOW);
  expect(widthOf(MISMATCH)).toBeLessThanOrEqual(STATUS_LINE_WIDTH);
  expect(drawn({ service: "mismatch", status: null })).toBe(MISMATCH);
  expect(drawn({ status: status({ machine: { phase: "unknown" } }) })).toBe(MISMATCH);
  expect(drawn({ status: status({ machine: { state: "unknown" } }) })).toBe(MISMATCH);
  expect(drawn({ status: status({ machine: { phase: "unknown", offer: { to_you: true, display_name: "Person B", expires_at: null } } }) })).toBe(MISMATCH);
  expect(drawn({ status: status({ machine: { phase: "unknown", state: "held", holder: { display_name: "Person C" } } }) })).toBe("IRL · in use by Person C");
  const mine = { ends_at: null, limit_at: null, quiet_release_at: null, still_here: false };
  expect(drawn({ status: status({ machine: { phase: "unknown", state: "held" }, your_turn: { ...mine, kind: "unknown" } }) })).toBe("IRL · yours · nobody waiting");
});

test("an offer shows in the line while the agent is paused, but not in a state of a later release", () => {
  const hold = { mode: "paused" as const, count: 1 };
  const offer = { to_you: true, display_name: "Person B", expires_at: at(2 * MIN) };
  expect(line(state({ hold, status: status({ machine: { phase: "offered", offer } }) }))).toBe("IRL · yours to start · 2:00 left to claim");
  expect(line(state({ hold, status: status({ machine: { phase: "unknown", offer } }) }))).toBe("IRL · paused · your turn ended · press Enter to rejoin");
});

/** Four seats, `n` of them held. */
const seats = (n: number) => ({ capacity: 4, holders: ["Person A", "Person C", "Person D", "Person E"].slice(0, n).map((name) => holder(name)) });
const nextAt = (start: string) => ({ id: 1, owner: { display_name: "Person A" }, yours: false, start_at: start, end_at: at(24 * 60 * MIN) });

test("S-21: with several seats the line counts the seats in use, and names nobody as the one who has the machine", () => {
  const until = { free_at: at(75 * MIN), free_at_may_move: true };
  const reserved = { booking_id: 1, owner: { display_name: "Person A" }, yours: false, no_show_at: null, end_at: at(75 * MIN) };
  const own = (kind: "walk_up" | "booked", end: string | null, n: number) => ({ ...mine(kind, end), machine: { ...mine(kind, end).machine, ...seats(n) } });
  const cases: Array<[Parameters<typeof status>[0], string]> = [
    [{ machine: seats(2) }, "IRL · free · 2 of 4 seats in use"],
    [{ machine: seats(0), next_booking: nextAt(at(15 * MIN)) }, "IRL · free · 0 of 4 seats in use · next booking 2:00 PM"],
    [{ machine: seats(2), next_booking: nextAt("2026-12-18T20:00:00Z") }, "IRL · free · 2 of 4 seats in use · next booking Fri 18, 2:00 PM"],
    [{ machine: { ...held(until), ...seats(4) } }, "IRL · all 4 seats in use until 3:00 PM or later"],
    [{ machine: { ...held(until), ...seats(4) }, queue: waiting(["Person B"], true) }, "IRL · all 4 seats in use until 3:00 PM or later · you're 1st in line"],
    // A seat that is kept for someone is taken, and not in use.
    [{ machine: { ...held(until), ...seats(3) } }, "IRL · all 4 seats taken until 3:00 PM or later"],
    [{ machine: { phase: "reserved", reserved, free_at: at(75 * MIN), ...seats(3) } }, "IRL · all 4 seats taken until 3:00 PM"],
    [{ machine: { phase: "offered", offer: { to_you: false, display_name: "Person A", expires_at: null }, ...seats(3) }, queue: { entries: [], your_position: 2 } }, "IRL · a seat is offered to Person A · you're 2nd in line"],
    [{ machine: { phase: "handover", handover_until: at(4_200), ...seats(3) } }, "IRL · a seat is changing hands · ready in 5 s · 3 of 4 seats in use"],
    [own("booked", at(75 * MIN), 3), "IRL · yours, booked until 3:00 PM · 3 of 4 seats in use"],
    [own("walk_up", null, 1), "IRL · yours · nobody waiting · 1 of 4 seats in use"],
    // An admin took seats away while people worked.
    [{ ...own("walk_up", null, 3), machine: { ...own("walk_up", null, 3).machine, capacity: 2 } }, "IRL · yours · nobody waiting · 3 people on 2 seats"],
    [{ ...own("walk_up", at(15 * MIN), 3), next_booking: nextAt(at(15 * MIN)) }, "IRL · yours until 2:00 PM · booked next · 3 of 4 seats in use"],
    [{ machine: { phase: "maintenance", ...seats(0) } }, "IRL · maintenance"],
  ];
  for (const [over, expected] of cases) {
    expect(line(withStatus(over))).toBe(expected);
    expect(widthOf(expected)).toBeLessThanOrEqual(STATUS_LINE_WIDTH);
  }
  // One seat, named by the service: the lines of before.
  const one = { capacity: 1, holders: [holder("Person A")] };
  expect(line(withStatus({ machine: { ...held(until), ...one } }))).toBe("IRL · in use by Person A until 3:00 PM or later");
  expect(line(withStatus({ machine: { capacity: 1, holders: [] } }))).toBe("IRL · free · nothing booked");
});

test("S-21: only the holder whose turn a waiting person limits is told the time left", () => {
  const turn = (limit: string | null, ends: string | null = null) => {
    const m = mine("walk_up", ends);
    return line(withStatus({ machine: { ...m.machine, free_at: limit ?? ends, ...seats(4) }, your_turn: { ...m.your_turn, limit_at: limit }, queue: waiting(["Person F"]) }));
  };
  expect(turn(at(5 * MIN))).toBe("IRL · yours · 1 person waiting, 5:00 left · 4 of 4 seats in use");
  expect(turn(null)).toBe("IRL · yours · 1 person waiting · 4 of 4 seats in use");
  expect(turn(null, at(15 * MIN))).toBe("IRL · yours until 2:00 PM · maintenance next · 4 of 4 seats in use");
});

test("S-21: the seats and the next booking leave room for the alerts and for the place in line of `irl run`", () => {
  const admin = (over: Parameters<typeof status>[0]) =>
    line(state({ account: { userId: 2, displayName: "Person B", role: "admin", limitedUntil: null }, status: status({ ...over, alerts: 12 }) }));
  const fri = "2026-12-18T20:00:00Z";
  const own = { ...mine("walk_up", fri), machine: { ...mine("walk_up", fri).machine, ...seats(3) } };
  expect(line(withStatus(own))).toBe("IRL · yours until Fri 18, 2:00 PM · maintenance next · 3 of 4 seats in use");
  expect(admin(own)).toBe("IRL · yours until Fri 18, 2:00 PM · maintenance next · 12 alerts");
  expect(admin({ machine: seats(2), next_booking: nextAt(at(15 * MIN)) })).toBe("IRL · free · 2 of 4 seats in use · next booking 2:00 PM · 12 alerts");
  const waits = (machine: Partial<StatusResponse["machine"]>) =>
    waitLine(state({ hold: { mode: "waiting", count: 1 }, status: status({ machine, queue: waiting(["Person B"], true) }) }), NOW);
  expect(waits({ ...held({ free_at: at(15 * MIN), free_at_may_move: true }), ...seats(4) })).toBe("IRL · all 4 seats in use until 2:00 PM or later · you're 1st in line");
  expect(waits({ phase: "handover", handover_until: at(40_000), ...seats(3) })).toBe("IRL · a seat is changing hands · ready in 40 s · you're 1st in line");
});
