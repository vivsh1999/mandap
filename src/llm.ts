/**
 * Everything the model sees. Prompt builders are pure so the evals can reuse them
 * against the Workers AI REST API without starting a Worker.
 */
import { generateText } from "ai";
import { createWorkersAI } from "workers-ai-provider";
import { z } from "zod";
import { formatInr, MISSING_LABELS } from "./studio/rules";
import type {
  DateStatus,
  FaqEntry,
  FollowUpStatus,
  LeadDetails,
  MissingField,
  Quote,
  StudioPackage,
  StudioProfile
} from "./studio/types";

export const MODELS = {
  /** Recommended by the assignment. */
  chat: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  /** Used when the primary model errors (capacity, outage). */
  fallback: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
  vision: "@cf/meta/llama-4-scout-17b-16e-instruct",
  /** Multilingual, so Hinglish questions still find English FAQ answers. */
  embedding: "@cf/baai/bge-m3",
  reranker: "@cf/baai/bge-reranker-base",
  speechToText: "@cf/deepgram/nova-3"
} as const;

type AiEnv = { AI: Ai; AI_GATEWAY_ID?: string };

/** Every call goes through AI Gateway when one is configured: logs, caching, cost per studio. */
export function gatewayOptions(env: AiEnv, metadata: Record<string, string> = {}) {
  return env.AI_GATEWAY_ID ? { gateway: { id: env.AI_GATEWAY_ID, metadata } } : {};
}

export function workersAi(env: AiEnv, metadata: Record<string, string> = {}) {
  return createWorkersAI({ binding: singleTextBinding(env.AI), ...gatewayOptions(env, metadata) });
}

/**
 * Workers AI chat models now stream each chunk with the text twice: once in the native
 * `response` field and once in OpenAI-style `choices[0].delta.content`. workers-ai-provider
 * 4.0.1 emits both, so every word shows up twice. This wrapper drops the OpenAI copy when the
 * native one is present. It changes nothing for non-streaming calls.
 */
export function singleTextBinding(ai: Ai): Ai {
  return new Proxy(ai, {
    get(target, prop, receiver) {
      if (prop !== "run") return Reflect.get(target, prop, receiver);
      return async (...args: Parameters<Ai["run"]>) => {
        const result = await (target.run as (...a: unknown[]) => Promise<unknown>)(...args);
        return result instanceof ReadableStream ? result.pipeThrough(dedupeSse()) : result;
      };
    }
  });
}

export function dedupeChunk(line: string): string {
  if (!line.startsWith("data:")) return line;
  const body = line.slice(5).trim();
  if (!body.startsWith("{")) return line;
  try {
    const chunk = JSON.parse(body) as { response?: unknown; choices?: { delta?: { content?: unknown } }[] };
    if (chunk.response == null || chunk.response === "" || !Array.isArray(chunk.choices)) return line;
    for (const choice of chunk.choices) if (choice.delta) delete choice.delta.content;
    return `data: ${JSON.stringify(chunk)}`;
  } catch {
    return line;
  }
}

