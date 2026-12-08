/**
 * The seam between the assistant and a studio's data. The demo implementation is the
 * StudioAgent Durable Object with seed data. A real studio platform (for example one that
 * already runs an MCP server for its studios) implements the same calls; see README.
 *
 * The method names match the MCP tool names, so an MCP-backed adapter is a thin mapping.
 */
import type {
  DateStatus,
  FaqEntry,
  InquiryRecord,
  LeadDetails,
  Quote,
  StudioPackage,
  StudioProfile
} from "./types";

export interface StudioBackend {
  get_studio_profile(): Promise<StudioProfile>;
  list_packages(): Promise<StudioPackage[]>;
  check_dates(dates: string[]): Promise<DateStatus[]>;
  /** Holds every date for this inquiry until expiresAt. Fails if any date is taken or held by someone else. */
  hold_dates(
    inquiryId: string,
    dates: string[],
    expiresAt: number
  ): Promise<{ ok: true } | { ok: false; conflicts: string[] }>;
  release_holds(inquiryId: string): Promise<void>;
  create_inquiry(input: {
    inquiryId: string;
    workflowId: string;
    details: LeadDetails;
    quote: Quote;
    holdExpiresAt: number;
  }): Promise<void>;
  list_faq(): Promise<FaqEntry[]>;
}

export type { InquiryRecord };
