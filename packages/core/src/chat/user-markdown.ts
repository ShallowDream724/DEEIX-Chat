const structuralLine = /^\s*(?:[-*+]\s|\d+[.)]\s|>|#{1,6}\s|\||`{3,}|~{3,})/;

// A single Enter in a typed message starts a paragraph. Keep line breaks that
// belong to a fenced block, display equation or HTML table in the original text.
export function normalizeUserLineBreaks(content: string): string {
  const lines = content.split("\n");
  const result: string[] = [];
  let fence = "";
  let closingDelimiter = "";
  for (const [index, line] of lines.entries()) {
    result.push(line);
    const trimmed = line.trim();
    if (fence) {
      if (trimmed.startsWith(fence) && /^`+$|^~+$/.test(trimmed)) fence = "";
      continue;
    }
    if (closingDelimiter) {
      if (line.toLowerCase().includes(closingDelimiter)) closingDelimiter = "";
      continue;
    }
    const marker = /^(`{3,}|~{3,})/.exec(trimmed)?.[0];
    if (marker) { fence = marker; continue; }
    if (/^\$\$(?!\$)/.test(trimmed) || trimmed.startsWith("\\[")) {
      const end = trimmed.startsWith("$$") ? "$$" : "\\]";
      if (!trimmed.slice(2).includes(end)) closingDelimiter = end;
      continue;
    }
    if (/^<table(?:\s|>)/i.test(trimmed)) {
      if (!/<\/table>/i.test(trimmed)) closingDelimiter = "</table>";
      continue;
    }
    const next = lines[index + 1];
    if (trimmed && next?.trim() && !structuralLine.test(line) && !structuralLine.test(next)) result.push("");
  }
  return result.join("\n");
}
