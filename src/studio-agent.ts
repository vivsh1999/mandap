/**
 * One StudioAgent per studio. It owns the studio's calendar holds and inquiry inbox in its own
 * SQLite database, syncs the inbox to the studio console over WebSocket, and lets the studio
 * approve or reject quotes. It also implements StudioBackend for the demo.
 *
 * Demo studios are named "demo-<visitor id>": every visitor gets a private copy of the
 * fictional studio, so nobody sees anyone else's inquiry and no key is needed.
 */
import { Agent, callable, getAgentByName, type Connection, type ConnectionContext } from "agents";
import { generateText } from "ai";
import { MODELS, workersAi } from "./llm";
import { track } from "./metrics";
import type { StudioBackend } from "./studio/backend";
import { DEMO_BOOKED, DEMO_FAQ, DEMO_PACKAGES, DEMO_PEAK, DEMO_PROFILE } from "./studio/demo";
import { dateStatuses, formatInr, todayIso } from "./studio/rules";
import type {
  DateStatus,
  FaqEntry,
  FollowUpStatus,
  InquiryRecord,
  LeadDetails,
  Quote,
  StudioPackage,
  StudioProfile
} from "./studio/types";

export type StudioState = {
  studioName: string;
  fictional: boolean;
  inbox: InquiryRecord[];
  digest: { text: string; at: number } | null;
};

const INBOX_SIZE = 50;
/** 09:00 IST every day (cron runs in UTC). */
const DIGEST_CRON = "30 3 * * *";

type Row = {
  id: string;
  workflow_id: string | null;
  details: string;
  quote: string | null;
  status: FollowUpStatus;
  hold_expires_at: number | null;
  studio_note: string | null;
  created_at: number;
  updated_at: number;
};

export class StudioAgent extends Agent<Env, StudioState> implements StudioBackend {
  initialState: StudioState = {
    studioName: DEMO_PROFILE.name,
    fictional: DEMO_PROFILE.fictional,
    inbox: [],
    digest: null
  };

