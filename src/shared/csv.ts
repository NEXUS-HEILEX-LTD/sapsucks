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
  let value = '';
  for (let from = start + 1; ;) {
    const quote = text.indexOf('"', from);
    if (quote === -1) return null;
    value += text.slice(from, quote);
    if (text[quote + 1] !== '"') return { value: value.replaceAll('\r\n', '\n'), end: quote + 1 };
    // Two quotes stand for one in the text.
    value += '"';
    from = quote + 2;
  }
}

/**
 * Divides the text that a spreadsheet saves as CSV, or puts on the clipboard, into rows and cells.
 * Cells are separated by commas, semicolons or tabs, whichever the first row uses, and those that
 * contain a separator, a line break or a quote are in quotes. A byte-order mark is left out.
 *
 * Every row is returned, also empty ones, so that the numbers are those of the spreadsheet.
 */
export function parseCsv(source: string): CsvRow[] {
  const text = source.replace(/^\uFEFF/, '');
  const separator = separatorOf(text);
  const rows: CsvRow[] = [];
  let position = 0;
  const endsCell = (index: number) => index >= text.length || text[index] === separator || isLineBreak(text[index]);

  while (position < text.length) {
    const row = rows.length + 1;
    const cells: string[] = [];
    for (;;) {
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
    rows.push({ row, cells });
    position += text.startsWith('\r\n', position) ? 2 : 1;
  }
  return rows;
}

/** One row of CSV, with the cells that need it in quotes. */
export function csvRow(cells: string[], separator = ','): string {
  return cells.map((cell) => /[",;\t\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell).join(separator);
}
