/**
 * Worker entry point. Static assets (the React app) are served by Workers Assets; this handles
 * agent connections, the small HTTP API and the MCP endpoint.
 *
 *   /agents/inquiry-agent/<visitor>     chat (WebSocket)        InquiryAgent
 *   /agents/voice-note-agent/<visitor>  voice notes (WebSocket)  VoiceNoteAgent
 *   /agents/studio-agent/<studio>       studio console           StudioAgent
 *   /api/config                          public settings for the page
 *   /api/photos                          upload / view reference photos (R2)
 *   /api/admin/index-faq                 load the FAQ into Vectorize (needs STUDIO_KEY)
 *   /mcp?studio=<studio>                 MCP server for studio owners
 */
import { getAgentByName, routeAgentRequest } from "agents";
import { FAQ_NAMESPACE, LIMITS } from "./agent";
import { indexFaq } from "./knowledge";
import { handleMcp, isDemoStudio, timingSafeEqual } from "./mcp";
import { DEMO_FAQ } from "./studio/demo";

export { InquiryAgent } from "./agent";
export { StudioAgent } from "./studio-agent";
export { VoiceNoteAgent } from "./voice";
export { FollowUpWorkflow } from "./workflow";

const VISITOR = /^[a-z0-9-]{8,64}$/;
const STUDIO = /^[a-z0-9-]{3,80}$/;
/** Real studios address a visitor as "<studio>~<visitor>". */
const SCOPED_VISITOR = /^[a-z0-9-]{3,80}~[a-z0-9-]{8,64}$/;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") return handleMcp(request, env, ctx);

    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Something went wrong";
        return Response.json({ error: message }, { status: 400 });
      }
    }

    const routed = await routeAgentRequest(request, env, {
      onBeforeConnect: (req, route) => guardAgent(req, env, route),
      onBeforeRequest: (req, route) => guardAgent(req, env, route)
    });
    return routed ?? new Response("Not found", { status: 404 });
  }
} satisfies ExportedHandler<Env>;

/** Validates instance names, protects real studios with the studio key, and rate-limits by IP. */
async function guardAgent(
  request: Request,
  env: Env,
  route: { className: string; name: string }
): Promise<Response | void> {
  const { className, name } = route;
  if (className === "InquiryAgent" || className === "VoiceNoteAgent") {
    if (!VISITOR.test(name) && !SCOPED_VISITOR.test(name)) return new Response("Bad visitor id", { status: 400 });
  } else if (className === "StudioAgent") {
    if (!STUDIO.test(name)) return new Response("Bad studio id", { status: 400 });
    if (!isDemoStudio(name)) {
      const key = new URL(request.url).searchParams.get("key") ?? "";
      if (!env.STUDIO_KEY || !timingSafeEqual(key, env.STUDIO_KEY)) return new Response("Unauthorized", { status: 401 });
    }
  } else {
    return new Response("Not found", { status: 404 });
  }
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  try {
    const { success } = await env.CONNECT_LIMITER.limit({ key: ip });
    if (!success) return new Response("Too many requests", { status: 429 });
  } catch {
    // limiter unavailable: allow
  }
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  if (url.pathname === "/api/config" && request.method === "GET") {
    return Response.json({
      turnstileSiteKey: env.TURNSTILE_SECRET_KEY ? env.TURNSTILE_SITE_KEY : null,
      vapidPublicKey: env.VAPID_PUBLIC_KEY || null,
      limits: LIMITS
    });
  }

  if (url.pathname === "/api/photos" && request.method === "POST") {
    const visitor = url.searchParams.get("visitor") ?? "";
    if (!VISITOR.test(visitor) && !SCOPED_VISITOR.test(visitor)) throw new Error("Bad visitor id");
    const ip = request.headers.get("cf-connecting-ip") ?? "local";
    const { success } = await env.CONNECT_LIMITER.limit({ key: `photo:${ip}` });
    if (!success) return Response.json({ error: "Too many uploads" }, { status: 429 });
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > LIMITS.photoBytes) throw new Error("Photos up to 5 MB");
    const contentType = (request.headers.get("content-type") ?? "").split(";")[0].trim();
    const bytes = await request.arrayBuffer();
    const agent = await getAgentByName(env.InquiryAgent, visitor);
    const photo = await agent.addPhoto(bytes, contentType);
    return Response.json(photo);
  }

  // Keys are "<studio>/<visitor>/<uuid>": unguessable, and scoped to one conversation.
  if (url.pathname.startsWith("/api/photos/") && request.method === "GET") {
    const key = decodeURIComponent(url.pathname.slice("/api/photos/".length));
    if (!/^[a-z0-9-]{3,80}\/[a-z0-9~-]{8,150}\/[0-9a-f-]{36}$/.test(key)) return new Response("Not found", { status: 404 });
    const object = await env.PHOTOS.get(key);
    if (!object) return new Response("Not found", { status: 404 });
    return new Response(object.body, {
      headers: {
        "content-type": object.httpMetadata?.contentType ?? "application/octet-stream",
        "cache-control": "private, max-age=3600"
      }
    });
  }

  if (url.pathname === "/api/admin/index-faq" && request.method === "POST") {
    const auth = request.headers.get("authorization") ?? "";
    if (!env.STUDIO_KEY || !timingSafeEqual(auth, `Bearer ${env.STUDIO_KEY}`)) {
      return new Response("Unauthorized", { status: 401 });
    }
    const count = await indexFaq(env, FAQ_NAMESPACE, DEMO_FAQ);
    return Response.json({ indexed: count, namespace: FAQ_NAMESPACE });
  }

  return new Response("Not found", { status: 404 });
}
