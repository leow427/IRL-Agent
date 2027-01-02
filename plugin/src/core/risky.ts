/** Settings of git that start no program and send nothing elsewhere, which the agent may set without a question. */
const HARMLESS =
  /^(?:user\.|color\.|advice\.|diff\.algorithm$|fetch\.prune$|init\.defaultbranch$|merge\.conflictstyle$|pull\.(?:rebase|ff)$|push\.(?:default|autosetupremote)$|rerere\.enabled$|(?:commit|tag)\.gpgsign$|core\.(?:autocrlf|eol|filemode|ignorecase|longpaths|quotepath|safecrlf|symlinks)$)/i;
/** A repository on another computer, as in `git@host:x/y.git`. The shipped rules ask about one with `://`. */
const elsewhere = (word = "") => word.includes(":") && !word.includes("://") && !/^[A-Za-z]:[\\/]/.test(word);

/** The words of a command without its flags and their values, and the flags. `takesValue` names the flags whose value is the next word. */
function parse(args: readonly string[], takesValue: RegExp): { words: string[]; flags: string[] } {
  const words: string[] = [];
  const flags: string[] = [];
  for (let i = 0; i < args.length; i++) {
    (args[i]!.startsWith("-") ? flags : words).push(args[i]!);
    if (takesValue.test(args[i]!)) i++;
  }
  return { words, flags };
}

/** The command of git that its arguments name, and where it stands in them. */
export function gitCommand(args: readonly string[]): { command: string; at: number } {
  let at = 0;
  while (args[at]?.startsWith("-")) at += /^(?:-[Cc]|--(?:git-dir|work-tree|namespace|config-env))$/.test(args[at]!) ? 2 : 1;
  return { command: args[at] ?? "", at };
}

/**
 * Whether a call of git changes a setting that could start a program or redirect a push, contacts a computer, shows a
 * password or throws work away. These are too many to name in the rules, and a rule cannot tell reading a setting from
 * changing it.
 */
function isRiskyGit(args: readonly string[]): boolean {
  const { command, at } = gitCommand(args);
  const rest = args.slice(at + 1);
  // Such as `-c alias.p=push`, which gives a command another name.
  if (args.slice(0, at).some((a, i) => a.startsWith("--config-env") || (args[i - 1] === "-c" && !HARMLESS.test(a.split("=")[0]!)))) return true;
  switch (command) {
    case "config": {
      // Git takes a long flag cut short, as in `--comm`.
      const { words, flags } = parse(rest, /^(?:-f|--(?:file|blob|type|default|value|com\w*))$/);
      if (flags.some((a) => /^(?:-l|--list|--get(?:-.*)?)$/.test(a)) || /^(?:get|list)$/.test(words[0] ?? "")) return false;
      const edits = flags.some((a) => /^(?:-e|--(?:edit|add|unset|unset-all|replace-all|rename-section|remove-section))$/.test(a)) || /^(?:edit|set|unset|rename-section|remove-section)$/.test(words[0] ?? "");
      const name = words[0] === "set" || words[0] === "unset" ? words[1] : words[0];
      return (edits || words.length > 1) && !HARMLESS.test(name ?? "");
    }
    case "remote":
      return /^(?:add|set-url)$/.test(rest.find((a) => !a.startsWith("-")) ?? "");
    case "init":
      return rest.some((a) => a.startsWith("--template"));
    case "clone":
      return rest.some((a) => a.startsWith("--template") || elsewhere(a));
    case "ls-remote":
    case "submodule":
      return rest.some(elsewhere);
    case "fetch":
    case "pull":
      return elsewhere(parse(rest, /^(?:-[osXj]|--(?:depth|deepen|jobs|strategy|strategy-option|server-option|upload-pack|refmap|negotiation-tip|shallow-\w+))$/).words[0]) || rest.some((a) => /^[^:]*@[^:]*:/.test(a) && elsewhere(a));
    case "archive":
      return rest.some((a) => a.startsWith("--remote"));
    default:
      return /^(?:send-pack|fetch-pack|http-(?:push|fetch)|send-email|imap-send|svn|p4|daemon|instaweb|credential.*|maintenance|checkout-index|read-tree)$/.test(command);
  }
}

