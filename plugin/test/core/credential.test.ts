import { expect, test } from "bun:test";
import { looksLikeCredential } from "../../src/core/memory/credential";

test("known secret shapes are refused and plain preferences pass", () => {
  for (const secret of [
    "Uses the key sk-abc123def456ghi789jkl012 for the API.",
    "password: hunter2",
    "DB_PASSWORD=hunter2",
    "api key = abc",
    "secret: swordfish",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "-----BEGIN RSA PRIVATE KEY-----",
    "AWS key AKIAIOSFODNN7EXAMPLE",
    "ghp_0123456789abcdefghijABCDEFGHIJ012345",
    "github_pat_11ABCDEFG0123456789_abcdefghij",
    "xoxb-1234567890-abcdefghij",
    "token is 4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e",
    // camelCase names, as a YAML or JSON configuration writes them.
    "dbPassword: hunter2",
    "clientSecret=abc",
    "accessToken: abc123",
    "authToken = 1234abcd",
    "myApiKey=xyz",
    // Quoted keys, as JSON and YAML write them, and names glued to a prefix.
    '"password": "hunter2"',
    '{"apiKey": "abc"}',
    "'secret': 'x'",
    '"token":"abc"',
    "PGPASSWORD=hunter2",
    "AWS_SECRET_ACCESS_KEY=abc",
    "GITHUB_TOKEN=abc",
  ]) {
    expect(looksLikeCredential(secret)).toBe(true);
  }
  for (const plain of [
    "Prefers tabs over spaces.",
    "Uses sk-learn for the vision models.",
    "Works on the booking screen. Left off at the cancel button.",
    "Asks for a short summary of each token budget change.",
    "Names branches like feature/robot-arm-calibration-and-tests.",
    "Keeps passwords out of the repository.",
    "Uses the Token type from the auth module.",
    "Names hooks like useAuthToken and getApiKey.",
    // Settings whose names only contain one of the words.
    "Uses max_tokens: 1024 for quick tests.",
    "Sets maxTokens: 512 in the client.",
    "num_tokens=200 per batch",
    "Prefers the tokenizer: sentencepiece.",
    "Secrets: none in this repo.",
  ]) {
    expect(looksLikeCredential(plain)).toBe(false);
  }
});
