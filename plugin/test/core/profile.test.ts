import { expect, test } from "bun:test";
import type { ProfileResponse } from "@irl/shared";
import { FakeClock } from "../../../service/test/support/fake-clock";
import type { IrlApi } from "../../src/core/api";
import { createProfile } from "../../src/core/profile";
import { changeLine } from "../../src/view/profile";
import { createFakeStorage } from "../support/fake-storage";

const A = 1;
const B = 2;
const profileOf = (body: string, digest: string): ProfileResponse => ({ body, digest, updated_at: "2026-12-14T19:00:00.000Z", updated_by: "admin", updated_by_device: null });

/** The profile module with a service that answers each account's own profile, and the account signed in now. */
function setup() {
  let signedIn: number | null = A;
  const profiles: Record<number, ProfileResponse> = { [A]: profileOf("Person A's profile.", "dA"), [B]: profileOf("Person B's profile.", "dB") };
  const api = { profile: async () => profiles[signedIn!]! } as unknown as IrlApi;
  const storage = createFakeStorage();
  const asks: string[] = [];
  const profile = createProfile({ api, storage, clock: new FakeClock(), userId: () => signedIn, ask: () => void asks.push("profile") });
  return { profile, storage, asks, profiles, signIn: (id: number | null) => void (signedIn = id) };
}

test("a profile read for one account can never be accepted for another that signed in since", async () => {
  const s = setup();
  // Person A's /profile shows a newer profile waiting.
  expect((await s.profile.current()).digest).toBe("dA");
  // Person A signs out and Person B signs in, with the stale screen still offering it.
  s.signIn(B);
  await expect(s.profile.accept("dA")).rejects.toMatchObject({ code: "invalid_state" });
  expect(await s.storage.get("profile_accepted")).toBeUndefined();
  // Person B's own profile is accepted for Person B.
  await s.profile.current();
  await s.profile.accept("dB");
  expect(await s.storage.get("profile_accepted")).toEqual({ ...s.profiles[B], userId: B });
});

test("a change of account asks again about a profile already asked about, and reads each session again", async () => {
  const s = setup();
  s.profiles[B] = s.profiles[A]!;
  expect(await s.profile.forSession("ses_1")).toBeNull();
  await s.profile.answered();
  expect(s.asks).toHaveLength(1);
  s.signIn(B);
  expect(await s.profile.forSession("ses_1")).toBeNull();
  await s.profile.answered();
  expect(s.asks).toHaveLength(2);
});

test("a changed profile is asked about once a request is answered, and not when it was accepted meanwhile or the account changed", async () => {
  for (const meanwhile of ["nothing", "accepted", "signed out"] as const) {
    const s = setup();
    expect(await s.profile.forSession("ses_1")).toBeNull();
    await Bun.sleep(0);
    expect(s.asks).toEqual([]);
    if (meanwhile === "accepted") await s.profile.accept("dA");
    if (meanwhile === "signed out") s.signIn(B);
    await s.profile.answered();
    await s.profile.answered();
    expect(s.asks).toEqual(meanwhile === "nothing" ? ["profile"] : []);
  }
});

test("a profile read before the person's own edit is checked once, so a later answer does not ask to undo the edit", async () => {
  const s = setup();
  await s.storage.set("profile_accepted", { ...s.profiles[A]!, userId: A });
  await s.profile.forSession("ses_1");
  await s.profile.answered();
  // Another window saves an edit, which counts as accepted.
  await s.storage.set("profile_accepted", { ...profileOf("Edited.", "dA2"), userId: A });
  await s.profile.answered();
  expect(s.asks).toEqual([]);
});

test("a change the question showed counts as asked about, even when the session read an older one", async () => {
  const s = setup();
  await s.profile.forSession("ses_1");
  await s.profile.answered();
  expect(s.asks).toHaveLength(1);
  // The profile changes again before the question opens. `/profile` reads it too, which asks nothing.
  s.profiles[A] = profileOf("Newest.", "dA2");
  await s.profile.current();
  await s.profile.forSession("ses_2");
  await s.profile.answered();
  expect(s.asks).toHaveLength(2);
  s.profiles[A] = profileOf("Newer still.", "dA3");
  await s.profile.current(true);
  await s.profile.forSession("ses_3");
  await s.profile.answered();
  expect(s.asks).toHaveLength(2);
});

test("a profile read for an account that signed out before the read finished is not asked about", async () => {
  let answer = (_p: ProfileResponse) => {};
  const api = { profile: () => new Promise<ProfileResponse>((resolve) => (answer = resolve)) } as unknown as IrlApi;
  let signedIn: number | null = A;
  const asks: string[] = [];
  const profile = createProfile({ api, storage: createFakeStorage(), clock: new FakeClock(), userId: () => signedIn, ask: () => void asks.push("profile") });
  const reading = profile.forSession("ses_1");
  signedIn = B;
  answer(profileOf("Person A's profile.", "dA"));
  expect(await reading).toBeNull();
  await profile.answered();
  expect(asks).toEqual([]);
});

