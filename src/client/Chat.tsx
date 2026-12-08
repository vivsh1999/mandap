import { useAgentChat } from "@cloudflare/ai-chat/react";
import type { UIMessage } from "ai";
import { useAgent } from "agents/react";
import { useVoiceInput } from "agents/voice/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { InquiryState } from "../agent";
import { MISSING_LABELS } from "../studio/rules";
import { inr, prettyDate, resetVisitor, STATUS_TEXT, timeLeft, visitorId } from "./shared";

type ChatMessage = UIMessage<
  unknown,
  {
    sources: { via: string; entries: { id: string; question: string }[] };
    guard: { amounts: number[]; message: string };
  }
>;

type Config = {
  turnstileSiteKey: string | null;
  vapidPublicKey: string | null;
  limits: { messageChars: number; photos: number; photoBytes: number; photoTypes: string[] };
};

const STARTERS = [
  "We're getting married in Udaipur on 10 Feb 2027, mehendi and sangeet the day before. About 250 guests.",
  "Hamari shaadi Jaipur mein hai, haldi se reception tak 3 din. Budget around 4 lakh.",
  "Do you travel for destination weddings? And how long do photos take?"
];

export function Chat() {
  const [visitor] = useState(visitorId);
  const [state, setState] = useState<InquiryState | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const agent = useAgent<InquiryState>({
    agent: "InquiryAgent",
    name: visitor,
    onStateUpdate: (s) => setState(s)
  });
  const { messages, sendMessage, status, clearHistory, isRecovering } = useAgentChat<unknown, ChatMessage>({ agent });
  const voice = useVoiceInput({ agent: "VoiceNoteAgent", name: visitor });

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json() as Promise<Config>)
      .then(setConfig)
      .catch(() => setConfig({ turnstileSiteKey: null, vapidPublicKey: null, limits: { messageChars: 1000, photos: 5, photoBytes: 5242880, photoTypes: [] } }));
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  // When the couple stops recording, move the transcript into the box so they can check it.
  const wasListening = useRef(false);
  useEffect(() => {
    if (wasListening.current && !voice.isListening && voice.transcript) {
      setInput((v) => (v ? `${v} ${voice.transcript}` : voice.transcript).slice(0, 1000));
      voice.clear();
    }
    wasListening.current = voice.isListening;
  }, [voice.isListening, voice.transcript]);

  const streaming = status === "submitted" || status === "streaming" || isRecovering;
  const needsCheck = !!config?.turnstileSiteKey && state !== null && !state.verified;

  async function send(text: string) {
    const t = text.trim();
    if (!t || streaming) return;
    setError(null);
    setInput("");
    await sendMessage({ text: t });
  }

  async function call<T>(label: string, method: string, args: unknown[] = []): Promise<T | null> {
    setBusy(label);
    setError(null);
    try {
      const result = (await agent.call(method, args)) as T & { ok?: boolean; error?: string };
      if (result && result.ok === false && result.error) setError(result.error);
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function uploadPhoto(file: File) {
    setBusy("photo");
    setError(null);
    try {
      const res = await fetch(`/api/photos?visitor=${encodeURIComponent(visitor)}`, {
        method: "POST",
        headers: { "content-type": file.type },
        body: file
      });
      if (!res.ok) setError(((await res.json()) as { error?: string }).error ?? "Upload failed");
    } catch {
      setError("Upload failed");
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function enablePush() {
    if (!config?.vapidPublicKey || !("serviceWorker" in navigator)) return;
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      if ((await Notification.requestPermission()) !== "granted") return;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToBytes(config.vapidPublicKey)
      });
      await call("push", "savePushSubscription", [sub.toJSON()]);
    } catch {
      setError("Notifications are not available in this browser.");
    }
  }

  async function startOver() {
    if (!confirm("Start a new inquiry? This clears the chat and your details.")) return;
    await call("reset", "startOver");
    clearHistory();
  }

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>🏮</span>
          <div>
            <h1>{state?.studioName || "Lantern Lane Studio"}</h1>
            <p className="sub">
              Wedding photography inquiry assistant <span className="badge">Fictional studio · demo</span>
            </p>
          </div>
        </div>
        <a className="link" href="/studio" target="_blank" rel="noreferrer">
          Open the studio's view →
        </a>
      </header>

      <main className="layout">
        <section className="chat" aria-label="Chat">
          <div className="messages" aria-live="polite">
            {messages.length === 0 && (
              <div className="empty">
                <h2>Tell us about your wedding</h2>
                <p>
                  Share your dates, city and events in your own words, in English or Hinglish. The assistant checks the
                  studio's calendar and prices, and the studio approves every quote.
                </p>
                <div className="starters">
                  {STARTERS.map((s) => (
                    <button key={s} className="starter" onClick={() => send(s)} disabled={needsCheck}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m) => (
              <MessageBubble key={m.id} message={m} />
            ))}
            {streaming && messages.at(-1)?.role === "user" && <div className="bubble assistant typing">Thinking…</div>}
            <div ref={endRef} />
          </div>

          {needsCheck && config?.turnstileSiteKey && (
            <Turnstile siteKey={config.turnstileSiteKey} onToken={(token) => call("verify", "verifyHuman", [token])} />
          )}

          {error && <p className="error" role="alert">{error}</p>}

          <form
            className="composer"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              send(input);
            }}
          >
            <textarea
              value={voice.isListening ? `${input} ${voice.transcript} ${voice.interimTranscript ?? ""}`.trim() : input}
              onChange={(e) => setInput(e.target.value.slice(0, config?.limits.messageChars ?? 1000))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(input);
                }
              }}
              placeholder={voice.isListening ? "Listening… press stop when you're done" : "Type your message, or use the mic"}
              rows={2}
              disabled={needsCheck}
              aria-label="Message"
            />
            <div className="composer-actions">
              <button
                type="button"
                className={`icon ${voice.isListening ? "recording" : ""}`}
                onClick={() => (voice.isListening ? voice.stop() : voice.start())}
                title={voice.isListening ? "Stop recording" : "Record a voice note"}
                aria-label={voice.isListening ? "Stop recording" : "Record a voice note"}
                disabled={needsCheck}
              >
                {voice.isListening ? "■" : "🎙"}
              </button>
              <button
                type="button"
                className="icon"
                onClick={() => fileRef.current?.click()}
                title="Share a photo whose style you like"
                aria-label="Share a reference photo"
                disabled={needsCheck || busy === "photo" || (state?.photos.length ?? 0) >= (config?.limits.photos ?? 5)}
              >
                {busy === "photo" ? "…" : "🖼"}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(e) => e.target.files?.[0] && uploadPhoto(e.target.files[0])}
              />
              <button type="submit" className="primary" disabled={!input.trim() || streaming || needsCheck}>
                Send
              </button>
            </div>
            {voice.error && <p className="hint error-text">Microphone: {voice.error}</p>}
          </form>
        </section>

        <aside className="panel" aria-label="What the assistant knows">
          {state ? (
            <SidePanel
              state={state}
              busy={busy}
              onConfirm={() => call("confirm", "confirmDetails")}
              onReply={(accept) => call("reply", "respondToQuote", [accept])}
              onWithdraw={() => call("withdraw", "withdraw")}
              onEnablePush={config?.vapidPublicKey ? enablePush : null}
              onStartOver={startOver}
            />
          ) : (
            <p className="muted">Connecting…</p>
          )}
        </aside>
      </main>
      <footer className="foot">
        Mandap demo, built on Cloudflare Workers AI, Agents, Durable Objects and Workflows. Lantern Lane Studio is fictional.{" "}
        <button
          className="linkish"
          onClick={() => {
            resetVisitor();
            location.reload();
          }}
        >
          New visitor
        </button>
      </footer>
    </div>
  );
}

