import { z } from "zod";

/**
 * The shape of what a couple tells the assistant. It is deliberately close to how
 * Indian wedding studios record a lead: several events, each with its own date,
 * one city, a guest count, a budget in rupees and a contact.
 */
export const EVENT_NAMES = [
  "engagement",
  "haldi",
  "mehendi",
  "sangeet",
  "wedding",
  "reception",
  "pre-wedding"
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export const STYLE_TAGS = [
  "candid",
  "traditional",
  "cinematic",
  "documentary",
  "editorial",
  "fine-art",
  "drone"
] as const;
export type StyleTag = (typeof STYLE_TAGS)[number];
export const StyleTagSchema = z.enum(STYLE_TAGS);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const WeddingEventSchema = z.object({
  name: z.enum(EVENT_NAMES),
  date: isoDate.optional()
});
export type WeddingEvent = z.infer<typeof WeddingEventSchema>;

export const LeadDetailsSchema = z.object({
  coupleNames: z.string().min(1).max(120).optional(),
  email: z.string().email().max(200).optional(),
  phone: z
    .string()
    .regex(/^[+\d][\d\s-]{6,18}$/)
    .optional(),
  city: z.string().min(1).max(80).optional(),
  venue: z.string().min(1).max(160).optional(),
  events: z.array(WeddingEventSchema).max(10).default([]),
  guests: z.number().int().min(1).max(20000).optional(),
  budgetInr: z.number().int().min(1000).max(100_000_000).optional(),
  styles: z.array(z.enum(STYLE_TAGS)).max(7).default([]),
  source: z.string().max(80).optional(),
  notes: z.string().max(500).optional()
});
export type LeadDetails = z.infer<typeof LeadDetailsSchema>;

export const emptyDetails = (): LeadDetails => ({ events: [], styles: [] });

export type MissingField = "coupleNames" | "contact" | "city" | "events" | "eventDates" | "guests";

export type StudioProfile = {
  id: string;
  name: string;
  /** Shown everywhere so nobody mistakes the demo for a real business. */
  fictional: boolean;
  homeCity: string;
  citiesServed: string[];
  /** Flat travel and stay charge for a city outside citiesServed, in rupees. */
  outstationFeeInr: number;
  /** Charge per extra shoot day beyond the package, in rupees. */
  extraDayInr: number;
  gstPct: number;
  installments: { label: string; pct: number }[];
};

export type StudioPackage = {
  id: string;
  name: string;
  blurb: string;
  days: number;
  priceInr: number;
  includes: string[];
};

export type DateStatus = {
  date: string;
  status: "free" | "peak" | "booked" | "held" | "past" | "invalid";
  label?: string;
};

export type QuoteLine = { label: string; amountInr: number };

export type Quote = {
  packageId: string;
  packageName: string;
  lines: QuoteLine[];
  subtotalInr: number;
  gstInr: number;
  totalInr: number;
  installments: { label: string; pct: number; amountInr: number }[];
  /** Every rupee figure the assistant may say. Used to catch invented prices. */
  allowedAmounts: number[];
};

export type FaqEntry = { id: string; question: string; answer: string; tags: string[] };

export type FollowUpStatus =
  | "none"
  | "checking"
  | "date_unavailable"
  | "awaiting_studio"
  | "quote_ready"
  | "reminded"
  | "accepted"
  | "declined"
  | "rejected_by_studio"
  | "expired"
  | "cancelled";

export type InquiryRecord = {
  id: string;
  studioId: string;
  workflowId: string | null;
  details: LeadDetails;
  quote: Quote | null;
  status: FollowUpStatus;
  holdExpiresAt: number | null;
  studioNote: string | null;
  createdAt: number;
  updatedAt: number;
};
