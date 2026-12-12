import { createSharingTestContext, type SharingTestContext } from "../../../service/test/support/sharing-harness";
import { createIrlApi, type IrlApi } from "../../src/core/api";

export const TEST_CLIENT_VERSION = "0.3.0";

/**
 * The real service app on a sharing test context, reached in memory (no socket), and an IrlApi on it whose key is the
 * one `setKey` last set.
 */
export function startTestService(opts?: Parameters<typeof createSharingTestContext>[0]): SharingTestContext & { api: IrlApi; setKey(key: string | null): void } {
  const t = createSharingTestContext(opts);
  let key: string | null = null;
  const api = createIrlApi({
    baseUrl: new URL("http://127.0.0.1:8787"),
    clientVersion: TEST_CLIENT_VERSION,
    fetch: (req) => Promise.resolve(t.app.fetch(req)),
    key: async () => key,
    clock: t.clock,
  });
  return Object.assign(t, { api, setKey: (k: string | null) => void (key = k) });
}
