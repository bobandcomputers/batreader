import type { DictEntry, FarsiTranslation } from './types.js';

/**
 * Morphological normalization — candidate lemmas, ordered. Never a blind
 * suffix strip: every rule produces a *candidate*, and the dictionary lookup
 * decides which one actually exists.
 */

const IRREGULAR: Record<string, string[]> = {
  went: ['go'], gone: ['go'], goes: ['go'], going: ['go'],
  was: ['be'], were: ['be'], been: ['be'], being: ['be'], am: ['be'], is: ['be'], are: ['be'],
  had: ['have'], has: ['have'], having: ['have'],
  did: ['do'], does: ['do'], done: ['do'], doing: ['do'],
  made: ['make'], makes: ['make'], making: ['make'],
  said: ['say'], says: ['say'], saying: ['say'],
  got: ['get'], gotten: ['get'], gets: ['get'], getting: ['get'],
  took: ['take'], taken: ['take'], takes: ['take'], taking: ['take'],
  saw: ['see'], seen: ['see'], sees: ['see'], seeing: ['see'],
  came: ['come'], comes: ['come'], coming: ['come'],
  knew: ['know'], known: ['know'], knows: ['know'], knowing: ['know'],
  gave: ['give'], given: ['give'], gives: ['give'], giving: ['give'],
  found: ['find'], finds: ['find'], finding: ['find'],
  thought: ['think'], thinks: ['think'], thinking: ['think'],
  told: ['tell'], tells: ['tell'], telling: ['tell'],
  felt: ['feel'], feels: ['feel'], feeling: ['feel'],
  left: ['leave'], leaving: ['leave'],
  brought: ['bring'], brings: ['bring'], bringing: ['bring'],
  began: ['begin'], begun: ['begin'], begins: ['begin'], beginning: ['begin'],
  spoke: ['speak'], spoken: ['speak'], speaks: ['speak'], speaking: ['speak'],
  wrote: ['write'], written: ['write'], writes: ['write'], writing: ['write'],
  ran: ['run'], runs: ['run'], running: ['run'],
  sat: ['sit'], sits: ['sit'], sitting: ['sit'],
  stood: ['stand'], stands: ['stand'], standing: ['stand'],
  lost: ['lose'], loses: ['lose'], losing: ['lose'],
  kept: ['keep'], keeps: ['keep'], keeping: ['keep'],
  held: ['hold'], holds: ['hold'], holding: ['hold'],
  met: ['meet'], meets: ['meet'], meeting: ['meet'],
  paid: ['pay'], pays: ['pay'], paying: ['pay'],
  sent: ['send'], sends: ['send'], sending: ['send'],
  built: ['build'], builds: ['build'], building: ['build'],
  understood: ['understand'], understands: ['understand'], understanding: ['understand'],
  children: ['child'], men: ['man'], women: ['woman'], feet: ['foot'], teeth: ['tooth'],
  mice: ['mouse'], geese: ['goose'], lives: ['life'], knives: ['knife'], wives: ['wife'],
  wolves: ['wolf'], shelves: ['shelf'], leaves: ['leaf', 'leave'], loaves: ['loaf'],
  better: ['good', 'well'], best: ['good', 'well'], worse: ['bad'], worst: ['bad'],
  further: ['far'], furthest: ['far'],
  older: ['old'], eldest: ['old'], elder: ['old'],
};

