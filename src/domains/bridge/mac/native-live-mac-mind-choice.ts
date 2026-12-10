/**
 * The rule the Mac uses to choose memories for a prompt, picked by the owner from
 * the 2026-11-28 blind review: E5 score at least 0.8 and 0.035 above the prompt's
 * own median (when there are at least 8 candidates), ranked by 0.65 semantic +
 * 0.35 lexical, at most two, the second only within 0.02 of the first.
 * The margin was 0.04 until 2026-12-11; she lowered it to recall more often.
 */
export type MindScoreRow = {id: string; sem: number; lex: number};
type Row = MindScoreRow;

export const MIND_RECALL_POLICY = {semanticFloor: 0.8, medianMargin: 0.035, semanticWeight: 0.65, secondWithin: 0.02, limit: 2} as const;

function combined(row: Row): number {
  return MIND_RECALL_POLICY.semanticWeight * row.sem + (1 - MIND_RECALL_POLICY.semanticWeight) * row.lex;
}

export function semanticMedian(rows: readonly Row[]): number {
  const ordered = rows.map(row => row.sem).sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  if (ordered.length === 0) return 0;
  return ordered.length % 2 === 1 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
}

export function chooseMindRecall(rows: readonly Row[]): string[] {
  // E5 scores sit close together, so a match must also stand out from this prompt's own middle.
  const floor = rows.length < 8 ? MIND_RECALL_POLICY.semanticFloor
    : Math.max(MIND_RECALL_POLICY.semanticFloor, semanticMedian(rows) + MIND_RECALL_POLICY.medianMargin);
  const ranked = rows.filter(row => row.sem >= floor)
    .sort((a, b) => combined(b) - combined(a));
  const first = ranked[0];
  if (!first) return [];
  return ranked.slice(0, MIND_RECALL_POLICY.limit)
    .filter(row => combined(first) - combined(row) <= MIND_RECALL_POLICY.secondWithin)
    .map(row => row.id);
}
