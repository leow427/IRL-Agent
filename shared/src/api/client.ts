import { z } from "zod";
import { AccountInfo, DeviceInfo } from "./device";

export const MeResponse = z.object({ user: AccountInfo, device: DeviceInfo });
export type MeResponse = z.infer<typeof MeResponse>;

export const DeviceListResponse = z.object({ devices: z.array(DeviceInfo.extend({ current: z.boolean() })) });
export type DeviceListResponse = z.infer<typeof DeviceListResponse>;

export const RequireCodeRequest = z.object({ enabled: z.boolean() });
export type RequireCodeRequest = z.infer<typeof RequireCodeRequest>;

export const RequireCodeResponse = z.object({ require_code: AccountInfo.shape.require_code });
export type RequireCodeResponse = z.infer<typeof RequireCodeResponse>;

/** The code is shown once; only its hash is stored (section 5.3). */
export const CodeResponse = z.object({ code: z.string(), expires_at: z.iso.datetime() });
export type CodeResponse = z.infer<typeof CodeResponse>;

export const DeviceNoticesResponse = z.object({ notices: z.array(DeviceInfo) });
export type DeviceNoticesResponse = z.infer<typeof DeviceNoticesResponse>;

/** `through` is the newest `enrolled_at` the client has shown. */
export const AckNoticesRequest = z.object({ through: z.iso.datetime() });
export type AckNoticesRequest = z.infer<typeof AckNoticesRequest>;

/** S-19. Phase 2 adds queue and booking fields. */
export const StatusResponse = z.object({
  machine: z.object({
    state: z.enum(["free", "held"]),
    held_by_you: z.boolean(),
    holder: z.object({ display_name: z.string() }).nullable(),
    turn: z.object({ kind: z.enum(["walk_up", "booked"]), started_at: z.iso.datetime() }).nullable(),
  }),
  model: z.object({ name: z.string() }),
});
export type StatusResponse = z.infer<typeof StatusResponse>;

export const ReleaseResponse = z.object({ released: z.boolean() });
export type ReleaseResponse = z.infer<typeof ReleaseResponse>;
