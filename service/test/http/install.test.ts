import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, createTestContext } from "../support/harness";

let root: string;
let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "irl-install-"));
  mkdirSync(join(root, "install/releases/0.5.0/client"), { recursive: true });
  writeFileSync(join(root, "install/install.sh"), "#!/bin/sh\n");
  writeFileSync(join(root, "install/releases/0.5.0/client/irl-install"), new Uint8Array([0, 255, 13, 10]));
  writeFileSync(join(root, "secret.txt"), "MARKER");
  mkdirSync(join(root, "outside"));
  writeFileSync(join(root, "outside/secret.txt"), "MARKER");
  t = createTestContext({ install_dir: join(root, "install") });
});
afterEach(() => {
  t.cleanup();
  rmSync(root, { recursive: true, force: true });
});

const get = (path: string) => call(t.app, "GET", path);

test("the release is served without a key, byte for byte, and no browser guesses its type", async () => {
  const script = await get("/install/install.sh");
  expect(script.status).toBe(200);
  expect(await script.text()).toBe("#!/bin/sh\n");
  expect(script.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  const program = await get("/install/releases/0.5.0/client/irl-install");
  expect(new Uint8Array(await program.arrayBuffer())).toEqual(new Uint8Array([0, 255, 13, 10]));
  expect(program.headers.get("content-type")).toBe("application/octet-stream");
  for (const res of [script, program]) {
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  }
});

test("the log holds the route and not the path", async () => {
  await get("/install/releases/0.5.0/client/irl-install");
  expect(t.logLines.at(-1)).toContain('"route":"/install/*"');
  expect(t.logLines.join()).not.toContain("0.5.0");
});

test("anything but a regular file inside the folder is not found", async () => {
  // A junction on Windows, which needs no special right.
  symlinkSync(join(root, "outside"), join(root, "install/out"), "junction");
  const paths = [
    "", "nothing.txt", "releases", "releases/", "releases/0.5.0/client", "/install.sh", "releases//0.5.0/client/irl-install", "./install.sh",
    "../secret.txt", "%2e%2e/secret.txt", "..%2fsecret.txt", "%2e%2e%2fsecret.txt", "..%5csecret.txt", "..\\secret.txt", "releases/..%2f..%2f..%2fsecret.txt",
    "%252e%252e/secret.txt", "install.sh%00", "install.sh%20", "out/secret.txt", "out",
  ];
  for (const path of paths) {
    // A Request resolves ".." and "\" itself, so the path is also put in as a client could send it.
    const raw = new Request("http://localhost/");
    Object.defineProperty(raw, "url", { value: `http://localhost/install/${path}` });
    for (const res of [...(path === "./install.sh" ? [] : [await get(`/install/${path}`)]), await t.app.request(raw)]) {
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain("MARKER");
    }
  }
});

test("without install_dir nothing is served", async () => {
  t.cleanup();
  t = createTestContext();
  expect((await get("/install/install.sh")).status).toBe(404);
});
