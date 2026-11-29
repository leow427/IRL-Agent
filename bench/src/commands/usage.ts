import type { ProbeCommand } from "../cli";
import { probeUsage } from "../probes/usage";

export const options: ProbeCommand["options"] = {};

export const run: ProbeCommand["run"] = async (_values, client) => ({ result: await probeUsage(client), pass: null });
