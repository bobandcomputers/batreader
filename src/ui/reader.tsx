/**
 * Reader — chunked text column, typeset per the design language.
 * Centered reading column; theme (T) and font (F) pickers with user-level prefs;
 * in-book search (/), navigable TOC (t) and bookmarks ('), opt-in OCR (O).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import type { ReaderDocument, DocSection } from '../reader/doc-model.js';
import { stableIdFor } from '../reader/doc-model.js';
import { layoutSection, wrapText } from '../reader/layout.js';
import { findMatches, type BookMatch } from '../reader/search.js';
import { loadConfig } from '../config.js';
import { THEMES, getThemeName, setActiveTheme, defaultThemeForTerminal } from './theme.js';
import { loadPrefs, savePrefs } from '../reader/prefs.js';
import { listSystemFonts, applyTerminalFont, fontSwitchSupported, type RankedFont } from '../reader/fonts.js';
import { tokenizeLines, previousTokens, type RsvpToken } from '../reader/speed.js';
import { lookup } from '../dict/service.js';
import { explainInContext } from '../dict/context.js';
import { loadVocabulary, saveVocabEntry, removeVocabEntry, setVocabNote, type VocabEntry } from '../dict/notebook.js';
import { sentenceForOccurrence, nthOccurrenceBefore, paragraphOf, wordsOfLine, type LineWord } from '../dict/words.js';
import { cleanWordToken } from '../dict/lemmatize.js';
import type { ContextAnalysis } from '../dict/types.js';
import { clampCursor, moveWordCursor, ordinalOf, cursorAtOrdinal, firstLookupableFrom, wordAt, neighborsOf, reflowAnchor, type WordCursor, type PanelState } from './word-lookup.js';
import { printableChunk } from './input-text.js';
import { Spinner } from './spinner.js';
import { t, fn } from './theme.js';
import { loadProgress, saveProgress, type Bookmark } from '../reader/persistence.js';

export interface ReaderProps {
  doc: ReaderDocument;
  fingerprint: string;
  onExit: () => void;
}

type Mode = 'read' | 'search' | 'toc' | 'marks' | 'theme' | 'font' | 'rsvp' | 'word' | 'notebook' | 'note-input' | 'help';
type OcrState = 'idle' | 'running' | 'unavailable' | 'failed' | 'done';

const W_MIN = 40;
const PICK_MIN = 6;
/** Picker/list window: all the height the terminal can give after reader chrome. */
const PICK_WINDOW = (): number => Math.max(PICK_MIN, (process.stdout.rows ?? 40) - 10);
/** Help overlay: denser chrome than pickers (heading is inline). */
const helpHeight = (): number => Math.max(8, (process.stdout.rows ?? 40) - 8);