test("the accepted copy keeps the change that made it, and a copy stored without one reads as unknown", async () => {
  const s = setup();
  await s.profile.current();
  await s.profile.accept("dA");
  expect(await s.profile.accepted()).toEqual(s.profiles[A]!);
  await s.storage.set("profile_accepted", { digest: "dA", body: "Old.", userId: A });
  expect(await s.profile.accepted()).toEqual({ digest: "dA", body: "Old.", updated_at: null, updated_by: null, updated_by_device: null });
});

/** The profile module with a service whose answers the test releases, and the account signed in now. */
function deferred() {
  const replies: Array<(p: ProfileResponse) => void> = [];
  const wait = () => new Promise<ProfileResponse>((resolve) => replies.push(resolve));
  const api = { profile: wait, putProfile: wait } as unknown as IrlApi;
  const storage = createFakeStorage();
  const asks: string[] = [];
  let signedIn: number | null = A;
  const profile = createProfile({ api, storage, clock: new FakeClock(), userId: () => signedIn, ask: () => void asks.push("profile") });
  const answer = async (p: ProfileResponse) => {
    while (replies.length === 0) await Bun.sleep(0);
    replies.shift()!(p);
  };
  return { profile, storage, asks, answer, signIn: (id: number | null) => void (signedIn = id) };
}

test("a save for one account that answers after another signed in stores nothing", async () => {
  const s = deferred();
  const saving = s.profile.save("Person A's edit.", "dA");
  s.signIn(B);
  await s.answer(profileOf("Person A's edit.", "dA2"));
  await saving;
  expect(await s.storage.get("profile_accepted")).toBeUndefined();
});

test("a profile read for one account that answers after another signed in cannot be accepted", async () => {
  const s = deferred();
  const reading = s.profile.current();
  s.signIn(B);
  // Person B's own read starts before Person A's answers.
  const own = s.profile.current();
  await s.answer(profileOf("Person A's profile.", "dA"));
  await s.answer(profileOf("Person B's profile.", "dB"));
  await Promise.all([reading, own]);
  const accepting = s.profile.accept("dA");
  await s.answer(profileOf("Person B's profile.", "dB"));
  await expect(accepting).rejects.toMatchObject({ code: "invalid_state" });
  expect(await s.storage.get("profile_accepted")).toBeUndefined();
});

test("while no account is known, nothing is read, asked or sent", async () => {
  const s = deferred();
  s.signIn(null);
  expect(await s.profile.forSession("ses_1")).toBeNull();
  // The session is read once an account is known.
  s.signIn(A);
  const reading = s.profile.forSession("ses_1");
  await s.answer(profileOf("Person A's profile.", "dA"));
  expect(await reading).toBeNull();
  await s.profile.answered();
  expect(s.asks).toHaveLength(1);
});

test("an account change while the accepted copy is read asks nothing that mixes two accounts", async () => {
  const s = deferred();
  await s.storage.set("profile_accepted", { ...profileOf("Person A's old profile.", "dA0"), userId: A });
  const reading = s.profile.forSession("ses_1");
  await s.answer(profileOf("Person A's profile.", "dA"));
  expect(await reading).toBe("Person A's old profile.");
  const get = s.storage.get.bind(s.storage);
  // Person B signs in while the check reads Person A's accepted copy.
  s.storage.get = async (key: string) => {
    const v = await get(key);
    if (key === "profile_accepted") s.signIn(B);
    return v;
  };
  await s.profile.answered();
  expect(s.asks).toEqual([]);
});

test("a session read for one account sends nothing once another has signed in, not even that account's copy", async () => {
  const s = deferred();
  await s.storage.set("profile_accepted", { ...profileOf("Person B's profile.", "dB"), userId: B });
  const reading = s.profile.forSession("ses_1");
  s.signIn(B);
  await s.answer(profileOf("Person A's profile.", "dA"));
  expect(await reading).toBeNull();
});

test("PA-423: an accepted profile's actor of a later release is stored as not named", async () => {
  const s = setup();
  const later: object = { updated_by: "unknown" };
  Object.assign(s.profiles[A]!, later);
  await s.profile.current();
  await s.profile.accept("dA");
  expect(await s.storage.get("profile_accepted")).toEqual({ ...s.profiles[A], updated_by: null, userId: A });
  expect(changeLine((await s.profile.accepted())!, "America/Chicago")).toBe("Changed on Mon 14 at 1:00 PM.");
});
