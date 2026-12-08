import { useAgent } from "agents/react";
import { useMemo, useState } from "react";
import type { StudioState } from "../studio-agent";
import type { InquiryRecord } from "../studio/types";
import { inr, prettyDate, STATUS_TEXT, timeLeft, visitorId } from "./shared";

/**
 * The studio's side. In the demo each visitor gets a private copy of the studio
 * ("demo-<visitor id>"), so this page shows only inquiries made from this browser.
 * `?mode=view` opens it as a team member who can watch but not approve (readonly connection).
 */
export function StudioConsole() {
  const params = new URLSearchParams(location.search);
  const viewOnly = params.get("mode") === "view";
  const [studioId] = useState(() => params.get("studio") ?? `demo-${visitorId()}`);
  const key = params.get("key") ?? undefined;
  const [state, setState] = useState<StudioState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const agent = useAgent<StudioState>({
    agent: "StudioAgent",
    name: studioId,
    query: { ...(viewOnly ? { mode: "view" } : {}), ...(key ? { key } : {}) },
    onStateUpdate: (s) => setState(s)
  });

  async function call(label: string, method: string, args: unknown[]) {
    setBusy(label);
    setError(null);
    try {
      await agent.call(method, args);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const inbox = state?.inbox ?? [];
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of inbox) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [inbox]);
  const pending = inbox.filter((r) => r.status === "awaiting_studio");
  const others = inbox.filter((r) => r.status !== "awaiting_studio");
  const mcpUrl = `${location.origin}/mcp?studio=${studioId}`;

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>🏮</span>
          <div>
            <h1>{state?.studioName ?? "Studio"} · console</h1>
            <p className="sub">
              {viewOnly ? "Team view (read-only)" : "Owner view"} <span className="badge">Fictional studio · demo</span>
            </p>
          </div>
        </div>
        <a className="link" href="/">← Couple's chat</a>
      </header>

      <main className="console">
        <section className="stats" aria-label="Pipeline">
          <Stat label="Awaiting you" value={counts.awaiting_studio ?? 0} highlight />
          <Stat label="Quotes out" value={(counts.quote_ready ?? 0) + (counts.reminded ?? 0)} />
          <Stat label="Accepted" value={counts.accepted ?? 0} />
          <Stat label="Lost or expired" value={(counts.declined ?? 0) + (counts.expired ?? 0) + (counts.rejected_by_studio ?? 0)} />
        </section>

        {error && <p className="error" role="alert">{error}</p>}

        <section className="card">
          <h3>Needs your approval</h3>
          {pending.length === 0 ? (
            <p className="muted">
              Nothing waiting. Open the couple's chat, fill in a wedding and press "Confirm details"; it appears here.
            </p>
          ) : (
            pending.map((r) => (
              <InquiryCard key={r.id} r={r}>
                {viewOnly ? (
                  <p className="muted small">Read-only: ask the owner to approve.</p>
                ) : (
                  <div className="approve">
                    <input
                      placeholder="Note to the couple (optional)"
                      value={notes[r.id] ?? ""}
                      maxLength={300}
                      onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })}
                    />
                    <div className="row">
                      <button className="primary" disabled={!!busy} onClick={() => call(`a-${r.id}`, "approveQuote", [r.id, notes[r.id] ?? ""])}>
                        Approve and send
                      </button>
                      <button
                        disabled={!!busy}
                        onClick={() => call(`r-${r.id}`, "rejectQuote", [r.id, notes[r.id] || "The studio can't take this booking."])}
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                )}
              </InquiryCard>
            ))
          )}
        </section>

        <section className="card">
          <div className="row spread">
            <h3>Morning digest</h3>
            {!viewOnly && (
              <button disabled={!!busy} onClick={() => call("digest", "runDigestNow", [])}>
                {busy === "digest" ? "Writing…" : "Run now"}
              </button>
            )}
          </div>
          {state?.digest ? (
            <>
              <pre className="digest">{state.digest.text}</pre>
              <p className="muted small">Written {new Date(state.digest.at).toLocaleString("en-IN")}. Runs daily at 09:00 IST.</p>
            </>
          ) : (
            <p className="muted">Runs every day at 09:00 IST. Press "Run now" to see one.</p>
          )}
        </section>

        <section className="card">
          <h3>All inquiries</h3>
          {others.length === 0 ? <p className="muted">None yet.</p> : others.map((r) => <InquiryCard key={r.id} r={r} />)}
        </section>

        <section className="card subtle">
          <h3>Ask Claude about your inquiries</h3>
          <p className="small">
            This studio has an MCP server. Add it to Claude or any MCP client as a remote server:
          </p>
          <code className="block">{mcpUrl}</code>
          <p className="muted small">
            Tools: list_inquiries, get_inquiry, check_dates, list_packages, pipeline_summary. Demo studios are reached by
            their private id; real studios use a bearer key.
          </p>
          <p className="small">
            Team view: <a href={`/studio?mode=view&studio=${studioId}`}>open read-only</a>
          </p>
        </section>
      </main>
    </div>
  );
}

function Stat({ label, value, highlight }: { label: string; value: number; highlight?: boolean }) {
  return (
    <div className={`stat ${highlight && value > 0 ? "hot" : ""}`}>
      <span className="value">{value}</span>
      <span className="label">{label}</span>
    </div>
  );
}

function InquiryCard({ r, children }: { r: InquiryRecord; children?: React.ReactNode }) {
  const d = r.details;
  return (
    <article className="inquiry">
      <div className="row spread">
        <strong>{d.coupleNames ?? "Unnamed couple"}</strong>
        <span className={`status s-${r.status}`}>{STATUS_TEXT[r.status]}</span>
      </div>
      <p className="small">
        {d.city ?? "City?"} · {d.guests ? `${d.guests} guests` : "guests?"}
        {d.budgetInr ? ` · budget ${inr(d.budgetInr)}` : ""}
        {d.styles.length ? ` · ${d.styles.join(", ")}` : ""}
      </p>
      <ul className="events compact">
        {d.events.map((e) => (
          <li key={e.name}>
            <span className="event-name">{e.name}</span> {e.date ? prettyDate(e.date) : "?"}
          </li>
        ))}
      </ul>
      {r.quote && (
        <p className="small">
          {r.quote.packageName} · {inr(r.quote.totalInr)} incl. GST
          {r.holdExpiresAt && ["awaiting_studio", "quote_ready", "reminded"].includes(r.status) && (
            <span className="muted"> · hold {timeLeft(r.holdExpiresAt)}</span>
          )}
        </p>
      )}
      {r.studioNote && <p className="note small">Note: {r.studioNote}</p>}
      <p className="muted small">Contact: {[d.email, d.phone].filter(Boolean).join(" · ") || "—"}</p>
      {children}
    </article>
  );
}