function dedupeSse(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  return new TransformStream({
    transform(bytes, controller) {
      buffer += decoder.decode(bytes, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      if (lines.length) controller.enqueue(encoder.encode(lines.map(dedupeChunk).join("\n") + "\n"));
    },
    flush(controller) {
      buffer += decoder.decode();
      if (buffer) controller.enqueue(encoder.encode(dedupeChunk(buffer)));
    }
  });
}

// ---------- Extraction ----------

/** Loose on purpose: the model fills what it can, then `sanitizeDetails` keeps only valid fields. */
export const ExtractionSchema = z.object({
  coupleNames: z.string().nullish().describe("Names of the couple, e.g. 'Aisha and Kabir'"),
  email: z.string().nullish(),
  phone: z.string().nullish(),
  city: z.string().nullish().describe("City of the wedding"),
  venue: z.string().nullish(),
  events: z
    .array(
      z.object({
        name: z
          .string()
          .describe("One of: engagement, haldi, mehendi, sangeet, wedding, reception, pre-wedding"),
        date: z.string().nullish().describe("YYYY-MM-DD, only if the couple gave a day")
      })
    )
    .nullish(),
  guests: z.number().nullish().describe("Approximate guest count as a number"),
  budgetInr: z.number().nullish().describe("Budget for photography in rupees, e.g. 4 lakh = 400000"),
  source: z.string().nullish().describe("How they heard about the studio, if said"),
  question: z
    .string()
    .nullish()
    .describe("If the latest message asks something about the studio, that question in English")
});
export type Extraction = z.infer<typeof ExtractionSchema>;

/**
 * The shape is spelled out in the prompt rather than sent as a JSON Schema: in testing, Llama 3.3
 * and the fallback filled far fewer fields in JSON-schema mode (names landed in "source").
 */
const EXTRACTION_SHAPE = [
  "Reply with one JSON object and nothing else, using exactly these keys (null when not stated):",
  '{"coupleNames": string|null, "email": string|null, "phone": string|null, "city": string|null, "venue": string|null,',
  ' "events": [{"name": "engagement|haldi|mehendi|sangeet|wedding|reception|pre-wedding", "date": "YYYY-MM-DD"|null}]|null,',
  ' "guests": number|null, "budgetInr": number|null, "source": string|null, "question": string|null}',
  '"source" is only how they heard about the studio. "question" is only a question they asked the studio, in English.'
].join("\n");

/** Pulls the JSON object out of a reply (models sometimes wrap it in a code fence) and checks its shape. */
export function parseExtraction(text: string): Extraction | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = ExtractionSchema.safeParse(raw);
  // A wrong type in one field should not drop the rest: sanitizeDetails checks fields one by one.
  return parsed.success ? parsed.data : (raw as Extraction);
}

export function buildExtractionPrompt(known: LeadDetails, recentUserText: string[], today: string) {
  const system = [
    "You extract wedding details from a chat between a couple and a photography studio's assistant.",
    `Today is ${today}. Resolve relative dates ("next February 10") to YYYY-MM-DD. If only a month is given, leave date empty.`,
    "Return only facts the couple stated. Do not guess. Leave a field null when unsure.",
    "Map Hindi or Hinglish terms: shaadi/pheras -> wedding, mehndi -> mehendi, roka/sagai -> engagement.",
    "Convert amounts: 4 lakh = 400000, 1.5L = 150000, 50k = 50000.",
    "Already known details are given for context; repeat them only if the couple changed them.",
    EXTRACTION_SHAPE
  ].join("\n");
  const prompt = [
    `Already known: ${JSON.stringify(known)}`,
    "Couple's recent messages, oldest first:",
    ...recentUserText.map((t, i) => `${i + 1}. ${t}`)
  ].join("\n");
  return { system, prompt };
}

export async function extractDetails(
  env: AiEnv,
  known: LeadDetails,
  recentUserText: string[],
  today: string,
  metadata: Record<string, string>
): Promise<{ extraction: Extraction | null; model: string | null }> {
  const ai = workersAi(env, { ...metadata, task: "extract" });
  const { system, prompt } = buildExtractionPrompt(known, recentUserText, today);
  for (const model of [MODELS.chat, MODELS.fallback]) {
    try {
      const { text } = await generateText({ model: ai(model), system, prompt, temperature: 0, maxRetries: 1 });
      const extraction = parseExtraction(text);
      if (!extraction) throw new Error(`no JSON in reply: ${text.slice(0, 120)}`);
      return { extraction, model };
    } catch (err) {
      console.warn(`extraction failed on ${model}`, err instanceof Error ? err.message : err);
    }
  }
  // Both models failed: keep what we already know and let the reply ask again.
  return { extraction: null, model: null };
}

// ---------- Reply ----------

export type ReplyFacts = {
  profile: StudioProfile;
  details: LeadDetails;
  missing: MissingField[];
  dates: DateStatus[];
  recommendation: { pkg: StudioPackage; overBudget: boolean; estimate: Quote } | null;
  packages: StudioPackage[];
  faq: FaqEntry[];
  followUp: FollowUpStatus;
  photoStyles: string[];
};

