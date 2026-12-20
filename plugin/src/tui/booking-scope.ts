/**
 * The account the booking screens show, and the dialogs they have open (PA-117). `set` runs on each state: a change of
 * account closes their open dialog with `clear`, so nothing read for one account is shown to, or acted on for, another.
 * `banner` is the line the admin screens draw at their top (PA-330).
 */
export function createScope(clear: () => void, banner: () => string = () => "") {
  let account: number | null | undefined;
  let open = 0;
  return {
    account: (): number | null => account ?? null,
    /** Returns whether the account changed. */
    set(userId: number | null): boolean {
      if (userId === account) return false;
      account = userId;
      if (open > 0) clear();
      return true;
    },
    /** Runs a dialog of the booking screens, counted while it is on screen. */
    async dialog<T>(show: () => Promise<T>): Promise<T> {
      open++;
      try {
        return await show();
      } finally {
        open--;
      }
    },
    banner,
    isDialogOpen: () => open > 0,
  };
}

export type Scope = ReturnType<typeof createScope>;
