/**
 * Built-in offline seed dictionary — a compact high-frequency English dataset
 * (function words, core verbs, common phrasal verbs) so lookup works before
 * anything is cached or downloaded. Definitions are original, plain-English
 * paraphrases; source is always labeled 'seed'.
 */

import type { DictEntry } from './types.js';

interface SeedWord { p?: string; s: SeedSeed[]; lemma?: string }
type SeedSeed = [pos: string, def: string];

const RAW: Record<string, SeedWord> = {
  the: { s: [['article', 'used to point to a particular or known thing']] },
  a: { s: [['article', 'one of something; any single thing']] }, an: { s: [['article', 'one of something, used before a vowel sound']] },
  be: { s: [['verb', 'to exist or occur'], ['auxiliary verb', 'used with other verbs to form tenses']] }, am: { s: [['verb', 'first-person singular of “be”']] }, is: { s: [['verb', 'third-person singular of “be”']] }, are: { s: [['verb', 'plural or second-person form of “be”']] }, was: { s: [['verb', 'past form of “is/are”']] }, were: { s: [['verb', 'past plural form of “be”']] }, been: { s: [['verb', 'past participle of “be”']] },
  have: { p: 'hæv', s: [['verb', 'to own or possess'], ['verb', 'to experience or undergo']] }, has: { s: [['verb', 'third-person singular of “have”']] }, had: { s: [['verb', 'past tense of “have”']] },
  do: { s: [['verb', 'to perform an action'], ['auxiliary verb', 'used to form questions and negatives']] }, does: { s: [['verb', 'third-person singular of “do”']] }, did: { s: [['verb', 'past tense of “do”']] },
  go: { p: 'ɡoʊ', s: [['verb', 'to move or travel from one place to another']] }, goes: { s: [['verb', 'third-person singular of “go”']] }, going: { s: [['verb', 'present participle of “go”']] }, gone: { s: [['verb', 'past participle of “go”; no longer present']] },
  come: { s: [['verb', 'to move toward the speaker or a place']] }, came: { s: [['verb', 'past tense of “come”']] },
  get: { s: [['verb', 'to obtain or receive'], ['verb', 'to become']] }, got: { s: [['verb', 'past tense of “get”; obtained']] },
  make: { s: [['verb', 'to produce, construct, or cause to happen']] }, made: { s: [['verb', 'past tense of “make”']] },
  take: { s: [['verb', 'to grab, accept, or carry away'], ['verb', 'to require (time or effort)']] }, took: { s: [['verb', 'past tense of “take”']] }, taken: { s: [['verb', 'past participle of “take”']] },
  see: { s: [['verb', 'to notice with the eyes'], ['verb', 'to understand']] }, saw: { s: [['verb', 'past tense of “see”; cut with a saw'], ['noun', 'a tool with a toothed blade for cutting']] }, seen: { s: [['verb', 'past participle of “see”']] },
  know: { s: [['verb', 'to have information or understanding about something']] }, knew: { s: [['verb', 'past tense of “know”']] }, known: { s: [['verb', 'past participle of “know”; recognized or established']] },
  think: { s: [['verb', 'to use the mind; to have an opinion']] }, thought: { s: [['verb', 'past tense of “think”'], ['noun', 'an idea produced by thinking']] },
  say: { s: [['verb', 'to speak words']] }, said: { s: [['verb', 'past tense of “say”']] },
  tell: { s: [['verb', 'to inform someone; to narrate']] }, told: { s: [['verb', 'past tense of “tell”']] },
  give: { s: [['verb', 'to hand over or provide something to someone']] }, given: { s: [['verb', 'past participle of “give”']] },
  find: { s: [['verb', 'to discover something you were looking for']] }, found: { s: [['verb', 'past tense of “find”'], ['verb', 'to establish or start (an institution)']] },
  feel: { s: [['verb', 'to experience a sensation or emotion']] }, felt: { s: [['verb', 'past tense of “feel”']] },
  leave: { s: [['verb', 'to go away from'], ['verb', 'to let something stay behind']] }, left: { s: [['verb', 'past tense of “leave”'], ['adjective', 'on the side where the heart is; opposite of right']] },
  run: { p: 'rʌn', s: [['verb', 'to move quickly on foot'], ['verb', 'to operate or manage']] }, running: { s: [['verb', 'present participle of “run”']] },
  look: { s: [['verb', 'to direct your eyes toward something'], ['noun', 'an appearance']] }, looks: { s: [['verb', 'third-person singular of “look”; seems']] },
  turn: { s: [['verb', 'to rotate; to change direction or state']] },
  seem: { s: [['verb', 'to appear to be, based on evidence']] },
  might: { s: [['modal verb', 'possibility; may']] }, must: { s: [['modal verb', 'necessity or obligation; strong likelihood']] }, should: { s: [['modal verb', 'advice or expectation']] }, would: { s: [['modal verb', 'hypothetical or polite form of “will”']] }, could: { s: [['modal verb', 'past ability; polite possibility']] },
  time: { s: [['noun', 'what clocks measure; an occasion or moment']] }, way: { s: [['noun', 'a method; a road or path']] },
  man: { s: [['noun', 'an adult male human; people in general']] }, woman: { s: [['noun', 'an adult female human']] }, men: { s: [['noun', 'plural of “man”']] }, women: { s: [['noun', 'plural of “woman”']] },
  good: { p: 'ɡʊd', s: [['adjective', 'of high quality; right or desirable']] }, well: { s: [['adverb', 'in a good or satisfactory way'], ['noun', 'a deep hole for drawing water']] }, bad: { s: [['adjective', 'of poor quality; unpleasant']] },
  great: { s: [['adjective', 'very large, important, or excellent']] }, little: { s: [['adjective', 'small in size or amount']] }, old: { s: [['adjective', 'having existed for a long time; aged']] }, young: { s: [['adjective', 'having lived for only a short time']] },
  still: { s: [['adverb', 'continuing until now; despite that'], ['adjective', 'not moving']] }, even: { s: [['adverb', 'used to emphasize something surprising'], ['adjective', 'flat and level; divisible by two']] },
  light: { s: [['noun', 'brightness that lets us see'], ['adjective', 'not heavy; pale'], ['verb', 'to set fire to; to illuminate']] }, dark: { s: [['adjective', 'with little or no light'], ['noun', 'the absence of light']] },
  house: { s: [['noun', 'a building where people live']] }, door: { s: [['noun', 'a movable panel that opens an entrance']] },
  water: { s: [['noun', 'the liquid H₂O; a body of it'], ['verb', 'to pour water on']] }, fire: { s: [['noun', 'burning that produces heat and light']] },
  heart: { s: [['noun', 'the organ that pumps blood; the center of feeling']] }, mind: { s: [['noun', 'the seat of thought and consciousness'], ['verb', 'to object to; to take care of']] },
  world: { s: [['noun', 'the earth and everyone on it']] }, night: { s: [['noun', 'the time between sunset and sunrise']] },
  give_up: { lemma: 'give up', s: [['phrasal verb', 'to stop trying; to surrender']] },
  give_in: { lemma: 'give in', s: [['phrasal verb', 'to stop resisting; to yield']] },
  take_off: { lemma: 'take off', s: [['phrasal verb', 'to remove (clothing); to leave the ground (a plane); to leave suddenly']] },
  take_on: { lemma: 'take on', s: [['phrasal verb', 'to accept work or responsibility; to hire']] },
  put_up: { lemma: 'put up', s: [['phrasal verb', 'to erect; to tolerate (with “with”); to provide lodging']] },
  put_off: { lemma: 'put off', s: [['phrasal verb', 'to postpone; to discourage']] },
  look_up: { lemma: 'look up', s: [['phrasal verb', 'to search for information (e.g. in a dictionary)'], ['phrasal verb', 'to improve']] },
  look_after: { lemma: 'look after', s: [['phrasal verb', 'to take care of']] },
  look_for: { lemma: 'look for', s: [['phrasal verb', 'to search for; to hope to find']] },
  come_up: { lemma: 'come up', s: [['phrasal verb', 'to arise (a topic, a problem); to approach']] },
  come_up_with: { lemma: 'come up with', s: [['phrasal verb', 'to think of or produce (an idea, a plan)']] },
  run_out: { lemma: 'run out', s: [['phrasal verb', 'to have none left (with “of”)']] },
  get_rid_of: { lemma: 'get rid of', s: [['phrasal verb', 'to throw away or be free of something unwanted']] },
  go_on: { lemma: 'go on', s: [['phrasal verb', 'to continue; to happen']] },
  find_out: { lemma: 'find out', s: [['phrasal verb', 'to discover a fact']] },
  turn_out: { lemma: 'turn out', s: [['phrasal verb', 'to prove to be; to end up being']] },
  set_out: { lemma: 'set out', s: [['phrasal verb', 'to begin a journey; to present or arrange']] },
  carry_on: { lemma: 'carry on', s: [['phrasal verb', 'to continue doing something']] },
  break_down: { lemma: 'break down', s: [['phrasal verb', 'to stop working (a machine); to lose emotional control; to divide into parts']] },
  make_out: { lemma: 'make out', s: [['phrasal verb', 'to manage to see, hear, or understand with difficulty']] },
  up: { s: [['adverb', 'toward a higher place or position'], ['preposition', 'along or toward the upper part of']] }, down: { s: [['adverb', 'toward a lower place'], ['preposition', 'along the length of']] },
  out: { s: [['adverb', 'away from the inside; not at home']] }, in: { s: [['preposition', 'inside; during; after (time)']] }, on: { s: [['preposition', 'resting on a surface; about (a topic)']] }, off: { s: [['adverb', 'away; not operating']] },
  over: { s: [['preposition', 'above; across; more than']] }, under: { s: [['preposition', 'below; less than; controlled by']] },
  about: { s: [['preposition', 'on the subject of; approximately']] },
  because: { s: [['conjunction', 'for the reason that']] }, although: { s: [['conjunction', 'in spite of the fact that; but']] }, however: { s: [['adverb', 'nevertheless; in whatever way']] },
  perhaps: { s: [['adverb', 'possibly; maybe']] }, indeed: { s: [['adverb', 'truly; in fact; used to emphasize']] },
  strange: { s: [['adjective', 'unusual, unexpected, or hard to explain']] },
  weary: { s: [['adjective', 'very tired; showing tiredness']] },
  Dreary: { s: [['adjective', 'dull, gloomy, and depressing']] },
  melancholy: { s: [['noun', 'a quiet, thoughtful sadness'], ['adjective', 'causing or feeling sadness']] },
  dreadful: { s: [['adjective', 'very bad or unpleasant; causing fear']] },
};

export function seedEntry(headword: string, lemma: string): DictEntry | null {
  const hit = RAW[lemma] ?? RAW[lemma.replace(/\s+/g, '_')] ?? RAW[headword.toLowerCase()];
  if (!hit) return null;
  return {
    headword,
    lemma: hit.lemma ?? lemma,
    phonetic: hit.p,
    senses: hit.s.map(([pos, d]) => ({ pos, definition: d })),
    sources: ['seed'],
    fetchedAt: Date.now(),
  };
}

/** Every multi-word expression in the seed, for phrase detection. */
export function seedPhrases(): string[] {
  return Object.values(RAW).map((r) => r.lemma).filter((l): l is string => Boolean(l?.includes(' ')));
}
