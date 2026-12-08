/**
 * MCP server for studio owners: connect Claude (or any MCP client) and ask
 * "what came in this week?" or "is 10 Feb free?". Read-only tools over the StudioAgent.
 *
 * Stateless (createMcpHandler): each request builds a fresh server; the StudioAgent owns the data.
 * Auth: demo studios ("demo-<visitor id>") are reachable by their unguessable id, like the console.
 * Real studios need `Authorization: Bearer <STUDIO_KEY>`. A production deployment would put
 * OAuth in front (Workers OAuth Provider), as the README describes.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { getAgentByName } from "agents";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { formatInr } from "./studio/rules";
import type { InquiryRecord } from "./studio/types";

const STATUSES = [
  "awaiting_studio",
  "quote_ready",
  "reminded",
  "accepted",
  "declined",
  "rejected_by_studio",
  "expired",
  "cancelled",
  "date_unavailable"
] as const;

function summarize(r: InquiryRecord) {
  return {
    id: r.id,
    couple: r.details.coupleNames ?? null,
    city: r.details.city ?? null,
    events: r.details.events,
    guests: r.details.guests ?? null,
    styles: r.details.styles,
    status: r.status,
    quoteTotal: r.quote ? formatInr(r.quote.totalInr) : null,
    holdExpiresAt: r.holdExpiresAt ? new Date(r.holdExpiresAt).toISOString() : null,
    updatedAt: new Date(r.updatedAt).toISOString()
  };
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

function createServer(studioId: string) {
  const server = new McpServer({ name: "studio-inquiries", version: "0.1.0" });
  const studio = () => getAgentByName(env.StudioAgent, studioId);

  server.registerTool(
    "list_inquiries",
    {
      description: "List the studio's inquiries, newest first. Optionally filter by status.",
      inputSchema: { status: z.enum(STATUSES).optional() },
      annotations: { readOnlyHint: true }
    },
    async ({ status }) => json((await (await studio()).list_inquiries(status)).map(summarize))
  );

  server.registerTool(
    "get_inquiry",
    {
      description: "Full details of one inquiry, including the quote lines.",
      inputSchema: { id: z.string().min(1).max(200) },
      annotations: { readOnlyHint: true }
    },
    async ({ id }) => {
      const r = await (await studio()).get_inquiry(id);
      return r ? json({ ...summarize(r), contact: { email: r.details.email, phone: r.details.phone }, quote: r.quote }) : json({ error: "Not found" });
    }
  );

  server.registerTool(
    "check_dates",
    {
      description: "Availability of dates (YYYY-MM-DD): free, peak, booked or held.",
      inputSchema: { dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1).max(14) },
      annotations: { readOnlyHint: true }
    },
    async ({ dates }) => json(await (await studio()).check_dates(dates))
  );

  server.registerTool(
    "list_packages",
    { description: "The studio's packages with prices in rupees (before GST).", annotations: { readOnlyHint: true } },
    async () => json(await (await studio()).list_packages())
  );

  server.registerTool(
    "pipeline_summary",
    { description: "Count of inquiries by status.", annotations: { readOnlyHint: true } },
    async () => {
      const all = await (await studio()).list_inquiries();
      const counts: Record<string, number> = {};
      for (const r of all) counts[r.status] = (counts[r.status] ?? 0) + 1;
      return json(counts);
    }
  );

  return server;
}

export function isDemoStudio(studioId: string): boolean {
  return /^demo-[a-z0-9-]{8,64}$/.test(studioId);
}

export async function handleMcp(request: Request, environment: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const studioId = url.searchParams.get("studio") ?? "";
  if (!/^[a-z0-9-]{3,80}$/.test(studioId)) return new Response("Pass ?studio=<studio id>", { status: 400 });
  if (!isDemoStudio(studioId)) {
    const auth = request.headers.get("authorization") ?? "";
    if (!environment.STUDIO_KEY || !timingSafeEqual(auth, `Bearer ${environment.STUDIO_KEY}`)) {
      return new Response("Unauthorized", { status: 401, headers: { "www-authenticate": "Bearer" } });
    }
  }
  return createMcpHandler(() => createServer(studioId))(request, environment, ctx);
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < ab.byteLength; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}
