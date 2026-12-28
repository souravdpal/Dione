/** Subsequence match with bonuses for consecutive characters and segment starts; null when `query` does not match. */
export function fuzzyScore(query: string, candidate: string): number | null {
  const needle = query.toLowerCase().replace(/\s+/g, "");
  if (!needle) return 0;
  const haystack = candidate.toLowerCase();
  let score = 0;
  let position = -1;
  let streak = 0;
  for (const char of needle) {
    const next = haystack.indexOf(char, position + 1);
    if (next < 0) return null;
    streak = next === position + 1 ? streak + 1 : 0;
    const boundary = next === 0 || "/._-".includes(haystack[next - 1]);
    score += 1 + streak * 2 + (boundary ? 3 : 0);
    position = next;
  }
  const name = haystack.slice(haystack.lastIndexOf("/") + 1);
  if (name.includes(needle)) score += 10;
  return score - candidate.length * 0.01;
}

export function fuzzyFilter(query: string, candidates: string[], limit = 50) {
  return candidates
    .map((candidate) => ({ candidate, score: fuzzyScore(query, candidate) }))
    .filter((item): item is { candidate: string; score: number } => item.score !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.candidate);
}
