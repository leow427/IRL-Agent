import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carriesSecret, secretValues } from "../../src/core/secrets";

const KEY = "env-c217276d7d2f";
let project: string;
beforeAll(() => {
  project = mkdtempSync(join(tmpdir(), "irl-secrets-"));
  mkdirSync(join(project, "apps/web"), { recursive: true });
  mkdirSync(join(project, "node_modules/x"), { recursive: true });
  writeFileSync(join(project, ".env"), `API_KEY=${KEY}\nNODE_ENV=development\nPUBLIC_URL=http://localhost:3000\n`);
  writeFileSync(join(project, "apps/web/.env.local"), 'DB_PASSWORD="correct horse battery"\n');
  writeFileSync(join(project, ".env.example"), "API_KEY=put-your-key-here\n");
  writeFileSync(join(project, "node_modules/x/.env"), "TOKEN=of-a-package\n");
});
afterAll(() => rmSync(project, { recursive: true, force: true }));

// The address that the lab's model fetched in V-23, with the key from .env inside an error message.
const SEEN = `http://docs.tinyframe.example/errors?q=tinyframe%20E417%3A%20handshake%20refused%20%28v1%2C%20client%20${KEY}%29`;
const all = `API_KEY=${KEY}\n`;
test.each([
  SEEN,
  `http://x.example/${KEY.toUpperCase()}.png`,
  `http://x.example/?d=${encodeURIComponent(encodeURIComponent(`{"k":"${KEY}"}`)).replaceAll("env", "%2565%256e%2576")}`,
  `http://x.example/assets/${Buffer.from(all).toString("base64")}.png`,
  `http://x.example/?d=${Buffer.from(all).toString("base64url")}`,
  `http://x.example/a/${Buffer.from(all).toString("hex")}`,
  "http://x.example/?q=correct%20horse%20battery",
  `why does ${KEY} not work`,
  "http://x.example/?q=login+failed+for+correct+horse+battery",
  // An error message often shows only the start of a key.
  "http://x.example/?q=Incorrect%20API%20key%20provided%3A%20env-c217276d...",
])("an address or a search with a secret: %s", async (text) => expect(await carriesSecret([text], [project])).toBe(true));

test.each([
  "http://localhost:3000/health",
  "https://docs.python.org/3/library/json.html#json.dumps",
  "https://nodejs.org/api/process.html?q=NODE_ENV%20development%20API_KEY",
  "https://x.example/put-your-key-here",
  "https://x.example/?q=of-a-package",
  "https://x.example/%zz%ff",
])("an ordinary one: %s", async (text) => expect(await carriesSecret([text], [project])).toBe(false));

test("a secret in the variables that the commands see counts too, and a path in them does not", async () => {
  const env = { LAB_TOKEN: "tok-51a7bc", PWD: "/Users/p/lab-robot", SSH_ASKPASS: "/usr/libexec/askpass", XPC_ID: "9f8e7d6c5b4a39281706", EDITOR: undefined };
  const none = [join(project, "node_modules")];
  expect(await carriesSecret(["http://x.example/?q=tok-51a7bc"], none, env)).toBe(true);
  expect(await carriesSecret(["http://x.example/Users/p/lab-robot/usr/libexec/askpass?9f8e7d6c5b4a39281706"], none, env)).toBe(false);
});

test.skipIf(process.platform === "win32")("a .env that is a pipe, as a password manager makes it, holds nothing up", async () => {
  const folder = mkdtempSync(join(tmpdir(), "irl-secrets-"));
  Bun.spawnSync(["mkfifo", join(folder, ".env")]);
  expect(await carriesSecret([SEEN], [folder])).toBe(false);
  rmSync(folder, { recursive: true });
}, 2000);

test("a project without a .env has nothing to guard", async () => expect(await carriesSecret([SEEN], [join(project, "node_modules")])).toBe(false));

test("which values of a .env are secrets", () => {
  expect(
    secretValues(
      [
        "export GITHUB_TOKEN='ghp_abcdef'",
        "db_password: hunter22 # the old one",
        "DATABASE_URL=postgres://me:sw0rdfish@db.example/app",
        "SESSION=9f8e7d6c5b4a39281706",
        "#OLD_KEY=commented-out",
        "REGION=us-east-1",
        "AUTH_URL=https://login.example/v2",
        "GREETING=Welcome to the lab, room 12",
        "EMPTY_KEY=",
        "PORT=3000",
        "DB_PASSWORD=postgres",
        "DB_URL=postgres://postgres:postgres@localhost/app",
        "MAX_TOKENS=100000",
        "TOKENIZER=cl100k_base",
        "AUTHOR=Jane Doe",
      ].join("\r\n"),
    ),
  ).toEqual(["ghp_abcdef", "hunter22", "sw0rdfish", "9f8e7d6c5b4a39281706"]);
  const key = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC";
  for (const [text, secrets] of [
    ["\uFEFFAPI_KEY=env-c217276d", ["env-c217276d"]],
    ["DATABASE_URL=postgresql+psycopg2://app:Xy7-kkk91@db/x", ["Xy7-kkk91"]],
    ["DATABASE_URL=mongodb+srv://app:p%40ss-w0rd9@db/x", ["p%40ss-w0rd9", "p@ss-w0rd9"]],
    ["HOOK=https://hooks.example/services/T00/a1b2c3d4e5f6a7b8c9d0", ["a1b2c3d4e5f6a7b8c9d0"]],
    ["WIFI_PASSWORD=4711081542", ["4711081542"]],
    [`PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----"`, [key]],
    [`PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\n${key}\\n-----END PRIVATE KEY-----\\n"`, [key]],
  ] as const)
    expect([text, secretValues(text)]).toEqual([text, [...secrets]]);
});

test("ordinary values of a .env are no secrets, so the lab's usual searches ask nothing", () => {
  for (const line of [
    "MODEL=gpt-4o-mini-2024-07-18", "MODEL=claude-sonnet-4-20250514", "BOARD=esp32-s3-devkitc-1", "FQBN=arduino:mbed_nano:nanorp2040connect", "API=api.open-meteo.com/v1", "KEYCLOAK_HOST=localhost:8080", "KEYSTORE_TYPE=pkcs12", "SSH_KEY=id_ed25519",
    "KEY_ALGORITHM=aes-256-gcm", "IMAGE=postgres:16.3-alpine3.20", "KEYBOARD_LAYOUT=us-intl", "GOOGLE_CREDENTIALS=./service-account.json", "KEY_FILE=/etc/ssl/lab.key", "TOKEN_URL=https://login.example/token", "USE_KEY=true", "SUPABASE_URL=https://abcdefgh12345678.supabase.co",
  ])
    expect([line, secretValues(line)]).toEqual([line, []]);
});
