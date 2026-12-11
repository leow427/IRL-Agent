import { z } from "zod";

/** POST /api/client/queue (S-18). `offered` is true when a free machine was offered to the caller at once (PA-37). */
export const QueueJoinResponse = z.object({ position: z.number().int(), offered: z.boolean() });
export type QueueJoinResponse = z.infer<typeof QueueJoinResponse>;

/** DELETE /api/client/queue (S-25). */
export const QueueLeaveResponse = z.object({ left: z.boolean() });
export type QueueLeaveResponse = z.infer<typeof QueueLeaveResponse>;
