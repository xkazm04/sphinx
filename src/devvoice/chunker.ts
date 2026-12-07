// Buffers streamed text tokens into sentences for the TTS: a sentence ends at . ! ? (plus closing quotes)
// followed by whitespace, or is cut at the last word boundary once it passes maxChars.
const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "st", "prof", "sr", "jr", "vs", "etc", "no"]);

export class SentenceChunker {
  private buf = "";

  constructor(private readonly maxChars = 220) {}

  // Feed a token; returns the sentences it completed, in order.
  push(token: string): string[] {
    this.buf += token;
    const out: string[] = [];
    for (;;) {
      const cut = this.findBoundary();
      if (cut < 0) break;
      const s = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut).replace(/^\s+/, "");
      if (s) out.push(s);
    }
    return out;
  }

  // End of the utterance: whatever is left is the last sentence.
  flush(): string[] {
    const s = this.buf.trim();
    this.buf = "";
    return s ? [s] : [];
  }

  reset(): void {
    this.buf = "";
  }

  private findBoundary(): number {
    const re = /[.!?]+["')\]]*(?=\s)/g;
    for (let m = re.exec(this.buf); m; m = re.exec(this.buf)) {
      const end = m.index + m[0].length;
      if (end > this.maxChars) break;
      if (m[0].startsWith(".") && m[0].length === 1 && this.isAbbreviation(m.index)) continue;
      return end;
    }
    if (this.buf.length <= this.maxChars) return -1;
    // Too long without a sentence end: cut at the last comma or space inside the limit.
    const head = this.buf.slice(0, this.maxChars);
    const comma = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "));
    if (comma > this.maxChars / 2) return comma + 1;
    const space = head.lastIndexOf(" ");
    return space > 0 ? space : this.maxChars;
  }

  private isAbbreviation(dotAt: number): boolean {
    const word = /([A-Za-z]+)$/.exec(this.buf.slice(0, dotAt))?.[1];
    return word !== undefined && ABBREVIATIONS.has(word.toLowerCase());
  }
}

// Whole-text split (bench, greeting): every sentence of `text`.
export function splitSentences(text: string, maxChars = 220): string[] {
  const c = new SentenceChunker(maxChars);
  return [...c.push(text), ...c.flush()];
}
