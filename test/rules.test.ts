import { describe, expect, it } from "vitest";
import { DEMO_BOOKED, DEMO_PACKAGES, DEMO_PEAK, DEMO_PROFILE } from "../src/studio/demo";
import {
  buildQuote,
  dateStatuses,
  formatInr,
  mentionedAmounts,
  mergeDetails,
  missingFields,
  parseIndianAmount,
  recommendPackage,
  sanitizeDetails,
  shootDays,
  todayIso,
  unsupportedAmounts
} from "../src/studio/rules";
import { emptyDetails, type LeadDetails } from "../src/studio/types";

const profile = { id: "demo", ...DEMO_PROFILE };

const full: LeadDetails = {
  coupleNames: "Aisha and Kabir",
  email: "aisha@example.com",
  city: "Udaipur",
  events: [
    { name: "mehendi", date: "2027-02-09" },
    { name: "sangeet", date: "2027-02-09" },
    { name: "wedding", date: "2027-02-10" }
  ],
  guests: 250,
  budgetInr: 400000,
  styles: []
};

describe("parseIndianAmount", () => {
  it.each([
    ["3.5 lakh", 350000],
    ["2L", 200000],
    ["₹4,50,000", 450000],
    ["1.2 cr", 12000000],
    ["90k", 90000],
    ["Rs. 75000", 75000]
  ])("%s -> %d", (input, expected) => {
    expect(parseIndianAmount(input)).toBe(expected);
  });
  it("rejects text", () => expect(parseIndianAmount("around five")).toBeNull());
});

describe("sanitizeDetails", () => {
  it("keeps valid fields and drops bad ones without losing the rest", () => {
    const out = sanitizeDetails({
      coupleNames: "Aisha and Kabir",
      email: "not-an-email",
      guests: "250",
      budgetInr: "4 lakh",
      events: [{ name: "Mehndi", date: "2027-02-09" }, { name: "shaadi" }, { name: "party" }],
      styles: ["Candid", "moody"],
      unknownField: "x"
    });
    expect(out).toEqual({
      coupleNames: "Aisha and Kabir",
      guests: 250,
      budgetInr: 400000,
      events: [{ name: "mehendi", date: "2027-02-09" }, { name: "wedding" }],
      styles: ["candid"]
    });
  });
  it("handles junk input", () => {
    expect(sanitizeDetails(null)).toEqual({});
    expect(sanitizeDetails("text")).toEqual({});
  });
});

describe("mergeDetails", () => {
  it("fills a date for an event mentioned earlier and keeps event order", () => {
    const a = mergeDetails(emptyDetails(), { events: [{ name: "wedding" }, { name: "haldi" }] });
    const b = mergeDetails(a, { events: [{ name: "wedding", date: "2027-02-10" }], city: "Jaipur" });
    expect(b.events).toEqual([{ name: "haldi" }, { name: "wedding", date: "2027-02-10" }]);
    expect(b.city).toBe("Jaipur");
  });
  it("does not erase a date when the event is mentioned again without one", () => {
    const a = mergeDetails(emptyDetails(), { events: [{ name: "wedding", date: "2027-02-10" }] });
    const b = mergeDetails(a, { events: [{ name: "wedding" }] });
    expect(b.events[0].date).toBe("2027-02-10");
  });
});

describe("missingFields", () => {
  it("lists everything for an empty lead", () => {
    expect(missingFields(emptyDetails())).toEqual(["coupleNames", "contact", "city", "events", "guests"]);
  });
  it("asks for dates when events have none", () => {
    expect(missingFields({ ...full, events: [{ name: "wedding" }] })).toEqual(["eventDates"]);
  });
  it("is empty for a complete lead", () => expect(missingFields(full)).toEqual([]));
});

describe("dateStatuses", () => {
  const cal = { booked: DEMO_BOOKED, peak: DEMO_PEAK, held: ["2027-03-05"] };
  it("classifies each date", () => {
    expect(
      dateStatuses(["2027-02-14", "2027-02-10", "2027-03-05", "2027-03-06", "2026-01-01", "2027-02-30"], cal, "2026-12-08")
    ).toEqual([
      { date: "2027-02-14", status: "booked" },
      { date: "2027-02-10", status: "peak", label: "High-demand wedding date" },
      { date: "2027-03-05", status: "held" },
      { date: "2027-03-06", status: "free" },
      { date: "2026-01-01", status: "past" },
      { date: "2027-02-30", status: "invalid" }
    ]);
  });
});

describe("packages and quotes", () => {
  it("counts one shoot day per distinct date", () => expect(shootDays(full)).toBe(2));
  it("counts each undated event as a day until dates arrive", () => {
    expect(shootDays({ ...full, events: [{ name: "haldi" }, { name: "wedding" }, { name: "reception" }] })).toBe(3);
    expect(shootDays({ ...full, events: [{ name: "haldi", date: "2027-02-09" }, { name: "wedding" }] })).toBe(2);
  });
  it("recommends the smallest package covering the days and flags budget", () => {
    const rec = recommendPackage(full, DEMO_PACKAGES);
    expect(rec?.pkg.id).toBe("classic");
    expect(rec?.overBudget).toBe(false);
    const tight = recommendPackage({ ...full, budgetInr: 200000 }, DEMO_PACKAGES);
    expect(tight?.overBudget).toBe(true);
  });
  it("uses the largest package and charges extra days beyond it", () => {
    const many: LeadDetails = {
      ...full,
      events: ["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05"].map((date, i) => ({
        name: (["haldi", "mehendi", "sangeet", "wedding", "reception"] as const)[i],
        date
      }))
    };
    const rec = recommendPackage(many, DEMO_PACKAGES)!;
    expect(rec.pkg.id).toBe("royal");
    const q = buildQuote(many, rec.pkg, profile);
    expect(q.lines.map((l) => l.label)).toContain("Extra shoot day × 1");
  });
  it("adds GST, travel for an outstation city and instalments that add up", () => {
    const q = buildQuote({ ...full, city: "Goa" }, DEMO_PACKAGES[1], profile);
    expect(q.subtotalInr).toBe(325000 + 60000);
    expect(q.gstInr).toBe(69300);
    expect(q.totalInr).toBe(454300);
    const sum = q.installments.reduce((s, i) => s + i.amountInr, 0);
    expect(Math.abs(sum - q.totalInr)).toBeLessThanOrEqual(2);
  });
  it("charges no travel inside the studio's cities", () => {
    const q = buildQuote(full, DEMO_PACKAGES[1], profile);
    expect(q.lines).toHaveLength(1);
  });
});

describe("price guard", () => {
  it("finds amounts in several spellings", () => {
    expect(mentionedAmounts("Classic is ₹3,25,000 or about 3.25 lakh; INR 90000 deposit")).toEqual([325000, 325000, 90000]);
  });
  it("flags amounts the code did not supply", () => {
    const q = buildQuote(full, DEMO_PACKAGES[1], profile);
    expect(unsupportedAmounts(`Total is ${formatInr(q.totalInr)}.`, q.allowedAmounts)).toEqual([]);
    expect(unsupportedAmounts("We can do it for Rs 2 lakh.", q.allowedAmounts)).toEqual([200000]);
  });
  it("formats rupees with Indian grouping", () => expect(formatInr(412500)).toBe("₹4,12,500"));
});

describe("todayIso", () => {
  it("uses Indian time", () => {
    expect(todayIso(new Date("2026-12-08T20:00:00Z"))).toBe("2026-12-09");
  });
});
