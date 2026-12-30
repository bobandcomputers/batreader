import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import YAML from 'yaml';
import { DEFAULT_CONFIG, userConfigPath } from './config.js';
import { ensureDir } from './paths.js';
import { loadPrefs, savePrefs } from './reader/prefs.js';
import { DEFAULT_THEME_NAME, themeNamesGrouped } from './ui/theme.js';

async function readUserFile(file: string): Promise<string> {
  try { return await readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

/** Edit the user file in place, preserving comments and advanced settings.
 * Project overrides must never become account-wide defaults. */
export async function configure(): Promise<void> {
  const file = userConfigPath();
  const [original, prefs] = await Promise.all([readUserFile(file), loadPrefs()]);
  const doc = YAML.parseDocument(original);
  if (doc.errors.length || (doc.contents && !YAML.isMap(doc.contents)) ||
      ['dict', 'llm'].some(k => doc.has(k) && !YAML.isMap(doc.get(k, true)))) {
    throw new Error(`Cannot edit ${file}. Check the YAML and the dict and llm sections. No changes saved.`);
  }
  const current = (group: string, key: string, fallback: boolean) => {
    const value = doc.getIn([group, key]);
    return typeof value === 'boolean' ? value : fallback;
  };
  const themes = themeNamesGrouped().ordered;
  const theme = prefs.theme ?? String(doc.getIn(['reader', 'theme']) ?? '');
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== 'dumb');
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  const cancel = Symbol('cancel');
  rl.on('SIGINT', () => rl.close());

  async function ask<T>(label: string, hint: string, fallback: T, parse: (s: string) => T | undefined): Promise<T> {
    for (;;) {
      rl.setPrompt(`${label} [${hint}]: `);
      rl.prompt();
      const line = await lines.next();
      if (!process.stdin.isTTY) console.log();
      if (line.done || /^q(?:uit)?$/i.test(line.value.trim())) throw cancel;
      const answer = line.value.trim();
      if (!answer) return fallback;
      const parsed = parse(answer);
      if (parsed !== undefined) return parsed;
      console.log('Invalid choice. Try again or press Enter to keep the default.');
    }
  }
  const yes = (label: string, value: boolean) => ask(label, value ? 'Y/n' : 'y/N', value, s =>
    /^(y|yes)$/i.test(s) ? true : /^(n|no)$/i.test(s) ? false : undefined);
  const speed = (label: string, min: number, max: number, value: number) =>
    ask(`${label} (${min}–${max})`, String(value), value, s => /^\d+$/.test(s) && +s >= min && +s <= max ? +s : undefined);

  try {
    console.log('batreader configuration\nEnter keeps the value in brackets. Type q to cancel.');
    if (existsSync('batreader.yaml')) console.log('This folder has a batreader.yaml that can override your user configuration.');
    console.log(`\nReading\n${themes.map((name, i) => `${i + 1}. ${name}`).join('   ')}`);
    const initial = themes.includes(theme) ? theme : DEFAULT_THEME_NAME;
    const selected = await ask('Theme name or number', initial, initial, s =>
      /^\d+$/.test(s) ? themes[+s - 1] : themes.find(t => t === s.toLowerCase()));
    const mouse = await yes('Enable mouse clicks and scrolling in the terminal?', prefs.mouse ?? true);
    const wpm = await speed('Single-word reading, words per minute', 100, 1200, prefs.wpm ?? 400);
    const scrollLps = await speed('Auto-scroll, lines per second', 2, 20, prefs.scrollLps ?? 6);

    console.log('\nWord lookup');
    const online = await yes('Allow online English definitions and pronunciation downloads?', current('dict', 'online', DEFAULT_CONFIG.dict.online));
    const audio = await yes(`Enable Listen for recorded pronunciations${online ? '' : ' (cached only)'}?`, current('dict', 'audio', true));
    const farsi = await yes('Look up Persian translations separately on abadis.ir?', prefs.farsi ?? current('dict', 'farsi', DEFAULT_CONFIG.dict.farsi));
    const enabled = await yes('Enable AI explanations? Explain sends the word, definitions and sentence to your provider.', current('llm', 'enabled', false));
    if (enabled) {
      const endpoint = String(doc.getIn(['llm', 'endpoint']) ?? DEFAULT_CONFIG.llm.endpoint);
      doc.setIn(['llm', 'endpoint'], await ask('OpenAI-compatible API base URL', endpoint, endpoint, s => {
        try { const url = new URL(s); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? s.replace(/\/$/, '') : undefined; }
        catch { return undefined; }
      }));
      const model = String(doc.getIn(['llm', 'model']) ?? DEFAULT_CONFIG.llm.model);
      doc.setIn(['llm', 'model'], await ask('Model name', model, model, s => /^[\w./:-]{1,120}$/.test(s) ? s : undefined));
      const apiKeyEnv = String(doc.getIn(['llm', 'apiKeyEnv']) ?? DEFAULT_CONFIG.llm.apiKeyEnv);
      doc.setIn(['llm', 'apiKeyEnv'], await ask('Environment variable containing the API key', apiKeyEnv, apiKeyEnv, s => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : undefined));
      console.log(`Set ${String(doc.getIn(['llm', 'apiKeyEnv']))} in your environment to use explanations.`);
    }
    const on = (value: boolean) => value ? 'on' : 'off';
    console.log(`\n${selected} · mouse ${on(mouse)} · ${wpm} words/min · ${scrollLps} lines/s`);
    console.log(`Online English ${on(online)} · Listen ${on(audio)} · Persian ${on(farsi)} · AI ${on(enabled)}`);
    if (!await yes('Save these settings?', false)) throw cancel;

    doc.setIn(['dict', 'online'], online);
    doc.setIn(['dict', 'audio'], audio);
    doc.setIn(['llm', 'enabled'], enabled);
    await ensureDir(path.dirname(file));
    if (await readUserFile(file) !== original) throw new Error(`${file} changed during setup. Run batreader config again.`);
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, doc.toString(), { mode: 0o600 });
      await rename(tmp, file);
    } finally { await rm(tmp, { force: true }); }
    await savePrefs({ theme: selected, mouse, wpm, scrollLps, farsi });
    console.log(`Saved reader preferences and ${file}.`);
  } catch (error) {
    if (error !== cancel) throw error;
    console.log('\nCancelled. No changes saved.');
  } finally { rl.close(); }
}
