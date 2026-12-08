/**
 * One InquiryAgent per visitor (a Durable Object with its own SQLite). It holds the chat, the
 * wedding details it has learned, and the state of the follow-up workflow. The side panel in the
 * browser is a live view of `state`.
 *
 * Each turn: (1) the model extracts details as JSON, (2) code validates and merges them and asks
 * the studio for availability and prices, (3) a streamed reply uses only those facts.
 */
import { AIChatAgent } from "@cloudflare/ai-chat";
import { callable, getAgentByName, type Connection } from "agents";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  type UIMessage
} from "ai";
import { Buffer } from "node:buffer";
import * as webpush from "web-push";
import { searchFaq } from "./knowledge";
import { buildReplySystem, extractDetails, gatewayOptions, limitReply, MODELS, PHOTO_PROMPT, PhotoStyleSchema, workersAi } from "./llm";
import { track } from "./metrics";
import {
  buildQuote,
  detailsChanged,
  mergeDetails,
  missingFields,
  recommendPackage,
  sanitizeDetails,
  todayIso,
  uniqueDates,
  unsupportedAmounts
} from "./studio/rules";
import {
  emptyDetails,
  STYLE_TAGS,
  type DateStatus,
  type FaqEntry,
  type FollowUpStatus,
  type LeadDetails,
  type MissingField,
  type Quote,
  type StudioPackage,
  type StudioProfile,
  type StyleTag
} from "./studio/types";

export const LIMITS = {
  messageChars: 1000,
  userMessages: 40,
  photos: 5,
  photoBytes: 5 * 1024 * 1024,
  photoTypes: ["image/jpeg", "image/png", "image/webp"]
} as const;

const ACTIVE: FollowUpStatus[] = ["checking", "awaiting_studio", "quote_ready", "reminded"];

export type FollowUp = {
  status: FollowUpStatus;
  workflowId: string | null;
  holdExpiresAt: number | null;
  quote: Quote | null;
  studioNote: string | null;
  updatedAt: number;
};

export type Photo = { key: string; styles: StyleTag[]; description: string };

export type InquiryState = {
  studioId: string;
  studioName: string;
  fictional: boolean;
  verified: boolean;
  details: LeadDetails;
  missing: MissingField[];
  dates: DateStatus[];
  recommendation: { packageId: string; packageName: string; overBudget: boolean; estimate: Quote } | null;
  followUp: FollowUp;
  photos: Photo[];
  faq: { via: "vectorize" | "keywords"; entries: { id: string; question: string }[] } | null;
  userMessages: number;
  pushEnabled: boolean;
  notice: string | null;
};

const initialFollowUp = (): FollowUp => ({
  status: "none",
  workflowId: null,
  holdExpiresAt: null,
  quote: null,
  studioNote: null,
  updatedAt: Date.now()
});

/** "lantern-lane~<visitor>" talks to studio "lantern-lane"; a bare visitor id gets a private demo studio. */
export function studioIdFor(inquiryName: string): string {
  const i = inquiryName.indexOf("~");
  return i > 0 ? inquiryName.slice(0, i) : `demo-${inquiryName}`;
}

/** All demo studios share one FAQ in Vectorize. */
export const FAQ_NAMESPACE = "lantern-lane";

type PushSub = { endpoint: string; expirationTime: number | null; keys: { p256dh: string; auth: string } };

export class InquiryAgent extends AIChatAgent<Env, InquiryState> {
  maxPersistedMessages = 120;

  initialState: InquiryState = {
    studioId: "",
    studioName: "",
    fictional: true,
    verified: false,
    details: emptyDetails(),
    missing: missingFields(emptyDetails()),
    dates: [],
    recommendation: null,
    followUp: initialFollowUp(),
    photos: [],
    faq: null,
    userMessages: 0,
    pushEnabled: false,
    notice: null
  };

  private studioCache: { profile: StudioProfile; packages: StudioPackage[]; faq: FaqEntry[] } | null = null;

