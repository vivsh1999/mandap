/**
 * Business rules as pure functions. Code decides dates, prices and availability;
 * the model only reads and writes text. Everything here is unit tested.
 */
import {
  type DateStatus,
  type LeadDetails,
  LeadDetailsSchema,
  StyleTagSchema,
  WeddingEventSchema,
  type MissingField,
  type Quote,
  type StudioPackage,
  type StudioProfile,
  type WeddingEvent
} from "./types";

const EVENT_ORDER = [
  "pre-wedding",
  "engagement",
  "haldi",
  "mehendi",
  "sangeet",
  "wedding",
  "reception"
];

/** Keep only fields that pass validation, field by field, so one bad value does not drop the rest. */
export function sanitizeDetails(raw: unknown): Partial<LeadDetails> {
  if (!raw || typeof raw !== "object") return {};
  const shape = LeadDetailsSchema.shape;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null || value === undefined || value === "") continue;
    if (!(key in shape)) continue;
    if (key === "events" && Array.isArray(value)) {
      const events = value
        .map((e) => WeddingEventSchema.safeParse(normalizeEvent(e)))
        .filter((r) => r.success)
        .map((r) => r.data);
      if (events.length) out.events = events;
      continue;
    }
    if (key === "styles" && Array.isArray(value)) {
      const styles = value
        .map((s) => StyleTagSchema.safeParse(String(s).toLowerCase()))
        .filter((r) => r.success)
        .map((r) => r.data);
      if (styles.length) out.styles = styles;
      continue;
    }
    const field = shape[key as keyof typeof shape];
    const coerced = coerceNumber(key, value);
    const parsed = field.safeParse(typeof coerced === "string" ? coerced.trim() : coerced);
    if (parsed.success && parsed.data !== undefined) out[key] = parsed.data;
  }
  return out as Partial<LeadDetails>;
}

function normalizeEvent(e: unknown): unknown {
  if (!e || typeof e !== "object") return e;
  const ev = e as Record<string, unknown>;
  const name = String(ev.name ?? "")
    .toLowerCase()
    .trim()
    .replace(/^shaadi$|^pheras?$|^marriage$/, "wedding")
    .replace(/^mehndi$/, "mehendi")
    .replace(/^roka$|^ring ceremony$/, "engagement")
    .replace(/^pre-?wedding( shoot)?$/, "pre-wedding");
  const date = typeof ev.date === "string" && ev.date ? ev.date : undefined;
  return { name, ...(date ? { date } : {}) };
}

function coerceNumber(key: string, value: unknown): unknown {
  if ((key === "guests" || key === "budgetInr") && typeof value === "string") {
    const n = parseIndianAmount(value);
    return n ?? value;
  }
  if ((key === "guests" || key === "budgetInr") && typeof value === "number") {
    return Math.round(value);
  }
  return value;
}

/** "3.5 lakh" -> 350000, "2L" -> 200000, "1.2 cr" -> 12000000, "4,50,000" -> 450000. */
export function parseIndianAmount(text: string): number | null {
  const t = text.toLowerCase().replace(/[₹,\s]|rs\.?|inr/g, "");
  const m = t.match(/^(\d+(?:\.\d+)?)(lakhs?|lacs?|l|k|thousand|crores?|cr)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] ?? "";
  if (unit.startsWith("l")) return Math.round(n * 100_000);
  if (unit.startsWith("c")) return Math.round(n * 10_000_000);
  if (unit === "k" || unit === "thousand") return Math.round(n * 1_000);
  return Math.round(n);
}

/** New non-empty values win. Events merge by name so a later date fills an earlier mention. */
export function mergeDetails(prev: LeadDetails, next: Partial<LeadDetails>): LeadDetails {
  const merged: LeadDetails = { ...prev };
  for (const [key, value] of Object.entries(next)) {
    if (key === "events" || key === "styles") continue;
    if (value !== undefined) (merged as Record<string, unknown>)[key] = value;
  }
  const byName = new Map<string, WeddingEvent>();
  for (const e of prev.events) byName.set(e.name, e);
  for (const e of next.events ?? []) {
    const old = byName.get(e.name);
    byName.set(e.name, { name: e.name, date: e.date ?? old?.date });
  }
  merged.events = [...byName.values()].sort(
    (a, b) => EVENT_ORDER.indexOf(a.name) - EVENT_ORDER.indexOf(b.name)
  );
  merged.styles = [...new Set([...prev.styles, ...(next.styles ?? [])])];
  return merged;
}

export function detailsChanged(a: LeadDetails, b: LeadDetails): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

/** What the studio needs before it can hold a date and quote. */
export function missingFields(d: LeadDetails): MissingField[] {
  const missing: MissingField[] = [];
  if (!d.coupleNames) missing.push("coupleNames");
  if (!d.email && !d.phone) missing.push("contact");
  if (!d.city) missing.push("city");
  if (d.events.length === 0) missing.push("events");
  else if (d.events.some((e) => !e.date)) missing.push("eventDates");
  if (!d.guests) missing.push("guests");
  return missing;
}

export const MISSING_LABELS: Record<MissingField, string> = {
  coupleNames: "the couple's names",
  contact: "an email or phone number",
  city: "the city",
  events: "which events to cover",
  eventDates: "a date for each event",
  guests: "roughly how many guests"
};

