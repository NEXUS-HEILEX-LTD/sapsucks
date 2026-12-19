import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { openTerminal } from './terminal';

describe('the operator terminal', () => {
  it('matches answers to questions, also when they arrive together', async () => {
    const [input, output] = [new PassThrough(), new PassThrough()];
    const terminal = openTerminal(input, output);
    input.write('first\nsecond\n');

    terminal.print('Hello');
    expect(await terminal.ask('One? ')).toBe('first');
    expect(await terminal.ask('Two? ')).toBe('second');

    expect(String(output.read())).toBe('Hello\nOne? Two? ');
    terminal.close();
  });

  it('takes the end of the input for no answer instead of waiting for ever', async () => {
    const input = new PassThrough();
    const terminal = openTerminal(input, new PassThrough());
    input.end();

    expect(await terminal.ask('Delete everything? ')).toBe('');
    expect(await terminal.ask('And this? ')).toBe('');
  });
});