/** Every command of GitHub's program but the ones that only read. */
function isRiskyGh(args: readonly string[]): boolean {
  const { words, flags } = parse(args, /^(?:-R|--repo|--hostname)$/);
  if (words[0] === "auth") return words[1] !== "status" || flags.some((a) => /^(?:-t|--show-token)$/.test(a));
  return words.length > 0 && !/^(?:search|status|help|version|completion)$/.test(words[0]!) && !/^(?:view|list|ls|status|checks|diff|checkout|clone|watch|download|get|help)$/.test(words[1] ?? "help");
}

/** Programs that send, look up, publish or delete something, show a password, or stay on the computer, whatever they are given. */
const ASKS = new Set(
  (
    "nc ncat netcat telnet ftp sftp lftp tftp socat websocat http https xh aria2c mosquitto_pub nslookup dig drill kdig host ping ping6 traceroute traceroute6 tracert tracepath whois finger dns-sd nmap mosh ssh-copy-id " +
    "rclone s3cmd azcopy gsutil bitsadmin mail mailx mutt sendmail msmtp surge gh-pages rimraf op bw cmdkey at batch register-scheduledtask new-service fdisk parted wipefs"
  ).split(" "),
);
const PUBLISH = /(?:^| )(?:un)?publish(?: |$)/;
const REMOTE_HOST = /(?:^| )(?:-h|--host[= ])(?! ?(?:localhost|127\.|::1|\/|$))/;
/** The same for programs that do so with only some arguments. */
const ASKS_WITH: Readonly<Record<string, RegExp>> = {
  npm: /(?:^| )(?:un)?publish(?: |$)|^(?:token|owner|access|dist-tag|deprecate)\b/,
  pnpm: PUBLISH,
  yarn: PUBLISH,
  bun: PUBLISH,
  deno: PUBLISH,
  cargo: PUBLISH,
  uv: PUBLISH,
  poetry: PUBLISH,
  vsce: PUBLISH,
  twine: /^upload/,
  python: /(?:^| )-m ?twine upload/,
  gem: /^(?:push|yank|owner)\b/,
  nuget: /^push/,
  dotnet: /^nuget push/,
  docker: /(?:^| )(?:push|--push)(?: |$)/,
  podman: /(?:^| )(?:push|--push)(?: |$)/,
  vercel: /^(?!(?:dev|build|ls|list|logs?|inspect|whoami|help|--version|--help)\b)/,
  netlify: /\b(?:deploy|env|api)\b/,
  wrangler: /\b(?:deploy|publish|secret|put)\b/,
  firebase: /\b(?:deploy|login:ci)\b/,
  aws: /\b(?:s3|s3api|sts|ecr|secretsmanager|ssm)\b|\bconfigure (?:get|export-credentials)\b/,
  gcloud: /\b(?:deploy|print-access-token|print-identity-token|secrets|storage|scp|ssh)\b/,
  az: /\b(?:get-access-token|storage|keyvault|deploy)\b/,
  openssl: /^s_client/,
  psql: REMOTE_HOST,
  mysql: REMOTE_HOST,
  "redis-cli": REMOTE_HOST,
  getent: /^a?hosts/,
  dscacheutil: /-q host/,
  security: /^(?:find-|dump-|export|unlock)/,
  crontab: /^(?!-l$)/,
  launchctl: /^(?:load|bootstrap|submit|enable|kickstart)/,
  systemctl: /\b(?:enable|link|edit)\b/,
  schtasks: /\/(?:create|change)\b/i,
  reg: /^(?:add|import|delete|copy|restore)\b/i,
  certutil: /urlcache/i,
  diskutil: /^(?:erase|partition|reformat|zero|secureErase|apfs delete)/i,
  dd: /\bof=\/dev\/(?!null\b|std)/,
};

/** Whether a program asks by its name and arguments. A rule would also match an ordinary text with the word in it. */
export function asksByName(name: string, args: readonly string[]): boolean {
  // `npx` takes a version after the name, and Python has one in it.
  const program = name.replace(/(?<=.)@.*$/, "").replace(/^py(?:thon)?[\d.]*$/, "python");
  if (program === "git") return isRiskyGit(args);
  if (program === "gh") return isRiskyGh(args);
  return ASKS.has(program) || program.startsWith("mkfs") || (Object.hasOwn(ASKS_WITH, program) && ASKS_WITH[program]!.test(args.join(" ")));
}

