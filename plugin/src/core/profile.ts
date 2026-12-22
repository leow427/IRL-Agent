import { type AcceptedProfile, PROFILE_CHANGED } from "../view/profile";
import { IrlApiError, type IrlApi } from "./api";
import { type Clock, within } from "./clock";
import type { ClientStorage } from "./file-storage";
import type { ProfileResponse } from "./replies";

/** A session waits at most this long for the profile, then uses the accepted copy (PA-92). */
export const PROFILE_WAIT_MS = 3000;
const KEY = "profile_accepted";

/**
 * The profile the person last accepted, with the change that made it, kept for the account that accepted it, so
 * another person never receives it. A copy stored before the change was kept reads as one with no change known.
 */
type Accepted = AcceptedProfile & { userId: number };
type Stored = Pick<Accepted, "digest" | "body" | "userId"> & Partial<Accepted>;

const isStored = (v: unknown): v is Stored =>
  typeof v === "object" && v !== null && typeof (v as Stored).digest === "string" && typeof (v as Stored).body === "string" && typeof (v as Stored).userId === "number";

/**
 * The profile file (section 9.7, PA-82). The agent receives the copy the person last accepted. A profile that differs
 * from it is shown to the person, once per change in a client run, and reaches the agent only once accepted. The
 * question comes only once a request is answered, so it never covers one that waits for the machine. An edit saved
 * through this client is accepted at once. The profile is read once per session, for at most 3 seconds. While no
 * account is known, as right after a window adopts another window's key, nothing is read, asked or sent.
 */
export function createProfile(d: { api: IrlApi; storage: ClientStorage; clock: Clock; userId(): number | null; ask(): void }) {
  /** Each session's one read of the service's profile, settled when it is done or it timed out. */
  const sessions = new Map<string, Promise<unknown>>();
  /**
   * The bodies read from the service for the signed-in account, by digest, so an acceptance stores exactly what was
   * shown, and only for the account it was shown for.
   */
  const seen = new Map<string, ProfileResponse>();
  const asked = new Set<string>();
  /** The last profile a session read, compared with the accepted one when a request is answered. */
  let unchecked: { profile: ProfileResponse; userId: number } | null = null;
  let account: number | null | undefined;
  /** A change of account forgets what was read and asked for the previous one. */
  function sync(): number | null {
    const userId = d.userId();
    if (userId !== account) {
      account = userId;
      sessions.clear();
      seen.clear();
      asked.clear();
      unchecked = null;
    }
    return userId;
  }

  async function accepted(): Promise<Accepted | null> {
    const v = await d.storage.get(KEY);
    if (!isStored(v) || v.userId !== d.userId()) return null;
    return { digest: v.digest, body: v.body, userId: v.userId, updated_at: v.updated_at ?? null, updated_by: v.updated_by ?? null, updated_by_device: v.updated_by_device ?? null };
  }
  /** Stores the accepted copy for `userId`, unless another account has signed in meanwhile. */
  async function store(p: ProfileResponse, userId: number | null): Promise<void> {
    const { body, digest, updated_at, updated_by, updated_by_device } = p;
    // An actor of a later release is stored as not named, so that no later client reads "unknown" for a value (PA-423).
    const by = updated_by === "unknown" ? null : updated_by;
    if (userId !== null && sync() === userId) await d.storage.set(KEY, { digest, body, updated_at, updated_by: by, updated_by_device, userId } satisfies Accepted);
  }
  /** Reads the profile. `asking` is the question's own read, whose change counts as asked about. */
  async function current(asking = false): Promise<ProfileResponse> {
    const userId = sync();
    const p = await d.api.profile();
    if (userId !== null && sync() === userId) {
      seen.set(p.digest, p);
      if (asking) asked.add(p.digest);
    }
    return p;
  }
  /**
   * Asks the person about a profile read for `userId` that differs from the accepted one, unless another account has
   * signed in meanwhile. An empty profile and none accepted agree.
   */
  async function check(p: ProfileResponse, userId: number): Promise<void> {
    const a = await accepted();
    if (sync() !== userId) return;
    if (a ? a.digest === p.digest : p.body === "") return;
    if (asked.has(p.digest)) return;
    asked.add(p.digest);
    d.ask();
  }

  return {
    /** The accepted profile for a model call of the session, or null. Never throws. */
    async forSession(sessionID: string): Promise<string | null> {
      const userId = sync();
      if (userId === null) return null;
      let read = sessions.get(sessionID);
      if (!read) {
        const reading = current().then((profile) => void (sync() === userId && (unchecked = { profile, userId })));
        sessions.set(sessionID, (read = within(d.clock, reading, PROFILE_WAIT_MS)));
      }
      await read;
      const a = await accepted().catch(() => null);
      // A copy for another account that signed in meanwhile goes to no request of this one.
      return a && a.userId === userId && a.body !== "" ? a.body : null;
    },
    /** A request was answered: asks about the profile its session read if needed. Never throws. */
    async answered(): Promise<void> {
      const last = unchecked;
      unchecked = null;
      if (last) await check(last.profile, last.userId).catch(() => {});
    },
    /** The accepted copy, for `/profile`. */
    accepted: async (): Promise<AcceptedProfile | null> => {
      const a = await accepted();
      if (a === null) return null;
      const { userId: _, ...copy } = a;
      return copy;
    },
    current,
    /** PA-82: an edit saved through this client counts as accepted. A stale `baseDigest` is refused (PA-81). */
    async save(body: string, baseDigest?: string): Promise<ProfileResponse> {
      const userId = sync();
      let p: ProfileResponse;
      try {
        p = await d.api.putProfile({ body, ...(baseDigest === undefined ? {} : { base_digest: baseDigest }) });
      } catch (e) {
        if (e instanceof IrlApiError && e.details?.reason === "profile_changed") throw new IrlApiError(e.code, PROFILE_CHANGED, e.status, e.details);
        throw e;
      }
      await store(p, userId);
      return p;
    },
    /** Accepts the profile with this digest, which the person was shown. */
    async accept(digest: string): Promise<void> {
      const userId = sync();
      if (!seen.has(digest)) await current();
      const p = seen.get(digest);
      if (p === undefined || userId === null || sync() !== userId) throw new IrlApiError("invalid_state", "Your profile changed again. Open /profile to review it.", 409);
      await store(p, userId);
    },
  };
}

export type Profile = ReturnType<typeof createProfile>;
