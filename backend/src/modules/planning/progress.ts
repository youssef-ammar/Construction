/** Overall progress is the weighted average of each phase's approved progress. */
export function weightedProgress(phases: { weight: { toNumber(): number }; progress: number }[]): number | null {
  const total = phases.reduce((sum, p) => sum + p.weight.toNumber(), 0);
  if (!total) return null;
  return Math.round(phases.reduce((sum, p) => sum + p.weight.toNumber() * p.progress, 0) / total);
}
