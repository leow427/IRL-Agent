import { expect, test } from "bun:test";
import { parseServiceUrl } from "../../src/core/service-url";

test("PA-86: https, or http to loopback only", () => {
  expect(parseServiceUrl("https://agent.example.org").host).toBe("agent.example.org");
  expect(parseServiceUrl("http://127.0.0.1:8787").port).toBe("8787");
  expect(parseServiceUrl("http://localhost:8787").hostname).toBe("localhost");
  expect(parseServiceUrl("http://[::1]:8787").hostname).toBe("[::1]");
  expect(parseServiceUrl("https://agent.example.org/").pathname).toBe("/");
  for (const bad of [
    "http://agent.example.org",
    "ftp://127.0.0.1",
    "https://u:p@agent.example.org",
    "https://u@agent.example.org",
    "https://agent.example.org/x",
    "https://agent.example.org/?a=1",
    "https://agent.example.org/?",
    "https://agent.example.org/#f",
    "http://127.0.0.2",
    "http://localhost.example.org",
    "not a url",
    "",
  ])
    expect(() => parseServiceUrl(bad)).toThrow();
});

test("a refused scheme names https", () => {
  expect(() => parseServiceUrl("http://agent.example.org")).toThrow("The IRL service address must use https.");
});
