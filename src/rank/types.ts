import type { BookQuery, EditionKind } from '../normalize.js';
import type { AvailabilityRecord } from '../verify/types.js';
import type { ReasonCodeT } from './codes.js';

export interface SearchResult {
  title: string;
  url: string;
  source: string;
  authors?: string[];
  snippet?: string;
  isbn?: string[];
  providerId?: string;
  year?: number;
  language?: string;
  formats?: string[];
  providerMeta?: Record<string, unknown>;
}

export interface Scores {
  relevance: number;
  identity: number;
  availability: number;
  source: number;
  suitability: number;
  final: number;
}

export interface RankedResult {
  key: string;
  frames: SearchResult[];
  title: string;
  authors: string[];
  editionKind: EditionKind;
  availability?: AvailabilityRecord;
  scores: Scores;
  reasonCodes: ReasonCodeT[];
  eligible: boolean;
}

export type Intent = BookQuery['intent'];
