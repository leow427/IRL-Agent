import { z } from "zod";

/** PA-81: the most characters a profile holds. */
export const PROFILE_MAX_CHARS = 8000;

/**
 * The profile file (section 9.7). `digest` is the lowercase hex SHA-256 of `body` as UTF-8. `updated_by_device` names the
 * device of an own edit, reads "a removed device" once it is removed, and is null for an admin's edit. An account
 * without a profile answers an empty body and nulls.
 */
export const ProfileResponse = z.object({
  body: z.string(),
  digest: z.string(),
  updated_at: z.iso.datetime().nullable(),
  updated_by: z.enum(["self", "admin"]).nullable(),
  updated_by_device: z.string().nullable(),
});
export type ProfileResponse = z.infer<typeof ProfileResponse>;

/** A `base_digest` that is not the stored digest is refused with invalid_state `profile_changed`. A NUL is refused. */
export const PutProfileRequest = z.object({ body: z.string().max(PROFILE_MAX_CHARS), base_digest: z.string().optional() });
export type PutProfileRequest = z.infer<typeof PutProfileRequest>;
