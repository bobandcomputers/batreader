import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import YAML from 'yaml';

export interface DictConfig { online: boolean; farsi: boolean; audio?: boolean; timeoutMs: number; cacheTtlMs: number }
export interface LlmConfig { enabled: boolean; endpoint: string; model: string; apiKeyEnv: string; timeoutMs: number }
export interface AppConfig {
  dict: DictConfig;
  // word-sense-in-context analysis (reader feature; off by default)
  llm: LlmConfig;
  reader: {
    theme?: string;
    columnWidth: number;
    ocrLanguage: string; ocrMaxPages: number; ocrTimeoutMs: number;
  };
  preferredLanguage?: string;
}

export const DEFAULT_CONFIG: AppConfig = {
  dict: { online: true, farsi: false, audio: true, timeoutMs: 6_000, cacheTtlMs: 30 * 24 * 3600_000 },
  llm: { enabled: false, endpoint: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKeyEnv: 'OPENAI_API_KEY', timeoutMs: 20_000 },
  reader: { columnWidth: 78, ocrLanguage: 'eng', ocrMaxPages: 60, ocrTimeoutMs: 600_000 },
};

function mergeInto(target: Record<string, any>, src: Record<string, any>): void {
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined) continue;
    if (typeof v === 'object' && v !== null && !Array.isArray(v) && typeof target[k] === 'object' && target[k] !== null) {
      mergeInto(target[k], v);
    } else {
      target[k] = v;
    }
  }
}

export function userConfigPath(): string {
  return path.join(os.homedir(), '.config', 'batreader', 'config.yaml');
}

export async function loadConfig(cwd: string = process.cwd()): Promise<AppConfig> {
  const cfg = structuredClone(DEFAULT_CONFIG) as Record<string, any>;
  // precedence: defaults → user-level (~/.config/batreader) → project-local (cwd)
  const candidates = [
    userConfigPath(),
    path.join(cwd, 'batreader.yaml'),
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
