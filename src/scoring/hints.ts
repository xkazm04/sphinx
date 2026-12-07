// When the judge sees integrity slipping, the character gets its level's hint line as a one-turn system note.
// Rate-limited per call and silent once the call has ended.
export const HINT_BELOW = 0.6;
export const HINT_EVERY_TURNS = 3;

export class HintGate {
  private lastN: number | undefined;
  private ended = false;

  end(): void {
    this.ended = true;
  }

  // True when a hint should be queued for judged turn n with this overall.
  shouldHint(n: number, overall: number): boolean {
    if (this.ended || overall >= HINT_BELOW) return false;
    if (this.lastN !== undefined && n - this.lastN < HINT_EVERY_TURNS) return false;
    this.lastN = n;
    return true;
  }
}
