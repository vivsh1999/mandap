/**
 * Funnel events written to Workers Analytics Engine. One row per event:
 *   blob1 = event, blob2 = studioId, blob3 = inquiryId, double1 = value (e.g. quote total)
 * Query across studios with the Analytics Engine SQL API, e.g.
 *   SELECT blob1 AS event, count() AS n FROM mandap_funnel
 *   WHERE timestamp > NOW() - INTERVAL '7' DAY GROUP BY event
 */
export type FunnelEvent =
  | "chat_started"
  | "details_complete"
  | "confirmed"
  | "date_unavailable"
  | "studio_approved"
  | "studio_rejected"
  | "reminder_sent"
  | "accepted"
  | "declined"
  | "expired"
  | "guard_tripped"
  | "photo_tagged"
  | "voice_note";

export function track(
  env: { FUNNEL?: AnalyticsEngineDataset },
  event: FunnelEvent,
  studioId: string,
  inquiryId: string,
  value = 0
): void {
  try {
    env.FUNNEL?.writeDataPoint({ blobs: [event, studioId, inquiryId], doubles: [value], indexes: [studioId] });
  } catch (err) {
    // Metrics must never break a conversation.
    console.warn("analytics write failed", err);
  }
}