function MessageBubble({ message }: { message: ChatMessage }) {
  return (
    <div className={`bubble ${message.role}`}>
      {message.parts.map((part, i) => {
        if (part.type === "text") return <p key={i} className="text">{part.text}</p>;
        if (part.type === "data-sources")
          return (
            <p key={i} className="sources">
              From the studio FAQ: {part.data.entries.map((e) => e.question).join(" · ")}
            </p>
          );
        if (part.type === "data-guard")
          return (
            <p key={i} className="guard" role="note">
              ⚠ {part.data.message}
            </p>
          );
        return null;
      })}
    </div>
  );
}

function SidePanel(props: {
  state: InquiryState;
  busy: string | null;
  onConfirm: () => void;
  onReply: (accept: boolean) => void;
  onWithdraw: () => void;
  onEnablePush: (() => void) | null;
  onStartOver: () => void;
}) {
  const { state, busy } = props;
  const d = state.details;
  const f = state.followUp;
  const dateStatus = new Map(state.dates.map((x) => [x.date, x]));
  const active = ["checking", "awaiting_studio", "quote_ready", "reminded"].includes(f.status);
  const canConfirm =
    state.missing.length === 0 && !active && f.status !== "accepted" && state.dates.every((x) => x.status === "free" || x.status === "peak");

  return (
    <>
      <section className="card">
        <h3>What I know so far</h3>
        <dl className="facts">
          <Fact label="Couple" value={d.coupleNames} />
          <Fact label="Contact" value={[d.email, d.phone].filter(Boolean).join(" · ") || undefined} />
          <Fact label="City" value={[d.city, d.venue].filter(Boolean).join(" · ") || undefined} />
          <Fact label="Guests" value={d.guests?.toLocaleString("en-IN")} />
          <Fact label="Budget" value={d.budgetInr ? inr(d.budgetInr) : undefined} />
          {d.styles.length > 0 && <Fact label="Style" value={d.styles.join(", ")} />}
        </dl>
        <h4>Events</h4>
        {d.events.length === 0 ? (
          <p className="muted">None yet</p>
        ) : (
          <ul className="events">
            {d.events.map((e) => {
              const s = e.date ? dateStatus.get(e.date) : undefined;
              return (
                <li key={e.name}>
                  <span className="event-name">{e.name}</span>
                  <span>{e.date ? prettyDate(e.date) : <em className="muted">date?</em>}</span>
                  {s && <span className={`pill ${s.status}`}>{s.status === "free" ? "open" : s.status}</span>}
                </li>
              );
            })}
          </ul>
        )}
        {state.missing.length > 0 && (
          <p className="missing">Still needed: {state.missing.map((m) => MISSING_LABELS[m]).join(", ")}</p>
        )}
      </section>

      {state.recommendation && (
        <section className="card">
          <h3>Suggested package</h3>
          <p className="pkg">
            <strong>{state.recommendation.packageName}</strong>
            {state.recommendation.overBudget && <span className="pill peak">above budget</span>}
          </p>
          <QuoteTable quote={state.recommendation.estimate} />
          <p className="muted small">Estimate. The studio approves the final quote.</p>
        </section>
      )}

      <section className="card">
        <h3>Follow-up</h3>
        <p className={`status s-${f.status}`}>{STATUS_TEXT[f.status]}</p>
        {f.holdExpiresAt && active && <p className="muted small">Dates on hold · {timeLeft(f.holdExpiresAt)}</p>}
        {f.studioNote && <p className="note">Studio: {f.studioNote}</p>}
        {state.notice && <p className="note">{state.notice}</p>}
        <Timeline status={f.status} />

        {(f.status === "quote_ready" || f.status === "reminded") && f.quote && (
          <div className="quote">
            <h4>Your approved quote · {f.quote.packageName}</h4>
            <QuoteTable quote={f.quote} />
            <ul className="installments">
              {f.quote.installments.map((i) => (
                <li key={i.label}>
                  {i.label}: {inr(i.amountInr)} ({i.pct}%)
                </li>
              ))}
            </ul>
            <div className="row">
              <button className="primary" onClick={() => props.onReply(true)} disabled={!!busy}>
                Accept
              </button>
              <button onClick={() => props.onReply(false)} disabled={!!busy}>
                Decline
              </button>
            </div>
          </div>
        )}

        <div className="row">
          {canConfirm && (
            <button className="primary" onClick={props.onConfirm} disabled={busy === "confirm"}>
              {busy === "confirm" ? "Starting…" : "Confirm details"}
            </button>
          )}
          {active && (
            <button onClick={props.onWithdraw} disabled={!!busy}>
              Withdraw
            </button>
          )}
        </div>
        {!canConfirm && !active && state.missing.length > 0 && (
          <p className="muted small">"Confirm details" appears once everything above is filled in.</p>
        )}
      </section>

      {state.photos.length > 0 && (
        <section className="card">
          <h3>Your reference photos</h3>
          <div className="photos">
            {state.photos.map((p) => (
              <figure key={p.key}>
                <img src={`/api/photos/${p.key}`} alt={p.description || "Reference photo"} loading="lazy" />
                <figcaption>{p.styles.join(", ") || "style not detected"}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      <section className="card subtle">
        {props.onEnablePush && !state.pushEnabled && (
          <button onClick={props.onEnablePush}>Notify me when the quote is ready</button>
        )}
        {state.pushEnabled && <p className="muted small">Notifications on.</p>}
        <button className="linkish" onClick={props.onStartOver}>
          Start over
        </button>
      </section>
    </>
  );
}

function Fact({ label, value }: { label: string; value?: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className={value ? "" : "muted"}>{value ?? "—"}</dd>
    </>
  );
}

function QuoteTable({ quote }: { quote: InquiryState["followUp"]["quote"] & object }) {
  return (
    <table className="quote-table">
      <tbody>
        {quote.lines.map((l) => (
          <tr key={l.label}>
            <td>{l.label}</td>
            <td>{inr(l.amountInr)}</td>
          </tr>
        ))}
        <tr>
          <td>GST</td>
          <td>{inr(quote.gstInr)}</td>
        </tr>
        <tr className="total">
          <td>Total</td>
          <td>{inr(quote.totalInr)}</td>
        </tr>
      </tbody>
    </table>
  );
}

const STEPS = [
  { key: "checking", label: "Dates checked and held" },
  { key: "awaiting_studio", label: "Studio reviews the quote" },
  { key: "quote_ready", label: "Quote sent to you" },
  { key: "accepted", label: "You reply" }
];

function Timeline({ status }: { status: InquiryState["followUp"]["status"] }) {
  const order = ["checking", "awaiting_studio", "quote_ready", "reminded", "accepted", "declined"];
  const pos = order.indexOf(status);
  if (pos < 0) return null;
  return (
    <ol className="timeline">
      {STEPS.map((s) => {
        const sp = order.indexOf(s.key);
        const state = pos > sp || status === "accepted" || status === "declined" ? "done" : pos === sp || (s.key === "quote_ready" && status === "reminded") ? "now" : "";
        return (
          <li key={s.key} className={state}>
            {s.label}
          </li>
        );
      })}
    </ol>
  );
}

function Turnstile({ siteKey, onToken }: { siteKey: string; onToken: (token: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    type TS = { render: (el: HTMLElement, opts: object) => string };
    const w = window as unknown as { turnstile?: TS };
    const render = () => w.turnstile && ref.current && w.turnstile.render(ref.current, { sitekey: siteKey, callback: onToken });
    if (w.turnstile) return void render();
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }, [siteKey]);
  return (
    <div className="turnstile">
      <p className="muted small">Quick check to keep this demo free for everyone:</p>
      <div ref={ref} />
    </div>
  );
}

function base64UrlToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
