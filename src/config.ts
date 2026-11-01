import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import YAML from 'yaml';
import { cacheDir } from './paths.js';

export interface DomainRule { pattern: string; trust: number; label?: string }
export interface DictConfig { online: boolean; timeoutMs: number; cacheTtlMs: number }
export interface RankWeights { relevance: number; identity: number; availability: number; source: number; suitability: number }
export interface RankGates { identityFloor: number; relevanceFloor: number; cap: number; unavailableCap: number }
export interface ProfileCfg {
  maxQueries: number; deadlineMs: number; maxRequests: number;
  maxPagesPerProvider: number; expand: boolean; maxVerify: number;
}
export interface AppConfig {
  search: {
    profile: 'fast' | 'balanced' | 'exhaustive';
    minPoolEligible: number;
    expansion: { minNewRatio: number; maxDepth: number };
    concurrency: { providers: number; requestsPerProvider: number };
    profiles: Record<'fast' | 'balanced' | 'exhaustive', ProfileCfg>;
  };
  rank: { weights: RankWeights; gates: RankGates; match: { jwThreshold: number } };
  llm: { enabled: boolean; endpoint: string; model: string; shortlist: number; batchSize: number; timeoutMs: number };
  verify: { concurrency: number; probeCapBytes: number; downloadCapBytes: number; timeoutMs: number; cacheTtlMs: number };
  dict: DictConfig;
  reader: {
    theme?: string;
    columnWidth: number; searchProfileDefault: 'fast' | 'balanced' | 'exhaustive';
    ocrLanguage: string; ocrMaxPages: number; ocrTimeoutMs: number;
  };
  preferredLanguage?: string;
  preferredFormats?: string[];
  proxy?: string;
  domains: DomainRule[];
  urlPatterns: { label: string; pattern: string }[];
}

const defaultProfiles: Record<'fast' | 'balanced' | 'exhaustive', ProfileCfg> = {
  fast: { maxQueries: 5, deadlineMs: 10_000, maxRequests: 50, maxPagesPerProvider: 1, expand: false, maxVerify: 20 },
  balanced: { maxQueries: 15, deadlineMs: 30_000, maxRequests: 180, maxPagesPerProvider: 3, expand: true, maxVerify: 40 },
  exhaustive: { maxQueries: 40, deadlineMs: 150_000, maxRequests: 500, maxPagesPerProvider: 8, expand: true, maxVerify: 120 },
};

export const DEFAULT_CONFIG: AppConfig = {
  search: {
    profile: 'balanced',
    minPoolEligible: 25,
    expansion: { minNewRatio: 0.15, maxDepth: 2 },
    concurrency: { providers: 4, requestsPerProvider: 2 },
    profiles: defaultProfiles,
  },
  rank: {
    weights: { relevance: 0.30, identity: 0.30, availability: 0.25, source: 0.10, suitability: 0.05 },
    gates: { identityFloor: 0.35, relevanceFloor: 0.25, cap: 0.45, unavailableCap: 0.30 },
    match: { jwThreshold: 0.87 },
  },
  llm: { enabled: false, endpoint: 'https://api.openai.com/v1', model: 'gpt-4o-mini', shortlist: 25, batchSize: 8, timeoutMs: 30_000 },
  verify: { concurrency: 10, probeCapBytes: 1_500_000, downloadCapBytes: 80 * 1024_1024, timeoutMs: 7_000, cacheTtlMs: 168 * 3600_000 },
  dict: { online: true, timeoutMs: 6_000, cacheTtlMs: 30 * 24 * 3600_000 },
  reader: { columnWidth: 78, searchProfileDefault: 'balanced', ocrLanguage: 'eng', ocrMaxPages: 60, ocrTimeoutMs: 600_000 },
  domains: [],
  urlPatterns: [],
};

/** Known-trust baseline domains. sources.yaml overrides/extends these. */
const KNOWN_TRUST: Record<string, number> = {
  'openlibrary.org': 0.95, 'gutenberg.org': 0.95, 'archive.org': 0.9, 'wikisource.org': 0.85,
  'stdplans': 0, // placeholder never matched
};

function mergeInto(target: Record<string, any>, src: Record<string, any>): void {
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined) continue;
    if (typeof v === 'object' && v !== null && !Array.isArray(v) && typeof target[k] === 'object' && target[k] !== null && !Array.isArray(target[k])) {
      mergeInto(target[k], v);
    } else {
      target[k] = v;
    }
  }
}

export async function loadConfig(cwd: string = process.cwd()): Promise<AppConfig> {
  const cfg = structuredClone(DEFAULT_CONFIG) as Record<string, any>;
  // precedence: defaults → user-level (~/.config/bookfind) → project-local (cwd)
  const candidates = [
    path.join(os.homedir(), '.config', 'bookfind', 'sources.yaml'),
    path.join(cwd, 'bookfind.yaml'),
    path.join(cwd, 'sources.yaml'),
  ];
  for (const file of candidates) {
    try {
      const raw = await readFile(file, 'utf8');
      const doc = YAML.parse(raw);
      if (doc && typeof doc === 'object') mergeInto(cfg, doc);
    } catch {
      /* not present or unreadable — skip */
    }
  }
  return cfg as AppConfig;
}

export type TrustSource = 'config' | 'known' | 'web';
export function domainTrust(url: string, cfg: AppConfig): { trust: number; from: TrustSource; label?: string } {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return { trust: 0.2, from: 'web' };
  }
  let best: { trust: number; label?: string } | null = null;
  for (const d of cfg.domains) {
    const pat = d.pattern.replace(/^https?:\/\//, '').replace(/\*$/, '').replace(/\/+$/, '').toLowerCase();
    if (host === pat || host.endsWith('.' + pat) || host.includes(pat)) {
      if (!best || d.trust > best.trust) best = { trust: d.trust, label: d.label };
    }
  }
  if (best) return { trust: Math.min(1, best.trust), from: 'config', label: best.label };
  const known = KNOWN_TRUST[host];
  if (known !== undefined) return { trust: known, from: 'known' };
  return { trust: 0.5, from: 'web' };
}

export function configCacheRoot(): string {
  return cacheDir();
}
export function homeExpand(p: string): string {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}