const DATE_WORDS: Record<DateStatus["status"], string> = {
  free: "open",
  peak: "open but in high demand, suggest confirming soon",
  booked: "already booked for another couple; suggest a nearby date",
  held: "on hold for another couple right now",
  past: "in the past; ask them to check the date",
  invalid: "not a real calendar date; ask them to check it"
};

export function buildReplySystem(f: ReplyFacts): string {
  const lines: string[] = [];
  lines.push(
    `You are the inquiry assistant for ${f.profile.name}, a wedding photography studio based in ${f.profile.homeCity}, India.`,
    "The studio is fictional and exists to demonstrate this assistant. Say so if asked.",
    "",
    "RULES",
    "- Use only the FACTS below for dates, availability, packages and prices. Never invent a price, discount or open date.",
    "- If a price is not in FACTS, say the studio will confirm it on the quote.",
    "- Ask for at most two missing details per reply, in a friendly way.",
    "- Keep replies under 120 words. Use short paragraphs. No markdown headings.",
    "- Reply in the language the couple uses (English, Hindi or Hinglish).",
    "- Never ask for card, bank or ID numbers. Payment happens with the studio after the quote.",
    "- Answer studio questions from the FAQ entries; if the FAQ does not cover it, say the team will answer.",
    "",
    "FACTS"
  );
  lines.push(`Known details: ${JSON.stringify(f.details)}`);
  if (f.photoStyles.length) lines.push(`Style from the couple's reference photos: ${f.photoStyles.join(", ")}`);
  const blocked = f.dates.filter((d) => !["free", "peak"].includes(d.status));
  lines.push(
    f.missing.length
      ? `Still needed: ${f.missing.map((m) => MISSING_LABELS[m]).join("; ")}`
      : blocked.length
        ? "All other details are collected, but at least one date cannot be held. Ask for another date before they confirm."
        : "All required details are collected. Tell them to press 'Confirm details' so the studio can hold the date and send an approved quote."
  );
  for (const d of f.dates) lines.push(`Date ${d.date}: ${DATE_WORDS[d.status]}`);
  lines.push(
    "Packages (before 18% GST): " +
      f.packages.map((p) => `${p.name}: ${p.days} day(s), ${formatInr(p.priceInr)}`).join("; ")
  );
  if (f.recommendation) {
    const { pkg, overBudget, estimate } = f.recommendation;
    lines.push(
      `Recommended: ${pkg.name}. Estimate: ${estimate.lines.map((l) => `${l.label} ${formatInr(l.amountInr)}`).join(", ")}, GST ${formatInr(estimate.gstInr)}, total ${formatInr(estimate.totalInr)}. This is an estimate until the studio approves the quote.`
    );
    if (overBudget) lines.push("The recommended package is above their budget. Say so kindly and mention the smaller package.");
  }
  if (f.followUp !== "none") lines.push(`Follow-up status: ${f.followUp}`);
  for (const e of f.faq) lines.push(`FAQ [${e.id}] ${e.question} — ${e.answer}`);
  return lines.join("\n");
}

/** A short fixed reply when a guard stops the model from running. */
export function limitReply(reason: "length" | "count" | "rate" | "human"): string {
  switch (reason) {
    case "length":
      return "That message is a bit long for me. Could you send it in shorter parts (under 1,000 characters)?";
    case "count":
      return "This demo chat has reached its message limit. Press 'Confirm details' if everything is filled in, or start a new chat.";
    case "rate":
      return "You're sending messages quickly. Please wait a few seconds and try again.";
    case "human":
      return "Please complete the quick check above the chat box first, then send your message again.";
  }
}

// ---------- Vision ----------

export const PhotoStyleSchema = z.object({
  styles: z.array(z.string()).max(4),
  description: z.string().max(200)
});

export const PHOTO_PROMPT =
  "This is a reference photo a couple shared with a wedding photographer. " +
  "Reply with JSON only: {\"styles\": [...], \"description\": \"...\"}. " +
  "styles: up to 3 from candid, traditional, cinematic, documentary, editorial, fine-art, drone. " +
  "description: one sentence about the mood and lighting. Do not describe people's identities.";
