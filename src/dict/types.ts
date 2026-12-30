/** Dictionary data model — normalized across sources; sources and uncertainty are always carried. */

export interface DictSense {
  pos?: string;            // part of speech: noun, verb, adjective…
  definition: string;
  examples?: string[];
  synonyms?: string[];
}

export interface DictEntry {
  headword: string;        // as the user saw it in the book
  lemma: string;           // normalized lookup form
  phonetic?: string;
  audioUrl?: string;       // recorded pronunciation of the lemma, downloaded only on request
  baseWord?: string;       // a form-of link supplied alongside another provider's definitions
  senses: DictSense[];
  sources: string[];       // e.g. ['seed', 'dictionaryapi.dev', 'cache'] — never flattened away
  fetchedAt: number;
  partial?: boolean;       // true when data looks incomplete
}

export type LookupOrigin = 'seed' | 'cache' | 'online';

/** Persian translation (abadis.ir) attached to a lookup when dict.farsi is on. */
export interface FarsiTranslation {
  text: string;        // the primary 'معنی' row, Persian equivalents comma-separated
  others?: string;     // the 'معانی دیگر' row when the page has one
}

export interface LookupResult {
  entry: DictEntry | null;           // null + notFound = genuinely missing everywhere
  notFound: boolean;
  fromCache: boolean;
  wentOnline: boolean;               // true if a remote lookup was attempted
  phraseCandidates: string[];        // e.g. selecting "gave" in "gave up" → ['give up']
  note?: string;                     // human-readable status (offline, partial…)
}

export interface ContextAnalysis {
  lemma: string;
  sentence: string;
  senseIndex: number | null;         // index into DictEntry.senses, null = uncertain
  explanation: string;
  paraphrase?: string;
  examples: string[];
  idiom?: string;                    // idiom/phrasal/figurative note
  ambiguous?: boolean;               // multiple plausible readings — explain, don't pick
  model: string;
  generatedAt: number;
  aiGenerated: true;                  // never rendered as dictionary content
}