/** Candidate lookup forms, best first: the original form is always included. */
export function lemmaCandidates(word: string): string[] {
  const w = word.toLowerCase();
  const out = [w];
  const push = (x: string): void => { if (x && !out.includes(x)) out.push(x); };

  for (const irr of IRREGULAR[w] ?? []) push(irr);

  // plural nouns
  if (w.endsWith('ies') && w.length > 4) push(w.slice(0, -3) + 'y');
  if (w.endsWith('ves') && w.length > 4) push(w.slice(0, -3) + 'f');
  if (w.endsWith('es') && w.length > 3) push(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) push(w.slice(0, -1));

  // verb/adjective forms
  if (w.endsWith('ing') && w.length > 5) {
    push(w.slice(0, -3));
    push(w.slice(0, -3) + 'e');            // making → make
    if (w.length > 6) push(w.slice(0, -4)); // running → run (doubling)
  }
  if (w.endsWith('ied') && w.length > 4) push(w.slice(0, -3) + 'y');
  if (w.endsWith('ed') && w.length > 4) {
    push(w.slice(0, -2));
    push(w.slice(0, -1));                  // hated → hate
    if (w.length > 5) push(w.slice(0, -3)); // stopped → stop (doubling)
  }
  if (w.endsWith('ly') && w.length > 5) {
    push(w.slice(0, -2));                  // quickly → quick
    push(w.slice(0, -3) + 'y');            // happily → happy
  }
  if (w.endsWith('er') && w.length > 4) push(w.slice(0, -2));
  if (w.endsWith('est') && w.length > 5) push(w.slice(0, -3));
  return out;
}

/** Strip surrounding punctuation for display→lookup; keeps inner apostrophes (don't → don't). */
export function cleanWordToken(raw: string): string {
  return raw.replace(/^[^\p{L}\p{N}'’-]+|[^\p{L}\p{N}'’-]+$/gu, '');
}

/** True when the token looks like a real word (letters only, not a number/URL). */
export function isLookupable(raw: string): boolean {
  const w = cleanWordToken(raw);
  return w.length >= 2 && /^\p{L}[\p{L}'’-]*$/u.test(w);
}

/** Form-only definitions also occur in old cache records and the offline seed.
 * Read the named word from the sense, since e.g. shelves can name shelf or shelve. */
function referencedWord(definition: string): string | undefined {
  const text = definition.trim().replace(/\s+/gu, ' ').replace(/^\([^)]*\)\s*/, '')
    .replace(/^(?:(?:the|an?|irregular|alternative|archaic|rare|nonstandard) )+/i, '');
  const form = /^(?:(?:past )?plural(?: form)?|past (?:tense|participle|form)|present participle|(?:first|second|third)-person singular(?: simple present(?: indicative)?)?|(?:simple )?past(?: tense)? and past participle|comparative|superlative|inflection) of /i;
  const prefix = text.match(form);
  if (!prefix) return undefined;
  return text.slice(prefix[0].length).match(/^[“‘"'«]?(\p{L}+(?:[-'’]\p{L}+)*)[”’"'»]?(?=$|\s*(?:[,.;:،](?:\s|$)|\())/u)?.[1];
}

/** Abadis uses e.g. «جمع واژه ی: shelf» both by itself and in other meanings. */
export function persianPlural(text: string): string | undefined {
  return text.match(/(?:^|[،,(\s])(?:صورت\s+)?جمعِ?\s+(?:(?:کلمه|واژه)(?:ٔ|[\s\u200c]*[یي])?\s*)?:?\s*[«“"']?([a-z]+(?:[-'’][a-z]+)*)\b/i)?.[1];
}

export interface WordLink { word: string; sense?: number }

/** Links without a sense apply to the entire lookup (lemma or Persian translation). */
export function wordLinks(word: string, entry?: DictEntry | null, farsi?: FarsiTranslation | null): WordLink[] {
  const headword = cleanWordToken(word).toLowerCase();
  const links: WordLink[] = [];
  const add = (target?: string, sense?: number) => {
    if (!target || target.length > 100 || cleanWordToken(target) !== target || !isLookupable(target) || target.toLowerCase() === headword) return;
    if (sense === undefined && links.some(link => link.word.toLowerCase() === target.toLowerCase())) return;
    links.push(sense === undefined ? { word: target } : { word: target, sense });
  };
  if (Array.isArray(entry?.senses)) entry.senses.forEach((sense, i) => {
    if (typeof sense.definition === 'string') add(referencedWord(sense.definition), i);
  });
  if (farsi) add(persianPlural(farsi.text) ?? persianPlural(farsi.others ?? '') ?? referencedWord(farsi.text));
  add(entry?.baseWord);
  add(entry?.lemma);
  return links;
}
