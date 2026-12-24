import { formatLabTime, plural } from "./time";

const browsers = (n: number) => plural(n, "browser");

/** The copy of `/browser` (D-62). */
export const BROWSER_COPY = {
  title: "Book in a browser",
  notSetUp: "The booking page is not set up yet. Use /book here.",
  signedIn: (n: number) => `${browsers(n)} ${n === 1 ? "is" : "are"} signed in to the booking page with your account.`,
  buttons: (n: number) => ["Sign in another", n === 1 ? "Sign it out" : "Sign them out"] as const,
  signedOut: (n: number) => `${browsers(n)} signed out.`,
  code: (url: string, code: string, expires: number, tz: string | null, now: number) =>
    `Open ${url} on your phone or a computer and sign in with your student ID or the code ${code}. The code works once, until ${formatLabTime(expires, tz ?? "UTC", now)}${tz === null ? " UTC" : ""}.`,
} as const;
