import type { DeviceInfo } from "@irl/shared";
import type { CalendarResponse, Role, StatusResponse } from "./replies";

/**
 * The one state the server part publishes to the TUI part (Design, "Client state"). It never holds the device key. A
 * type, not an interface, so it is a plain JSON object for the RPC's event data.
 */
export type ClientState = {
  account: { userId: number; displayName: string; role: Role; limitedUntil: string | null } | null;
  /** `mismatch`: the service answers, and the client cannot read its status (PA-423). `certificate`: unreachable, because the service's certificate was not accepted. `connecting`: a key exists and the first contact with the service has not settled the state yet (PA-104). */
  service: "ok" | "unreachable" | "certificate" | "mismatch" | "client_too_old" | "signed_out" | "not_started" | "connecting";
  updateAvailable: string | null;
  status: StatusResponse | null;
  /** The service's clock less this laptop's, in milliseconds, at the newest status (PA-430). */
  clockOffset: number;
  hold: { mode: "waiting" | "paused"; count: number } | null;
  greeting: { text: string; typing: boolean } | null;
  limits: { context: number; output: number } | null;
  rules: CalendarResponse["rules"] | null;
  deviceNotices: DeviceInfo[];
  memoryEnabled: boolean;
  /** PA-238: the notice differs from the one the account last confirmed here. False until the service has answered. */
  noticeDue: boolean;
};

/**
 * A state as the RPC carries it. `instance` tells the server part's instances apart (PA-402): one that OpenCode built
 * later has a larger number.
 */
export type InstanceState = ClientState & { instance: number };

export interface Store {
  get(): ClientState;
  update(patch: Partial<ClientState>): void;
  /** Runs `fn` after every update. Returns the function that stops it. */
  onChange(fn: (s: ClientState) => void): () => void;
}

export function createStore(): Store {
  let state: ClientState = {
    account: null,
    service: "not_started",
    updateAvailable: null,
    status: null,
    clockOffset: 0,
    hold: null,
    greeting: null,
    limits: null,
    rules: null,
    deviceNotices: [],
    memoryEnabled: false,
    noticeDue: false,
  };
  const listeners = new Set<(s: ClientState) => void>();
  return {
    get: () => state,
    update(patch) {
      state = { ...state, ...patch };
      for (const fn of listeners) fn(state);
    },
    onChange(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}
