import type { DeviceInfo } from "@irl/shared";
import { greetingText } from "../view/greeting";
import { IrlApiError, type IrlApi } from "./api";
import type { Clock, TimerId } from "./clock";
import type { ClientStorage } from "./file-storage";
import { createNotice } from "./notice";
import type { AccountInfo, Role } from "./replies";
import type { Store } from "./store";

/** Whom the lab names for help (D-66), in the state file. */
export const CONTACT_KEY = "support_contact";
/** While signed out, the state file is read this often, so a sign-in in another window is adopted (PA-67). */
export const SIGNED_OUT_POLL_MS = 5000;

/** Without a role when this client did not know it, so "unknown" is never stored (PA-423). */
type StoredAccount = { userId: number; displayName: string; role?: Exclude<Role, "unknown"> };
export type Refusal = "account_disabled" | "client_too_old";

export interface AccountDeps {
  api: IrlApi;
  storage: ClientStorage;
  store: Store;
  clock: Clock;
  hostname: string;
  platform: NodeJS.Platform;
  clientVersion: string;
  greetingTyping: boolean;
  /** A key was stored or adopted: start the live status. */
  start(): void;
  /** The service refused the key or the client: stop the live status. */
  stop(): void;
  /** Removes the device from its account at the service, with its own key, which is not the stored one. */
  dropDevice(key: string, id: number): Promise<void>;
}

const PLATFORMS: Partial<Record<NodeJS.Platform, string>> = { darwin: "macOS", win32: "Windows" };

const isAccount = (v: unknown): v is StoredAccount =>
  typeof v === "object" && v !== null && typeof (v as StoredAccount).userId === "number" && typeof (v as StoredAccount).displayName === "string";

/**
 * The person's account on this laptop: sign-in (D-51), the greeting (D-52, PA-78, PA-90), the device notices, and
 * sign-out on a refusal. Each TUI window runs its own copy (PA-67), so the key is always read again from the state file.
 * The student ID passes through `signIn` to the service and is kept nowhere.
 */