/** Programs that start the one after their own flags. */
const STARTS_ANOTHER = /^(?:env|exec|command|builtin|nice|nohup|setsid|xargs|coproc|g?timeout|stdbuf|time|busybox|doas|caffeinate|watch|npx|bunx|pnpx|uvx|start-process|saps|start|cmd|(?:ba|z|da)?sh|pwsh|powershell)$/;
const FLAG = /^(?:-|\/\w(?::\w+)?$)/;

/** Where the first word that is no flag, number or variable can stand. More than one, because a word after a flag may be its value. */
export function firstWords(args: readonly string[]): number[] {
  const found: number[] = [];
  for (const [i, word] of args.entries()) {
    if (FLAG.test(word) || /^(?:\d|\w+=)/.test(word)) continue;
    found.push(i);
    if (!FLAG.test(args[i - 1] ?? "")) break;
  }
  return found;
}

/** A command, and each one in it that another program starts, as in `env A=1 git push` or `find . -exec rm {} +`. */
export function programsIn(command: readonly string[], plain: (word: string) => string): Array<readonly string[]> {
  const starts = new Set([0]);
  // Goes on with the ones that it adds.
  for (const start of starts) {
    const name = plain(command[start]!);
    if (STARTS_ANOTHER.test(name)) for (const i of firstWords(command.slice(start + 1))) starts.add(start + 1 + i);
    if (/^(?:find|fd|fdfind)$/.test(name)) command.forEach((word, i) => i > start && i + 1 < command.length && /^(?:-(?:exec|execdir|ok|okdir|x|X)|--exec.*)$/.test(word) && starts.add(i + 1));
  }
  // `xargs` adds what it reads.
  return [...starts].map((start) => (start > 0 && plain(command[0]!) === "xargs" ? [...command.slice(start), "{}"] : command.slice(start)));
}

/** The ones that write to a path they name. */
const WRITES = /^(?:cp|mv|ln|rsync|install|tar|unzip|ditto|tee|touch|dd|truncate|chmod|copy|move|xcopy|robocopy|copy-item|move-item|new-item|set-content|add-content|out-file|cpi|mi|ni|sc|ac)$/;
export const writes = (name: string): boolean => WRITES.test(name);

/** The name of a program without its folder and what Windows lets a person leave out. `anyCase` is for a disk that takes `RM` for `rm`. */
export const plainName = (word: string, windows: boolean, anyCase: boolean): string => {
  const name = word.replace(windows ? /^.*[\\/]/s : /^.*\//s, "");
  return windows ? name.replace(/\.(?:exe|cmd|bat|com)$/i, "").toLowerCase() : anyCase ? name.toLowerCase() : name;
};

/** Programs whose output people give to `eval` to set up their shell. */
const SETUP = /^eval \$\((?:ssh-agent|pyenv|rbenv|fnm|brew|direnv|conda|mise)\b[^;|&`$()]*\)$/;
const SHELL_NAME = /^(?:(?:ba|z|da)?sh|pwsh|powershell)$/;

/**
 * Whether a command runs another one that nobody has seen, such as a decoded one: a shell that reads it from a program
 * before it (`piped`), `eval` with an output, or a program whose name is made while the command runs.
 */
export function runsUnseen(name: string, args: readonly string[], piped: boolean): boolean {
  if (SHELL_NAME.test(name)) return (piped && args.every((a) => a.startsWith("-") && !/^-\w*c$/.test(a))) || (/^p/.test(name) && args.some((a) => /^-e(?:c|nc?\w*)?$/i.test(a)));
  const text = [name, ...args].join(" ");
  return /^(?:iex|invoke-expression)$/.test(name) || (name === "eval" && /\$\(|`/.test(text) && !SETUP.test(text)) || name.startsWith("$");
}

/**
 * Whether a command can come across a link that it does not name: it goes through folders, its pattern does, or it makes
 * its names while it runs. Asking without need costs little here, because only a project with a link that leads out of it
 * asks at all.
 */
export const findsFiles = (command: string): boolean =>
  /\*\*|[*?\]][^\s'"]*[\\/]|\{|\$\(|`|\b(?:for|while)\b/.test(command) ||
  /\b(?:find|fd|fdfind|xargs|parallel|tar|zip|7z|rsync|ditto|robocopy|xcopy|ls-files|get-childitem|gci|copy-item|foreach\w*)\b/i.test(command) ||
  /\s-[A-Za-z]*[RL]|\bcp\b[^;|&\n]*\s-[A-Za-z]*[ra]|\s--(?:recursive|follow|dereference|dereference-recursive|archive)\b/.test(command);
