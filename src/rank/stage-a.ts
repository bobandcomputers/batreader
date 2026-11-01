import { detectEdition, type EditionKind } from '../normalize.js';
import type { ReasonCodeT } from './codes.js';

export interface StageAOutput {
  editionKind: EditionKind;
  flags: ReasonCodeT[];
  keep: boolean;          // false only when combined evidence is hopeless (< keepFloor)
  frameScore: number;     // cheap prior score used for keep decision pre-availability
}

const KEEP_FLOOR = 0.03;

const STORE_HINTS = /add to (cart|basket)|buy (now|ebook)|shop( now)?|price \$|€|£|\$[\d.]+\s*(buy|usd)|kindle store|paperback hardcover/i;
const BLOG_HINTS = /\bblog\b|what (i|you) (learned|thought)|book review|my (thoughts|review)|reading list/i;
const MOVIE_HINTS = /movies? & tv|film \| |official (movie|film) site|watch (the )?(movie|film)|trailer/i;
const CLUB_HINTS = /book club questions|discussion questions|reading guide/i;

/** Cheap deterministic screens — FLAGS DO NOT REMOVE unless score collapses below keep-floor. */
export function stageA(frame: { title: string; snippet?: string }): StageAOutput {
  const text = `${frame.title} ${frame.snippet ?? ''}`;
  const det = detectEdition(text);
  const flags: ReasonCodeT[] = [];
  let penalty = 0;
  const kind: Record<string, ReasonCodeT> = {
    summary: 'EDITION_SUMMARY', abridged: 'EDITION_ABRIDGED', translation: 'EDITION_TRANSLATION',
    adaptation: 'EDITION_ADAPTATION', volume: 'EDITION_VOLUME', anthology: 'OTHER_EDITION',
  };
  if (det.kind === 'summary') { flags.push('EDITION_SUMMARY', 'FLAG_summary'); penalty += 0.25; }
  else if (det.kind !== 'unknown' && kind[det.kind]) {
    flags.push(kind[det.kind]);
    penalty += det.kind === 'volume' || det.kind === 'other_edition' ? 0 : 0.08;
  }
  if (CLUB_HINTS.test(text)) { flags.push('FLAG_summary'); penalty += 0.3; }
  if (STORE_HINTS.test(text)) { flags.push('FLAG_store_only'); penalty += 0.12; }
  if (MOVIE_HINTS.test(text)) { flags.push('FLAG_movie_page'); penalty += 0.15; }
  if (BLOG_HINTS.test(text)) { flags.push('FLAG_blog_post'); penalty += 0.15; }
  const prior = Math.max(0, 1 - penalty);
  return { editionKind: det.kind, flags, keep: penalty < 1.0, frameScore: prior };
}
