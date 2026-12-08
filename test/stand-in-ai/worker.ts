/**
 * A local stand-in for the Workers AI binding, used only by `npm run dev:local` and the
 * end-to-end script. It answers the same `run(model, inputs)` calls with simple rules, so the
 * whole app (agents, workflow, approvals, UI) can run without a Cloudflare login.
 * It is not a model: replies are templated from the facts in the system prompt.
 */
import { WorkerEntrypoint } from "cloudflare:workers";

type Msg = { role: string; content: string | { type: string; text?: string }[] };
type Inputs = {
  messages?: Msg[];
  prompt?: string;
  stream?: boolean;
  response_format?: unknown;
  text?: string[];
  query?: string;
  contexts?: { text: string }[];
};

const CITIES = ["Jaipur", "Udaipur", "Jodhpur", "Pushkar", "Delhi", "Gurugram", "Goa", "Mumbai", "Bengaluru", "Kochi"];
const EVENTS: [RegExp, string][] = [
  [/\bhaldi\b/i, "haldi"],
  [/\bmeh(e)?ndi\b/i, "mehendi"],
  [/\bsangeet\b/i, "sangeet"],
  [/\breception\b/i, "reception"],
  [/\b(engagement|roka|sagai)\b/i, "engagement"],
  [/\b(wedding|shaadi|pheras?|married)\b/i, "wedding"]
];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export class StandInAI extends WorkerEntrypoint {
  async run(model: string, inputs: Inputs, _options?: unknown): Promise<unknown> {
    if (model.includes("bge-m3") || model.includes("embedding")) {
      return { data: (inputs.text ?? []).map(fakeVector), shape: [inputs.text?.length ?? 0, 1024] };
    }
    if (model.includes("reranker")) {
      return { response: (inputs.contexts ?? []).map((_, id) => ({ id, score: 0.9 - id * 0.1 })) };
    }
    if (model.includes("vision") || model.includes("scout")) {
      return { response: JSON.stringify({ styles: ["candid", "documentary"], description: "Warm, candid moment in soft light (stand-in)." }) };
    }
    const messages = inputs.messages ?? [];
    const system = textOf(messages.find((m) => m.role === "system"));
    const user = messages.filter((m) => m.role === "user").map(textOf).join("\n");

    if (inputs.response_format || system.startsWith("You extract wedding details")) return { response: JSON.stringify(extract(user)) };
    const reply = system.includes("morning summary") ? digest(user) : replyFrom(system);
    if (!inputs.stream) return { response: reply };
    return sse(reply);
  }
}

export default {
  fetch: () => new Response("stand-in AI: use the service binding")
} satisfies ExportedHandler;

function textOf(m?: Msg): string {
  if (!m) return "";
  return typeof m.content === "string" ? m.content : m.content.map((p) => p.text ?? "").join(" ");
}

/** Pull obvious facts out of the couple's messages (the real model does this properly). */
function extract(text: string) {
  const out: Record<string, unknown> = {};
  const lastBlock = text.split("Couple's recent messages, oldest first:").pop() ?? text;
  const names = lastBlock.match(/\b(?:we are|we're|i am|i'm|names? (?:is|are))\s+([A-Z][a-z]+ (?:and|&) [A-Z][a-z]+)/i) ?? lastBlock.match(/\b([A-Z][a-z]+ (?:and|&) [A-Z][a-z]+)\b/);
  if (names) out.coupleNames = names[1];
  const email = lastBlock.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/);
  if (email) out.email = email[0];
  const phone = lastBlock.match(/(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/);
  if (phone) out.phone = phone[0];
  const city = CITIES.find((c) => new RegExp(`\\b${c}\\b`, "i").test(lastBlock));
  if (city) out.city = city;
  const guests = lastBlock.match(/(\d{2,5})\s*(?:guests|people|log)/i);
  if (guests) out.guests = Number(guests[1]);
  const budget = lastBlock.match(/(\d+(?:\.\d+)?)\s*(lakh|lac|l)\b/i);
  if (budget) out.budgetInr = Math.round(Number(budget[1]) * 100000);

  const dates = [...lastBlock.matchAll(/(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*(\d{4})?/gi)].map((m) => {
    const year = m[3] ?? "2027";
    const month = String(MONTHS.indexOf(m[2].toLowerCase().slice(0, 3)) + 1).padStart(2, "0");
    return `${year}-${month}-${m[1].padStart(2, "0")}`;
  });
  const iso = [...lastBlock.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => m[1]);
  const allDates = [...iso, ...dates];
  const events = EVENTS.filter(([re]) => re.test(lastBlock)).map(([, name]) => name);
  if (events.length) {
    const wedding = allDates[allDates.length - 1];
    const dayBefore = wedding ? shift(wedding, -1) : undefined;
    out.events = events.map((name) => ({
      name,
      date: name === "wedding" || name === "reception" ? wedding : /day before/i.test(lastBlock) ? dayBefore : wedding
    }));
  }
  if (/\?/.test(lastBlock)) out.question = lastBlock.split("\n").pop();
  return out;
}

function shift(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function replyFrom(system: string): string {
  const needed = system.match(/Still needed: (.*)/)?.[1];
  const rec = system.match(/Recommended: ([^.]+)\. Estimate: .*total (₹[\d,]+)/);
  const faq = system.match(/FAQ \[[^\]]+\] [^—]+— (.*)/)?.[1];
  const booked = system.match(/Date (\S+): already booked/);
  const parts = ["(Local stand-in model.)"];
  if (faq) parts.push(faq);
  if (booked) parts.push(`${booked[1]} is already booked for another couple. Would a nearby date work?`);
  if (rec) parts.push(`The ${rec[1]} package fits best; the estimate is ${rec[2]} including GST.`);
  if (needed) {
    const items = needed.split("; ").slice(0, 2).join(" and ");
    parts.push(`Could you share ${items}?`);
  } else if (system.includes("All required details are collected")) {
    parts.push("I have everything I need. Press 'Confirm details' and the studio will hold your date and review the quote.");
  }
  return parts.join("\n\n");
}

function digest(prompt: string): string {
  try {
    const rows = JSON.parse(prompt) as { couple?: string; status: string; city?: string }[];
    return rows.map((r) => `• ${r.couple ?? "Unnamed"} (${r.city ?? "?"}): ${r.status.replace(/_/g, " ")}`).join("\n");
  } catch {
    return "• (stand-in) No data";
  }
}

function sse(text: string): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const words = text.split(/(\s+)/);
  let i = 0;
  return new ReadableStream({
    async pull(controller) {
      if (i >= words.length) {
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
        return;
      }
      const chunk = words.slice(i, i + 3).join("");
      i += 3;
      await new Promise((r) => setTimeout(r, 25));
      controller.enqueue(enc.encode(`data: ${JSON.stringify({ response: chunk })}\n\n`));
    }
  });
}

function fakeVector(text: string): number[] {
  const v = new Array(1024).fill(0);
  for (let i = 0; i < text.length; i++) v[(text.charCodeAt(i) * 31 + i) % 1024] += 1;
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}