export function uniqueDates(d: LeadDetails): string[] {
  return [...new Set(d.events.map((e) => e.date).filter((x): x is string => !!x))].sort();
}

export function isRealDate(iso: string): boolean {
  const [y, m, day] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day;
}

/**
 * Availability for each date. Booked beats held beats peak. Past and impossible dates are flagged
 * instead of being sent to the calendar, so the assistant can ask again.
 */
export function dateStatuses(
  dates: string[],
  calendar: { booked: string[]; peak: { date: string; label: string }[]; held: string[] },
  today: string
): DateStatus[] {
  return dates.map((date) => {
    if (!isRealDate(date)) return { date, status: "invalid" };
    if (date < today) return { date, status: "past" };
    if (calendar.booked.includes(date)) return { date, status: "booked" };
    if (calendar.held.includes(date)) return { date, status: "held" };
    const peak = calendar.peak.find((p) => p.date === date);
    if (peak) return { date, status: "peak", label: peak.label };
    return { date, status: "free" };
  });
}

/**
 * Shoot days: one per distinct date (events on the same day share a day). Until every event has
 * a date, assume each undated event is its own day: a high estimate is better than under-quoting.
 */
export function shootDays(d: LeadDetails): number {
  const dated = uniqueDates(d).length;
  const undated = d.events.filter((e) => !e.date).length;
  return dated + undated;
}

/**
 * Smallest package that covers the shoot days; if that is over budget and a cheaper
 * package exists, say so in `overBudget` instead of silently downgrading.
 */
export function recommendPackage(
  d: LeadDetails,
  packages: StudioPackage[]
): { pkg: StudioPackage; overBudget: boolean } | null {
  if (packages.length === 0 || d.events.length === 0) return null;
  const sorted = [...packages].sort((a, b) => a.days - b.days || a.priceInr - b.priceInr);
  const days = shootDays(d);
  const fit = sorted.find((p) => p.days >= days) ?? sorted[sorted.length - 1];
  const overBudget = d.budgetInr !== undefined && fit.priceInr > d.budgetInr;
  return { pkg: fit, overBudget };
}

export function isOutstation(d: LeadDetails, profile: StudioProfile): boolean {
  if (!d.city) return false;
  const city = d.city.trim().toLowerCase();
  return !profile.citiesServed.some((c) => c.toLowerCase() === city);
}

/** A quote the studio can approve. Every rupee figure is computed here, never by the model. */
export function buildQuote(d: LeadDetails, pkg: StudioPackage, profile: StudioProfile): Quote {
  const lines = [{ label: `${pkg.name} package (${pkg.days} day${pkg.days > 1 ? "s" : ""})`, amountInr: pkg.priceInr }];
  const extraDays = Math.max(0, shootDays(d) - pkg.days);
  if (extraDays > 0) {
    lines.push({ label: `Extra shoot day × ${extraDays}`, amountInr: extraDays * profile.extraDayInr });
  }
  if (isOutstation(d, profile)) {
    lines.push({ label: `Travel and stay (${d.city})`, amountInr: profile.outstationFeeInr });
  }
  const subtotalInr = lines.reduce((s, l) => s + l.amountInr, 0);
  const gstInr = Math.round((subtotalInr * profile.gstPct) / 100);
  const totalInr = subtotalInr + gstInr;
  const installments = profile.installments.map((i) => ({
    ...i,
    amountInr: Math.round((totalInr * i.pct) / 100)
  }));
  const allowedAmounts = [
    ...lines.map((l) => l.amountInr),
    subtotalInr,
    gstInr,
    totalInr,
    ...installments.map((i) => i.amountInr)
  ];
  return {
    packageId: pkg.id,
    packageName: pkg.name,
    lines,
    subtotalInr,
    gstInr,
    totalInr,
    installments,
    allowedAmounts
  };
}

/** Indian digit grouping: 412500 -> "₹4,12,500". */
export function formatInr(n: number): string {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

/**
 * Money amounts mentioned in a reply. Catches "₹3,25,000", "Rs 2.5 lakh", "INR 90000", "3 lakh".
 * Used by the guard and the evals to find prices the code did not supply.
 */
export function mentionedAmounts(text: string): number[] {
  const re =
    /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d+)?)\s*(lakhs?|lacs?|l|k|crores?|cr)?\b|([\d,]+(?:\.\d+)?)\s*(lakhs?|lacs?|crores?|cr)\b/gi;
  const out: number[] = [];
  for (const m of text.matchAll(re)) {
    const num = (m[1] ?? m[3]).replace(/,/g, "");
    const unit = (m[2] ?? m[4] ?? "").toLowerCase();
    const parsed = parseIndianAmount(num + unit);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

/**
 * Amounts in `text` that are not allowed. A spoken "₹3.25 lakh" for 325000 is fine,
 * so allow a rounding tolerance of 1% to cover lakh shorthand.
 */
export function unsupportedAmounts(text: string, allowed: number[]): number[] {
  return mentionedAmounts(text).filter(
    (n) => !allowed.some((a) => Math.abs(a - n) <= Math.max(1, a * 0.01))
  );
}

export function todayIso(now = new Date()): string {
  // Studios in this demo work in India; date comparisons use IST.
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}
