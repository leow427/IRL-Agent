/** One reading of the machine: numbers, plus the GPU name and the engine version (D-07, PA-202). */
export interface EngineReading {
  gpuName: string | null;
  gpuUtilPct: number | null;
  vramUsedMib: number | null;
  vramTotalMib: number | null;
  gpuTempC: number | null;
  gpuPowerW: number | null;
  ramUsedGib: number | null;
  ramTotalGib: number | null;
  engineVersion: string | null;
}

/** Throws when there is no reading. */
export type EngineStatusReader = (signal: AbortSignal) => Promise<EngineReading>;

/** An answer that arrived but holds no reading. The message never quotes the answer. */
export class EngineStatusError extends Error {
  constructor(readonly reason: "status" | "body") {
    super(`no engine reading: ${reason}`);
  }
}

const MAX_BODY_BYTES = 65_536;

const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
const num = (v: unknown) => (Number.isFinite(v) ? (v as number) : null);
const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);

/**
 * Takes only the fields below from Basalt's status, so no other text in it can be kept (D-07). Its `uptime_s` is not
 * taken: it does not start again when Basalt restarts (F-2 of the Phase 4 acceptance run).
 */
export function parseEngineStatus(body: unknown): EngineReading {
  const root = obj(body);
  const machine = obj(root.machine);
  const gpu = obj(machine.gpu);
  const ram = obj(machine.ram);
  const reading: EngineReading = {
    gpuName: str(gpu.name, 128),
    gpuUtilPct: num(gpu.util_pct),
    vramUsedMib: num(gpu.used_mib),
    vramTotalMib: num(gpu.total_mib),
    gpuTempC: num(gpu.temp_c),
    gpuPowerW: num(gpu.power_w),
    ramUsedGib: num(ram.used_gib),
    ramTotalGib: num(ram.total_gib),
    engineVersion: str(root.engine, 64),
  };
  // PA-203: with none of the stored fields, as after a renamed field in a Basalt update, there is no reading.
  const stored = [reading.gpuUtilPct, reading.vramUsedMib, reading.vramTotalMib, reading.gpuTempC, reading.gpuPowerW];
  if (stored.every((v) => v === null)) throw new EngineStatusError("body");
  return reading;
}

/** GET <baseUrl>/v1/status with only the engine key (PA-201). */
export function createEngineStatusReader(opts: { baseUrl: string; apiKey: string; fetchImpl?: typeof fetch }): EngineStatusReader {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return async (signal) => {
    const res = await fetchImpl(`${opts.baseUrl}/v1/status`, {
      method: "GET",
      headers: { authorization: `Bearer ${opts.apiKey}` },
      // A redirect could carry the key elsewhere.
      redirect: "error",
      signal,
    });
    if (!res.ok) {
      // Frees the connection: the body is not read.
      await res.body?.cancel();
      throw new EngineStatusError("status");
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    // Throwing out of the loop cancels the rest of the body.
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) throw new EngineStatusError("body");
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new EngineStatusError("body");
    }
    return parseEngineStatus(body);
  };
}
