/**
 * Studio FAQ retrieval: embed the question (bge-m3, multilingual), find candidates in
 * Vectorize filtered by studio, rerank them, keep the best three.
 * If Vectorize is not reachable (for example local dev without a Cloudflare login),
 * fall back to keyword overlap so the assistant still answers.
 */
import { gatewayOptions, MODELS } from "./llm";
import type { FaqEntry } from "./studio/types";

type KnowledgeEnv = { AI: Ai; AI_GATEWAY_ID?: string; FAQ_INDEX?: VectorizeIndex };

const MIN_RERANK_SCORE = 0.2;

export async function searchFaq(
  env: KnowledgeEnv,
  faqNamespace: string,
  faq: FaqEntry[],
  question: string,
  limit = 3
): Promise<{ hits: FaqEntry[]; via: "vectorize" | "keywords" }> {
  if (!question.trim()) return { hits: [], via: "keywords" };
  try {
    if (!env.FAQ_INDEX) throw new Error("no index bound");
    const vector = await embed(env, [question]);
    const result = await env.FAQ_INDEX.query(vector[0], {
      topK: 8,
      filter: { studioId: faqNamespace },
      returnMetadata: "none"
    });
    const candidates = result.matches
      .map((m) => faq.find((f) => `${faqNamespace}:${f.id}` === m.id))
      .filter((f): f is FaqEntry => !!f);
    if (candidates.length === 0) return { hits: keywordSearch(faq, question, limit), via: "keywords" };
    const reranked = (await env.AI.run(
      MODELS.reranker as keyof AiModels,
      { query: question, contexts: candidates.map((c) => ({ text: `${c.question} ${c.answer}` })), top_k: limit } as never,
      gatewayOptions(env, { task: "rerank" }) as never
    )) as { response?: { id: number; score: number }[] };
    const hits = (reranked.response ?? [])
      .filter((r) => r.score >= MIN_RERANK_SCORE)
      .map((r) => candidates[r.id])
      .filter(Boolean);
    return { hits, via: "vectorize" };
  } catch (err) {
    console.warn("vector search unavailable, using keywords:", err instanceof Error ? err.message : err);
    return { hits: keywordSearch(faq, question, limit), via: "keywords" };
  }
}

async function embed(env: KnowledgeEnv, texts: string[]): Promise<number[][]> {
  const out = (await env.AI.run(
    MODELS.embedding as keyof AiModels,
    { text: texts } as never,
    gatewayOptions(env, { task: "embed" }) as never
  )) as unknown as { data: number[][] };
  return out.data;
}

/** Upsert the studio's FAQ into Vectorize. Idempotent: ids are studio-scoped. */
export async function indexFaq(env: KnowledgeEnv, faqNamespace: string, faq: FaqEntry[]): Promise<number> {
  if (!env.FAQ_INDEX) throw new Error("FAQ_INDEX is not bound");
  const vectors = await embed(
    env,
    faq.map((f) => `${f.question}\n${f.answer}\n${f.tags.join(", ")}`)
  );
  await env.FAQ_INDEX.upsert(
    faq.map((f, i) => ({ id: `${faqNamespace}:${f.id}`, values: vectors[i], metadata: { studioId: faqNamespace } }))
  );
  return faq.length;
}

const STOP = new Set(
  "a an and are be can do does for from how i in is it of on or our the to we what when where which who will with you your".split(" ")
);

export function keywordSearch(faq: FaqEntry[], question: string, limit: number): FaqEntry[] {
  const words = question
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
  if (words.length === 0) return [];
  return faq
    .map((f) => {
      const hay = `${f.question} ${f.tags.join(" ")}`.toLowerCase();
      const score = words.reduce((s, w) => s + (hay.includes(w) ? 1 : 0), 0);
      return { f, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.f);
}
