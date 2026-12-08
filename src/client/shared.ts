import type { FollowUpStatus } from "../studio/types";

/** A random id per browser. It names this visitor's agents, so a refresh keeps the conversation. */
export function visitorId(): string {
  const key = "lantern-lane-visitor";
  try {
    const existing = localStorage.getItem(key);
    if (existing && /^[a-z0-9-]{8,64}$/.test(existing)) return existing;
    const id = crypto.randomUUID();
    localStorage.setItem(key, id);
    return id;
  } catch {
    // Private mode or blocked storage: a fresh id per page load still works, it just forgets.
    return (window as unknown as { __visitor?: string }).__visitor ??= crypto.randomUUID();
  }
}

export function resetVisitor() {
  try {
    localStorage.removeItem("lantern-lane-visitor");
  } catch {
    // ignore
  }
}

export const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

export const STATUS_TEXT: Record<FollowUpStatus, string> = {
  none: "Not started",
  checking: "Checking dates",
  date_unavailable: "Date not available",
  awaiting_studio: "Waiting for the studio",
  quote_ready: "Quote ready",
  reminded: "Quote ready (reminder sent)",
  accepted: "Accepted",
  declined: "Declined",
  rejected_by_studio: "Studio declined",
  expired: "Hold expired",
  cancelled: "Cancelled"
};

export function prettyDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC"
  });
}

export function timeLeft(at: number | null): string | null {
  if (!at) return null;
  const ms = at - Date.now();
  if (ms <= 0) return "expired";
  const min = Math.round(ms / 60000);
  return min >= 120 ? `${Math.round(min / 60)} h left` : `${min} min left`;
}
