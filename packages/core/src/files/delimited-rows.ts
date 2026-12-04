function detectDelimiter(text: string): "," | "\t" {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  return tabCount > commaCount ? "\t" : ",";
}

export function parseDelimitedRows(text: string, { maxRows = Infinity, maxColumns = Infinity } = {}) {
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let truncated = false;
  function appendCell() {
    if (row.length < maxColumns) row.push(cell);
    else truncated = true;
    cell = "";
  }

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (char === "\"") {
      if (quoted && next === "\"") {
        cell += "\"";
        index += 1;
      } else quoted = !quoted;
      continue;
    }
    if (!quoted && char === delimiter) {
      appendCell();
      continue;
    }
    if (!quoted && (char === "\n" || char === "\r")) {
      if (char === "\r" && next === "\n") index += 1;
      appendCell();
      rows.push(row);
      if (rows.length >= maxRows) return { rows, truncated: truncated || index < text.length - 1 };
      row = [];
      continue;
    }
    cell += char;
  }
  if (cell !== "" || row.length > 0 || text.endsWith(delimiter)) {
    appendCell();
    rows.push(row);
  }
  return { rows, truncated };
}
