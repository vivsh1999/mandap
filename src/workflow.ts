/**
 * The durable follow-up, started when a couple presses "Confirm details".
 *
 *   check dates → hold dates → draft quote → send to studio inbox
 *   → wait for the studio's approval (human in the loop)
 *   → show the approved quote → wait for the couple's reply
 *   → remind once if they are quiet → release the hold if they never answer
 *
 * Each step is retried by Workflows and survives restarts. Sleeps and waits cost nothing while idle.
 * Timings come from wrangler vars so the demo runs in minutes; see README for production values.
 */
import type { WorkflowSleepDuration } from "cloudflare:workers";
import { getAgentByName } from "agents";
import { AgentWorkflow, type AgentWorkflowEvent, type AgentWorkflowStep } from "agents/workflows";
import type { InquiryAgent } from "./agent";
import { track } from "./metrics";
import { buildQuote, recommendPackage, uniqueDates } from "./studio/rules";
import type { LeadDetails } from "./studio/types";

type Params = { inquiryId: string; studioId: string };
type Snapshot = { details: LeadDetails };

export class FollowUpWorkflow extends AgentWorkflow<InquiryAgent, Params> {
  async run(event: AgentWorkflowEvent<Params>, step: AgentWorkflowStep) {
    const { inquiryId, studioId } = event.payload;
    const env = this.env;
    const id = this.workflowId;
    const studio = () => getAgentByName(env.StudioAgent, studioId);
    const update = (patch: Parameters<InquiryAgent["workflowUpdate"]>[1]) => this.agent.workflowUpdate(id, patch);

    // 1. Read the confirmed details and check the dates again: time has passed since the chat.
    const snapshot = await step.do("load-details", async (): Promise<Snapshot> => {
      const snap = await this.agent.getInquirySnapshot();
      return { details: snap.details as LeadDetails };
    });
    const dates = uniqueDates(snapshot.details);
    const statuses = await step.do("check-dates", async () => (await studio()).check_dates(dates, inquiryId));
    const blocked = statuses.filter((s) => !["free", "peak"].includes(s.status));
    if (blocked.length) {
      await step.do("report-unavailable", async () => {
        await update({ status: "date_unavailable", studioNote: `Not available: ${blocked.map((b) => b.date).join(", ")}` });
        track(env, "date_unavailable", studioId, inquiryId);
      });
      return { outcome: "date_unavailable" };
    }

    // 2. Hold the dates so nobody else can take them while the studio reviews.
    const holdExpiresAt = await step.do("hold-dates", async () => {
      const expiresAt = Date.now() + durationMs(env.HOLD_FOR);
      const res = await (await studio()).hold_dates(inquiryId, dates, expiresAt);
      if (!res.ok) throw new Error(`Hold conflict: ${res.conflicts.join(", ")}`);
      return expiresAt;
    });

    // 3. Draft the quote in code. The model never computes money.
    const quote = await step.do("draft-quote", async () => {
      const s = await studio();
      const [profile, packages] = await Promise.all([s.get_studio_profile(), s.list_packages()]);
      const rec = recommendPackage(snapshot.details, packages);
      if (!rec) throw new Error("No package fits");
      return buildQuote(snapshot.details, rec.pkg, profile);
    });

    // 4. Put it in the studio's inbox and tell the couple what is happening.
    await step.do("send-to-studio", async () => {
      await (await studio()).create_inquiry({ inquiryId, workflowId: id, details: snapshot.details, quote, holdExpiresAt });
      await update({ status: "awaiting_studio", holdExpiresAt, quote: null });
    });

    // 5. Human in the loop: nothing reaches the couple until the studio approves.
    let studioNote: string | null = null;
    try {
      const approval = await this.waitForApproval<{ note?: string | null }>(step, {
        timeout: env.APPROVAL_TIMEOUT as WorkflowSleepDuration
      });
      studioNote = approval?.note ?? null;
    } catch (err) {
      const rejected = err instanceof Error && /reject/i.test(err.name + err.message);
      await step.do("studio-no-approval", async () => {
        await (await studio()).release_holds(inquiryId);
        const status = rejected ? "rejected_by_studio" : "expired";
        const note = rejected ? (err as Error).message : "The studio did not respond in time. The hold was released.";
        await (await studio()).update_inquiry(inquiryId, { status, note });
        await update({ status, studioNote: note, holdExpiresAt: null });
      });
      return { outcome: rejected ? "rejected" : "approval_timeout" };
    }

    await step.do("publish-quote", async () => {
      await (await studio()).update_inquiry(inquiryId, { status: "quote_ready", note: studioNote ?? undefined });
      await update({ status: "quote_ready", quote, studioNote });
      await this.agent.notify("Your quote is ready", `${quote.packageName} package. Open the chat to accept or decline.`);
    });

    // 6. Wait for the couple. Remind once, then let the hold lapse.
    let reply = await this.waitForCouple(step, "wait-for-couple", env.REMIND_AFTER);
    if (!reply) {
      await step.do("remind", async () => {
        await (await studio()).update_inquiry(inquiryId, { status: "reminded" });
        await update({ status: "reminded" });
        await this.agent.notify("Your date is still on hold", "The studio is holding your date for a little longer. Reply to keep it.");
        track(env, "reminder_sent", studioId, inquiryId);
      });
      const remaining = Math.max(60_000, holdExpiresAt - Date.now());
      reply = await this.waitForCouple(step, "wait-after-reminder", `${Math.ceil(remaining / 1000)} seconds`);
    }

    const outcome = reply ? (reply.accept ? "accepted" : "declined") : "expired";
    await step.do("finish", async () => {
      const s = await studio();
      if (outcome !== "accepted") await s.release_holds(inquiryId);
      await s.update_inquiry(inquiryId, { status: outcome });
      await update({
        status: outcome,
        holdExpiresAt: outcome === "accepted" ? holdExpiresAt : null,
        studioNote: outcome === "accepted" ? "The studio will contact you to collect the booking instalment." : studioNote
      });
      track(env, outcome, studioId, inquiryId, outcome === "accepted" ? quote.totalInr : 0);
    });
    return { outcome, totalInr: quote.totalInr };
  }

  private async waitForCouple(step: AgentWorkflowStep, name: string, timeout: string) {
    try {
      const event = await step.waitForEvent<{ accept: boolean }>(name, {
        type: "couple-reply",
        timeout: timeout as WorkflowSleepDuration
      });
      return event.payload;
    } catch {
      return null; // timed out
    }
  }
}

/** "15 minutes" -> ms. Accepts second(s), minute(s), hour(s), day(s). */
export function durationMs(text: string): number {
  const m = text.trim().match(/^(\d+)\s*(second|minute|hour|day)s?$/);
  if (!m) throw new Error(`Bad duration: ${text}`);
  const unit = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[m[2] as "second"];
  return Number(m[1]) * unit;
}