export function createAccount(d: AccountDeps) {
  const { api, storage, store, clock } = d;
  const notice = createNotice({ api, storage, store });
  /** The key this window uses, the one a refusal names. */
  let key: string | null = null;
  /** A key that the service refused and that could not be removed from the state file. It counts as no key. */
  let refusedKey: string | null = null;
  /** The greeting is "Hello, " (PA-78), and has ended at the run's first IRL request (PA-90). */
  let first = false;
  let ended = false;
  let poll: TimerId | null = null;
  let disposed = false;

  const readKey = async () => {
    const v = await storage.get("device");
    return typeof v === "string" ? v : null;
  };
  const readAccount = async () => {
    const v = await storage.get("account");
    return isAccount(v) ? v : null;
  };
  /** One update, because an account without a greeting means that the greeting has ended (PA-90). */
  const show = (a: StoredAccount, limitedUntil: string | null) => {
    const greeting = { text: greetingText(first, a.displayName), typing: d.greetingTyping };
    store.update({ account: { ...a, role: a.role ?? "unknown", limitedUntil }, ...(ended ? {} : { greeting }) });
  };

  /** Stores the account the service names, and shows it. */
  async function remember(user: AccountInfo, limitedUntil: string | null): Promise<void> {
    const a: StoredAccount = { userId: user.id, displayName: user.display_name, ...(user.role === "unknown" ? {} : { role: user.role }) };
    if (!Bun.deepEquals(await readAccount(), a)) await storage.set("account", a);
    show(a, limitedUntil);
  }

  /** Starts the live status, unless the window has closed. */
  const start = () => {
    if (!disposed) d.start();
  };

  /** Uses `k`, stored by this window or another, from now on. */
  function use(k: string): void {
    // A key this window already uses keeps its stream, which a start leaves alone, so its state stays as it is. Another
    // key may be another person's: nothing of the earlier account is shown, as at a sign-out, until the service names
    // the key's account and its stream sends its status and notices.
    if (key !== k) store.update({ service: "connecting", status: null, account: null, greeting: null, deviceNotices: [], noticeDue: false });
    key = k;
    refusedKey = null;
    stopPolling();
    start();
  }

  /** Uses `k` after a sign-in, with its own greeting. */
  function begin(k: string, isFirst: boolean): void {
    first = isFirst;
    ended = false;
    use(k);
  }

  function stopPolling(): void {
    if (poll !== null) clock.clearTimeout(poll);
    poll = null;
  }

  /** While signed out, reads the key every 5 seconds and adopts one another window stored. */
  function watch(): void {
    if (poll !== null || disposed) return;
    poll = clock.setTimeout(
      () =>
        void (async () => {
          const k = await readKey().catch(() => null);
          poll = null;
          if (disposed || key !== null) return;
          if (k === null || k === refusedKey) return watch();
          // The stored account may belong to an earlier key: the account is shown once the service names it.
          begin(k, false);
        })(),
      SIGNED_OUT_POLL_MS,
    );
  }

  function tooOld(): Promise<void> {
    d.stop();
    store.update({ service: "client_too_old", status: null });
    return Promise.resolve();
  }

  let checking: Promise<void> | null = null;
  async function checkKey(): Promise<void> {
    const stored = await readKey().catch(() => null);
    if (stored !== null) {
      try {
        const me = await api.me();
        key = stored;
        // The live status stopped itself if it was refused. Starting a running one does nothing.
        start();
        return await remember(me.user, me.device.limited_until);
      } catch (e) {
        const code = e instanceof IrlApiError ? e.code : null;
        if (code === "client_too_old") return tooOld();
        // The key could not be checked: the live status keeps trying, and refuses again if it must.
        if (code !== "account_disabled") return void ((key = stored), start());
        if (!(await storage.compareAndRemove("device", stored).catch(() => false))) {
          // Another window stored a newer key while the old one was checked: it is used, and checked in its turn.
          const newer = await readKey().catch(() => null);
          if (newer !== null && newer !== stored) return use(newer);
          // The file cannot be written, as on a full disk.
          if (newer !== null) refusedKey = stored;
        } else {
          const a = await readAccount().catch(() => null);
          if (a) await storage.compareAndRemove("account", a).catch(() => false);
        }
      }
    }
    d.stop();
    key = null;
    store.update({ service: "signed_out", status: null, account: null, greeting: null, deviceNotices: [], noticeDue: false });
    watch();
  }

  /** Adds device notices not yet shown, oldest first. */
  function addNotices(list: DeviceInfo[]): void {
    const have = store.get().deviceNotices;
    const fresh = list.filter((n) => !have.some((h) => h.id === n.id));
    if (fresh.length === 0) return;
    store.update({ deviceNotices: [...have, ...fresh].sort((a, b) => Date.parse(a.enrolled_at) - Date.parse(b.enrolled_at)) });
  }

  /** Drops the notice of a device that the person removed. */
  const dropNotice = (id: number) => store.update({ deviceNotices: store.get().deviceNotices.filter((n) => n.id !== id) });

  type SignedIn = { display_name: string; first_device: boolean };
  /** Signs in with the stored key if the service accepts it. Else returns the key that the state file then holds, if any. */
  async function adoptStored(): Promise<SignedIn | { stored: string | null }> {
    // A key read again after a refused one is checked too, so a key another window stored meanwhile is adopted.
    let stored = await readKey();
    for (let refused: string | null = null; stored !== null && stored !== refused; stored = await readKey()) {
      try {
        const me = await api.me();
        // A window already using this key keeps its stream and its state (PA-111).
        if (key !== stored) begin(stored, false);
        await remember(me.user, me.device.limited_until);
        return { display_name: me.user.display_name, first_device: false };
      } catch (e) {
        if (!(e instanceof IrlApiError && e.code === "account_disabled")) throw e;
        await storage.compareAndRemove("device", stored);
        refused = stored;
      }
    }
    return { stored };
  }

  return {
    /** At setup: the stored key and account, so the stored name greets even when the service is down (PA-90). */
    async load(): Promise<boolean> {
      key = await readKey();
      if (key === null) return false;
      const a = await readAccount();
      if (a) show(a, null);
      return true;
    },

    /** RPC `sign_in`. A key another window stored and the service accepts is adopted, so the laptop is enrolled once. */
    async signIn(input: { student_id: string; code?: string }): Promise<SignedIn> {
      let found = await adoptStored();
      if (!("stored" in found)) return found;
      const platform = PLATFORMS[d.platform] ?? "Linux";
      const res = await api.enroll({
        student_id: input.student_id,
        ...(input.code ? { code: input.code } : {}),
        device_name: d.hostname.trim().slice(0, 64) || platform,
        platform,
      });
      // Without its key in the state file nobody has the device, so it is removed again. The service refuses that to a
      // device in its first day, which the key that another window stored may remove.
      const drop = () => d.dropDevice(res.device_key, res.device.id).catch(() => api.removeDevice(res.device.id)).catch(() => {});
      try {
        for (;;) {
          const held = await storage.get("device");
          // Anything but a text is no key.
          if ((typeof held !== "string" || held === found.stored) && (await storage.compareAndSet("device", held, res.device_key))) break;
          // Another window signed in meanwhile.
          found = await adoptStored();
          if ("stored" in found) continue;
          await drop();
          return found;
        }
      } catch (e) {
        await drop();
        throw e;
      }
      // PA-78 and PA-112: "Hello, " right after the account's first enrollment ever, once per account on this laptop.
      const greeted = `greeted:${res.user.id}`;
      const isFirst = res.first_device && (await storage.get(greeted)) !== true;
      await storage.set(greeted, true);
      begin(res.device_key, isFirst);
      await remember(res.user, res.device.limited_until);
      return { display_name: res.user.display_name, first_device: isFirst };
    },

    /** GET /api/client/me, the staff notice (PA-238) and the device notices, at each stream opening. A refusal is thrown to the caller. */
    async refresh(): Promise<void> {
      const me = await api.me();
      await remember(me.user, me.device.limited_until);
      // Kept for when the service cannot be reached, which is when it is needed. `irl report` reads it too.
      const known = (await storage.get(CONTACT_KEY).catch(() => null)) ?? null;
      if (known !== me.support_contact) await storage.set(CONTACT_KEY, me.support_contact).catch(() => {});
      const v = me.client.recommended_version;
      if (v !== null && Bun.semver.order(v, d.clientVersion) > 0) store.update({ updateAvailable: v });
      await notice.refresh(me.user.id);
      const before = store.get().deviceNotices;
      const { notices } = await api.deviceNotices();
      // One that the service no longer has was confirmed in another window, or its device was removed.
      for (const n of before) if (!notices.some((o) => o.id === n.id)) dropNotice(n.id);
      addNotices(notices);
    },

    addNotices,
    dropNotice,
    notice,

    /**
     * Whether `stored`, the key just read from the state file, replaces this window's key, as when another window signed
     * in while this one's stream was down. It is then used from now on, with no account until the service names it, and
     * the caller reads the account. The live status opens again with it, so no status of the earlier key's account is
     * shown. A key checked after a refusal is left to that check.
     */
    replaced(stored: string | null): boolean {
      if (disposed || checking !== null || key === null || stored === null || stored === key) return false;
      d.stop();
      use(stored);
      return true;
    },

    /**
     * Uses `stored`, the key a model request goes with, in a window that has none yet, as when another folder's
     * instance signed in a moment ago. A held request then never shows as signed out. Returns false for a refused key that
     * could not be removed: the person must sign in.
     */
    adopt(stored: string): boolean {
      if (stored === refusedKey) return false;
      if (!disposed && checking === null && key === null) use(stored);
      return true;
    },

    /** RPC `ack_device_notices`: "It was me" acknowledges the notice on the card, the oldest (PA-111). */
    async ackNotices(): Promise<void> {
      const shown = store.get().deviceNotices[0];
      if (!shown) return;
      await api.ackDeviceNotices(shown.enrolled_at);
      const through = Date.parse(shown.enrolled_at);
      store.update({ deviceNotices: store.get().deviceNotices.filter((n) => Date.parse(n.enrolled_at) > through) });
    },

    /** PA-90: the greeting stays until the run's first IRL request. */
    endGreeting(): void {
      ended = true;
      if (store.get().greeting !== null) store.update({ greeting: null });
    },

    /**
     * The service refused the client or a key. `client_too_old` keeps the key. For `account_disabled` the stored key is
     * checked once first (PA-111): one the service accepts, stored by another window or by a new sign-in after the
     * refused request left, is kept. One it refuses is removed, unless another window stored a new one meanwhile, and
     * the window signs out and watches for a new key.
     */
    refused(code: Refusal): Promise<void> {
      if (code === "client_too_old") return tooOld();
      return (checking ??= checkKey().finally(() => void (checking = null)));
    },

    /** Starts watching for a key, for a window that starts signed out. */
    watch,

    dispose(): void {
      disposed = true;
      stopPolling();
    },
  };
}

export type Account = ReturnType<typeof createAccount>;
