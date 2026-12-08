# Mandap

**An open-source AI inquiry desk for wedding photography studios, built on Cloudflare.**

> A *mandap* is the canopy where an Indian wedding happens. This one is where a wedding inquiry turns into a booking.

A couple describes their wedding in their own words (typed, spoken, or with reference photos, in English, Hindi or Hinglish). The assistant collects the details a studio needs, checks the studio's calendar, suggests a package with a price computed in code, and hands it to the studio. The studio approves the quote in its console, the couple accepts or declines, and the follow-up runs on its own: date holds, reminders, expiry.

**Live demo:** https://mandap.sharma-vivek2231999.workers.dev · **Studio console:** [/studio](https://mandap.sharma-vivek2231999.workers.dev/studio)

> Lantern Lane Studio is fictional. Each visitor gets a private copy of the studio, so nobody sees anyone else's inquiry.

## The product idea

Indian wedding studios get most leads over chat and voice notes, and lose many of them to slow replies. A typical inquiry spans several events (haldi, mehendi, sangeet, wedding, reception) on different dates, with a budget in lakhs. This assistant answers at once, but keeps the studio in control:

- **Code decides dates, prices and availability. The model only reads and writes text.** Every rupee figure comes from `src/studio/rules.ts`. A guard scans each reply for amounts the code did not supply and flags them in the chat.
- **Nothing reaches the couple without the studio's approval.** The follow-up workflow pauses until the studio approves (human in the loop).
- **Dates are held, not promised.** Confirming places a hold that expires, so two couples cannot be quoted the same day.
- **Studio data sits behind one interface** (`StudioBackend`, `src/studio/backend.ts`) whose method names match MCP tool names, so a studio platform can supply real packages and calendars through its own MCP server.

## How the assignment requirements are met

| Requirement | Where |
|---|---|
| **LLM** | Llama 3.3 70B on Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) for extraction and replies, with a fallback model. Also Workers AI for vision, embeddings, reranking and speech-to-text. All calls go through **AI Gateway**. |
| **Workflow / coordination** | **Workflows** (`FollowUpWorkflow`): check → hold → quote → studio approval → couple reply → reminder → expiry. **Durable Objects** via the Agents SDK: `InquiryAgent` per visitor, `StudioAgent` per studio, talking over RPC. |
| **User input (chat or voice)** | Chat over WebSocket (`AIChatAgent` + `useAgentChat`, resumable streaming). Voice notes over WebSocket (`withVoiceInput`, Deepgram Nova-3 on Workers AI). Photo upload to **R2**. The React app is served by **Workers Assets** from the same Worker. |
| **Memory / state** | Each agent's SQLite database: chat history, extracted details, follow-up status (`InquiryAgent`); holds and inquiry inbox (`StudioAgent`). State syncs live to the side panel and console. A random id in the browser brings the same agent back after a refresh. |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    C[Couple: chat, voice, photos]
    S[Studio console]
  end
  subgraph Worker
    R[routeAgentRequest + guards]
    M[/mcp MCP server/]
  end
  C -- WebSocket --> IA[InquiryAgent DO<br/>chat + state]
  C -- WebSocket --> VA[VoiceNoteAgent DO<br/>speech-to-text]
  C -- POST /api/photos --> IA
  S -- WebSocket --> SA[StudioAgent DO<br/>holds + inbox]
  IA -- RPC --> SA
  IA -- runWorkflow --> WF[FollowUpWorkflow]
  WF -- RPC --> SA
  WF -- RPC --> IA
  SA -- approveWorkflow via IA --> WF
  M -- RPC --> SA
  IA --> AI[Workers AI via AI Gateway]
  IA --> V[(Vectorize FAQ)]
  IA --> R2[(R2 photos)]
  IA & SA & WF --> AE[(Analytics Engine)]