  async onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, body TEXT NOT NULL)`;
    if (!this.state.studioId) {
      const studioId = studioIdFor(this.name);
      const { profile } = await this.studioData(studioId);
      this.setState({
        ...this.state,
        studioId,
        studioName: profile.name,
        fictional: profile.fictional,
        // Without a Turnstile secret (local dev) there is nothing to verify against.
        verified: !this.env.TURNSTILE_SECRET_KEY
      });
    }
  }

  /** The browser can read state but never write it; all changes go through code below. */
  validateStateChange(_next: InquiryState, source: Connection | "server") {
    if (source !== "server") throw new Error("State is read-only for clients");
  }

  // ---------- Chat ----------

  async onChatMessage() {
    const lastText = textOf(this.messages.at(-1));
    const guard = await this.checkGuards(lastText);
    if (guard) return new Response(limitReply(guard), { headers: { "content-type": "text/plain" } });

    const studioId = this.state.studioId || studioIdFor(this.name);
    const studio = await this.studio();
    const { profile, packages, faq } = await this.studioData(studioId);
    const meta = { studioId, inquiryId: this.name };
    const today = todayIso();

    if (this.state.userMessages === 0) track(this.env, "chat_started", studioId, this.name);

    // 1. Extract (model) and validate (code).
    const recentUser = this.messages.filter((m) => m.role === "user").slice(-6).map(textOf);
    const { extraction } = await extractDetails(this.env, this.state.details, recentUser, today, meta);
    const details = mergeDetails(this.state.details, sanitizeDetails(extraction ?? {}));

    // 2. Facts from the studio and the rules.
    if (ACTIVE.includes(this.state.followUp.status) && detailsChanged(this.state.details, details)) {
      await this.cancelFollowUp("Your details changed, so the earlier hold was released. Please confirm again.");
    }
    const dates = await studio.check_dates(uniqueDates(details), this.name);
    const missing = missingFields(details);
    const rec = recommendPackage(details, packages);
    const estimate = rec ? buildQuote(details, rec.pkg, profile) : null;
    if (missing.length === 0 && this.state.missing.length > 0) track(this.env, "details_complete", studioId, this.name);

    const question = extraction?.question || (lastText.includes("?") ? lastText : "");
    const faqResult = question ? await searchFaq(this.env, FAQ_NAMESPACE, faq, question) : null;

    this.setState({
      ...this.state,
      details,
      missing,
      dates,
      recommendation: rec && estimate ? { packageId: rec.pkg.id, packageName: rec.pkg.name, overBudget: rec.overBudget, estimate } : null,
      faq: faqResult?.hits.length
        ? { via: faqResult.via, entries: faqResult.hits.map((h) => ({ id: h.id, question: h.question })) }
        : null,
      userMessages: this.state.userMessages + 1,
      notice: this.state.notice
    });

    // 3. Reply, streamed, using only those facts.
    const system = buildReplySystem({
      profile,
      details,
      missing,
      dates,
      recommendation: rec && estimate ? { ...rec, estimate } : null,
      packages,
      faq: faqResult?.hits ?? [],
      followUp: this.state.followUp.status,
      photoStyles: [...new Set(this.state.photos.flatMap((p) => p.styles))]
    });
    const allowed = [
      ...packages.map((p) => p.priceInr),
      ...(estimate?.allowedAmounts ?? []),
      ...(this.state.followUp.quote?.allowedAmounts ?? []),
      ...(details.budgetInr ? [details.budgetInr] : []),
      profile.outstationFeeInr,
      profile.extraDayInr
    ];
    const ai = workersAi(this.env, { ...meta, task: "reply" });
    const history = await convertToModelMessages(this.messages.slice(-12));

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        if (faqResult?.hits.length) {
          writer.write({
            type: "data-sources",
            data: { via: faqResult.via, entries: faqResult.hits.map((h) => ({ id: h.id, question: h.question })) }
          });
        }
        const result = streamText({ model: ai(MODELS.chat), system, messages: history, temperature: 0.4, maxRetries: 1 });
        writer.merge(result.toUIMessageStream());
        // Guard: a price the code did not compute is flagged in the chat and counted.
        const text = await result.text;
        const bad = unsupportedAmounts(text, allowed);
        if (bad.length) {
          track(this.env, "guard_tripped", studioId, this.name, bad.length);
          writer.write({
            type: "data-guard",
            data: { amounts: bad, message: "That reply mentioned a price the studio has not set. Only prices in the side panel are valid." }
          });
        }
      }
    });
    return createUIMessageStreamResponse({ stream });
  }

  private async checkGuards(lastText: string): Promise<"length" | "count" | "rate" | "human" | null> {
    if (!this.state.verified) return "human";
    if (lastText.length > LIMITS.messageChars) return "length";
    if (this.state.userMessages >= LIMITS.userMessages) return "count";
    try {
      const { success } = await this.env.MESSAGE_LIMITER.limit({ key: this.name });
      if (!success) return "rate";
    } catch {
      // A missing limiter must not block the chat.
    }
    return null;
  }

  // ---------- Callables used by the page ----------

  @callable()
  async verifyHuman(token: string): Promise<{ ok: boolean }> {
    if (!this.env.TURNSTILE_SECRET_KEY) {
      this.setState({ ...this.state, verified: true });
      return { ok: true };
    }
    const body = new FormData();
    body.append("secret", this.env.TURNSTILE_SECRET_KEY);
    body.append("response", String(token).slice(0, 2048));
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
    const out = (await res.json()) as { success: boolean };
    if (out.success) this.setState({ ...this.state, verified: true });
    return { ok: out.success };
  }

  /** "Confirm details": starts the durable follow-up. Code re-checks everything first. */
  @callable()
  async confirmDetails(): Promise<{ ok: boolean; error?: string }> {
    const { details } = this.state;
    if (missingFields(details).length) return { ok: false, error: "Some details are still missing." };
    const studio = await this.studio();
    const dates = await studio.check_dates(uniqueDates(details), this.name);
    const blocked = dates.filter((d) => !["free", "peak"].includes(d.status));
    if (blocked.length) {
      this.setState({ ...this.state, dates });
      return { ok: false, error: `These dates can't be held: ${blocked.map((d) => d.date).join(", ")}` };
    }
    if (ACTIVE.includes(this.state.followUp.status)) await this.cancelFollowUp(null);

    const workflowId = await this.runWorkflow(
      "FOLLOW_UP_WORKFLOW",
      { inquiryId: this.name, studioId: this.state.studioId },
      { retention: { successRetention: "7 days", errorRetention: "7 days" } }
    );
    this.setFollowUp({ status: "checking", workflowId, quote: null, studioNote: null, holdExpiresAt: null });
    this.setState({ ...this.state, notice: null });
    track(this.env, "confirmed", this.state.studioId, this.name);
    return { ok: true };
  }

  @callable()
  async respondToQuote(accept: boolean): Promise<{ ok: boolean }> {
    const { status, workflowId } = this.state.followUp;
    if (!workflowId || !["quote_ready", "reminded"].includes(status)) return { ok: false };
    await this.sendWorkflowEvent("FOLLOW_UP_WORKFLOW", workflowId, { type: "couple-reply", payload: { accept: !!accept } });
    return { ok: true };
  }

  @callable()
  async withdraw(): Promise<{ ok: boolean }> {
    await this.cancelFollowUp("You withdrew the inquiry. Your details are kept if you want to confirm again.");
    return { ok: true };
  }

  @callable()
  async savePushSubscription(sub: PushSub): Promise<{ ok: boolean }> {
    if (!sub?.endpoint?.startsWith("https://") || !sub.keys?.p256dh || !sub.keys?.auth) return { ok: false };
    this.sql`INSERT OR REPLACE INTO push_subs (endpoint, body) VALUES (${sub.endpoint}, ${JSON.stringify(sub)})`;
    this.setState({ ...this.state, pushEnabled: true });
    return { ok: true };
  }

  @callable()
  async startOver(): Promise<{ ok: boolean }> {
    await this.cancelFollowUp(null);
    for (const p of this.state.photos) await this.env.PHOTOS.delete(p.key);
    // The page clears the transcript itself with useAgentChat().clearHistory().
    this.setState({
      ...this.initialState,
      studioId: this.state.studioId,
      studioName: this.state.studioName,
      fictional: this.state.fictional,
      verified: this.state.verified,
      pushEnabled: this.state.pushEnabled
    });
    return { ok: true };
  }

  // ---------- RPC from the server, the studio and the workflow ----------

  /** Upload handler: stores the photo in R2 and asks a vision model for the style. */
  async addPhoto(bytes: ArrayBuffer, contentType: string): Promise<Photo> {
    if (this.state.photos.length >= LIMITS.photos) throw new Error(`Up to ${LIMITS.photos} photos`);
    if (!(LIMITS.photoTypes as readonly string[]).includes(contentType)) throw new Error("JPEG, PNG or WebP only");
    if (bytes.byteLength > LIMITS.photoBytes) throw new Error("Photos up to 5 MB");
    const key = `${this.state.studioId}/${this.name}/${crypto.randomUUID()}`;
    await this.env.PHOTOS.put(key, bytes, { httpMetadata: { contentType } });

    let photo: Photo = { key, styles: [], description: "" };
    try {
      const dataUrl = `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`;
      const out = (await this.env.AI.run(
        MODELS.vision as keyof AiModels,
        {
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: PHOTO_PROMPT },
                { type: "image_url", image_url: { url: dataUrl } }
              ]
            }
          ],
          max_tokens: 200,
          temperature: 0
        } as never,
        gatewayOptions(this.env, { studioId: this.state.studioId, task: "vision" }) as never
      )) as { response?: unknown };
      const raw = typeof out.response === "string" ? JSON.parse(out.response.match(/\{[\s\S]*\}/)?.[0] ?? "{}") : out.response;
      const parsed = PhotoStyleSchema.safeParse(raw);
      if (parsed.success) {
        const styles = parsed.data.styles
          .map((s) => s.toLowerCase().trim())
          .filter((s): s is StyleTag => (STYLE_TAGS as readonly string[]).includes(s));
        photo = { key, styles, description: parsed.data.description };
      }
      track(this.env, "photo_tagged", this.state.studioId, this.name);
    } catch (err) {
      console.warn("vision tagging failed", err instanceof Error ? err.message : err);
    }
    this.setState({
      ...this.state,
      photos: [...this.state.photos, photo],
      details: mergeDetails(this.state.details, { styles: photo.styles })
    });
    return photo;
  }

  /** Called by StudioAgent when the studio approves or rejects in its console. */
  async studioDecision(workflowId: string, decision: { approved: boolean; note?: string }) {
    if (workflowId !== this.state.followUp.workflowId) throw new Error("Not the current follow-up");
    if (decision.approved) {
      await this.approveWorkflow(workflowId, { reason: decision.note ?? "Approved", metadata: { note: decision.note ?? null } });
    } else {
      await this.rejectWorkflow(workflowId, { reason: decision.note ?? "Rejected" });
    }
  }

  /** The workflow reports each step here, so the side panel shows progress live. */
  async workflowUpdate(workflowId: string, patch: Partial<FollowUp>) {
    if (workflowId !== this.state.followUp.workflowId) return; // a cancelled run reporting late
    this.setFollowUp(patch);
  }

  async getInquirySnapshot() {
    return { details: this.state.details, studioId: this.state.studioId, recommendation: this.state.recommendation };
  }

  async notify(title: string, body: string): Promise<number> {
    if (!this.env.VAPID_PUBLIC_KEY || !this.env.VAPID_PRIVATE_KEY) return 0;
    webpush.setVapidDetails(this.env.VAPID_SUBJECT, this.env.VAPID_PUBLIC_KEY, this.env.VAPID_PRIVATE_KEY);
    const subs = this.sql<{ endpoint: string; body: string }>`SELECT endpoint, body FROM push_subs`;
    let sent = 0;
    for (const s of subs) {
      try {
        await webpush.sendNotification(JSON.parse(s.body), JSON.stringify({ title, body, url: "/" }));
        sent++;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) this.sql`DELETE FROM push_subs WHERE endpoint = ${s.endpoint}`;
      }
    }
    return sent;
  }

  // ---------- helpers ----------

  private setFollowUp(patch: Partial<FollowUp>) {
    this.setState({ ...this.state, followUp: { ...this.state.followUp, ...patch, updatedAt: Date.now() } });
  }

  private async cancelFollowUp(notice: string | null) {
    const { workflowId, status } = this.state.followUp;
    if (workflowId && ACTIVE.includes(status)) {
      try {
        await this.terminateWorkflow(workflowId);
      } catch (err) {
        console.warn("terminate failed", err);
      }
      const studio = await this.studio();
      await studio.release_holds(this.name);
      await studio.update_inquiry(this.name, { status: "cancelled" });
    }
    this.setFollowUp({ ...initialFollowUp(), status: workflowId ? "cancelled" : "none" });
    if (notice) this.setState({ ...this.state, notice });
  }

  private async studio() {
    return getAgentByName(this.env.StudioAgent, this.state.studioId || studioIdFor(this.name));
  }

  private async studioData(studioId: string) {
    if (!this.studioCache) {
      const studio = await getAgentByName(this.env.StudioAgent, studioId);
      const [profile, packages, faq] = await Promise.all([studio.get_studio_profile(), studio.list_packages(), studio.list_faq()]);
      this.studioCache = { profile, packages, faq };
    }
    return this.studioCache;
  }
}

function textOf(message: UIMessage | undefined): string {
  if (!message) return "";
  return message.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join(" ")
    .trim();
}
