import { foldTitle, romanFold, splitSubtitle } from '../normalize.js';
import type { SearchResult } from './types.js';
import { ReasonCodeT } from './codes.js';
import { authorSimilarity, normAuthor, jaroWinkler, tokenDice } from './similarity.js';
import type { BookQuery } from '../normalize.js';

export interface StageBOutput {
  relevance: number;      // did this match the query
  identity: number;       // is this page actually that book
  codes: ReasonCodeT[];
}

const norm = (s: string) => romanFold(foldTitle(splitSubtitle(s).title));

export function stageB(frame: SearchResult, q: { title?: string; authors?: string[]; isbn?: string; language?: string }): StageBOutput {
  const codes: ReasonCodeT[] = [];
  const qTitle = q.isbn ? undefined : (q.title ? norm(q.title) : undefined);
  const qIsbn = q.isbn;

  // ISBN anchor
  const isbnHit = !!qIsbn && !!frame.isbn?.some((i) => i === qIsbn || i === qIsbn.replace(/^97[89]/, ''));
  if (isbnHit) codes.push('ISBN_EXACT');

  // Title similarity
  const qAuthor = q.authors?.[0];
  const fTitle = norm(frame.title);
  const fAuthors = normAuthorsStr(frame.authors);

  let titleSim = 0;
  if (qTitle && fTitle) {
    if (fTitle === qTitle) { titleSim = 1; codes.push('TITLE_EXACT'); }
    else {
      titleSim = Math.max(tokenDice(qTitle, fTitle), jaroWinkler(qTitle, fTitle));
      const contains = fTitle.includes(qTitle) || qTitle.includes(fTitle);
      if (contains) {
        // containment bonus decays with title bloat: "Blog about the Hobbit movie" ≠ "The Hobbit"
        const ratio = Math.min(qTitle.length, fTitle.length) / Math.max(qTitle.length, fTitle.length);
        titleSim = Math.max(titleSim, ratio >= 0.5 ? 0.95 : 0.45 + 0.3 * ratio);
      }
      codes.push(titleSim >= 0.85 ? 'TITLE_FUZZY' : titleSim >= 0.4 ? 'TITLE_FUZZY' : 'TITLE_WEAK');
      if (titleSim >= 0.85 && codes.includes('TITLE_WEAK')) codes.splice(codes.indexOf('TITLE_WEAK'), 1);
    }
  }

  // Author similarity
  let authorSim = 0;
  if (qAuthor && fAuthors) {
    authorSim = Math.max(...fAuthors.map((a) => authorSimilarity(qAuthor, a)));
    codes.push(authorSim >= 0.9 ? 'AUTHOR_MATCH' : authorSim >= 0.5 ? 'AUTHOR_WEAK' : 'AUTHOR_CONTRADICTION');
  }

  // Relevance blend
  let relevance = 0;
  if (isbnHit) relevance = 1;
  else if (qTitle && fTitle) {
    relevance = qAuthor && authorSim > 0 ? titleSim * 0.8 + authorSim * 0.2 : titleSim;
  } else if (q.authors?.length) {
    relevance = Math.min(0.6, authorSim * 0.6); // author-only queries cap below full relevance
  }
  if (relevance > 0) {
    const urlFold = norm(frame.url);
    if (qTitle && (urlFold.includes(qTitle))) relevance = Math.min(1, relevance + 0.05);
  }
  relevance = clamp01(relevance);

  // Identity — evidence THIS page is the book; contradiction is explicit
  let identity = 0;
  if (isbnHit) identity = 1;
  else if (qTitle && fTitle) {
    if (titleSim >= 0.85 && (!qAuthor || authorSim >= 0.9)) identity = 0.9;
    else if (titleSim >= 0.85) identity = qAuthor ? 0.7 : 0.75;
    else if (titleSim >= 0.6) identity = qAuthor ? 0.35 + authorSim * 0.3 : 0.55;
    else identity = 0.2;
  } else if (q.authors?.length) identity = authorSim >= 0.9 ? 0.5 : 0.2;
  if (qAuthor && fAuthors && titleSim < 0.4) {
    if (authorSim < 0.2) identity = Math.min(identity, 0.3); // different author named
  }
  identity = clamp01(identity);
  return { relevance, identity, codes };
}

function normAuthorsStr(list?: string[]): string[] | undefined {
  if (!list?.length) return undefined;
  return list.map((a) => normAuthor(a).surname).filter((s) => s.length > 1);
}
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
