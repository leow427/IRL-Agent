export type ReleaseManifest = {
  version: string;
  commit: string;
  opencode: string;
  /** The number of database migrations the release's service applies. */
  schema: number;
  files: Array<{ sha256: string; path: string }>;
};

/** The files that carry the release's version. All of them hold the same one (PA-313). */
export const RELEASE_VERSION_FILES = [
  { path: "service/package.json", key: "version" },
  { path: "client/pin.json", key: "irl_version" },
  { path: "client/vscode/package.json", key: "version" },
] as const;

const HEADER = /^irl-release 1\nversion (\d+\.\d+\.\d+)\ncommit ([0-9a-f]{40})\nopencode (\d+\.\d+\.\d+)\nschema ([1-9]\d{0,8})\n/;
const FILE = /^file ([0-9a-f]{64}) (.+)$/;

/** Whether a release may hold a file at this path: plain names joined by single slashes, none of them "." or "..". */
export const isSafePath = (path: string): boolean => /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(path) && !path.split("/").some((s) => s === "." || s === "..");

export function formatManifest(m: ReleaseManifest): string {
  // By code unit, so that every platform and locale writes the same bytes.
  const files = m.files.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return [
    "irl-release 1",
    `version ${m.version}`,
    `commit ${m.commit}`,
    `opencode ${m.opencode}`,
    `schema ${m.schema}`,
    ...files.map((f) => `file ${f.sha256} ${f.path}`),
    "",
  ].join("\n");
}

/** Reads exactly what formatManifest writes. Anything else is refused, such as a CR, a byte order mark or an unsafe path. */
export function parseManifest(text: string): ReleaseManifest {
  const header = HEADER.exec(text);
  if (!header) throw new Error("The release manifest does not start with the expected lines.");
  const [start, version, commit, opencode, schema] = header as unknown as [string, string, string, string, string];
  const lines = text.slice(start.length).split("\n");
  if (lines.pop() !== "") throw new Error("The release manifest does not end with a line feed.");
  const paths = new Set<string>();
  const files = lines.map((line) => {
    const [, sha256, path] = FILE.exec(line) ?? [];
    if (!sha256 || !path || !isSafePath(path)) throw new Error(`The release manifest has a line that is not valid: ${JSON.stringify(line)}.`);
    if (paths.has(path)) throw new Error(`The release manifest lists ${path} twice.`);
    paths.add(path);
    return { sha256, path };
  });
  return { version, commit, opencode, schema: Number(schema), files };
}