  async onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS holds (
      date TEXT NOT NULL, inquiry_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
      PRIMARY KEY (date, inquiry_id))`;
    this.sql`CREATE TABLE IF NOT EXISTS inquiries (
      id TEXT PRIMARY KEY, workflow_id TEXT, details TEXT NOT NULL, quote TEXT,
      status TEXT NOT NULL, hold_expires_at INTEGER, studio_note TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`;
    if (!this.getSchedules().some((s) => s.callback === "dailyDigest")) {
      await this.schedule(DIGEST_CRON, "dailyDigest");
    }
  }

  /** Only the server writes state; the console changes things through the callables below. */
  validateStateChange(_next: StudioState, source: Connection | "server") {
    if (source !== "server") throw new Error("State is read-only for clients");
  }

  /** `?mode=view` gives a team member a live view that cannot approve or reject. */
  shouldConnectionBeReadonly(_connection: Connection, ctx: ConnectionContext): boolean {
    return new URL(ctx.request.url).searchParams.get("mode") === "view";
  }

  // ---------- StudioBackend (called over RPC by the inquiry agent and the workflow) ----------

  async get_studio_profile(): Promise<StudioProfile> {
    return { id: this.name, ...DEMO_PROFILE };
  }

  async list_packages(): Promise<StudioPackage[]> {
    return DEMO_PACKAGES;
  }

  async list_faq(): Promise<FaqEntry[]> {
    return DEMO_FAQ;
  }

  /** `forInquiry` ignores that inquiry's own holds, so re-checking its dates does not report them as held. */
  async check_dates(dates: string[], forInquiry?: string): Promise<DateStatus[]> {
    const now = Date.now();
    const held = this.sql<{ date: string; inquiry_id: string }>`
      SELECT date, inquiry_id FROM holds WHERE expires_at > ${now}`
      .filter((h) => h.inquiry_id !== forInquiry)
      .map((h) => h.date);
    return dateStatuses(dates, { booked: DEMO_BOOKED, peak: DEMO_PEAK, held }, todayIso());
  }

  async hold_dates(inquiryId: string, dates: string[], expiresAt: number) {
    const statuses = await this.check_dates(dates, inquiryId);
    const conflicts = statuses.filter((s) => !["free", "peak"].includes(s.status)).map((s) => s.date);
    if (conflicts.length) return { ok: false as const, conflicts };
    this.sql`DELETE FROM holds WHERE inquiry_id = ${inquiryId}`;
    for (const date of dates) {
      this.sql`INSERT INTO holds (date, inquiry_id, expires_at) VALUES (${date}, ${inquiryId}, ${expiresAt})`;
    }
    // Safety net: even if a workflow is lost, the hold disappears on time.
    await this.schedule(new Date(expiresAt), "expireHolds", { inquiryId });
    return { ok: true as const };
  }

  async release_holds(inquiryId: string): Promise<void> {
    this.sql`DELETE FROM holds WHERE inquiry_id = ${inquiryId}`;
  }

  async expireHolds(payload: { inquiryId: string }) {
    this.sql`DELETE FROM holds WHERE inquiry_id = ${payload.inquiryId} AND expires_at <= ${Date.now()}`;
  }

  async create_inquiry(input: {
    inquiryId: string;
    workflowId: string;
    details: LeadDetails;
    quote: Quote;
    holdExpiresAt: number;
  }): Promise<void> {
    const now = Date.now();
    this.sql`INSERT INTO inquiries (id, workflow_id, details, quote, status, hold_expires_at, studio_note, created_at, updated_at)
      VALUES (${input.inquiryId}, ${input.workflowId}, ${JSON.stringify(input.details)}, ${JSON.stringify(input.quote)},
              'awaiting_studio', ${input.holdExpiresAt}, NULL, ${now}, ${now})
      ON CONFLICT(id) DO UPDATE SET workflow_id = excluded.workflow_id, details = excluded.details,
        quote = excluded.quote, status = 'awaiting_studio', hold_expires_at = excluded.hold_expires_at,
        studio_note = NULL, updated_at = excluded.updated_at`;
    this.syncInbox();
  }

  async update_inquiry(inquiryId: string, patch: { status: FollowUpStatus; note?: string }): Promise<void> {
    this.sql`UPDATE inquiries SET status = ${patch.status}, studio_note = COALESCE(${patch.note ?? null}, studio_note),
      updated_at = ${Date.now()} WHERE id = ${inquiryId}`;
    this.syncInbox();
  }

  async list_inquiries(status?: FollowUpStatus): Promise<InquiryRecord[]> {
    const rows = status
      ? this.sql<Row>`SELECT * FROM inquiries WHERE status = ${status} ORDER BY updated_at DESC LIMIT 100`
      : this.sql<Row>`SELECT * FROM inquiries ORDER BY updated_at DESC LIMIT 100`;
    return rows.map((r) => this.toRecord(r));
  }

  async get_inquiry(id: string): Promise<InquiryRecord | null> {
    const [row] = this.sql<Row>`SELECT * FROM inquiries WHERE id = ${id}`;
    return row ? this.toRecord(row) : null;
  }

  // ---------- Studio console ----------

  @callable()
  async approveQuote(inquiryId: string, note?: string) {
    const inquiry = await this.requireAwaiting(inquiryId);
    const agent = await getAgentByName(this.env.InquiryAgent, inquiryId);
    await agent.studioDecision(inquiry.workflowId!, { approved: true, note: note?.slice(0, 300) });
    track(this.env, "studio_approved", this.name, inquiryId, inquiry.quote?.totalInr ?? 0);
    return { ok: true };
  }

  @callable()
  async rejectQuote(inquiryId: string, reason: string) {
    const inquiry = await this.requireAwaiting(inquiryId);
    const agent = await getAgentByName(this.env.InquiryAgent, inquiryId);
    await agent.studioDecision(inquiry.workflowId!, { approved: false, note: reason.slice(0, 300) });
    track(this.env, "studio_rejected", this.name, inquiryId);
    return { ok: true };
  }

  /** The daily digest also runs on demand so a reviewer can see it without waiting for 09:00. */
  @callable()
  async runDigestNow() {
    await this.dailyDigest();
    return this.state.digest;
  }

  async dailyDigest() {
    const since = Date.now() - 24 * 60 * 60 * 1000;
    const recent = this.sql<Row>`SELECT * FROM inquiries WHERE updated_at > ${since} ORDER BY updated_at DESC LIMIT 30`.map(
      (r) => this.toRecord(r)
    );
    let text: string;
    if (recent.length === 0) {
      text = "No new or updated inquiries in the last 24 hours.";
    } else {
      // Code sorts and words the list, so a status is never misread. The model only writes the opening line.
      const line = (r: InquiryRecord) => {
        const dates = r.details.events.map((e) => `${e.name} ${e.date ?? "date open"}`).join(", ");
        const quote = r.quote ? ` · ${formatInr(r.quote.totalInr)}` : "";
        return `• ${r.details.coupleNames ?? "Unnamed couple"} (${r.details.city ?? "city not given"}): ${dates}${quote}`;
      };
      const groups: [string, FollowUpStatus[]][] = [
        ["Needs your approval", ["awaiting_studio"]],
        ["Waiting for the couple", ["quote_ready", "reminded"]],
        ["Booked", ["accepted"]],
        ["Still chatting", ["none", "checking", "date_unavailable"]],
        ["Closed", ["declined", "rejected_by_studio", "expired", "cancelled"]]
      ];
      const sections = groups
        .map(([title, statuses]) => [title, recent.filter((r) => statuses.includes(r.status))] as const)
        .filter(([, rows]) => rows.length > 0);
      const body = sections.map(([title, rows]) => `${title} (${rows.length})\n${rows.map(line).join("\n")}`).join("\n\n");
      let opening = "Good morning. Here is the last day:";
      try {
        const ai = workersAi(this.env, { studioId: this.name, task: "digest" });
        const result = await generateText({
          model: ai(MODELS.chat),
          system:
            "Write one warm sentence (max 25 words) opening a wedding photographer's summary of new inquiries from the last day. " +
            "Mention what needs their action first if anything does. Do not mention shoots, schedules or anything not in the counts. No amounts, no names, no lists.",
          prompt: sections.map(([title, rows]) => `${title}: ${rows.length}`).join("\n"),
          temperature: 0.3
        });
        opening = result.text.trim().split("\n")[0] || opening;
      } catch {
        // Without the model, the list is still the useful part.
      }
      text = `${opening}\n\n${body}`;
    }
    this.setState({ ...this.state, digest: { text, at: Date.now() } });
  }

  // ---------- helpers ----------

  private async requireAwaiting(inquiryId: string): Promise<InquiryRecord> {
    const inquiry = await this.get_inquiry(inquiryId);
    if (!inquiry || !inquiry.workflowId) throw new Error("Inquiry not found");
    if (inquiry.status !== "awaiting_studio") throw new Error(`Inquiry is ${inquiry.status}, not awaiting approval`);
    return inquiry;
  }

  private syncInbox() {
    const inbox = this.sql<Row>`SELECT * FROM inquiries ORDER BY updated_at DESC LIMIT ${INBOX_SIZE}`.map((r) =>
      this.toRecord(r)
    );
    this.setState({ ...this.state, inbox });
  }

  private toRecord(r: Row): InquiryRecord {
    return {
      id: r.id,
      studioId: this.name,
      workflowId: r.workflow_id,
      details: JSON.parse(r.details),
      quote: r.quote ? JSON.parse(r.quote) : null,
      status: r.status,
      holdExpiresAt: r.hold_expires_at,
      studioNote: r.studio_note,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    };
  }
}
