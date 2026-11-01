/**
 * Optional LLM re-rank — Stage D. Disabled by default; falls back to baseline on
 * any failure. Model output is untrusted: IDs validated, scores clamped, and
 * verified availability/source dims are NEVER overridable.
 */

import type { AppConfig } from '../config.js';
import type { RankedResult } from './types.js';
import { ReasonCodeT } from './codes.js';

export interface LlmResult {
  adjusted: RankedResult[];
  used: boolean;
  error?: string;
}

interface LlmVerdict { id: string; relevance: number; identity: number; reason?: string }

export async function llmRerank(ranked: RankedResult[], q: { title?: string; authors?: string[] }, cfg: AppConfig, extraDeps?: { apiKey?: string }): Promise<LlmResult> {
  const key = extraDeps?.apiKey ?? process.env.OPENAI_API_KEY;
  if (!cfg.llm.enabled || !cfg.llm.endpoint || !key) {
    return { adjusted: ranked, used: false, error: undefined };
  }
  const shortlist = ranked.filter((r) => r.eligible).slice(0, cfg.llm.shortlist);
  if (shortlist.length < 2) return { adjusted: ranked, used: false };

  try {
    const verdicts = await queryLlm(shortlist, q, cfg, key);
    const byId = new Map(shortlist.map((r, i) => [String(i), r]));
    const adjustments = new Map<string, LlmVerdict>();
    for (const v of verdicts) {
      if (!byId.has(v.id)) continue;               // unknown id → dropped silently
      adjustments.set(v.id, {
        id: v.id,
        relevance: clamp01(v.relevance / 10),
        identity: clamp01(v.identity / 10),
      });
    }
    const w = cfg.rank.weights;
    const adjusted = shortlist.map((r, i) => {
      const v = adjustments.get(String(i));
      if (!v) return r;
      const s = { ...r.scores };
      s.relevance = clamp01(0.6 * s.relevance + 0.4 * v.relevance);
      s.identity = clamp01(0.6 * s.identity + 0.4 * v.identity);
      s.final = w.relevance * s.relevance + w.identity * s.identity + w.availability * s.availability + w.source * s.source + w.suitability * s.suitability;
      const codes: ReasonCodeT[] = [...new Set([...r.reasonCodes, 'LLM_ADJUSTED'])] as ReasonCodeT[];
      return { ...r, scores: s, reasonCodes: codes };
    });
    const merged = ranked.filter((r) => !shortlist.includes(r)).concat(adjusted);
    return { adjusted: merged, used: true };
  } catch (e) {
    return { adjusted: ranked, used: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function queryLlm(shortlist: RankedResult[], q: { title?: string; authors?: string[] }, cfg: AppConfig, key: string): Promise<LlmVerdict[]> {
  const batches = chunk(shortlist, cfg.llm.batchSize);
  const all: LlmVerdict[] = [];
  for (const batch of batches) {
    const prompt = buildPrompt(batch, q);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), cfg.llm.timeoutMs);
    try {
      const res = await fetch(`${cfg.llm.endpoint.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: cfg.llm.model,
          messages: [
            { role: 'system', content: 'You are a bibliographic relevance assessor for a terminal book finder. Output strict JSON only.' },
            { role: 'user', content: prompt },
          ],
          temperature: 0,
          max_tokens: 64 * batch.length + 128,
        }),
        signal: ac.signal,
      });
      if (!res.ok) throw new Error(`llm http ${res.status}`);
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const content = data.choices?.[0]?.message?.content ?? '';
      const parsed = parseVerdicts(content);
      all.push(...parsed);
    } finally {
      clearTimeout(timer);
    }
  }
  return all;
}

export function buildPrompt(batch: RankedResult[], q: { title?: string; authors?: string[] }): string {
  const candidates = batch.map((r, i) => ({
    id: String(i),
    title: r.title,
    authors: r.authors,
    edition: r.editionKind,
    availability: r.availability?.status ?? 'UNVERIFIED',
  }));
  return JSON.stringify({
    task: 'Score each candidate: how likely this resource actually provides the requested book (not merely mentions it).',
    query: { title: q.title, authors: q.authors },
    candidates,
    answer_schema: { answers: [{ id: 'string from candidates', relevance: '0-10', identity: '0-10', reason: 'max 8 words' }] },
  });
}

export function parseVerdicts(content: string): LlmVerdict[] {
  let text = content.trim();
  const m = text.match(/\{[\s\S]*\}/);
  if (m) text = m[0];
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return [];
  }
  const answers = (obj as { answers?: unknown })?.answers;
  if (!Array.isArray(answers)) return [];
  const out: LlmVerdict[] = [];
  for (const a of answers) {
    const o = a as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id : '';
    const rel = Number(o.relevance), idn = Number(o.identity);
    if (!id || !Number.isFinite(rel) || !Number.isFinite(idn)) continue;
    out.push({ id, relevance: rel, identity: idn });
  }
  return out;
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
