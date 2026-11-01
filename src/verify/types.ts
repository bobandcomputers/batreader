/** Availability verification types — status ≠ formats ≠ legal access info, by construction. */

export type AvailabilityStatus =
  | 'FULL_TEXT' | 'DIRECT_DOWNLOAD' | 'ONLINE_READER' | 'PARTIAL_PREVIEW'
  | 'RESTRICTED' | 'UNAVAILABLE' | 'UNVERIFIED';

export type AccessMethod =
  | { kind: 'IN_APP_READABLE'; format: string; note?: string }
  | { kind: 'DIRECT_DOWNLOAD'; format: string; note?: string }
  | { kind: 'EXTERNAL_READER'; format?: string; note?: string }
  | { kind: 'GATED'; note?: string };

export type ContentKind = 'full_book' | 'partial' | 'metadata_only' | 'other_link' | 'unknown';
export type Confidence = 'verified' | 'partial' | 'could_not_verify';

export interface AvailabilityRecord {
  status: AvailabilityStatus;
  accessMethods: AccessMethod[];
  formats: string[];
  contentKind: ContentKind;
  checkedAt: number;
  confidence: Confidence;
  evidence: string[];
  canonicalUrl: string;
}

export interface VerifyOptions {
  probeCapBytes: number;
  downloadCapBytes: number;
  timeoutMs: number;
  cacheTtlMs: number;
}

export const AVAIL_DIM: Record<AvailabilityStatus, number> = {
  FULL_TEXT: 1.0,
  DIRECT_DOWNLOAD: 0.95,
  ONLINE_READER: 0.75,
  PARTIAL_PREVIEW: 0.3,
  RESTRICTED: 0.05,
  UNAVAILABLE: 0.0,
  UNVERIFIED: 0.35,
};
export const CONF_DIM: Record<Confidence, number> = { verified: 1, partial: 0.85, could_not_verify: 0.6 };
