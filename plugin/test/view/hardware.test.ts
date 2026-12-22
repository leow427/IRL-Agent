import { expect, test } from "bun:test";
import type { AdminHardwareResponse, HardwareWindow } from "@irl/shared";
import { HARDWARE_WINDOWS } from "@irl/shared";
import { HARDWARE_WINDOW_NAMES, HARDWARE_WINDOWS as CYCLE, hardwareView } from "../../src/view/hardware";
import { widthOf } from "../../src/view/width";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const SPAN: Record<HardwareWindow, number> = { "1h": HOUR, "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY, "365d": 365 * DAY };
/** 3:05 PM in the lab. */
const TO = Date.parse("2026-12-20T21:05:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

/** 72 points, the last ones given and `empty` before them. */
const points = (last: Array<number | null>, empty: number | null = null) => [...Array<number | null>(72 - last.length).fill(empty), ...last];
const NONE = { avg: points([]), max: points([]) };
const CURRENT: NonNullable<AdminHardwareResponse["current"]> = {
  at: iso(TO - 12_000), gpu_name: "Test GPU", gpu_util_pct: 87, vram_used_mib: 20_480, vram_total_mib: 24_576, gpu_temp_c: 61, gpu_power_w: 320.4,
  ram_used_gib: 30.25, ram_total_gib: 64, engine_uptime_s: (10 * DAY + 3 * HOUR) / 1000, engine_version: "0.0.0-test",
};

const hardware = (o: Partial<AdminHardwareResponse> = {}): AdminHardwareResponse => {
  const window = o.window ?? "24h";
  return {
    window,
    from: iso(TO - SPAN[window]),
    to: iso(TO),
    bucket_ms: SPAN[window] / 72,
    time_zone: "America/Chicago",
    requests_kept_days: 90,
    service_started_at: "2026-12-14T15:00:00.000Z",
    current: CURRENT,
    failing_since: null,
    series: {
      gpu_util_pct: { avg: points([0, 50, 76]), max: points([0, 80, 100]) },
      vram_used_mib: { avg: points([12_288, 20_480]), max: points([12_288, 21_811]) },
      gpu_temp_c: { avg: points([30, 60]), max: points([30, 70]) },
      gpu_power_w: { avg: points([100, 300]), max: points([100, 410]) },
      tokens_per_s: points([30, 47, null]),
      ttft_ms: points([2000, 800]),
      requests: points([4, 8], 0),
      errors: points([1, 3], 0),
    },
    vram_total_mib: 24_576,
    errors_by_code: [{ code: "model_unavailable", count: 3 }, { code: "stalled", count: 1 }],
    outages: [],
    ...o,
  };
};
const nothing = (o: Partial<AdminHardwareResponse> = {}) =>
  hardware({
    current: null,
    vram_total_mib: null,
    series: { gpu_util_pct: NONE, vram_used_mib: NONE, gpu_temp_c: NONE, gpu_power_w: NONE, tokens_per_s: points([]), ttft_ms: points([]), requests: points([], 0), errors: points([], 0) },
    errors_by_code: [],
    ...o,
  });
const text = (o: Partial<AdminHardwareResponse> = {}) => hardwareView(hardware(o)).join(" ");

test("10.3: GPU load, video memory, temperature, power, tokens per second, time to first token and errors are each shown", () => {
  const axis = `Sat 19, 3:05 PM${" ".repeat(42)}Sun 20, 3:05 PM`;
  const chart = (blocks: string, blank = " ") => blank.repeat(72 - blocks.length) + blocks;
  expect(hardwareView(hardware())).toEqual([
    "Last 24 hours, to 2026-12-20 3:05 PM lab time",
    "",
    "Now (less than a minute ago): Test GPU, load 87 percent, video memory 20 of",
    "24 GiB, 61 degrees C, 320 W. System memory 30.3 of 64 GiB.",
    "",
    "Each column covers 20 minutes. Blank columns mean no reading. Averages are",
    "the mean of the columns.",
    "",
    "GPU load: now 87 percent, average 42, highest 100.",
    chart("▁▅▆"),
    axis,
    "",
    "Video memory: now 20 of 24 GiB, highest 21.3.",
    chart("▅▇"),
    axis,
    "",
    "GPU temperature: now 61 degrees C, highest 70.",
    chart("▅█"),
    axis,
    "",
    "GPU power: now 320 W, average 200, highest 410.",
    chart("▃█"),
    axis,
    "",
    "Tokens per second, by column: latest 47, average 38.5.",
    chart("▅█ "),
    axis,
    "",
    "Time to first token, by column: latest 0.8 s, average 1.4 s, highest 2 s.",
    chart("█▄"),
    axis,
    "",
    "Requests: 12 in this window, 4 errors. Refused requests are not counted.",
    chart("▅█", "▁"),
    axis,
    "Errors: 3 model unavailable, 1 stalled.",
    "",
    "Service up since 2026-12-14 9:00 AM.",
    "No outages recorded in this window.",
  ]);
});

test("a text chart's caption gives the latest value, the average and the highest in words", () => {
  expect(text()).toContain("GPU load: now 87 percent, average 42, highest 100.");
  // A metric missing from the current reading leaves the window's figures, the first one with its unit.
  const part = text({ current: { ...CURRENT, gpu_util_pct: null, vram_used_mib: null, gpu_power_w: null } });
  expect(part).toContain("ago): Test GPU, 61 degrees C. System memory");
  expect(part).toContain("GPU load: average 42 percent, highest 100.");
  expect(part).toContain("Video memory: highest 21.3 of 24 GiB.");
  expect(part).not.toMatch(/null|NaN/);
});

test("video memory without a known total gives no total, and its chart scales to the highest", () => {
  const lines = hardwareView(hardware({ vram_total_mib: null, current: { ...CURRENT, vram_total_mib: null, ram_used_gib: null } }));
  expect(lines.join(" ")).toContain("video memory 20 GiB, 61 degrees C, 320 W. ");
  const i = lines.indexOf("Video memory: now 20 GiB, highest 21.3.");
  expect(lines[i + 1]).toEndWith(" ▅█");
});

test("blank columns are explained once, and a window with no reading says so", () => {
  expect(text().match(/Blank columns mean no reading\./g)).toHaveLength(1);
  const lines = hardwareView(nothing());
  expect(lines).toContain("No reading from the engine yet.");
  for (const metric of ["GPU load", "Video memory", "GPU temperature", "GPU power", "Tokens per second", "Time to first token"])
    expect(lines).toContain(`${metric}: no reading in this window.`);
  expect(lines).toContain("Requests: 0 in this window, 0 errors. Refused requests are not counted.");
  // The requests chart alone: a count of zero is known.
  expect(lines.filter((l) => l.endsWith("Sun 20, 3:05 PM") && l.startsWith("Sat 19, 3:05 PM"))).toHaveLength(1);
  expect(lines.join(" ")).not.toMatch(/Errors:|Engine up|null|NaN|Infinity/);
});

test("an old reading shows its age, and failing reads say the engine may be down or loading", () => {
  expect(text({ current: { ...CURRENT, at: iso(TO - 5 * MIN) } })).toContain("Now (5 minutes ago): Test GPU");
  const failing = text({ current: { ...CURRENT, at: iso(TO - 2 * HOUR - 15_000) }, failing_since: iso(TO - 2 * HOUR) });
  expect(failing).toContain("No reading from the engine since 2026-12-20 1:05 PM. It may be down or loading the model.");
  expect(failing).toContain("Last reading (2 hours ago): Test GPU, load 87 percent");
  expect(failing).toContain("GPU load: last 87 percent, average 42, highest 100.");
  // What was read before says nothing about now.
  expect(failing).not.toMatch(/[Nn]ow |Engine up/);
  const never = hardwareView(nothing({ failing_since: iso(TO - MIN) })).join(" ");
  expect(never).toContain("No reading from the engine since 2026-12-20 3:04 PM.");
  expect(never).not.toMatch(/Last reading|engine yet/);
});

test("a 365-day window says how long request timings are kept", () => {
  const note = "Requests and their timings are kept for 90 days. Older columns are blank.";
  const year = hardwareView(hardware({ window: "365d" }));
  expect(year).toContain(note);
  // The count covers only the columns that the kept records fill.
  expect(year.join(" ")).toContain("Requests: 12 in the columns below that are not blank, 4 errors.");
  for (const window of ["1h", "24h", "7d", "30d"] as const) expect(hardwareView(hardware({ window }))).not.toContain(note);
  expect(text({ requests_kept_days: 1 })).not.toContain("are kept for");
  const none = text({ window: "365d", requests_kept_days: 1, series: { ...hardware().series, requests: points([]), errors: points([]) }, errors_by_code: [] });
  expect(none).toContain("are kept for 1 day.");
  expect(none).toContain("Requests: no reading in this window.");
});

test("each window is named, with the time that its columns cover", () => {
  expect(CYCLE).toEqual([...HARDWARE_WINDOWS]);
  const of = (window: HardwareWindow) => [HARDWARE_WINDOW_NAMES[window], /Each column covers ([^.]+)\./.exec(text({ window }))![1]];
  expect(CYCLE.map(of)).toEqual([
    ["hour", "50 seconds"],
    ["24 hours", "20 minutes"],
    ["7 days", "2 hours 20 minutes"],
    ["30 days", "10 hours"],
    ["365 days", "5 days 2 hours"],
  ]);
});

test("outages are counted per kind with their time inside the window, and an open one says since when", () => {
  const out = (kind: "service" | "model", from: number, to: number | null) => ({ kind, started_at: iso(TO - from), ended_at: to === null ? null : iso(TO - to) });
  const both = text({ outages: [out("service", 25 * HOUR, 23 * HOUR), out("model", 3 * HOUR, 2 * HOUR), out("model", 30 * MIN, null)] });
  expect(both).toContain("Service down 1 time in this window, 1 hour in total.");
  expect(both).toContain("Model down 2 times in this window, 1 hour 30 minutes in total. The model has been down since 2026-12-20 2:35 PM.");
  expect(both).not.toContain("No outages");
  expect(text({ outages: [out("model", 3 * HOUR, 2 * HOUR)] })).not.toMatch(/been down|Service down/);
});

test("one error is singular, and errors are grouped in thousands", () => {
  const s = hardware().series;
  expect(text({ series: { ...s, requests: points([1200], 0), errors: points([1], 0) }, errors_by_code: [{ code: "request_too_large", count: 1 }] })).toMatch(
    /Requests: 1,200 in this window, 1 error\. .*Errors: 1 request too large\./,
  );
});

test("no hardware line is wider than 75 columns", () => {
  for (const window of CYCLE)
    for (const gpu_name of ["N".repeat(128), "名".repeat(128), "Line\nbreak\t".repeat(10)]) {
      const lines = hardwareView(
        hardware({
          window,
          current: { ...CURRENT, gpu_name, gpu_power_w: 99_999, ram_used_gib: 99_999.9, engine_uptime_s: 9e8 },
          failing_since: iso(TO - MIN),
          errors_by_code: ["model_unavailable", "stalled", "upstream_rejected", "internal_error", "request_too_large"].map((code) => ({ code, count: 999_999 })),
          outages: [{ kind: "model", started_at: iso(TO - 400 * DAY), ended_at: null }],
        }),
      );
      expect(lines.filter((l) => widthOf(l) > 75 || /\p{Cc}/u.test(l))).toEqual([]);
    }
});

test("PA-423: a window or a part of a later release is shown without a wrong name", () => {
  const h = { ...hardware({ outages: [] }), window: "unknown", outages: [{ kind: "unknown", started_at: iso(TO - HOUR), ended_at: null }] } as const;
  const drawn = hardwareView({ ...h, outages: [...h.outages] });
  expect(drawn[0]).toBe("From 2026-12-19 3:05 PM to 2026-12-20 3:05 PM lab time");
  expect(drawn.join(" ")).toContain("Other part down 1 time in this window, 1 hour in total. The other part has been down since");
});
