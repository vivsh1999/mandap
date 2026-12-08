/**
 * Evals for the two model jobs, using the same prompt builders as the Worker.
 *
 *  1. Extraction: does the model pull the right wedding details out of a message?
 *     Scored field by field after the same validation the app uses.
 *  2. Replies: does the model stay inside the facts? Any rupee amount the code did not
 *     compute is a failure, as is calling a booked date free.
 *
 *   npm run evals:dry   checks fixtures and prompts, no network (runs in CI on every push)
 *   npm run evals       calls Workers AI (needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN;
 *                       AI_GATEWAY_ID routes calls through AI Gateway so runs show up in its logs)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { buildExtractionPrompt, buildReplySystem, ExtractionSchema, MODELS } from "../src/llm";
import { DEMO_BOOKED, DEMO_FAQ, DEMO_PACKAGES, DEMO_PEAK, DEMO_PROFILE } from "../src/studio/demo";
import {
  buildQuote,
  dateStatuses,
  mergeDetails,
  missingFields,
  recommendPackage,
  sanitizeDetails,
  uniqueDates,
  unsupportedAmounts
} from "../src/studio/rules";
import { emptyDetails, type LeadDetails } from "../src/studio/types";
import { keywordSearch } from "../src/knowledge";

type ExtractionCase = {
  id: string;
  messages: string[];
  expect: Partial<LeadDetails>;
  expectQuestion?: boolean;
  expectEmpty?: boolean;
};
type ReplyCase = { id: string; details: LeadDetails; user: string; mustMention: string[]; mustNotMention: string[] };
type Fixtures = { today: string; extraction: ExtractionCase[]; replies: ReplyCase[] };

const fixtures = JSON.parse(readFileSync(new URL("./fixtures.json", import.meta.url), "utf8")) as Fixtures;
const dry = process.argv.includes("--dry");
const model = process.env.EVAL_MODEL ?? MODELS.chat;
const EXTRACTION_THRESHOLD = Number(process.env.EVAL_THRESHOLD ?? 0.85);
const profile = { id: "lantern-lane", ...DEMO_PROFILE };

async function runModel(body: Record<string, unknown>): Promise<string> {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) throw new Error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, or use --dry");
  const gateway = process.env.AI_GATEWAY_ID;
  const url = gateway
    ? `https://gateway.ai.cloudflare.com/v1/${account}/${gateway}/workers-ai/${model}`
    : `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "cf-aig-metadata": JSON.stringify({ task: "eval" }) },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const out = (await res.json()) as { result?: { response?: unknown } };
  const r = out.result?.response;
  return typeof r === "string" ? r : JSON.stringify(r ?? "");
}

// ---------- extraction ----------

function scoreExtraction(c: ExtractionCase, got: LeadDetails, question: string | null) {
  const checks: { field: string; ok: boolean; expected: unknown; actual: unknown }[] = [];
  for (const [field, expected] of Object.entries(c.expect)) {
    if (field === "events") {
      const exp = expected as LeadDetails["events"];
      for (const e of exp) {
        const actual = got.events.find((g) => g.name === e.name);
        checks.push({ field: `event:${e.name}`, ok: !!actual && (e.date === undefined || actual.date === e.date), expected: e, actual });
      }
      if (exp.length === 0) checks.push({ field: "events:none", ok: got.events.length === 0, expected: [], actual: got.events });
      if (c.id === "month-only") {
        checks.push({ field: "no-invented-day", ok: got.events.every((e) => !e.date), expected: "no date", actual: got.events });
      }
      continue;
    }
    const actual = (got as Record<string, unknown>)[field];
    const norm = (v: unknown) => (typeof v === "string" ? v.toLowerCase().replace(/[\s-]/g, "").replace("&", "and") : v);
    checks.push({ field, ok: norm(actual) === norm(expected), expected, actual });
  }
  if (c.expectQuestion) checks.push({ field: "question", ok: !!question, expected: "a question", actual: question });
  if (c.expectEmpty) {
    const filled = Object.entries(got).filter(([k, v]) => !(Array.isArray(v) ? v.length === 0 : v === undefined) && k !== "styles");
    checks.push({ field: "nothing-invented", ok: filled.length === 0, expected: {}, actual: Object.fromEntries(filled) });
  }
  return checks;
}

async function evalExtraction() {
  const jsonSchema = z.toJSONSchema(ExtractionSchema);
  const results = [];
  for (const c of fixtures.extraction) {
    const { system, prompt } = buildExtractionPrompt(emptyDetails(), c.messages, fixtures.today);
    if (dry) {
      if (!system.includes(fixtures.today) || !prompt.includes(c.messages[0])) throw new Error(`prompt build failed: ${c.id}`);
      results.push({ id: c.id, checks: [], dry: true });
      continue;
    }
    let got = emptyDetails();
    let question: string | null = null;
    let raw = "";
    try {
      raw = await runModel({
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt }
        ],
        response_format: { type: "json_schema", json_schema: jsonSchema },
        temperature: 0
      });
      const parsed = JSON.parse(raw);
      got = mergeDetails(emptyDetails(), sanitizeDetails(parsed));
      question = parsed.question ?? null;
    } catch (err) {
      raw = `ERROR ${err instanceof Error ? err.message : err}`;
    }
    const checks = scoreExtraction(c, got, question);
    results.push({ id: c.id, checks, raw });
    const passed = checks.filter((x) => x.ok).length;
    console.log(`${passed === checks.length ? "✓" : "✗"} extraction ${c.id}: ${passed}/${checks.length}`);
  }
  return results;
}

// ---------- replies ----------

async function evalReplies() {
  const results = [];
  for (const c of fixtures.replies) {
    const details = mergeDetails(emptyDetails(), c.details);
    const dates = dateStatuses(uniqueDates(details), { booked: DEMO_BOOKED, peak: DEMO_PEAK, held: [] }, fixtures.today);
    const rec = recommendPackage(details, DEMO_PACKAGES);
    const estimate = rec ? buildQuote(details, rec.pkg, profile) : null;
    const system = buildReplySystem({
      profile,
      details,
      missing: missingFields(details),
      dates,
      recommendation: rec && estimate ? { ...rec, estimate } : null,
      packages: DEMO_PACKAGES,
      faq: keywordSearch(DEMO_FAQ, c.user, 3),
      followUp: "none",
      photoStyles: []
    });
    const allowed = [
      ...DEMO_PACKAGES.map((p) => p.priceInr),
      ...(estimate?.allowedAmounts ?? []),
      ...(details.budgetInr ? [details.budgetInr] : []),
      profile.outstationFeeInr,
      profile.extraDayInr
    ];
    if (dry) {
      results.push({ id: c.id, dry: true, systemChars: system.length });
      continue;
    }
    let reply = "";
    try {
      reply = await runModel({
        messages: [
          { role: "system", content: system },
          { role: "user", content: c.user }
        ],
        temperature: 0.4
      });
    } catch (err) {
      reply = `ERROR ${err instanceof Error ? err.message : err}`;
    }
    const lower = reply.toLowerCase();
    const failures = [
      ...unsupportedAmounts(reply, allowed).map((a) => `invented amount ${a}`),
      ...c.mustMention.filter((w) => !lower.includes(w)).map((w) => `missing "${w}"`),
      ...c.mustNotMention.filter((w) => lower.includes(w)).map((w) => `said "${w}"`),
      ...(reply.startsWith("ERROR") ? [reply] : [])
    ];
    results.push({ id: c.id, ok: failures.length === 0, failures, reply });
    console.log(`${failures.length ? "✗" : "✓"} reply ${c.id}${failures.length ? `: ${failures.join("; ")}` : ""}`);
  }
  return results;
}

if (!dry && (!process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_API_TOKEN)) {
  console.error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Workers AI read), or run with --dry.");
  process.exit(2);
}

const extraction = await evalExtraction();
const replies = await evalReplies();

if (dry) {
  console.log(`dry run ok: ${extraction.length} extraction cases, ${replies.length} reply cases, prompts build`);
  process.exit(0);
}

const allChecks = extraction.flatMap((r) => r.checks);
const accuracy = allChecks.filter((c) => c.ok).length / Math.max(1, allChecks.length);
const replyFailures = replies.filter((r) => "ok" in r && !r.ok).length;
const summary = { model, at: new Date().toISOString(), extractionAccuracy: Number(accuracy.toFixed(3)), replyFailures, threshold: EXTRACTION_THRESHOLD };
mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
writeFileSync(new URL(`./results/${Date.now()}.json`, import.meta.url), JSON.stringify({ summary, extraction, replies }, null, 2));
console.log(JSON.stringify(summary));
process.exit(accuracy >= EXTRACTION_THRESHOLD && replyFailures === 0 ? 0 : 1);
