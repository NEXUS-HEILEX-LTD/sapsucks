import { createInterface, type Interface } from 'node:readline';

/** A mistake in how a command was called or in a setting only it uses. Shown without a stack trace. */
export class UsageError extends Error {}

/**
 * Text that a user of the site chose, without the control characters that could rewrite what an
 * operator sees on the screen.
 */
export function printable(text: string): string {
  return text.replace(/\p{C}/gu, '?');
}

/** What a command may do with the terminal; tests pass their own. */
export interface Terminal {
  print(line: string): void;
  /** The answer to a question, empty when nobody is there to answer. */
  ask(question: string): Promise<string>;
}

export function openTerminal(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Terminal & { close(): void } {
  let reader: Interface | undefined;
  let lines: AsyncIterator<string> | undefined;
  return {
    print: (line) => { output.write(`${line}\n`); },
    async ask(question) {
      output.write(question);
      // One reader for all questions: it may take in several piped answers at once.
      reader ??= createInterface({ input });
      lines ??= reader[Symbol.asyncIterator]();
      const answer = await lines.next();
      return answer.done ? '' : answer.value;
    },
    close: () => reader?.close(),
  };
}
