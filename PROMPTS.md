# How Mandap was built with AI

Mandap was built with **Claude Code** (Claude Opus 5.5) as the coding agent. I set the product direction, the scope and the rules. I approved each phase and each step that reached the outside world: publishing the repo, deploying, and creating Cloudflare resources. The agent wrote the code, and I had it check its own work against the real platform before calling anything done.

This file records how that went: the rules, the phases, what testing caught, and every prompt I typed, word for word, at the end.

## Ground rules set before any code

These were agreed in the planning phase and written into a handoff document the agent worked from:

1. **Plan first, code later.** No code until the plan and a written handoff existed (prompts 4 and 5).
2. **Each Cloudflare product earns its place.** The project shows platform depth, so each piece has to answer a need a couple or a studio would notice. Anything left out is listed with a reason (see the README's platform map).
3. **The model never decides money or dates.** Prices, availability and holds are computed in code. The model only reads and writes text, and a guard flags any amount the code did not produce.
4. **A human approves every quote.** Nothing reaches a couple until the studio approves it in a durable workflow.
5. **Ask before anything leaves the machine.** Publishing, deploying and creating cloud resources each waited for my explicit yes.
6. **Built to be reused.** Studio data sits behind one interface, so the same agent can run for my own wedding-photography product later.

## Phases

| Phase | What I asked for | What came out |
|---|---|---|
| Plan | A plan, then a handoff file explaining everything | An architecture and phase plan, plus a written handoff |
| Scope | Make it reusable for my own product, and treat it as a showcase of the platform | A `StudioBackend` interface; Workflows, Vectorize, R2, voice, MCP, Turnstile, Rate Limiting and Analytics Engine, each tied to a product need |
| Build | Phase 1 | Three agents, a workflow, an MCP server, a React app, 25 unit tests, offline evals and CI |
| Publish | An open-source repo with a brandable name | **Mandap**: MIT license, public repo, CI green on the first push |
| Deploy | Deploy to my account | Live Worker, Vectorize index, R2 bucket, secrets and AI Gateway, then end-to-end testing on real models |

## What testing caught

Runs in the browser, real-model probes and logs caught these bugs. All were fixed before the work was called done.

**Found locally, with a stand-in model** (`npm run dev:local`, no account needed):
- A React effect returned a Promise from `scrollIntoView`, which crashed the chat on unmount.
- The stand-in's email regex kept the trailing full stop.
- The reply said "press Confirm" even when a date was already booked. The prompt gained a branch for blocked dates.
- Three events without dates were quoted as one shoot day. `shootDays` now counts each one, and a test covers it.
- `web-push` has no default export, so the build failed. It's now a namespace import.
- `wrangler types --check` would fail in CI without local secrets. Fixed by declaring `secrets.required`.

**Found only after deploying to real Workers AI:**
- **Every word streamed twice.** Chat models now send each chunk with the text in both `response` and `choices[].delta.content`, and `workers-ai-provider` 4.0.1 (the latest release) emits both. A small wrapper on the AI binding drops the duplicate before the provider sees it (`singleTextBinding` in `src/llm.ts`, unit-tested).
- **Extraction left most fields empty.** With JSON-schema mode, Llama 3.3 put the couple's names in `source` and missed the city and dates. Five models were compared on the same input:

  | Model | JSON-schema mode | JSON shape in the prompt |
  |---|---|---|
  | Llama 3.3 70B (primary) | guests and budget only | every field correct, about 3 s |
  | DeepSeek V4.1 Flash (fallback) | names and email, missed city and dates, 14.6 s | every field correct, about 3 s |
  | Llama 4 Scout | one event, city put in `venue` | every field correct, but wrapped in a code fence |
  | gpt-oss-120b | unparseable | empty |
  | Qwen3 30B | deprecated | (not tested) |

  Extraction now spells out the JSON shape in the prompt. A tolerant parser handles code fences, and one bad field no longer drops the rest. The evals use the same parser.
- **The morning digest misread status codes** and invented a "scheduled shoot". Now code groups and words the list, and the model writes only one opening sentence.

**Verified live afterwards:** chat and extraction (English and Hinglish), date checks, package and GST estimate, FAQ answers with Vectorize citations, confirm → hold → studio approval → couple accepts, the digest, photo upload with vision tagging into R2, and MCP tool calls.

**Not yet verified live:** voice notes (they need a microphone), Web Push (it needs browser permission), and a real Turnstile widget (the deploy uses Cloudflare's always-pass test key).

## Prompts the app sends to models

These live in the code, so they're versioned and tested:

- Extraction: `buildExtractionPrompt` in `src/llm.ts`
- Replies: `buildReplySystem` in `src/llm.ts`
- Photo style: `PHOTO_PROMPT` in `src/llm.ts`
- Morning digest: `dailyDigest` in `src/studio-agent.ts`

`evals/fixtures.json` holds 12 extraction cases and 4 reply cases (booked date, discount pressure, prompt injection, outstation total). CI checks that the prompts build on every push and runs the real evals nightly through AI Gateway.

## My prompts, word for word

These are my messages to the agent, in order and unedited, typos included. Where I picked from options the agent offered, that's noted. One message about an unrelated private matter is left out. The agent also read the planning handoff I wrote with it; that file isn't published because it covers my job application.

**Planning**
1. "we have to do that optional assignment to get fast tracked"
2. *(picked option)* "Studio inquiry assistant"
3. *(picked option)* "On my Mac"
4. "dont do code part yet just let me know a plan"
5. "i want a handoff file to be created for this explaining everything"
6. "we need a new public repo for this, i wanna build it for personal use as well for wedgallery project. so validate the idea and maybe enrich it further to be useful for wedgallery too."
7. "please remember this project is demonstration of technical and product knowledge so understand and utilize the tool as much as possible"

**Building**

8. *(picked option)* "Yes, build phase 1"

**Publishing**

9. "create a open-source repo with good name rename folder as well"
10. "choose a user friendly name for better branding"

**Deploying**

11. "ok do the recommended"
12. *(picked option)* "Yes, deploy"
13. "tell me steps"
14. "done"

**Polishing**

15. "plese do a cleanup and make prompts.md much better to showcase competence erase history of that file as well"
