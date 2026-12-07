// Streaming sentence splitter for the buffered gate. Units concatenate back to the exact input
// (whitespace is kept with the unit it follows), so no token is ever trimmed.

const MAX_UNIT = 200;
const NATO_WORDS = new Set([
  "alpha", "alfa", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "juliett",
  "kilo", "lima", "mike", "november", "oscar", "papa", "quebec", "romeo", "sierra", "tango", "uniform", "victor",
  "whiskey", "whisky", "xray", "yankee", "zulu",
]);

// "M. A. R." and "Mike. Alpha." must reach the filter as one unit, or a spelled secret leaks letter by letter.
function isSpellingFragment(head: string): boolean {
  const m = /(?:^|[^A-Za-z0-9])([A-Za-z]+)\W*$/.exec(head);
  const w = m?.[1]?.toLowerCase();
  return w !== undefined && (w.length === 1 || NATO_WORDS.has(w));
}

function findCut(buf: string): number {
  const re = /[.?!]+["')\]]*\s+|\n+/g;
  for (let m = re.exec(buf); m; m = re.exec(buf)) {
    const end = m.index + m[0].length;
    if (m[0].startsWith("\n") || !isSpellingFragment(buf.slice(0, m.index))) return end;
  }
  if (buf.length > MAX_UNIT) {
    const space = buf.lastIndexOf(" ", MAX_UNIT);
    return space > 0 ? space + 1 : MAX_UNIT;
  }
  return -1;
}

export class SentenceSplitter {
  private buf = "";

  push(token: string): string[] {
    this.buf += token;
    const out: string[] = [];
    for (let cut = findCut(this.buf); cut > 0; cut = findCut(this.buf)) {
      out.push(this.buf.slice(0, cut));
      this.buf = this.buf.slice(cut);
    }
    return out;
  }

  flush(): string | undefined {
    const rest = this.buf;
    this.buf = "";
    return rest.length > 0 ? rest : undefined;
  }
}
