/** A row of a spreadsheet with the number the spreadsheet shows beside it: the first row is 1. */
export interface CsvRow {
  row: number;
  cells: string[];
}

/** The text can't be divided into cells; `row` is where it goes wrong. */
export class CsvError extends Error {
  constructor(
    message: string,
    public readonly row: number
  ) {
    super(message);
    this.name = 'CsvError';
  }
}

const SEPARATORS = [',', ';', '\t'];
/** No spreadsheet program has more columns. */
const MAX_CELLS = 20_000;
const isLineBreak = (character: string | undefined) => character === '\n' || character === '\r';

/** The separator that the first row with any content uses most, not counting those in quotes. */
function separatorOf(text: string): string {
  const counts = SEPARATORS.map(() => 0);
  let quoted = false;
  let hasContent = false;
  for (const character of text) {
    if (character === '"') quoted = !quoted;
    else if (!quoted && isLineBreak(character)) {
      if (hasContent) break;
      counts.fill(0);
    } else if (!quoted && SEPARATORS.includes(character)) counts[SEPARATORS.indexOf(character)] += 1;
    else if (character.trim()) hasContent = true;
  }
  return SEPARATORS[counts.indexOf(Math.max(...counts))];
}

/** The text of a cell in quotes that begins at `start`, and the position after it. */
function quotedCell(text: string, start: number): { value: string; end: number } | null {
  let quote = text.indexOf('"', start + 1);
  // Two quotes stand for one in the text.
  while (quote !== -1 && text[quote + 1] === '"') quote = text.indexOf('"', quote + 2);
  if (quote === -1) return null;
  return { value: text.slice(start + 1, quote).replaceAll('""', '"').replaceAll('\r\n', '\n'), end: quote + 1 };
}

/**
 * Divides the text that a spreadsheet saves as CSV, or puts on the clipboard, into rows and cells.
 * Cells are separated by commas, semicolons or tabs, whichever the first row uses, and those that
 * contain a separator, a line break or a quote are in quotes. A byte-order mark is left out.
 *
 * Every row is returned, also empty ones, so that the numbers are those of the spreadsheet. They are
 * read one at a time, because a file of a few megabytes can have millions of them: together, they
 * would take more memory than the server has.
 */
export function* csvRows(source: string): Generator<CsvRow, void> {
  const text = source.replace(/^\uFEFF/, '');
  const separator = separatorOf(text);
  let position = 0;
  const endsCell = (index: number) => index >= text.length || text[index] === separator || isLineBreak(text[index]);

  for (let row = 1; position < text.length; row += 1) {
    const cells: string[] = [];
    for (;;) {
      if (cells.length === MAX_CELLS) throw new CsvError('This row has more cells than a spreadsheet can have', row);
      const quoted = text[position] === '"' ? quotedCell(text, position) : undefined;
      if (quoted === null) throw new CsvError('A quotation mark (") in this row is opened but never closed', row);
      if (quoted && endsCell(quoted.end)) {
        cells.push(quoted.value);
        position = quoted.end;
      } else {
        // Copied cells are not always put in quotes: "Best" Ltd is a name that has some itself.
        const start = position;
        while (!endsCell(position)) position += 1;
        cells.push(text.slice(start, position));
      }
      if (position >= text.length || text[position] !== separator) break;
      position += 1;
    }
    yield { row, cells };
    position += text.startsWith('\r\n', position) ? 2 : 1;
  }
}

/** One row of CSV, with the cells that need it in quotes. */
export function csvRow(cells: string[], separator = ','): string {
  return cells.map((cell) => /[",;\t\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell).join(separator);
}
