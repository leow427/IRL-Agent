/**
 * Solid's `createSignal`, passed in by a `.tsx` caller: OpenCode v2.5.1 resolves `solid-js` for a plugin's `.tsx`
 * files only (PA-110), so a `.ts` module never imports it at runtime.
 */
export type SignalFactory = <T>(value: T) => [get: () => T, set: (value: T) => void];
