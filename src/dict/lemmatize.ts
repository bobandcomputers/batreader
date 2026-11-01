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
