/**
 * Context-aware sense analysis — optional, LLM-backed (cfg.llm +
 * configured API key environment variable). The model
 * receives ONLY the word, its sentence, and dictionary senses; output is
 * strictly validated and always labeled AI-generated. Failures fall back to
 * plain dictionary content, never block it. Results are cached per
 * (lemma, sentence, model) — different sentence = different entry.
 */

import { createHash } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { cacheDir, ensureDir } from '../paths.js';
import type { AppConfig } from '../config.js';
import type { DictEntry, ContextAnalysis } from './types.js';

const PROMPT_VERSION = 'ctx-2';

export interface ContextResult {
  analysis: ContextAnalysis | null;
  unavailable?: string;   // why there is no analysis (disabled, offline, bad output…)
}

export async function explainInContext(word: string, entry: DictEntry | null, sentence: string, cfg: AppConfig): Promise<ContextResult> {
  const key = process.env[cfg.llm.apiKeyEnv || 'OPENAI_API_KEY'];
  if (!cfg.llm.enabled || !key) return { analysis: null, unavailable: `Explanations are off or ${cfg.llm.apiKeyEnv || 'OPENAI_API_KEY'} is unset. Run batreader config.` };

  // context cache: same word in a different sentence never reuses an answer
  const cacheKey = createHash('sha1').update(`${entry?.lemma ?? word}|${sentence}|${cfg.llm.endpoint}|${cfg.llm.model}|${PROMPT_VERSION}`).digest('hex');
  const cached = await readCtxCache(cacheKey);
  if (cached) return { analysis: cached };

  try {
    const analysis = await queryLlm(word, entry, sentence, cfg, key);
    if (!analysis) return { analysis: null, unavailable: 'No explanation available for this sentence.' };
    await writeCtxCache(cacheKey, analysis);
    return { analysis };
  } catch (e) {
    return { analysis: null, unavailable: `LLM unavailable: ${e instanceof Error ? e.message.slice(0, 80) : 'error'}` };
  }
}

async function queryLlm(word: string, entry: DictEntry | null, sentence: string, cfg: AppConfig, key: string): Promise<ContextAnalysis | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), cfg.llm.timeoutMs);
  try {
    const res = await fetch(`${cfg.llm.endpoint.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: cfg.llm.model,
        messages: [
          { role: 'system', content: 'You are a careful English reading assistant. Prioritize the supplied dictionary evidence and the actual sentence. Never invent authoritative definitions. Output strict JSON only.' },
          { role: 'user', content: buildPrompt(word, entry, sentence) },
        ],
        temperature: 0,
        max_tokens: 600,
      }),
      signal: ac.signal,
    });
    if (!res.ok) throw new Error(`llm http ${res.status}`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return parseAnalysis(data.choices?.[0]?.message?.content ?? '', word, sentence, cfg.llm.model);
  } finally {
    clearTimeout(timer);
  }
}

export function buildPrompt(word: string, entry: DictEntry | null, sentence: string): string {
  return JSON.stringify({
    task: 'Identify which dictionary sense fits this word in this sentence, and explain why in plain English.',
    word,
    sentence: sentence.slice(0, 400),
    dictionary_senses: entry ? entry.senses.map((s, i) => ({ index: i, pos: s.pos ?? '?', definition: s.definition })) : 'none available',
    answer_schema: {
      senseIndex: 'integer index into dictionary_senses, or -1 if none truly fits',
      explanation: '1-2 sentences: why this meaning fits here',
      paraphrase: 'the sentence meaning restated in plain English, max 30 words',
      examples: 'exactly 3 short, natural example sentences using the word in the same sense it has in the supplied sentence; vary the situation and do not add unsupported factual claims',
      idiom: 'idiom/phrasal/figurative note, or empty string',
      ambiguous: 'true when more than one reading is plausible',
    },
  });
}

export function parseAnalysis(content: string, word: string, sentence: string, model: string): ContextAnalysis | null {
  let text = content.trim();
  const m = text.match(/\{[\s\S]*\}/);
  if (m) text = m[0];
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const explanation = typeof obj.explanation === 'string' ? obj.explanation.trim().slice(0, 400) : '';
  if (!explanation) return null;
  const examples = Array.isArray(obj.examples)
    ? obj.examples.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).slice(0, 3).map(value => value.trim().slice(0, 200))
    : [];
  if (examples.length !== 3) return null;
  const idx = Number(obj.senseIndex);
  return {
    lemma: word,
    sentence: sentence.slice(0, 400),
    senseIndex: Number.isInteger(idx) && idx >= 0 ? idx : null,
    explanation,
    paraphrase: typeof obj.paraphrase === 'string' && obj.paraphrase.trim() ? obj.paraphrase.trim().slice(0, 240) : undefined,
    examples,
    idiom: typeof obj.idiom === 'string' && obj.idiom.trim() ? obj.idiom.trim().slice(0, 200) : undefined,
    ambiguous: obj.ambiguous === true,
    model,
    generatedAt: Date.now(),
    aiGenerated: true,
  };
}

/* ---- context cache (persistent, keyed by word+sentence+model) ---- */

function fileFor(key: string): string {
  return path.join(cacheDir(), 'dict', 'ctx', `${key}.json`);
}

async function readCtxCache(key: string): Promise<ContextAnalysis | null> {
  try {
    const a = JSON.parse(await readFile(fileFor(key), 'utf8')) as ContextAnalysis;
    return a?.explanation ? a : null;
  } catch {
    return null;
  }
}

async function writeCtxCache(key: string, analysis: ContextAnalysis): Promise<void> {
  try {
    await ensureDir(path.dirname(fileFor(key)));
    const tmp = `${fileFor(key)}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, JSON.stringify(analysis), 'utf8');
    await rename(tmp, fileFor(key));
  } catch { /* best-effort */ }
}
