export const HEADER = "age-encryption.org/v1\n-> mlkem768x25519 AAAA\nBBBB\n--- CCCC\n";

/** "Encrypts" by flipping every bit, so the content can be read back and no plain text is in the file. Sized as age's output. */
const flip = (b: Uint8Array) => b.map((x) => x ^ 0xff);
const tags = (plain: number) => 16 * Math.max(1, Math.ceil(plain / 65_536));
export const encrypted = (plain: Uint8Array) => Buffer.concat([Buffer.from(HEADER), Buffer.alloc(16), flip(plain), Buffer.alloc(tags(plain.length))]);
export function decrypted(file: Uint8Array): Uint8Array {
  const content = file.subarray(HEADER.length + 16);
  return flip(content.subarray(0, content.length - 16 * Math.ceil(content.length / 65_552)));
}
