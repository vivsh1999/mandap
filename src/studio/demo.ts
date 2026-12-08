/**
 * Seed data for a made-up studio. Lantern Lane Studio is fictional: any resemblance to a
 * real business is accidental. Prices are whole rupees, like a real Indian studio's rate card.
 */
import type { FaqEntry, StudioPackage, StudioProfile } from "./types";

export const DEMO_PROFILE: Omit<StudioProfile, "id"> = {
  name: "Lantern Lane Studio",
  fictional: true,
  homeCity: "Jaipur",
  citiesServed: ["Jaipur", "Udaipur", "Jodhpur", "Pushkar", "Delhi", "Gurugram"],
  outstationFeeInr: 60_000,
  extraDayInr: 1_20_000,
  gstPct: 18,
  installments: [
    { label: "To book the date", pct: 30 },
    { label: "One week before the first event", pct: 50 },
    { label: "On delivery of the album", pct: 20 }
  ]
};

export const DEMO_PACKAGES: StudioPackage[] = [
  {
    id: "intimate",
    name: "Intimate",
    blurb: "One day, one photographer and one filmmaker. Good for a court or temple wedding with a small dinner.",
    days: 1,
    priceInr: 1_50_000,
    includes: ["400 edited photos", "5 minute highlight film", "Online gallery for 1 year"]
  },
  {
    id: "classic",
    name: "Classic",
    blurb: "Two days, two photographers and one filmmaker. Covers the main ceremonies.",
    days: 2,
    priceInr: 3_25_000,
    includes: ["900 edited photos", "8 minute highlight film", "40 page album", "Online gallery for 2 years"]
  },
  {
    id: "grand",
    name: "Grand",
    blurb: "Three days, a team of five with drone. Haldi to reception.",
    days: 3,
    priceInr: 5_50_000,
    includes: [
      "1,500 edited photos",
      "Highlight film and full ceremony films",
      "Two 60 page albums",
      "Drone coverage",
      "Online gallery with face search for 3 years"
    ]
  },
  {
    id: "royal",
    name: "Royal",
    blurb: "Four days, a team of seven, same-day edit at the reception.",
    days: 4,
    priceInr: 7_50_000,
    includes: [
      "2,000+ edited photos",
      "Same-day edit film shown at the reception",
      "Documentary film",
      "Three albums",
      "Drone coverage",
      "Online gallery with face search for 5 years"
    ]
  }
];

/** Dates the studio has already confirmed for other couples. */
export const DEMO_BOOKED: string[] = [
  "2026-12-12",
  "2027-01-22",
  "2027-02-14",
  "2027-02-19",
  "2027-11-20",
  "2027-12-03"
];

/** Dates many couples ask for. Still free, but they go fast, so the studio wants to know early. */
export const DEMO_PEAK: { date: string; label: string }[] = [
  { date: "2027-01-24", label: "High-demand wedding date" },
  { date: "2027-02-10", label: "High-demand wedding date" },
  { date: "2027-02-21", label: "High-demand wedding date" },
  { date: "2027-11-26", label: "High-demand wedding date" },
  { date: "2027-12-11", label: "High-demand wedding date" }
];

export const DEMO_FAQ: FaqEntry[] = [
  {
    id: "delivery-time",
    question: "How long until we get our photos and films?",
    answer:
      "A preview of 50 photos arrives within 72 hours of the wedding. The full edited gallery takes 4 to 6 weeks, films 8 to 10 weeks and albums about 3 weeks after you pick the photos.",
    tags: ["delivery", "timeline", "photos", "film"]
  },
  {
    id: "travel",
    question: "Do you travel for destination weddings?",
    answer:
      "Yes. Jaipur, Udaipur, Jodhpur, Pushkar, Delhi and Gurugram are covered at no extra charge. Anywhere else in India adds a flat travel and stay charge that is shown on your quote. Weddings abroad are quoted separately.",
    tags: ["travel", "destination", "outstation"]
  },
  {
    id: "booking",
    question: "How do we book a date?",
    answer:
      "Confirm your details in this chat. The studio holds your date for a short time and sends an approved quote. The date is booked once the first instalment (30% of the total) is paid.",
    tags: ["booking", "hold", "payment", "advance"]
  },
  {
    id: "cancellation",
    question: "What is your cancellation policy?",
    answer:
      "Cancel more than 90 days before the first event and the studio returns everything except 10%. Between 30 and 90 days it keeps the booking instalment. Within 30 days it keeps 80%. A change of date is free once if the new date is open.",
    tags: ["cancellation", "refund", "policy", "reschedule"]
  },
  {
    id: "raw-files",
    question: "Do you give raw files?",
    answer:
      "Raw files are not included, but every edited photo comes in full resolution. If you need raws for a specific reason, ask and the studio will tell you the cost.",
    tags: ["raw", "files", "deliverables"]
  },
  {
    id: "team",
    question: "Who will shoot our wedding?",
    answer:
      "The team size depends on the package: two people for Intimate, three for Classic, five for Grand and seven for Royal. You meet your lead photographer on a video call before the wedding.",
    tags: ["team", "photographer", "crew"]
  },
  {
    id: "style",
    question: "What is your style?",
    answer:
      "Mostly candid and documentary, with a set of traditional family portraits at every event. Share a few photos you like in this chat and the assistant will note the style for the team.",
    tags: ["style", "candid", "traditional"]
  },
  {
    id: "pre-wedding",
    question: "Do you do pre-wedding shoots?",
    answer:
      "Yes, as a half-day shoot in or near the studio's cities. It can be added to any package; the studio prices it on the quote.",
    tags: ["pre-wedding", "shoot", "add-on"]
  },
  {
    id: "album",
    question: "What kind of albums do you make?",
    answer:
      "Lay-flat albums with archival paper, 40 pages for Classic and 60 pages for Grand and Royal. You choose the photos from your online gallery and approve the design before printing.",
    tags: ["album", "print"]
  },
  {
    id: "gallery",
    question: "How do guests get their photos?",
    answer:
      "Every package includes an online gallery. Grand and Royal add face search, so a guest takes a selfie and sees only the photos they appear in.",
    tags: ["gallery", "guests", "face search", "sharing"]
  },
  {
    id: "gst",
    question: "Are your prices inclusive of GST?",
    answer: "Package prices are before GST. 18% GST is added on the quote.",
    tags: ["gst", "tax", "price"]
  },
  {
    id: "drone",
    question: "Can you fly a drone at our venue?",
    answer:
      "Drone coverage is part of Grand and Royal. It depends on the venue's permission and local rules; the team checks this with the venue before the wedding.",
    tags: ["drone", "aerial", "venue"]
  },
  {
    id: "food-stay",
    question: "Do we need to arrange food and stay for the team?",
    answer:
      "For weddings in the studio's cities, only meals during the events. For other cities the travel and stay charge covers everything.",
    tags: ["food", "stay", "logistics"]
  },
  {
    id: "same-day-edit",
    question: "What is a same-day edit?",
    answer:
      "A short film of the day's highlights, edited during the event and shown at the reception. It is part of the Royal package.",
    tags: ["same-day edit", "film", "reception"]
  }
];
