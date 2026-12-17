const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
// A known prefix followed by enough token characters, so a word such as "sk-learn" is not taken for a key.
const KNOWN_TOKEN = /(?<![A-Za-z0-9])(sk-|ghp_|gho_|github_pat_|xox[a-z]-|AKIA)[A-Za-z0-9_-]{10,}/;
// The name may be part of a longer one (`dbPassword`, `PGPASSWORD`, `AWS_SECRET_ACCESS_KEY`) and quoted, as JSON and
// YAML write it. A name that only contains the word, such as `max_tokens` or `tokenizer`, is not taken for one.
const SECRET_PAIR = /(password|passwd|pwd|secret|token|api[ _-]?key)(?:[_-]\w*)?["']?\s*[:=]\s*\S/i;
const LONG_RUN = /[A-Za-z0-9_-]{32,}/g;

/**
 * Whether a note looks like it holds a credential (memory design 5.1): a private key block, a token with a known
 * prefix, a `key=value` or `key: value` pair whose key names a password, secret, token or API key, or a run of 32 or
 * more letters, digits, `_` or `-` that mixes letters and digits.
 */
export function looksLikeCredential(text: string): boolean {
  if (PRIVATE_KEY.test(text) || KNOWN_TOKEN.test(text) || SECRET_PAIR.test(text)) return true;
  return [...text.matchAll(LONG_RUN)].some(([run]) => /[A-Za-z]/.test(run) && /\d/.test(run));
}