```

**One chat turn** (`InquiryAgent.onChatMessage`):
1. Guards: Turnstile passed, message length, messages per chat, per-visitor rate limit.
2. The model extracts details as JSON (the shape is spelled out in the prompt; in testing, Llama 3.3 filled far fewer fields in JSON-schema mode). Code validates each field, so one bad value does not drop the rest, and merges it into what is known.
3. Code asks the `StudioAgent` for date availability, picks the package and builds the estimate. FAQ search (Vectorize + reranker) runs if the couple asked something.
4. A streamed reply is generated from those facts only. FAQ sources are attached as a data part; the price guard runs on the finished text.

**The follow-up** (`src/workflow.ts`) is durable: each step retries, and waits cost nothing while idle. It re-checks dates (time has passed), holds them, drafts the quote in code, puts it in the studio inbox, waits for approval, publishes the quote, waits for the couple, reminds once, then accepts, or releases the hold.

## Cloudflare platform map

Each piece is here for a reason a couple or a studio would notice.

| Need | Piece |
|---|---|
| Chat that survives refreshes, dropped networks and restarts | `AIChatAgent` (`@cloudflare/ai-chat`): messages in SQLite, resumable streaming, chat recovery |
| Couples prefer voice notes | `withVoiceInput` (`agents/voice`), Nova-3 with wedding key terms, multilingual |
| "We like this style" | Photos in **R2**; Llama 4 Scout (vision) tags the style into the lead |
| Questions about the studio | **Vectorize** + `bge-m3` (multilingual) + `bge-reranker-base`; keyword fallback if the index is unreachable |
| Prices and dates the model cannot invent | Pure rules in code, a schema for extraction, an output guard |
| The studio approves every quote | **Workflows** human-in-the-loop (`waitForApproval` / `approveWorkflow`) |
| Live studio inbox; team members who can watch but not act | `StudioAgent` state sync; readonly connections (`?mode=view`) |
| Holds disappear on time even if a workflow is lost | Agent `schedule()` at the hold's expiry |
| Morning summary for the photographer | Cron schedule on `StudioAgent` (09:00 IST) with an LLM digest |
| Ask Claude "what came in this week?" | **MCP server** (`createMcpHandler`, read-only tools) |
| A nudge after the couple leaves | Agent + Web Push (VAPID) |
| Abuse protection on a public link | **Turnstile**, **Rate Limiting** binding (per visitor and per IP), message caps, server-only state writes |
| Funnel and cost visibility | **Analytics Engine** events; **AI Gateway** logs with per-studio metadata |
| Debugging | Workers Logs (`observability`), Agents diagnostics events |

**Considered and left out**

- **D1:** each studio's data fits in its own Durable Object. D1 is the right tool for queries across studios, which a studio platform would already have.
- **KV:** there is no global config to cache.
- **Queues:** Workflows already retries each step.
- **Realtime SFU:** no multi-party calls; voice is one person talking to one agent.
- **Sandbox and Containers:** there is no code to run.
- **`Think`:** `AIChatAgent` is the stable chat path.
- **Sub-agents (facets):** visitors are independent peers, which the docs say should be separate top-level agents.

## Run it locally

Without a Cloudflare account (a stand-in Worker replaces Workers AI; replies say "Local stand-in model"):

```bash
npm install
npm run dev:local
```

Open http://localhost:5173 (couple) and http://localhost:5173/studio (studio). Voice notes and Vectorize need a real account; FAQ search falls back to keywords.

With your Cloudflare account (real models):

```bash
cp .dev.vars.example .dev.vars
npx wrangler login
npm run dev
```

Tests and checks:

```bash
npm test            # business rules (Vitest)
npm run typecheck
npm run evals:dry   # fixtures and prompts build, no network
npm run evals       # real model; needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN
```

## Deploy

```bash
npx wrangler login
npx wrangler vectorize create mandap-faq --dimensions=1024 --metric=cosine
npx wrangler vectorize create-metadata-index mandap-faq --property-name=studioId --type=string
npx wrangler r2 bucket create mandap-photos
npx wrangler secret put STUDIO_KEY
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npm run deploy
curl -X POST https://<your-worker>/api/admin/index-faq -H "Authorization: Bearer <STUDIO_KEY>"
```

Also create an AI Gateway named `mandap` in the dashboard (AI → AI Gateway), or clear `AI_GATEWAY_ID`. For Turnstile, create a widget and put its site key in `TURNSTILE_SITE_KEY`; the committed value is Cloudflare's always-pass test key. For push, generate keys with `npx web-push generate-vapid-keys` and put the public key in `VAPID_PUBLIC_KEY`.

### Demo timings vs production

| Var | Demo | Production |
|---|---|---|
| `HOLD_FOR` | 15 minutes | 3 days |
| `APPROVAL_TIMEOUT` | 10 minutes | 1 day |
| `REMIND_AFTER` | 2 minutes | 1 day |

## MCP server

`/mcp?studio=<studio id>` (Streamable HTTP). The studio console shows the URL for its demo studio. Tools: `list_inquiries`, `get_inquiry`, `check_dates`, `list_packages`, `pipeline_summary`, all read-only. Demo studios are reached by their unguessable id, like the console. Real studios need `Authorization: Bearer <STUDIO_KEY>`; a production deployment would put OAuth in front with the Workers OAuth Provider.

## Connecting a real studio platform

`StudioBackend` is the seam. Its methods (`get_studio_profile`, `list_packages`, `check_dates`, `hold_dates`, `release_holds`, `create_inquiry`, `list_faq`) are named like MCP tools, so a platform that already runs an MCP server for its studios can expose them and an adapter can call them with the Agents SDK MCP client. Agents for a real studio are addressed as `<studio>~<visitor>`; real studio consoles and MCP access need the studio key.

## Security notes

- The browser can never write agent state (`validateStateChange` allows only the server); every change goes through a `@callable()` method that re-checks its inputs.
- Turnstile gates the first message when a secret is configured. Rate limits apply per visitor (messages) and per IP (connections and uploads). Messages, chat length and photos are capped.
- Photos: JPEG, PNG or WebP only, up to 5 MB, at most 5 per inquiry, stored under unguessable keys.
- The model never sees or asks for payment details; the prompt forbids it.

## Evals

`evals/fixtures.json` has 12 extraction cases (English, Hinglish, Devanagari Hindi, relative dates, lakh shorthand, a changed date, "don't guess" cases) and 4 reply cases (a booked date, discount pressure, prompt injection, an outstation total). `npm run evals` scores extraction field by field and fails if any reply states an amount the code did not compute. CI runs the dry check on every push and the real evals nightly through AI Gateway.

## How this was built

The code was written with AI assistance (Claude Code). Every prompt is in [PROMPTS.md](PROMPTS.md).

## Project layout

```
src/server.ts          routing, guards, HTTP API
src/agent.ts           InquiryAgent: chat, extraction, photos, push
src/studio-agent.ts    StudioAgent: holds, inbox, approvals, digest
src/workflow.ts        FollowUpWorkflow
src/voice.ts           VoiceNoteAgent (speech-to-text)
src/mcp.ts             MCP server
src/llm.ts             models, prompts, extraction
src/knowledge.ts       FAQ search (Vectorize + reranker)
src/metrics.ts         Analytics Engine events
src/studio/            types, rules (pure), demo data, StudioBackend
src/client/            React: chat with side panel, studio console
test/                  unit tests, stand-in AI Worker, local config
evals/                 fixtures and eval runner
```

## License

MIT
