/** Letters to add, drop, change or swap with their neighbor to turn one word into the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  let above: number[] = [];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // tset for test: the most common slip of all is one mistake, not two
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], above[j - 2] + 1);
    }
    above = row;
    row = next;
  }
  return row[b.length];
}

/** The known name a misspelled one was probably meant to be, or undefined when none is close. */
export function closest(word: string, known: readonly string[]): string | undefined {
  // max_tokens, maxTokens and Max-Tokens are all max-tokens
  const plain = (s: string) => s.toLowerCase().replace(/[_\s-]/g, "");
  const ranked = known.map((k) => ({ k, d: distance(plain(word), plain(k)) })).sort((x, y) => x.d - y.d);
  const best = ranked[0];
  return best && best.d <= (plain(word).length > 4 ? 2 : 1) ? best.k : undefined;
}
