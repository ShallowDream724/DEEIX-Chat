/** Frames the Go chat stream's JSON objects across arbitrary network chunks. */
export class ChatStreamJSON {
  private parts: string[] = [];
  private depth = 0;
  private inString = false;
  private escaped = false;
  private invalidStart = false;

  push(text: string): string[] {
    const documents: string[] = [];
    let start = this.parts.length > 0 ? 0 : -1;
    for (let index = 0; index < text.length && !this.invalidStart; index += 1) {
      const character = text[index];
      if (this.depth === 0) {
        if (character === "{") {
          this.depth = 1;
          start = index;
        } else if (!/\s/.test(character)) {
          this.invalidStart = true;
          start = index;
        }
        continue;
      }
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (character === "\\") this.escaped = true;
        else if (character === '"') this.inString = false;
        continue;
      }
      if (character === '"') this.inString = true;
      else if (character === "{") this.depth += 1;
      else if (character === "}") {
        this.depth -= 1;
        if (this.depth === 0) {
          const end = text.slice(start, index + 1);
          if (this.parts.length > 0) {
            this.parts.push(end);
            documents.push(this.parts.join(""));
            this.parts = [];
          } else {
            documents.push(end);
          }
          start = -1;
        }
      }
    }
    if (start >= 0 && text.length > start) this.parts.push(text.slice(start));
    return documents;
  }

  /** An empty tail indicates the stream ended on a document boundary. */
  tail(): string {
    return this.parts.join("");
  }
}
