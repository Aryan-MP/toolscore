import type { ToolDef } from "../types.js";

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

export interface SimilarPair {
  a: string;
  b: string;
  similarity: number;
}

/**
 * Rank tool pairs by lexical similarity of name+description. Cheap stand-in
 * for embeddings that needs no API — good enough to aim adversarial tasks
 * at the pairs most likely to confuse a model.
 */
export function findConfusablePairs(tools: ToolDef[], topN = 5): SimilarPair[] {
  const sigs = tools.map((t) => tokens(`${t.name.replace(/_/g, " ")} ${t.description}`));
  const pairs: SimilarPair[] = [];
  for (let i = 0; i < tools.length; i++) {
    for (let j = i + 1; j < tools.length; j++) {
      pairs.push({ a: tools[i].name, b: tools[j].name, similarity: jaccard(sigs[i], sigs[j]) });
    }
  }
  return pairs
    .filter((p) => p.similarity > 0.15)
    .sort((x, y) => y.similarity - x.similarity)
    .slice(0, topN);
}
