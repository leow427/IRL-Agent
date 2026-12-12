import { z } from "zod";

/** POST /api/device/enroll. The student ID travels only in this body, never in a URL (section 5.2). */
export const EnrollRequest = z.object({
  student_id: z.string().min(1).max(32),
  code: z.string().min(1).max(16).optional(),
  device_name: z.string().trim().min(1).max(64),
  platform: z.string().min(1).max(32),
});
export type EnrollRequest = z.infer<typeof EnrollRequest>;

export const DeviceInfo = z.object({
  id: z.number(),
  name: z.string(),
  platform: z.string(),
  enrolled_at: z.iso.datetime(),
  last_used_at: z.iso.datetime(),
  limited_until: z.iso.datetime().nullable(),
});
export type DeviceInfo = z.infer<typeof DeviceInfo>;

export const AccountInfo = z.object({
  id: z.number(),
  display_name: z.string(),
  role: z.enum(["staff", "admin"]),
  require_code: z.object({ enabled: z.boolean(), enforced_by_role: z.boolean() }),
});
export type AccountInfo = z.infer<typeof AccountInfo>;

/** `first_device`: this is the account's first enrollment ever (PA-78). */
export const EnrollResponse = z.object({ device_key: z.string(), device: DeviceInfo, user: AccountInfo, first_device: z.boolean() });
export type EnrollResponse = z.infer<typeof EnrollResponse>;