export function Reader({ doc: sourceDoc, fingerprint: sourceFingerprint, onExit }: ReaderProps): React.ReactElement {
  const cols = (): number => process.stdout.columns ?? 100;
  const rows = (): number => process.stdout.rows ?? 40;
  const [panel, setPanel] = useState<PanelState | null>(null);
  const [panelScroll, setPanelScroll] = useState(0);
  const [widthFrac, setWidthFrac] = useState(0.66); // column width as a fraction of the terminal — survives font-size changes
  // relational: recomputed every render from the live terminal size, so
  // centering stays correct after font changes or window resizes.
  // With the dictionary panel open: split layout — text left, panel right.
  const panelOpen = Boolean(panel);
  const panelW = panelOpen ? Math.max(26, Math.min(46, Math.round(cols() * 0.34))) : 0;
  const textArea = cols() - (panelOpen ? panelW + 2 : 0);
  const width = panelOpen
    ? Math.max(24, Math.min(Math.round(cols() * widthFrac), textArea - 2))
    : Math.max(W_MIN, Math.min(Math.round(cols() * widthFrac), cols() - 2));
  const [secIdx, setSecIdx] = useState(0);
  const [lineOff, setLineOff] = useState(0);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<Mode>('read');
  const [searchBuf, setSearchBuf] = useState('');
  const [matches, setMatches] = useState<BookMatch[]>([]);
  const [matchIdx, setMatchIdx] = useState(0);
  const [pickIdx, setPickIdx] = useState(0);
  const [themeTick, setThemeTick] = useState(0);
  const [fontList, setFontList] = useState<RankedFont[] | null | undefined>(undefined); // undefined = not loaded
  const [fontPt, setFontPt] = useState<number | undefined>(undefined);
  const [ocrDoc, setOcrDoc] = useState<ReaderDocument | null>(null);
  const [ocrState, setOcrState] = useState<OcrState>('idle');
  const [rsvp, setRsvp] = useState<{ secIdx: number; tokens: RsvpToken[]; i: number; playing: boolean } | null>(null);
  const [wpm, setWpm] = useState(400);
  const [autoScroll, setAutoScroll] = useState(false);
  const [lps, setLps] = useState(6);
  const [wordCursor, setWordCursor] = useState<WordCursor>({ line: 0, word: 0 });
  const [analysis, setAnalysis] = useState<ContextAnalysis | null>(null);
  const [analysisNote, setAnalysisNote] = useState<string | undefined>(undefined);
  const [notebook, setNotebook] = useState<{ entries: VocabEntry[]; idx: number; detail: VocabEntry | null } | null>(null);
  const [noteBuf, setNoteBuf] = useState('');
  const lookupSeq = useRef(0);

  const doc = ocrDoc ?? sourceDoc;
  const fingerprint = ocrDoc ? sourceFingerprint + '#ocr' : sourceFingerprint;

  const sections = doc.sections;
  const sec: DocSection | undefined = sections[Math.min(secIdx, Math.max(0, sections.length - 1))];
  const lines = useMemo(() => (sec ? layoutSection(sec, width) : []), [sec, width]);
  // page height is computed in the render block below, from live terminal size + chrome

  // Reader Focus (guide §10): a dedicated buffer so chunks always fit the
  // available height without scrolling the terminal — at any font size.
  // Entering clears it; resizing (font change, zoom) re-fits; exiting
  // restores the previous screen exactly.
  useEffect(() => {
    const stdout = process.stdout;
    if (!stdout.isTTY) return;
    stdout.write('\x1b[?1049h\x1b[2J\x1b[H');
    const onResize = (): void => { stdout.write('\x1b[2J\x1b[H'); };
    stdout.on('resize', onResize);
    return () => {
      stdout.removeListener('resize', onResize);
      stdout.write('\x1b[?1049l\x1b[2J\x1b[H');
    };
  }, []);

  // keep the reading anchor inside the section after a reflow (font/width change)
  useEffect(() => {
    setLineOff((o) => Math.min(o, Math.max(0, lines.length - 1)));
  }, [lines.length]);

  // restore progress + appearance prefs once per source document
  useEffect(() => {
    let done = false;
    (async () => {
      const prefs = await loadPrefs();
      const cfg = await loadConfig();
      if (done) return;
      // saved preference wins ('auto' = detect), then config, then terminal detection
      if (prefs.theme === 'auto') setActiveTheme(defaultThemeForTerminal());
      else if (prefs.theme && setActiveTheme(prefs.theme)) setThemeTick((x) => x + 1);
      else if (cfg.reader.theme && setActiveTheme(cfg.reader.theme)) setThemeTick((x) => x + 1);
      else if (setActiveTheme(defaultThemeForTerminal())) setThemeTick((x) => x + 1);
      if (prefs.wpm && prefs.wpm >= 100) setWpm(prefs.wpm);
      if (prefs.scrollLps && prefs.scrollLps >= 2) setLps(prefs.scrollLps);
      if (prefs.fontPt && prefs.fontPt >= 6) setFontPt(prefs.fontPt);
      const rec = await loadProgress(sourceDoc.bookId);
      if (done) return;
      if (rec) {
        setBookmarks(rec.bookmarks ?? []);
        if (rec.prefs?.columnFrac) setWidthFrac(Math.max(0.35, Math.min(0.95, rec.prefs.columnFrac)));
        else if (rec.prefs?.columnWidth) setWidthFrac(Math.max(0.35, Math.min(0.95, rec.prefs.columnWidth / 100)));
        const idx = sections.findIndex((s) => s.stableId === rec.location.sectionId);
        if (idx >= 0) {
          setSecIdx(idx);
          setLineOff(Math.max(0, rec.location.lineOff));
          setNotice(rec.fingerprint === fingerprint ? 'progress restored' : 'content changed — resumed at section start');
        } else {
          setNotice('content changed — previous position no longer exists');
        }
      }
    })();
    return () => { done = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceDoc.bookId]);

  // debounced autosave
  useEffect(() => {
    const timer = setInterval(() => {
      if (!sec) return;
      saveProgress({ bookId: doc.bookId, format: doc.format, fingerprint, location: { sectionId: sec.stableId, sectionIdx: secIdx, lineOff }, bookmarks, prefs: { columnFrac: widthFrac }, updatedAt: Date.now() });
    }, 10_000);
    return () => clearInterval(timer);
  }, [secIdx, lineOff, width, bookmarks, fingerprint, sec, doc.bookId, doc.format]);

  // word cursor: ordinal captured per render so a reflow (font/width change)
  // can re-anchor the SAME word; visibility is enforced continuously
  const cursorOrdinalRef = useRef(0);
  const cursorOrdinal = mode === 'word' ? ordinalOf(lines, wordCursor) : cursorOrdinalRef.current;
  const prevOrdinalRef = useRef(cursorOrdinal);
  const prevOrdinal = prevOrdinalRef.current;
  prevOrdinalRef.current = cursorOrdinal;


  useInput((input, key) => {
    if (mode === 'rsvp') return rsvpInput(input, key);
    if (mode === 'search') return searchInput(input, key);
    if (mode === 'word') return wordInput(input, key);
    if (mode === 'notebook') return notebookInput(input, key);
    if (mode === 'note-input') return noteInput(input, key);
    if (mode === 'toc' || mode === 'marks' || mode === 'theme' || mode === 'font') return pickerInput(input, key);
    if (mode === 'help') {
      if (key.escape || input === 'q' || input === '?') { setMode('read'); return; }
      if (key.upArrow || input === 'k') { setPickIdx((i) => Math.max(0, i - 1)); return; }
      if (key.downArrow || input === 'j') { setPickIdx((i) => i + 1); return; }
      if (key.pageUp) { setPickIdx((i) => Math.max(0, i - helpHeight())); return; }
      if (key.pageDown) { setPickIdx((i) => i + helpHeight()); return; }
      return;
    }

    if (input === 'q' || key.escape) { persistNow(); onExit(); return; }
    if (key.upArrow || input === 'k') {
      if (autoScroll) { setLps((l) => Math.min(20, l + 1)); return; }
      back(1);
      return;
    }
    if (key.downArrow || input === 'j') {
      if (autoScroll) { setLps((l) => Math.max(2, l - 1)); return; }
      advance(1);
      return;
    }
    if (key.pageDown || input === ' ') {
      if (autoScroll) { setAutoScroll(false); setNotice(`auto-scroll paused at ${lps} lines/s — S resumes`); return; }
      advance(page);
      return;
    }
    if (key.pageUp || input === 'b') { back(page); return; }
    if (input === '[' || key.leftArrow) { setWidthFrac((f) => Math.max(0.35, f - 0.08)); setMatches([]); }
    if (input === ']' || key.rightArrow) { setWidthFrac((f) => Math.min(0.95, f + 0.08)); setMatches([]); }
    if (input === 't') { if (doc.toc.length) { setMode('toc'); setPickIdx(0); } else setNotice('no table of contents in this document'); }
    if (input === '<') { setSecIdx((i) => Math.max(0, i - 1)); setLineOff(0); }
    if (input === '>') { setSecIdx((i) => Math.min(sections.length - 1, i + 1)); setLineOff(0); }
    if (input === 'G') { setSecIdx(sections.length - 1); setLineOff(0); }
    if (input === 'g') { setSecIdx(0); setLineOff(0); }
    if (input === 'm') bookmark();
    if (input === "'") { if (bookmarks.length) { setMode('marks'); setPickIdx(0); } else setNotice('no bookmarks yet — m sets one'); }
    if (input === '/') { setMode('search'); setSearchBuf(''); }
    if (input === 'n') jumpMatch(1);
    if (input === 'N') jumpMatch(-1);
    if (input === '+' || input === '=') void changeFontSize(1);
    if (input === '-' || input === '_') void changeFontSize(-1);
    if (input === 'T') { setMode('theme'); setPickIdx(0); }
    if (input === 'F') { setMode('font'); setPickIdx(0); void ensureFontList(); }
    if (input === 'w') { setPanel(null); setAnalysis(null); setAnalysisNote(undefined); setWordCursor(enterWordModeAtVisible()); setMode('word'); setNotice('word select — ←→ words · ↑↓ lines · ⏎ lookup · e explain · esc back'); }
    if (input === 'V') { void openNotebook(); }
    if (input === 'R') startRsvp();
    if (input === 'S') {
      setAutoScroll((on) => {
        setNotice(on ? 'auto-scroll off' : `auto-scroll on — ${lps} lines/s · ↑↓ speed · space pauses`);
        return !on;
      });
    }
    if (input === 'O') void startOcr();
    if (input === '?') { setMode('help'); setPickIdx(0); return; }
  });

  /* ---- fast reading: RSVP + paced auto-scroll ---- */

  function buildTokensFor(fromSec: number, fromLine: number): { secIdx: number; tokens: RsvpToken[] } | null {
    for (let s = Math.max(0, fromSec); s < sections.length; s++) {
      const tokens = tokenizeLines(layoutSection(sections[s], width), s === fromSec ? fromLine : 0);
      if (tokens.length) return { secIdx: s, tokens };
    }
    return null;
  }

  function startRsvp(): void {
    if (sections.length === 0) { setNotice('nothing to speed-read in this document'); return; }
    const built = buildTokensFor(secIdx, lineOff);
    if (!built) { setNotice('end of book — nothing left to speed-read'); return; }
    setAutoScroll(false);
    setRsvp({ secIdx: built.secIdx, tokens: built.tokens, i: 0, playing: true });
    setMode('rsvp');
    setNotice(`rsvp from section ${built.secIdx + 1} — ${wpm} wpm · space pauses · esc returns to text`);
  }

  function exitRsvp(end = false): void {
    if (rsvp) {
      const tok = rsvp.tokens[rsvp.i];
      if (tok) { setSecIdx(rsvp.secIdx); setLineOff(tok.lineIdx); }
      else if (end) setSecIdx(Math.max(0, sections.length - 1));
    }
    setRsvp(null);
    setMode('read');
    if (end) setNotice('reached end of book — reading position kept at the last section');
    savePrefs({ wpm });
  }

  function rsvpInput(input: string, key: Key): void {
    if (key.escape || input === 'q') { exitRsvp(); return; }
    if (input === ' ') { setRsvp((r) => (r ? { ...r, playing: !r.playing } : r)); return; }
    if (key.upArrow) { setWpm((w) => { const n = Math.min(1200, w + 25); savePrefs({ wpm: n }); return n; }); return; }
    if (key.downArrow) { setWpm((w) => { const n = Math.max(100, w - 25); savePrefs({ wpm: n }); return n; }); return; }
    if (input === '+' || input === '=') void changeFontSize(1);
    if (input === '-' || input === '_') void changeFontSize(-1);
    if (key.rightArrow) {
      setRsvp((r) => {
        if (!r) return r;
        if (r.i + 1 < r.tokens.length) return { ...r, i: r.i + 1 };
        const built = buildTokensFor(r.secIdx + 1, 0);
        return built ? { secIdx: built.secIdx, tokens: built.tokens, i: 0, playing: false } : r;
      });
      return;
    }
    if (key.leftArrow) {
      setRsvp((r) => {
        if (!r) return r;
        if (r.i > 0) return { ...r, i: r.i - 1, playing: false };
        // at the section's first word: jump back into the previous section's tail
        const back = previousTokens(sections, width, r.secIdx, layoutSection);
        return back ? { secIdx: back.secIdx, tokens: back.tokens, i: back.tokens.length - 1, playing: false } : r;
      });
      return;
    }
  }

  // RSVP clock: word display duration = (60s/wpm) × pause multiplier; chains per token
  useEffect(() => {
    if (mode !== 'rsvp' || !rsvp || !rsvp.playing) return;
    const tok = rsvp.tokens[rsvp.i];
    if (!tok) return;
    const timer = setTimeout(() => {
      if (rsvp.i + 1 < rsvp.tokens.length) {
        setRsvp({ ...rsvp, i: rsvp.i + 1 });
      } else {
        const built = buildTokensFor(rsvp.secIdx + 1, 0);
        if (built) setRsvp({ secIdx: built.secIdx, tokens: built.tokens, i: 0, playing: true });
        else exitRsvp(true);
      }
    }, Math.max(40, (60_000 / wpm) * tok.pause));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, rsvp, wpm, width, sections]);

  // paced auto-scroll: advance one line every 1000/lps ms, wrapping across sections
  const advanceRef = useRef(advance);
  advanceRef.current = advance;
  useEffect(() => {
    if (!autoScroll || mode !== 'read') return;
    const iv = setInterval(() => advanceRef.current(1), Math.max(30, Math.round(1000 / lps)));
    return () => clearInterval(iv);
  }, [autoScroll, mode, lps]);

  /* ---- dictionary: word selection, lookup panel, vocabulary notebook ---- */

  function enterWordModeAtVisible(): WordCursor {
    // start the cursor on the first real word of the visible page
    return firstLookupableFrom(lines, lineOff) ?? clampCursor({ line: lineOff, word: 0 }, lines);
  }

  function wordInput(input: string, key: Key): void {
    // panel open: [ ] walk senses; PgUp/PgDn (or J/K) scroll the panel body —
    // ↑↓ still move the word cursor to select the next word without closing
    if (panel && panel.kind === 'entry' && (input === '[' || input === ']')) {
      const count = Array.isArray(panel.result.entry!.senses) ? panel.result.entry!.senses.length : 0;
      if (!count) return;
      setPanel({ ...panel, senseIdx: Math.max(0, Math.min(count - 1, panel.senseIdx + (input === ']' ? 1 : -1))) });
      setPanelScroll(0);
      return;
    }
    if (panel) {
      if (key.pageUp || input === 'K') { setPanelScroll((s) => Math.max(0, s - panelHeight())); return; }
      if (key.pageDown || input === 'J') { setPanelScroll((s) => Math.min(panelMaxScroll(), s + panelHeight())); return; }
    }
    if (key.escape) {
      if (panel) { setPanel(null); setAnalysis(null); setAnalysisNote(undefined); return; }
      setMode('read');
      setNotice('');
      return;
    }
    if (input === 'q') { persistNow(); onExit(); return; }

    // word movement — direction-aware, skips decoration lines, never sticks
    const move = (dLine: number, dWord: number): void => {
      setWordCursor((c0) => moveWordCursor(lines, c0, dLine, dWord));
      setNotice(''); // movement dismisses stale notices
    };
    if (key.upArrow || input === 'k') { move(-1, 0); return; }
    if (key.downArrow || input === 'j') { move(1, 0); return; }
    if (key.leftArrow || input === 'h') { move(0, -1); return; }
    if (key.rightArrow || input === 'l') { move(0, 1); return; }
    if (key.return) { void openLookup(false); return; }
    if (input === 'e') { void openLookup(true); return; }
    if (input === 's') { void saveSelection(); return; }
    if (input === 'p') { void openPhrase(); return; }
  }

  function currentSelection(): { word: string; sentence: string } | null {
    const hit = wordAt(lines, wordCursor);
    if (!hit) return null;
    const token = cleanWordToken(hit.word.text);
    if (!token) return null;
    const para = paragraphOf(lines, wordCursor.line);
    const occurrence = nthOccurrenceBefore(para.text, para.wordsBefore + hit.word.wordIdx, token);
    const sentence = sentenceForOccurrence(para.text, occurrence, token) ?? para.text.slice(0, 300);
    return { word: hit.word.text, sentence };
  }

  async function openLookup(withExplain: boolean): Promise<void> {
    const sel = currentSelection();
    if (!sel) { setNotice('no word under the cursor'); return; }
    const seq = ++lookupSeq.current;
    setPanel({ kind: 'loading', word: sel.word });
    setPanelScroll(0);
    setAnalysis(null);
    setAnalysisNote(undefined);
    try {
      const cfg = await loadConfig();
      const res = await lookup(sel.word, cfg.dict, neighborsOf(lines, wordCursor));
      if (seq !== lookupSeq.current) return; // a newer selection superseded this one
      if (res.entry && res.entry.senses.length) {
        const lemma = res.entry.lemma;
        setPanel({ kind: 'entry', word: sel.word, lemma, result: res, senseIdx: 0, sentence: sel.sentence });
        if (withExplain) void runExplain(sel.word, res.entry, sel.sentence, cfg);
      } else {
        setPanel({ kind: 'notfound', word: sel.word, note: res.note });
      }
    } catch (e) {
      // a failed lookup is a message, never a broken reader
      if (seq === lookupSeq.current) {
        setPanel({ kind: 'notfound', word: sel.word, note: `lookup failed: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` });
      }
    }
  }

  async function runExplain(word: string, entry: import('../dict/types.js').DictEntry | null, sentence: string, cfg: Awaited<ReturnType<typeof loadConfig>>): Promise<void> {
    const seq = lookupSeq.current;
    setAnalysisNote('asking…');
    try {
      const out = await explainInContext(word, entry, sentence, cfg);
      if (seq !== lookupSeq.current) return;
      setAnalysis(out.analysis);
      setAnalysisNote(out.unavailable);
    } catch (e) {
      if (seq === lookupSeq.current) setAnalysisNote(`explanation failed: ${e instanceof Error ? e.message.slice(0, 80) : String(e)}`);
    }
  }

  async function openPhrase(): Promise<void> {
    if (panel?.kind !== 'entry' || !panel.result.phraseCandidates.length) { setNotice('no phrase candidate for this word'); return; }
    const phrase = panel.result.phraseCandidates[0]!;
    const seq = ++lookupSeq.current;
    setPanel({ kind: 'loading', word: phrase });
    setPanelScroll(0);
    const cfg = await loadConfig();
    const res = await lookup(phrase, cfg.dict);
    if (seq !== lookupSeq.current) return;
    if (res.entry && res.entry.senses.length) {
      setPanel({ kind: 'entry', word: phrase, lemma: res.entry.lemma, result: { ...res, phraseCandidates: [] }, senseIdx: 0, sentence: panel.sentence });
    } else {
      setPanel({ kind: 'notfound', word: phrase, note: res.note });
    }
  }

  async function saveSelection(): Promise<void> {
    const sel = currentSelection();
    if (!sel) return;
    const entryPanel = panel?.kind === 'entry' ? panel : null;
    const entry = entryPanel?.result.entry ?? null;
    const sense = entry?.senses[entryPanel?.senseIdx ?? 0];
    const cfg = await loadConfig();
    const lemma = entry?.lemma ?? cleanWordToken(sel.word).toLowerCase();
    const { saved } = await saveVocabEntry({
      word: sel.word,
      lemma,
      sensePos: sense?.pos,
      definition: sense?.definition ?? '(no definition found)',
      sentence: sel.sentence.slice(0, 300),
      bookTitle: doc.meta.title,
      location: `sec ${secIdx + 1}/${sections.length}`,
    });
    setNotice(saved
      ? `saved “${cleanWordToken(sel.word)}” to vocabulary`
      : `“${cleanWordToken(sel.word)}” is already in your vocabulary (same meaning + context)`);
  }

  async function openNotebook(): Promise<void> {
    const entries = await loadVocabulary();
    setNotebook({ entries, idx: 0, detail: null });
    setMode('notebook');
    if (!entries.length) setNotice('vocabulary is empty — select words with w, then s to save them');
  }

  function notebookInput(input: string, key: Key): void {
    const nb = notebook;
    if (!nb) { setMode('read'); return; }
    const max = Math.max(0, nb.entries.length - 1);
    if (key.escape || input === 'V' || input === 'q') { setMode('read'); setNotice(''); return; }
    if (key.upArrow || input === 'k') setNotebook({ ...nb, idx: Math.max(0, nb.idx - 1), detail: null });
    if (key.downArrow || input === 'j') setNotebook({ ...nb, idx: Math.min(max, nb.idx + 1), detail: null });
    if (key.return && nb.entries[nb.idx]) setNotebook({ ...nb, detail: nb.detail ? null : nb.entries[nb.idx] });
    if (input === 'd' && nb.entries[nb.idx]) {
      void (async () => {
        await removeVocabEntry(nb.entries[nb.idx]!.id);
        const entries = await loadVocabulary();
        setNotebook({ entries, idx: Math.min(nb.idx, Math.max(0, entries.length - 1)), detail: null });
        setNotice(`removed “${nb.entries[nb.idx]!.word}” from vocabulary`);
      })();
      return;
    }
    if (input === 'n' && nb.entries[nb.idx]) { setNoteBuf(nb.entries[nb.idx]!.note ?? ''); setMode('note-input'); return; }
  }

  function noteInput(input: string, key: Key): void {
    const nb = notebook;
    if (key.escape) { setMode('notebook'); return; }
    if (key.backspace || key.delete) { setNoteBuf((b) => b.slice(0, -1)); return; }
    if (key.return) {
      const entry = nb?.entries[nb.idx];
      if (entry) {
        void (async () => {
          await setVocabNote(entry.id, noteBuf);
          const entries = await loadVocabulary();
          setNotebook({ entries, idx: nb!.idx, detail: null });
          setMode('notebook');
          setNotice('note saved');
        })();
      } else setMode('notebook');
      return;
    }
    const chunk = printableChunk(input);
    if (chunk && !key.ctrl && !key.meta) setNoteBuf((b) => b + chunk);
  }

  /** Render one laid-out line, highlighting the word under the cursor in word mode. */
  function renderLine(line: string, absLine: number): React.ReactElement {
    if (mode !== 'word' || absLine !== wordCursor.line) {
      return <Text>{line.startsWith('## ') ? t.label(line.slice(3).trim()) : t.text(line)}</Text>;
    }
    const words: LineWord[] = wordsOfLine(line);
    const word = words[wordCursor.word];
    if (!word) return <Text>{t.text(line)}</Text>;
    return (
      <Text>
        {t.text(line.slice(0, word.start))}
        {t.now(word.text)}
        {t.text(line.slice(word.end))}
      </Text>
    );
  }

  function advance(n: number): void {
    setLineOff((off) => {
      const next = off + n;
      if (next >= lines.length) {
        if (secIdx < sections.length - 1) { setSecIdx(secIdx + 1); return 0; }
        return Math.max(0, lines.length - 1);
      }
      return next;
    });
  }

  /** Mirror of advance: scrolling up past a chunk's start flows into the previous chunk's tail. */
  function back(n: number): void {
    setLineOff((off) => {
      const prev = off - n;
      if (prev >= 0) return prev;
      if (secIdx > 0) {
        const prevLines = layoutSection(sections[secIdx - 1]!, width).length;
        setSecIdx(secIdx - 1);
        return Math.max(0, prevLines + prev);
      }
      return 0;
    });
  }

  function bookmark(): void {
    if (!sec) return;
    const bm: Bookmark = { sectionId: sec.stableId, sectionIdx: secIdx, lineOff, label: sec.title ?? `section ${secIdx + 1}`, createdAt: Date.now() };
    const next = [bm, ...bookmarks].slice(0, 50);
    setBookmarks(next);
    saveProgress({ bookId: doc.bookId, format: doc.format, fingerprint, location: { sectionId: sec.stableId, sectionIdx: secIdx, lineOff }, bookmarks: next, prefs: { columnFrac: widthFrac }, updatedAt: Date.now() });
    setNotice(`bookmark: ${bm.label}`);
  }

  function persistNow(): void {
    if (!sec) return;
    saveProgress({ bookId: doc.bookId, format: doc.format, fingerprint, location: { sectionId: sec.stableId, sectionIdx: secIdx, lineOff }, bookmarks, prefs: { columnFrac: widthFrac }, updatedAt: Date.now() });
  }

  function searchInput(input: string, key: Key): void {
    if (key.escape) { setMode('read'); return; }
    if (key.backspace || key.delete) { setSearchBuf((b) => b.slice(0, -1)); return; }
    if (key.return) {
      const found = findMatches(doc, searchBuf, width);
      setMatches(found);
      setMatchIdx(0);
      setMode('read');
      if (found.length === 0) { setNotice(`no matches for “${searchBuf.trim()}”`); return; }
      goTo(found[0]);
      setNotice(`1/${found.length} matches · n next · N prev`);
      return;
    }
    if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
    const chunk = printableChunk(input);
    if (chunk && !key.ctrl && !key.meta) setSearchBuf((b) => b + chunk);
  }

  async function ensureFontList(): Promise<void> {
    if (fontList !== undefined) return;
    const list = await listSystemFonts();
    setFontList(list);
    if (list === null) setNotice('fc-list unavailable — install fontconfig to browse system fonts');
  }

  function pickList(): { items: string[]; badges?: string[] } {
    if (mode === 'theme') {
      const names = ['auto', ...Object.keys(THEMES)];
      return { items: names, badges: names.map((n) => (n === 'auto' ? 'follows your terminal (light ↔ dark)' : THEMES[n]!.description)) };
    }
    if (mode === 'font') {
      const list = fontList ?? [];
      return { items: list.map((f) => f.name), badges: list.map((f) => f.tier) };
    }
    if (mode === 'toc') return { items: doc.toc.map((e) => e.title) };
    return { items: bookmarks.map((b) => b.label ?? `bookmark @ sec ${b.sectionIdx + 1}`) };
  }

  function pickerInput(input: string, key: Key): void {
    const { items } = pickList();
    const max = Math.max(0, items.length - 1);
    const win = PICK_WINDOW();
    if (key.escape || input === 'q') { setMode('read'); return; }
    if (key.upArrow || input === 'k') { setPickIdx((i) => Math.max(0, i - 1)); return; }
    if (key.downArrow || input === 'j') { setPickIdx((i) => Math.min(max, i + 1)); return; }
    if (key.pageUp) { setPickIdx((i) => Math.max(0, i - win)); return; }
    if (key.pageDown) { setPickIdx((i) => Math.min(max, i + win)); return; }
    if (key.return && items.length > 0) {
      const idx = Math.min(pickIdx, max);
      if (mode === 'theme') pickTheme(items[idx]!);
      else if (mode === 'font') pickFont(items[idx]!);
      else if (mode === 'toc') {
        const entry = doc.toc[idx];
        if (entry) { setSecIdx(entry.sectionIdx); setLineOff(0); setNotice(`→ ${trunc(entry.title, 48)}`); }
      } else {
        const bm = bookmarks[idx];
        if (bm) {
          const sidx = sections.findIndex((s) => s.stableId === bm.sectionId);
          if (sidx >= 0) { setSecIdx(sidx); setLineOff(Math.max(0, bm.lineOff)); setNotice(`→ ${trunc(bm.label ?? 'bookmark', 48)}`); }
          else setNotice('bookmark target no longer exists — document changed?');
        }
        setMode('read');
      }
      if (mode === 'toc') setMode('read');
    }
  }

  function pickTheme(name: string): void {
    if (name === 'auto') {
      savePrefs({ theme: 'auto' });
      setActiveTheme(defaultThemeForTerminal());
      setThemeTick((x) => x + 1);
      setNotice('theme: auto — follows your terminal background (light ↔ dark)');
      setMode('read');
      return;
    }
    if (!setActiveTheme(name)) return;
    savePrefs({ theme: name });
    setThemeTick((x) => x + 1);
    setNotice(`theme: ${name} — saved for every book`);
    setMode('read');
  }

  async function pickFont(family: string): Promise<void> {
    savePrefs({ font: family });
    const applied = await applyTerminalFont(family, { size: fontPt });
    setNotice(applied
      ? `font: ${family}${fontPt ? ` at ${fontPt}pt` : ''} — switched via terminal escape`
      : `font: ${family} saved — this terminal can't switch fonts from inside an app; set it in your terminal's preferences (see the F picker note)`);
    // stay in the picker so the user can audition several faces in a row
  }

  /**
   * Font size via OSC 50 "family size" — a terminal-level change, so it works
   * in RSVP and column reading alike. Where the terminal refuses font
   * switching we say so and point at the emulator's own zoom instead.
   */
  async function changeFontSize(dir: 1 | -1): Promise<void> {
    const next = Math.max(6, Math.min(40, (fontPt ?? 14) + dir));
    setFontPt(next);
    savePrefs({ fontPt: next });
    const prefs = await loadPrefs();
    if (!prefs.font) {
      setNotice(`size ${next}pt noted — pick a font first (F); or just zoom your terminal (usually Ctrl+= / Ctrl+-)`);
      return;
    }
    const applied = await applyTerminalFont(prefs.font, { size: next });
    setNotice(applied
      ? `font size: ${next}pt (${prefs.font})`
      : `size ${next}pt saved — this terminal can't switch fonts; zoom with Ctrl+= / Ctrl+- or your emulator's settings`);
  }

  function jumpMatch(dir: 1 | -1): void {
    if (matches.length === 0) { setNotice('no active search — press / to find'); return; }
    const next = (matchIdx + dir + matches.length) % matches.length;
    setMatchIdx(next);
    goTo(matches[next]);
    setNotice(`${next + 1}/${matches.length} · ${trunc(matches[next].excerpt, 50)}`);
  }

  function goTo(m: BookMatch): void {
    setSecIdx(m.sectionIdx);
    setLineOff(m.lineOff);
  }

  async function startOcr(): Promise<void> {
    if (!doc.needsOcr || ocrState === 'running') return;
    setOcrState('running');
    setNotice('running OCR (opt-in) — bounded by page cap; this can take a while…');
    try {
      const { ocrToolAvailable, ocrPdf } = await import('../reader/formats/pdf-ocr.js');
      if (!(await ocrToolAvailable())) {
        setOcrState('unavailable');
        setNotice('OCR unavailable — install ocrmypdf (with tesseract language packs) to enable it');
        return;
      }
      const cfg = await loadConfig();
      const { pdf, warnings } = await ocrPdf(doc.bookId, doc.meta.sourceUrl ?? '', {
        lang: cfg.reader.ocrLanguage, maxPages: cfg.reader.ocrMaxPages, timeoutMs: cfg.reader.ocrTimeoutMs,
      });
      const { validatePdfContent, pdfSections } = await import('../verify/pdf.js');
      const v = await validatePdfContent(pdf);
      if (!v.text?.trim()) {
        setOcrState('failed');
        setNotice('OCR finished but produced no readable text');
        return;
      }
      const ocrSections = pdfSections(v.text, v.pages).map((s, i) => ({
        stableId: stableIdFor(doc.bookId, i, `ocr${s.page}`),
        kind: 'implicit' as const,
        blocks: s.blocks,
        page: s.page,
      }));
      setOcrDoc({ ...doc, sections: ocrSections, needsOcr: false, warnings: [...doc.warnings, ...warnings, 'ocr-applied — extraction quality may vary'] });
      setOcrState('done');
      setSecIdx(0); setLineOff(0); setMatches([]);
      setNotice(`ocr done — ${v.words} words · section anchors rebuilt`);
    } catch (e) {
      setOcrState('failed');
      setNotice(`OCR failed: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
    }
  }

  const title = trunc(doc.meta.title ?? 'untitled', Math.min(60, width));
  const pct = globalPct();
  const rule = '·'.repeat(Math.max(12, Math.min(width, cols() - 4)));
  void themeTick; // theme changes re-render through this state

  // centered column: horizontal padding + vertical top pad
  const noticeRow = notice ? 1 : 0;
  const spinnerRow = ocrState === 'running' ? 1 : 0;
  const HINTS = ' · < > chunk · / find · w word · V vocab · t toc · T theme · F font · +− size · R rsvp · S scroll · m bm · ? help · q exit';
  const statusRaw = ` ${title} sec ${secIdx + 1}/${sections.length} · ${pct}%` + HINTS;
  const statusRows = Math.min(4, 1 + Math.floor(statusRaw.length / Math.max(40, width - 2)));
  // Overlay windows take the exact remainder of the frame once reader chrome is
  // paid, so an open overlay can never push the frame past the terminal height.
  const pickWin = Math.max(PICK_MIN, rows() - 10 - noticeRow - spinnerRow - statusRows);
  const helpWin = Math.max(PICK_MIN, rows() - 12 - noticeRow - spinnerRow - statusRows);
  const overlayRows = mode === 'notebook' ? pickWin + 4
    : mode === 'note-input' ? 4
    : mode === 'help' ? helpWin + 3
    : (mode === 'toc' || mode === 'marks' || mode === 'theme' || mode === 'font') ? pickWin + 4
    : 0;
  const page = Math.max(1, rows() - 3 - noticeRow - spinnerRow - statusRows - overlayRows); // +1 spare row: the frame must never outgrow the viewport
  const chromeH = 2 + noticeRow + spinnerRow + statusRows + overlayRows;
  const leftPad = panelOpen
    ? Math.max(1, Math.floor((textArea - width) / 2))
    : Math.max(0, Math.floor((cols() - width) / 2));
  // vertical centering only for plain reading: while word-select/panel UI is
  // active the text must stay put on screen (no padding shift under the eyes)
  const topPad = panelOpen || mode === 'word' ? 0 : Math.max(0, Math.floor((rows() - (page + chromeH)) / 2));

  useEffect(() => {
    if (mode !== 'word') return;
    if (wordCursor.line < lineOff) setLineOff(Math.max(0, wordCursor.line));
    else if (wordCursor.line >= lineOff + page) setLineOff(Math.max(0, wordCursor.line - page + 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, wordCursor, lineOff, page]);

  useEffect(() => {
    if (mode !== 'word') return;
    // reflow (panel opened → narrower column, width/font change): keep the
    // watched word at the same on-screen slot — the view must never jump back
    // toward the start of the chunk
    const re = cursorAtOrdinal(lines, prevOrdinal);
    setWordCursor(re);
    setLineOff(reflowAnchor(wordCursor.line, lineOff, page, re.line));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width]);

  const inner = (
    <>
      {topPad > 0 && Array.from({ length: topPad }, (_, i) => <Text key={`pad${i}`}> </Text>)}
      {notice && <Text>{t.dimItalic(` ${(notice.length > width - 2 ? notice.slice(0, width - 3) + '…' : notice)}`)}</Text>}
      {ocrState === 'running' && <Spinner label="running OCR (opt-in) — page-capped, this can take a while" />}
      <Text>{t.label(title)}</Text>
      <Text>{t.rule(rule)}</Text>
      {sections.length === 0 && (
        <Text>{t.warning(' no readable text in this document')}{doc.needsOcr ? t.dim(' — press O for opt-in OCR') : ''}</Text>
      )}
      {mode === 'rsvp' && rsvp ? (
        <Box flexDirection="column" width={width} height={page} justifyContent="center" alignItems="center">
          {(() => {
            const tok = rsvp.tokens[rsvp.i]!;
            return (
              <Text>
                <Text>{t.dim(tok.word.slice(0, tok.orp))}</Text>
                <Text inverse>{tok.word[tok.orp] ?? ''}</Text>
                <Text>{tok.word.slice(tok.orp + 1)}</Text>
              </Text>
            );
          })()}
          <Box marginTop={1}>
            <Text>
              {t.secondary(`${wpm} wpm`)}
              {t.dim(` · ${rsvp.playing ? 'playing' : 'paused'} · ${rsvp.i + 1}/${rsvp.tokens.length} · sec ${rsvp.secIdx + 1}/${sections.length}`)}
              {t.dim(' · space pause · ←→ step · ↑↓ speed · esc exit')}
            </Text>
          </Box>
        </Box>
      ) : (
        visibleLines().map((l, i) => (
          <Text key={i}>{renderLine(l, lineOff + i)}</Text>
        ))
      )}
      <Text>{t.rule(rule)}</Text>
      <Box width={width + 2}>
        <Text>
          {t.secondary(` ${title} `)}
          {t.secondary(`sec ${secIdx + 1}/${sections.length} · ${pct}%`)}
          {doc.format === 'pdf' && sec?.page ? t.accent(` · p.${sec.page}`) : ''}
          {doc.needsOcr && ocrState !== 'done' ? t.warning(` · scanned${ocrState === 'running' ? ' · ocr running…' : ' · O: ocr'}`) : ''}
          {autoScroll ? t.accent(` · scroll ${lps}/s`) : ''}
          {t.dim(` · theme ${getThemeName()}`)}
          {t.dim(HINTS)}
        </Text>
      </Box>
      {mode === 'notebook' && notebook && <ErrorBarrier label="vocabulary"><NotebookOverlay /></ErrorBarrier>}
      {mode === 'note-input' && (
        <Box flexDirection="column">
          <Text>{t.rule(rule)}</Text>
          <Text>{fn.field('NOTE', t.highlight(noteBuf + '▌'))}</Text>
          <Text>{t.dim(' ⏎ save · esc cancel')}</Text>
        </Box>
      )}
      {(mode === 'toc' || mode === 'marks' || mode === 'theme' || mode === 'font') && <ErrorBarrier label="picker"><Picker mode={mode} tick={themeTick} /></ErrorBarrier>}
      {mode === 'help' && <ErrorBarrier label="help"><HelpOverlay win={helpWin} /></ErrorBarrier>}
    </>
  );

  // split layout: text left, dictionary right — closes back to the centered column
  if (panelOpen && panel) {
    return (
      <Box flexDirection="row">
        <Box flexDirection="column" width={width + 2} paddingLeft={leftPad}>{inner}</Box>
        <Box flexDirection="column" width={panelW} paddingLeft={1}>
          <ErrorBarrier label="lookup panel"><LookupPanel /></ErrorBarrier>
        </Box>
      </Box>
    );
  }
  return (
    <Box paddingLeft={leftPad} flexDirection="column">
      {inner}
    </Box>
  );

  /** Full keyboard reference — grouped, scrollable through every terminal height. */
  function helpLines(): string[] {
    const groups: Array<[string, Array<[string, string]>]> = [
      ['READING', [
        ['j/k ↑↓', 'scroll one line (page follows chunk edges)'],
        ['space/pgdn pgup/b', 'page down / page up'],
        ['< >', 'previous / next chapter'],
        ['g G', 'start / end of the book'],
      ]],
      ['FIND & JUMP', [
        ['/', 'search inside the book · n next · N previous match'],
        ['t', 'table of contents (⏎ jumps)'],
        ["'", 'bookmarks · m sets one here'],
      ]],
      ['SPEED', [
        ['R', 'RSVP speed-reading · ↑↓ wpm · space pause · ←→ step'],
        ['S', 'paced auto-scroll · ↑↓ lines/s · space pause'],
      ]],
      ['LOOK', [
        ['w', 'word select: ←→ words · ↑↓ lines · ⏎ lookup · e AI explain'],
        ['[ ]', 'walk word senses (with panel open)'],
        ['PgUp/PgDn J/K', 'scroll the dictionary panel'],
        ['s p', 'save word to vocabulary · open phrase candidate'],
        ['V', 'vocabulary notebook · ⏎ details · n note · d delete'],
      ]],
      ['APPEARANCE', [
        ['T F', 'theme picker · font picker'],
        ['+ −', 'font size (terminal-dependent; else zoom)'],
        ['← → or [ ]', 'narrower / wider text column'],
      ]],
      ['OTHER', [
        ['O', 'opt-in OCR for scanned PDFs (needs ocrmypdf)'],
        ['q', 'exit — position, bookmarks, prefs saved'],
      ]],
    ];
    const out: string[] = [];
    for (const [group, items] of groups) {
      out.push(t.label(` ${group}`));
      for (const [k, d] of items) {
        const keyCol = k.padEnd(Math.max(10, Math.min(18, width - 44)));
        out.push(`${t.highlight(`   ${keyCol}`)}${t.secondary(trunc(d, Math.max(20, width - keyCol.length - 6)))}`);
      }
      out.push('');
    }
    out.pop();
    return out;
  }

  function HelpOverlay({ win }: { win: number }): React.ReactElement {
    const h = win;
    const all = helpLines();
    const maxScroll = Math.max(0, all.length - h);
    const start = Math.max(0, Math.min(pickIdx, maxScroll));
    const slice = all.slice(start, start + h);
    return (
      <Box flexDirection="column">
        <Text>{t.rule(rule)}</Text>
        {slice.map((l, i) => <Text key={i}>{l}</Text>)}
        {maxScroll > 0 && <Text>{t.dim(` ${start + 1}–${start + slice.length} of ${all.length} · j/k or pgup/pgdn scroll · esc close`)}</Text>}
      </Box>
    );
  }

  function Picker({ mode, tick }: { mode: Exclude<Mode, 'read' | 'search'>; tick: number }): React.ReactElement {
    void tick;
    const { items, badges } = pickList();
    const winStart = Math.max(0, Math.min(pickIdx - Math.floor(PICK_WINDOW() / 2), Math.max(0, items.length - PICK_WINDOW())));
    const heading = mode === 'toc' ? 'TABLE OF CONTENTS'
      : mode === 'marks' ? 'BOOKMARKS'
      : mode === 'theme' ? 'THEME'
      : 'FONT (best for reading first)';
    return (
      <Box flexDirection="column">
        <Text>{t.rule(rule)}</Text>
        <Text>{t.label(` ${heading}`)}</Text>
        {mode === 'font' && !fontSwitchSupported() && (
          <Text>{t.warning(` this terminal doesn't accept font switching from apps (only kitty/WezTerm do) — your pick is saved; set it in this terminal's own preferences. Font size: + / - keys, or zoom with Ctrl+= / Ctrl+-`)}</Text>
        )}
        {mode === 'font' && fontList === undefined && <Text>{t.secondary(' loading system fonts…')}</Text>}
        {mode === 'font' && fontList === null && <Text>{t.error(' fc-list unavailable — install fontconfig (fonts still settable in your terminal)')}</Text>}
        {items.slice(winStart, winStart + pickWin).map((item, i) => {
          const abs = winStart + i;
          const badge = badges?.[abs];
          const badgeTxt = mode === 'theme'
            ? (item === getThemeName() ? t.accent('· active')
              : item === 'auto' ? t.secondary('· auto-detect')
              : THEMES[item]?.scheme === 'light' ? t.secondary('· light terminal') : '')
            : badge === 'reading' ? t.success('★ reading')
            : badge === 'mono' ? t.secondary('mono')
            : t.dim('');
          return (
            <Text key={`${abs}:${item}`}>
              {abs === pickIdx
                ? t.now(` ▸ ${trunc(item, Math.max(20, width - 24))}`)
                : t.secondary(`   ${trunc(item, Math.max(20, width - 24))}`)}
              {' '}
              {badgeTxt}
              {mode === 'font' && abs === pickIdx && !fontSwitchSupported() ? t.dim('  (no switch support here — saved anyway)') : ''}
            </Text>
          );
        })}
        <Text>{t.dim(` ${winStart + 1}–${Math.min(items.length, winStart + pickWin)} of ${items.length} · j/k move · pgup/pgdn · ⏎ pick · esc close`)}</Text>
      </Box>
    );
  }

  /**
   * Dictionary panel — full-height scrollable window over a flat line list.
   * Order per spec: word/pronunciation, pos, context meaning, definition,
   * sentence, why-it-fits, synonyms, alt senses, source + AI status.
   * Long entries (deep definitions, AI explain) scroll with PgUp/PgDn or J/K;
   * the panel body always fits the terminal instead of spilling off-screen.
   */
  function panelHeight(): number {
    return Math.max(7, rows() - 5); // header + rule + hint + scroll indicator + spare
  }

  function panelMaxScroll(): number {
    return Math.max(0, buildPanelLines().length - panelHeight());
  }

  function lookupWrap(txt: string | undefined, pw: number): string[] {
    const safe = typeof txt === 'string' ? txt : txt === undefined || txt === null ? '' : String(txt);
    return wrapText(safe.replace(/\s+/g, ' '), pw);
  }

  function buildPanelLines(): string[] {
    if (!panel) return [];
    const pw = Math.max(20, panelW - 6);
    const out: string[] = [];
    if (panel.kind === 'loading') {
      out.push(t.secondary(` looking up “${trunc(panel.word, Math.max(10, pw - 10))}”…`));
      return out;
    }
    if (panel.kind === 'notfound') {
      out.push(t.warning(` “${trunc(panel.word, pw - 4)}”`));
      if (panel.note) lookupWrap(panel.note, pw - 2).forEach((l) => out.push(t.dim(` ${l}`)));
      else out.push(t.dim(' no definition found for this word'));
      return out;
    }
    const entry = panel.result.entry!;
    const rawSenses: unknown = entry.senses;
    const senses: Array<{ pos?: string; definition?: string; examples?: string[]; synonyms?: string[]; }> =
      Array.isArray(rawSenses) ? rawSenses as never[] : [{ definition: '(entry has no usable definition)' }];
    const sense = senses[Math.max(0, Math.min(panel.senseIdx, senses.length - 1))] ?? senses[0]!;

    // word head — can be long; wrap it too so nothing is clipped
    const headText = trunc(panel.word, pw) + (typeof entry.phonetic === 'string' ? `  ${entry.phonetic}` : '');
    out.push(t.label(headText));
    out.push(t.dim(` ${typeof entry.lemma === 'string' ? entry.lemma : ''}`));
    if (typeof sense.pos === 'string') out.push(t.accent(` ${sense.pos}`));
    out.push(t.text(` ${typeof sense.definition === 'string' ? sense.definition : '(definition missing)'}`));

    if (sense.examples?.length) {
      out.push('');
      lookupWrap(sense.examples[0]!, pw - 6).forEach((l, i) => out.push(t.dimItalic(`   ${i === 0 ? 'e.g. ' : '     '}${l}`)));
    }
    if (panel.sentence) {
      out.push('');
      lookupWrap(`“${panel.sentence}”`, pw - 2).forEach((l) => out.push(t.dim(` ${l}`)));
    }
    if (analysis) {
      out.push('');
      lookupWrap(analysis.explanation, pw - 5).forEach((l, i) => out.push(i === 0 ? t.highlight(` AI · ${l}`) : t.highlight(`     ${l}`)));
      if (analysis.paraphrase) lookupWrap(analysis.paraphrase, pw - 4).forEach((l) => out.push(t.secondary(`    ${l}`)));
      if (analysis.idiom) lookupWrap(analysis.idiom, pw - 4).forEach((l) => out.push(t.warning(`    ${l}`)));
      if (analysis.ambiguous) out.push(t.warning('    multiple readings are plausible here'));
    } else if (analysisNote) {
      out.push('');
      lookupWrap(analysisNote, pw - 4).forEach((l, i) => out.push(t.dim(` ${i === 0 ? '' : '  '}${l}`)));
    }
    if (sense.synonyms?.length) {
      out.push('');
      lookupWrap(sense.synonyms.join(', '), pw - 12).forEach((l, i) => out.push(t.secondary(` ${i === 0 ? 'synonyms: ' : '          '}${l}`)));
    }
    if (senses.length > 1) {
      out.push('');
      out.push(t.dim(` sense ${Math.min(panel.senseIdx, senses.length - 1) + 1}/${senses.length} · [ ] more meanings`));
    }
    if (panel.result.phraseCandidates.length) out.push(t.accent(` phrase? “${panel.result.phraseCandidates[0]!}” — p to view`));
    out.push('');
    out.push(t.dim(` source: ${[...(entry.sources ?? []), ...(analysis ? [`ai:${analysis.model}`] : [])].join(' + ')}`));
    if (analysis) out.push(t.dim(' AI text is generated — not a dictionary definition'));
    return out;
  }

  function LookupPanel(): React.ReactElement {
    if (!panel) return <></>;
    const ph = panelHeight();
    const all = buildPanelLines();
    const maxScroll = Math.max(0, all.length - ph);
    const start = Math.max(0, Math.min(panelScroll, maxScroll));
    const slice = all.slice(start, start + ph);
    return (
      <Box flexDirection="column">
        <Text>{t.label(' DICTIONARY')}</Text>
        <Text>{t.rule('·'.repeat(Math.max(12, panelW - 4)))}</Text>
        {slice.map((l, i) => <Text key={i}>{l}</Text>)}
        {maxScroll > 0 && <Text>{t.dim(` ${start + 1}–${start + slice.length} of ${all.length} lines · PgUp/PgDn or J/K scroll`)}</Text>}
        <Text>{t.dim(' ⏎ lookup · e explain (LLM) · s save to vocab · p phrase · [ ] senses · esc close')}</Text>
      </Box>
    );
  }

  function NotebookOverlay(): React.ReactElement {
    if (!notebook) return <></>;
    const winStart = Math.max(0, Math.min(notebook.idx - 2, Math.max(0, notebook.entries.length - pickWin)));
    return (
      <Box flexDirection="column">
        <Text>{t.rule(rule)}</Text>
        <Text>{t.label(` VOCABULARY (${notebook.entries.length})`)}</Text>
        {notebook.detail ? (
          <>
            <Text>{t.label(` ${notebook.detail.word}`)}{t.dim(` → ${notebook.detail.lemma}${notebook.detail.sensePos ? ` · ${notebook.detail.sensePos}` : ''}`)}</Text>
            <Text>{t.text(` ${notebook.detail.definition}`)}</Text>
            <Text>{t.dimItalic(` “${trunc(notebook.detail.sentence, Math.max(40, width - 8))}”`)}</Text>
            {notebook.detail.note && <Text>{t.accent(` note: ${notebook.detail.note}`)}</Text>}
            <Text>{t.dim(` ${notebook.detail.bookTitle ?? 'unknown book'} · ${notebook.detail.location ?? ''} · added ${new Date(notebook.detail.addedAt).toLocaleDateString()}`)}</Text>
          </>
        ) : notebook.entries.length === 0 ? (
          <Text>{t.secondary(' no saved words yet')}</Text>
        ) : (
          notebook.entries.slice(winStart, winStart + pickWin).map((e, i) => (
            <Text key={e.id}>{winStart + i === notebook.idx
              ? t.now(` ▸ ${trunc(e.word, 24)} — ${trunc(e.definition, Math.max(20, width - 34))}`)
              : t.secondary(`   ${trunc(e.word, 24)} — ${trunc(e.definition, Math.max(20, width - 34))}`)}</Text>
          ))
        )}
        <Text>{t.dim(' ⏎ details · n note · d delete · esc close')}</Text>
      </Box>
    );
  }

  function visibleLines(): string[] {
    return lines.slice(lineOff, lineOff + page);
  }
  function globalPct(): number {
    if (!SECLEN(sections)) return 0;
    const per = 100 / SECLEN(sections);
    const frac = lines.length ? lineOff / lines.length : 0;
    return Math.min(100, Math.round(secIdx * per + frac * per));
  }
}

function SECLEN(sections: DocSection[]): number { return Math.max(1, sections.length); }
function trunc(s: string, n: number): string { return s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s; }

/**
 * Render barrier: an overlay that throws (bad data shape, unexpected dictionary
 * payload) degrades to a themed error row. Without this, Ink crashes and the
 * alternate screen freezes at the last good frame — the reader looks dead but
 * no error is ever visible.
 */
class ErrorBarrier extends React.Component<{ label: string; children: React.ReactNode }, { err: string | null }> {
  readonly state: { err: string | null } = { err: null };
  static getDerivedStateFromError(e: unknown): { err: string } {
    return { err: e instanceof Error ? e.message.slice(0, 140) : String(e) };
  }
  render(): React.ReactNode {
    if (this.state.err) return <Text>{t.error(` ${this.props.label}: ${this.state.err} — esc recovers`)}</Text>;
    return this.props.children;
  }
}
