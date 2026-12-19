/** A mistake in how a command was called or in a setting only it uses. Shown without a stack trace. */
export class UsageError extends Error {}

/** What a command may do with the terminal; tests pass their own. */
export interface Terminal {
  print(line: string): void;
}
