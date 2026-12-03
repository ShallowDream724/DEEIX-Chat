import { classifyTableColumns, getVisualLength, type ColumnType } from '@deeix/core/chat/markdown-table-analyzer';
import type { Token, Tokens } from 'marked';

export const tableCellPaddingEnd = 32;

type Cell = { lines: Token[][]; text: string; header: boolean; align: Tokens.TableCell['align'] };
type MarkdownTable = { rows: Cell[][]; columns: ColumnType[]; columnLengths: number[] };

export function prepareMarkdownTable(table: Tokens.Table): MarkdownTable {
  const hasHeader = table.header.length !== 0;
  const rows = (hasHeader ? [table.header, ...table.rows] : table.rows).map((row) => row.map(({ tokens, header, align }) => {
    const lines = splitCellLines(tokens);
    return { lines, text: lines.map(inlineText).join('\n'), header, align };
  }));
  const textRows = rows.map((row) => row.map((cell) => cell.text));
  const header = hasHeader ? textRows[0] : [];
  const body = hasHeader ? textRows.slice(1) : textRows;
  const columns = classifyTableColumns(header, body);
  const columnLengths = columns.map((_, index) => rows.reduce((widestCell, row) => {
    const cell = row[index];
    const length = cell?.text.split('\n').reduce((widestLine, line) => Math.max(widestLine, getVisualLength(line)), 0) ?? 0;
    // Header text may use a heavier weight.
    return Math.max(widestCell, length * (cell?.header ? 1.06 : 1));
  }, 0));
  return { rows, columns, columnLengths };
}

function splitCellLines(tokens: Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const token of tokens) {
    const line = lines[lines.length - 1];
    if (token.type === 'br' || (token.type === 'html' && /^<br(?=[\s/>])/i.test(token.raw))) {
      lines.push([]);
    } else if ('tokens' in token && token.tokens) {
      const nested = splitCellLines(token.tokens);
      if (nested.length === 1) {
        line.push(token);
      } else {
        nested.forEach((children, index) => {
          const part = { ...token, tokens: children };
          if (index === 0) line.push(part);
          else lines.push([part]);
        });
      }
    } else {
      line.push(token);
    }
  }
  return lines;
}

function inlineText(tokens: Token[]): string {
  return tokens.map((token) => {
    if ('tokens' in token && token.tokens) return inlineText(token.tokens);
    return 'text' in token ? token.text : token.raw;
  }).join('');
}

const widthBounds: Record<ColumnType, [minimum: number, maximum: number]> = {
  compact: [48, Infinity], numeric: [72, Infinity], date: [108, Infinity],
  normal: [100, 220], content: [272, 480], code: [200, 416],
};

export function resolveMarkdownTableWidths(
  table: MarkdownTable,
  options: { availableWidth: number; narrowScreen: boolean; scaledFontSize: number; monospace: boolean },
) {
  const contentCount = table.columns.filter((type) => type === 'content').length;
  const contentMinimum = contentCount >= 3 ? 192 : contentCount === 2 ? 232 : widthBounds.content[0];
  const compactTypes: ColumnType[] = ['compact', 'numeric', 'date'];
  const widths = table.columns.map((type, index) => {
    const [minimum, maximum] = widthBounds[type];
    const minWidth = type === 'content' ? contentMinimum - (options.narrowScreen ? (contentCount === 1 ? 16 : 8) : 0) : minimum;
    const glyphWidth = options.scaledFontSize * (type === 'code' || options.monospace ? 0.62 : 0.56);
    const textWidth = table.columnLengths[index] * glyphWidth;
    return Math.ceil(Math.min(maximum, Math.max(minWidth, textWidth + tableCellPaddingEnd)));
  });
  const naturalWidth = widths.reduce((total, width) => total + width, 0);
  const extra = options.availableWidth - naturalWidth;
  if (extra <= 0 || !widths.length) return { widths, canScroll: extra < 0 };

  const flexible = table.columns.map((type) => !compactTypes.includes(type));
  if (!flexible.includes(true)) flexible.fill(true);
  const flexibleTotal = widths.reduce((total, width, index) => total + (flexible[index] ? width : 0), 0);
  let assigned = 0;
  return {
    widths: widths.map((width, index) => {
      if (!flexible[index]) return width;
      const offset = Math.round((assigned + width) * extra / flexibleTotal) - Math.round(assigned * extra / flexibleTotal);
      assigned += width;
      return width + offset;
    }),
    canScroll: false,
  };
}
