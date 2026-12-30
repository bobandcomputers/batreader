/**
 * Reader — chunked text column, typeset per the design language.
 * Centered reading column; theme (T) and font (F) pickers with user-level prefs;
 * in-book search (/), navigable TOC (t) and bookmarks ('), opt-in OCR (O).
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import chalk from 'chalk';
import { Box, Text, useInput, useIsScreenReaderEnabled, useWindowSize, type Key } from 'ink';
import { stripVTControlCharacters } from 'node:util';
import { randomUUID } from 'node:crypto';
import sliceAnsi from 'slice-ansi';
import { tail, truncVisual, visualWidth } from '../util/text.js';
import type { ReaderDocument, DocSection } from '../reader/doc-model.js';
import { stableIdFor } from '../reader/doc-model.js';
import { imageFrameRows, imageLayoutId, layoutSection, wrapText } from '../reader/layout.js';
import { findMatches, type BookMatch } from '../reader/search.js';
import { loadConfig } from '../config.js';
import { THEMES, getThemeName, setActiveTheme, themeNamesGrouped, currentBg } from './theme.js';
import { loadPrefs, savePrefs } from '../reader/prefs.js';
import { listSystemFonts, applyTerminalFont, fontSwitchSupported, type RankedFont } from '../reader/fonts.js';
import { tokenizeLines, previousTokens, type RsvpToken } from '../reader/speed.js';
import { detectPhrases, lookup } from '../dict/service.js';
import { explainInContext } from '../dict/context.js';
import { fetchFarsi } from '../dict/farsi.js';
import { loadVocabulary, saveVocabEntry, removeVocabEntry, setVocabNote, type VocabEntry } from '../dict/notebook.js';
import { sentenceForOccurrence, nthOccurrenceBefore, paragraphOf, wordsOfLine, type LineWord } from '../dict/words.js';
import { cleanWordToken, wordLinks } from '../dict/lemmatize.js';
import { listen } from './audio.js';
import type { ContextAnalysis } from '../dict/types.js';
import { moveWordCursor, findWordOnPage, firstLookupableFrom, wordAt, neighborsOf, reflowAnchor, reflowLine, reflowWord, revealExplainScroll, type WordCursor, type PanelState } from './word-lookup.js';
import { frameBottom, frameRow, frameTop } from './frame.js';
import { padRow } from './overlay.js';
import { LibraryWindow, windowSize } from './library-window.js';
import { center, hints, oneLine } from './shelf.js';
import { commandRow, headingIndent, pageLayout, pageRow, placeBudget, readingPlace, runningHead, speedRows, type Command } from './reader-page.js';
import { shortcutRows } from './shortcuts.js';
import { Sidebar, entryCovers, type SidebarEntry } from './sidebar.js';
import { getMouseRouter, type MouseEvent } from './mouse.js';
import { printableChunk } from './input-text.js';
import { t } from './theme.js';
import { loadProgress, saveProgress, readingPercent, ProgressConflict, type ProgressRecord, type Bookmark, type ProgressLocation, type SectionProgress } from '../reader/persistence.js';
import { anchorForLine, lineForAnchor } from '../reader/position.js';
import { readingStats } from '../reader/reading-stats.js';
import { cacheDir } from '../paths.js';
import { terminalImageRows } from './terminal-image.js';

export interface ReaderProps {
  doc: ReaderDocument;
  fingerprint: string;
  onExit: () => void;
  backToLibrary?: boolean;
  /** Older library entries may have a section but no detailed progress record. */
  lastSectionIdx?: number;
  /** Books open with chapters hidden unless explicitly requested. */
  initialSidebarOpen?: boolean;
}

type Mode = 'read' | 'search' | 'toc' | 'marks' | 'theme' | 'font' | 'rsvp' | 'word' | 'notebook' | 'note-input' | 'help';
type OcrState = 'idle' | 'running' | 'unavailable' | 'failed' | 'done';

type ScrollAnimation = { direction: -1 | 1; remaining: number; timer: ReturnType<typeof setTimeout> | null };
export function Reader({ doc: sourceDoc, fingerprint: sourceFingerprint, onExit, backToLibrary, initialSidebarOpen, lastSectionIdx }: ReaderProps): React.ReactElement {
  const { columns: cols, rows } = useWindowSize();
  const screenReader = useIsScreenReaderEnabled();
  const [panel, setPanel] = useState<PanelState | null>(null);
  const [panelScroll, setPanelScroll] = useState(0);
  const [lookupParent, setLookupParent] = useState<{ panel: PanelState; scroll: number; analysis: ContextAnalysis | null; note?: string }>();
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [audioError, setAudioError] = useState('');
  const playback = useRef<AbortController | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(initialSidebarOpen ?? false);
  const [sidebarScroll, setSidebarScroll] = useState(0);
  const [mouseOn, setMouseOn] = useState(true);
  const [sectionProgress, setSectionProgress] = useState<Record<string, SectionProgress>>({});
  const [widthFrac, setWidthFrac] = useState(() => Math.min(0.66, 77 / cols));
  const [focus, setFocus] = useState(false);
  const [readSection, setSecIdx] = useState(0);
  const [readLine, setLineOff] = useState(0);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [notice, setNotice] = useState('');
  const [remoteProgress, setRemoteProgress] = useState<ProgressRecord | null>(null);
  const revisionRef = useRef(0);
  const progressReady = useRef(false);
  const savingRef = useRef(false);
  const savedSignature = useRef('');
  const writerRef = useRef(`terminal-${randomUUID()}`);
  const [mode, setMode] = useState<Mode>('read');
  const [searchBuf, setSearchBuf] = useState('');
  const [query, setQuery] = useState('');
  const [wordBuf, setWordBuf] = useState(''); // word-select typeahead buffer
  const [farsiOn, setFarsiOn] = useState(false);
  const [matches, setMatches] = useState<BookMatch[]>([]);
  const [matchIdx, setMatchIdx] = useState(0);
  const [pickIdx, setPickIdx] = useState(0);
  const [themeBase, setThemeBase] = useState<string | null>(null); // theme active before live preview
  const [, setThemeTick] = useState(0);
  const [fontList, setFontList] = useState<RankedFont[] | null | undefined>(undefined); // undefined = not loaded
  const [fontPt, setFontPt] = useState<number | undefined>(undefined);
  const [ocrDoc, setOcrDoc] = useState<ReaderDocument | null>(null);
  const [terminalImages, setTerminalImages] = useState<Map<string, string[]>>(() => new Map());
  const [ocrState, setOcrState] = useState<OcrState>('idle');
  const [rsvp, setRsvp] = useState<{ secIdx: number; tokens: RsvpToken[]; i: number; playing: boolean; textWidth: number } | null>(null);
  const [wpm, setWpm] = useState(400);
  const [autoScroll, setAutoScroll] = useState(false);
  const [lps, setLps] = useState(6);
  const [wordCursor, setWordCursor] = useState<WordCursor>({ line: 0, word: 0 });
  const [analysis, setAnalysis] = useState<ContextAnalysis | null>(null);
  const [analysisNote, setAnalysisNote] = useState<string | undefined>(undefined);
  const [notebook, setNotebook] = useState<{ entries: VocabEntry[]; idx: number; detail: VocabEntry | null } | null>(null);
  const [noteBuf, setNoteBuf] = useState('');
  const [detailScroll, setDetailScroll] = useState(0);
  const lookupSeq = useRef(0);
  const scrollAnimationRef = useRef<ScrollAnimation | null>(null);
  const helpReturnModeRef = useRef<Mode>('read');
  const [helpScroll, setHelpScroll] = useState(0);

  const quiet = focus && (mode === 'read' || mode === 'help') && !autoScroll;
  const layout = pageLayout(cols, rows, widthFrac, sidebarOpen && !focus && !screenReader, !!panel, quiet);
  const { margin, railWidth, sbW, panelW, popupLookup, frameLeft, frameW, frameH, textW, gutter, header, footer, padding, page, contentTop } = layout;
  const doc = ocrDoc ?? sourceDoc;
  const fingerprint = ocrDoc ? sourceFingerprint + '#ocr' : sourceFingerprint;

  const sections = doc.sections;
  // Timed tokens refer to lines at the width where playback began. Keep those
  // references stable until we return to the full page, even after a resize.
  const secIdx = rsvp?.secIdx ?? readSection;
  const lineOff = rsvp?.tokens[rsvp.i]?.lineIdx ?? readLine;
  const sourceWidth = rsvp?.textWidth ?? textW;
  const sec: DocSection | undefined = sections[Math.min(secIdx, Math.max(0, sections.length - 1))];
  const currentChapter = doc.toc.findIndex((entry, i) =>
    entry.sectionIdx <= secIdx && secIdx < (doc.toc[i + 1]?.sectionIdx ?? sections.length));
  const lines = useMemo(() => (sec ? layoutSection(sec, sourceWidth) : []), [sec, sourceWidth]);
  const firstLine = Math.min(lineOff, Math.max(0, lines.length - page));

  useEffect(() => {
    const images = sec?.images ?? [];
    setTerminalImages(new Map());
    if (!images.length || chalk.level < 1 || screenReader) return;
    const width = Math.max(1, Math.min(sourceWidth, 72));
    const workerImages = images.map(image => ({ ...image, rows: imageFrameRows(image, sourceWidth) }));
    const workerFile = import.meta.url.endsWith('.ts') ? 'media-worker.ts' : 'media-worker.js';
    const worker = new Worker(new URL(`../reader/${workerFile}`, import.meta.url), {
      workerData: { directory: path.join(cacheDir(), 'content'), bookId: doc.bookId, width, images: workerImages },
    });
    const loaded = new Map<string, string[]>();
    worker.on('message', (result: { id: string; width: number; height: number; data: Uint8Array }) => {
      loaded.set(result.id, terminalImageRows(result.data, result.width, result.height));
      setTerminalImages(new Map(loaded));
    });
    worker.on('error', () => undefined);
    return () => { worker.removeAllListeners('message'); void worker.terminate(); };
  }, [doc.bookId, sec, sourceWidth, screenReader]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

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
      // theme: the user's saved pick wins, then config; no system detection —
      // a stale 'auto' from an older prefs file is ignored (light default stays)
      if (prefs.theme && prefs.theme !== 'auto' && setActiveTheme(prefs.theme)) setThemeTick((x) => x + 1);
      else if (cfg.reader.theme && setActiveTheme(cfg.reader.theme)) setThemeTick((x) => x + 1);
      if (prefs.wpm && prefs.wpm >= 100) setWpm(prefs.wpm);
      if (prefs.scrollLps && prefs.scrollLps >= 2) setLps(prefs.scrollLps);
      if (prefs.fontPt && prefs.fontPt >= 6) setFontPt(prefs.fontPt);
      setFarsiOn(prefs.farsi ?? cfg.dict.farsi);
      setAudioEnabled(cfg.dict.audio !== false);
      if (typeof prefs.mouse === 'boolean') setMouseOn(prefs.mouse);
      const rec = await loadProgress(sourceDoc.bookId);
      if (done) return;
      revisionRef.current = rec?.revision ?? 0;
      progressReady.current = true;
      if (rec) {
        setBookmarks(rec.bookmarks ?? []);
        setSectionProgress(rec.sections ?? {});
        const savedFraction = rec.prefs?.columnFrac ?? (rec.prefs?.columnWidth ? rec.prefs.columnWidth / 100 : widthFrac);
        const fraction = Math.max(0.35, Math.min(0.95, savedFraction));
        setWidthFrac(fraction);
        const sameBook = rec.fingerprint === fingerprint;
        const idx = rec.location.sectionId
          ? sections.findIndex((s) => s.stableId === rec.location.sectionId)
          : rec.location.sectionIdx;
        if (sections[idx]) {
          setSecIdx(idx);
          const width = pageLayout(cols, rows, fraction, sidebarOpen && !screenReader, false, false).textW;
          setLineOff(sameBook ? savedLine(sections[idx], rec.location, width) : 0);
          if (!sameBook) setNotice('Content changed. Resumed at section start.');
        } else if (sameBook && sections[rec.location.sectionIdx]) {
          // The same file may be divided into different chunks by a newer parser.
          setSecIdx(rec.location.sectionIdx);
          setNotice('Resumed at the saved section');
        } else {
          setNotice('The saved section is missing from this edition.');
        }
      } else if (lastSectionIdx !== undefined && lastSectionIdx > 0 && sections[lastSectionIdx]) {
        setSecIdx(lastSectionIdx);
        setNotice('Resumed at the saved section');
      }
    })();
    return () => { done = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceDoc.bookId]);

  // debounced autosave. The interval must be created ONCE: keying it on scroll
  // state resets the 10 s timer on every re-render, and during auto-scroll/
  // smooth scroll the view re-renders many times per second — the save would
  // never fire. persistNow reads the latest state through the ref instead.
  const autosaveRef = useRef<() => void>(() => {});
  autosaveRef.current = persistNow;
  useEffect(() => {
    const timer = setInterval(() => autosaveRef.current(), 2_000);
    return () => clearInterval(timer);
  }, []);

  const refreshRef = useRef<() => Promise<void>>(async () => {});
  refreshRef.current = async () => {
    const prefs = await loadPrefs();
    if (mode !== 'theme' && prefs.theme && prefs.theme !== getThemeName() && setActiveTheme(prefs.theme)) setThemeTick(x => x + 1);
    if (typeof prefs.farsi === 'boolean') setFarsiOn(prefs.farsi);
    if (!progressReady.current || savingRef.current) return;
    const latest = await loadProgress(doc.bookId);
    if (latest && (latest.revision ?? 0) > revisionRef.current && latest.writer !== writerRef.current) setRemoteProgress(latest);
  };
  useEffect(() => {
    const timer = setInterval(() => { void refreshRef.current().catch(() => undefined); }, 2_000);
    return () => clearInterval(timer);
  }, []);

  const sidebarEntries: SidebarEntry[] = useMemo(() => {
    if (doc.format === 'pdf') {
      // chapters from the PDF's outline (open.ts fills doc.toc): one row per
      // chapter, covering its page range — never a wall of page rows
      if (doc.toc.length >= 2) {
        return doc.toc.map((e, i) => ({
          sectionIdx: e.sectionIdx,
          endSectionIdx: (doc.toc[i + 1]?.sectionIdx ?? sections.length) - 1,
          title: e.title,
          level: 0,
          pct: null,
        }));
      }
      // no structure at all: collapsed page ranges (aim ~≤24 rows), still
      // one click to jump, current range starred — labeled with REAL page
      // numbers via each chunk's page/pageEnd, not row indices
      const size = Math.max(5, Math.min(25, Math.ceil(sections.length / 20)));
      const out: SidebarEntry[] = [];
      for (let start = 0; start < sections.length; start += size) {
        const end = Math.min(sections.length, start + size) - 1;
        const firstPage = sections[start]!.page ?? start + 1;
        const lastPage = sections[end]!.pageEnd ?? sections[end]!.page ?? end + 1;
        out.push({ sectionIdx: start, endSectionIdx: end, title: `Pages ${firstPage}–${lastPage}`, level: 0, pct: null });
      }
      return out;
    }
    // EPUB/TXT sections: rows for the sections that HAVE a title (from the
    // parser or the TOC), each covering the run of untitled sections that
    // follows it — the untitled filler spine files (covers, colophon, image
    // pages) must never become a wall of "Part N" rows. With no structure at
    // all and many sections, collapse into ranges like the PDF path does.
    const tocBySection = new Map(doc.toc.map((e) => [e.sectionIdx, e.title]));
    const titleOf = (s: DocSection, i: number): string | undefined => tocBySection.get(i) ?? s.title;
    const titledIdx = sections.map((s, i) => (titleOf(s, i) ? i : -1)).filter((i) => i >= 0);
    if (titledIdx.length >= 2) {
      const out: SidebarEntry[] = [];
      // sections before the first titled one (cover, copyright…) — one row
      if (titledIdx[0]! > 0) {
        out.push({ sectionIdx: 0, endSectionIdx: titledIdx[0]! - 1, title: `Sections 1–${titledIdx[0]}`, level: 0, pct: null });
      }
      titledIdx.forEach((idx, n) => {
        const end = (n + 1 < titledIdx.length ? titledIdx[n + 1]! : sections.length) - 1;
        const s = sections[idx]!;
        out.push({
          sectionIdx: idx,
          endSectionIdx: end,
          title: titleOf(s, idx)!,
          level: s.kind === 'heading' ? 1 : 0,
          pct: null,
        });
      });
      return out;
    }
    if (sections.length > 24) {
      const size = Math.max(5, Math.min(25, Math.ceil(sections.length / 20)));
      const out: SidebarEntry[] = [];
      for (let start = 0; start < sections.length; start += size) {
        const end = Math.min(sections.length, start + size) - 1;
        out.push({ sectionIdx: start, endSectionIdx: end, title: `Sections ${start + 1}–${end + 1}`, level: 0, pct: null });
      }
      return out;
    }
    return sections.map((s, i) => ({
      sectionIdx: i,
      title: titleOf(s, i) ?? (s.kind === 'implicit' ? `Part ${i + 1}` : `Section ${i + 1}`),
      level: s.kind === 'heading' ? 1 : 0,
      pct: null,
    }));
  }, [doc, sections]);

  const currentEntry = sidebarEntries.findIndex(entry => entryCovers(entry, secIdx));
  function openContents(): void {
    if (!sidebarEntries.length) { setNotice('No sections in this book.'); return; }
    setPickIdx(Math.max(0, currentEntry));
    setMode('toc');
  }

  function openHelp(): void {
    stopSmoothScroll();
    if (mode !== 'help') helpReturnModeRef.current = mode;
    setHelpScroll(0);
    setMode('help');
  }

  useInput((input, key) => {
    if (remoteProgress && (input === 'R' || input === 'K')) {
      revisionRef.current = remoteProgress.revision ?? 0;
      if (input === 'R') {
        const idx = remoteProgress.location.sectionId
          ? sections.findIndex(s => s.stableId === remoteProgress.location.sectionId)
          : remoteProgress.location.sectionIdx;
        if (sections[idx]) {
          setSecIdx(idx);
          setLineOff(savedLine(sections[idx], remoteProgress.location, textW));
        }
        setBookmarks(remoteProgress.bookmarks ?? []);
        setSectionProgress(remoteProgress.sections ?? {});
      }
      savedSignature.current = '';
      setRemoteProgress(null);
      setNotice(input === 'R' ? 'Resumed the other session.' : 'Continuing at this position.');
      return;
    }
    const isReadScroll = mode === 'read' && (key.upArrow || key.downArrow || key.pageUp || key.pageDown || input === 'j' || input === 'k' || input === 'b' || input === ' ');
    if (!isReadScroll) stopSmoothScroll();
    if (mode === 'help') {
      if (key.escape || input === '?') { setMode(helpReturnModeRef.current); return; }
      const step = key.pageUp || key.pageDown ? helpPage : 1;
      if (key.upArrow || input === 'k' || key.pageUp) setHelpScroll(Math.max(0, helpStart - step));
      if (key.downArrow || input === 'j' || key.pageDown) setHelpScroll(Math.min(helpMax, helpStart + step));
      return;
    }
    // Search and note fields must accept '?' as ordinary text. All other
    // navigable reader screens can open help and return to their prior state.
    if (input === '?' && mode !== 'search' && mode !== 'note-input') { openHelp(); return; }
    if (mode === 'rsvp') return rsvpInput(input, key);
    if (mode === 'search') return searchInput(input, key);
    if (mode === 'word') return wordInput(input, key);
    if (mode === 'notebook') return notebookInput(input, key);
    if (mode === 'note-input') return noteInput(input, key);
    if (mode === 'toc' || mode === 'marks' || mode === 'theme' || mode === 'font') return pickerInput(input, key);

    if (key.escape && query) { setQuery(''); setMatches([]); setNotice(''); return; }
    if (input === 'q' || key.escape) { persistNow(); onExit(); return; }
    if (input === 'z') { setFocus(value => !value); setNotice(''); return; }
    if (key.upArrow || key.downArrow || input === 'j' || input === 'k') {
      const up = key.upArrow || input === 'k';
      if (autoScroll) {
        const speed = Math.min(20, Math.max(2, lps + (up ? 1 : -1)));
        setLps(speed);
        savePrefs({ scrollLps: speed });
      } else smoothScrollBy((up ? -1 : 1) * (key.upArrow || key.downArrow ? 3 : 1));
      return;
    }
    if (key.pageDown || input === ' ') {
      if (autoScroll) { setAutoScroll(false); setNotice(`Auto-scroll paused at ${lps} lines/s. S resumes.`); return; }
      smoothScrollBy(page);
      return;
    }
    if (key.pageUp || input === 'b') { smoothScrollBy(-page); return; }
    // frac stays raw in state (clamp happens at width computation) so narrowing
    // at the floor and widening back — or the reverse — returns the exact width
    if (input === '[' || key.leftArrow) setWidthFrac((f) => f - 0.08);
    if (input === ']' || key.rightArrow) setWidthFrac((f) => f + 0.08);
    if (input === 't') { openContents(); return; }
    if (input === '<') return jumpToSection(secIdx - 1);
    if (input === '>') return jumpToSection(secIdx + 1);
    if (input === 'G') return jumpToSection(sections.length - 1);
    if (input === 'g') return jumpToSection(0);
    if (input === 'c') {
      if (layout.canShowSidebar && !screenReader) {
        setSidebarOpen(!sbW); setFocus(false);
      } else openContents();
      return;
    }
    if (input === 'm') {
      const next = !mouseOn;
      setMouseOn(next);
      savePrefs({ mouse: next });
      setNotice(next
        ? 'Mouse on. Click to translate. Shift+drag selects text.'
        : 'Mouse off. Drag to select text.');
      return;
    }
    if (input === 'M') bookmark();
    if (input === "'") { if (bookmarks.length) { setMode('marks'); setPickIdx(0); } else setNotice('Press M to add a bookmark.'); }
    if (input === '/') { setMode('search'); setSearchBuf(''); setNotice(''); }
    if (input === 'n') jumpMatch(1);
    if (input === 'N') jumpMatch(-1);
    if (input === '+' || input === '=') void changeFontSize(1);
    if (input === '-' || input === '_') void changeFontSize(-1);
    if (input === 'T') {
      // live-preview picker: cursor starts on the active theme; moving applies
      // the theme under the cursor immediately, ⏎ keeps it, esc reverts
      setThemeBase(getThemeName());
      setPickIdx(Math.max(0, themeNamesGrouped().ordered.indexOf(getThemeName())));
      setMode('theme');
    }
    if (input === 'F') { setMode('font'); setPickIdx(0); void ensureFontList(); }
    if (input === 'w' || input === 'f') {
      const cursor = firstLookupableFrom(lines, firstLine);
      if (!cursor) { setNotice('No words to select here.'); return; }
      setPanel(null); setAnalysis(null); setAnalysisNote(undefined); setWordCursor(cursor); setWordBuf(''); setMode('word'); setNotice('');
    }
    if (input === 'V') { void openNotebook(); }
    if (input === 'R') startRsvp();
    if (input === 'S') {
      const next = !autoScroll;
      setAutoScroll(next);
      setNotice(next ? '' : 'Auto-scroll off');
      return;
    }
    if (input === 'O') void startOcr();
  });

  /* ---- fast reading: RSVP + paced auto-scroll ---- */

  function buildTokensFor(fromSec: number, fromLine: number) {
    for (let s = Math.max(0, fromSec); s < sections.length; s++) {
      const tokens = tokenizeLines(layoutSection(sections[s], textW), s === fromSec ? fromLine : 0);
      if (tokens.length) return { secIdx: s, tokens, textWidth: textW };
    }
    return null;
  }

  function startRsvp(): void {
    if (sections.length === 0) { setNotice('No text to read.'); return; }
    const built = buildTokensFor(secIdx, lineOff);
    if (!built) { setNotice('No text left to read.'); return; }
    setAutoScroll(false);
    setRsvp({ ...built, i: 0, playing: true });
    setMode('rsvp');
    setNotice('');
  }

  function exitRsvp(end = false): void {
    setSecIdx(secIdx);
    setLineOff(sec && sourceWidth !== textW ? reflowLine(lines, layoutSection(sec, textW), lineOff) : lineOff);
    setRsvp(null);
    setMode('read');
    if (end) setNotice('End of book.');
  }

  function rsvpInput(input: string, key: Key): void {
    if (key.escape || input === 'q') { exitRsvp(); return; }
    if (input === ' ') { setRsvp((r) => (r ? { ...r, playing: !r.playing } : r)); return; }
    if (key.upArrow || key.downArrow) {
      const speed = Math.max(100, Math.min(1200, wpm + (key.upArrow ? 25 : -25)));
      setWpm(speed);
      savePrefs({ wpm: speed });
      return;
    }
    if (input === '+' || input === '=') void changeFontSize(1);
    if (input === '-' || input === '_') void changeFontSize(-1);
    if (key.rightArrow) {
      setRsvp((r) => {
        if (!r) return r;
        if (r.i + 1 < r.tokens.length) return { ...r, i: r.i + 1, playing: false };
        const built = buildTokensFor(r.secIdx + 1, 0);
        return built ? { ...built, i: 0, playing: false } : r;
      });
      return;
    }
    if (key.leftArrow) {
      setRsvp((r) => {
        if (!r) return r;
        if (r.i > 0) return { ...r, i: r.i - 1, playing: false };
        // at the section's first word: jump back into the previous section's tail
        const back = previousTokens(sections, textW, r.secIdx, layoutSection);
        return back ? { ...back, textWidth: textW, i: back.tokens.length - 1, playing: false } : r;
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
        if (built) setRsvp({ ...built, i: 0, playing: true });
        else exitRsvp(true);
      }
    }, Math.max(40, (60_000 / wpm) * tok.pause));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, rsvp, wpm, textW, sections]);

  // paced auto-scroll: advance one line every 1000/lps ms, wrapping across sections
  const advanceRef = useRef(advance);
  advanceRef.current = advance;
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    if (!autoScroll || mode !== 'read') return;
    const iv = setInterval(() => advanceRef.current(1), Math.max(30, Math.round(1000 / lps)));
    return () => clearInterval(iv);
  }, [autoScroll, mode, lps]);

  useEffect(() => () => {
    if (scrollAnimationRef.current?.timer) clearTimeout(scrollAnimationRef.current.timer);
  }, []);

  /* ---- dictionary: word selection, lookup panel, vocabulary notebook ---- */

  const baseWord = panel && panel.kind !== 'loading' && !lookupParent
    ? wordLinks(panel.word, panel.kind === 'entry' ? panel.result.entry : null, farsiOn ? panel.farsi : null)
      .find(link => link.sense === undefined || (panel.kind === 'entry' && link.sense === panel.senseIdx))?.word
    : undefined;

  useEffect(() => {
    setPlaying(false);
    setAudioError('');
    return () => { playback.current?.abort(); playback.current = null; };
  }, [panel?.word]);

  function toggleAudio(): void {
    if (!panel || !audioEnabled) return;
    if (playback.current) { playback.current.abort(); playback.current = null; setPlaying(false); return; }
    const controller = new AbortController();
    playback.current = controller;
    setAudioError('');
    setPlaying(true);
    void listen(panel.word, controller.signal).catch(error => {
      if (!controller.signal.aborted) setAudioError(error instanceof Error ? error.message : 'Pronunciation unavailable.');
    }).finally(() => {
      if (playback.current === controller) { playback.current = null; setPlaying(false); }
    });
  }

  function backToWord(): void {
    if (!lookupParent) return;
    lookupSeq.current++;
    setPanel(lookupParent.panel);
    setPanelScroll(lookupParent.scroll);
    setAnalysis(lookupParent.analysis);
    setAnalysisNote(lookupParent.note);
    setLookupParent(undefined);
    setNotice('');
  }

  function wordInput(input: string, key: Key): void {
    // With the panel open, modified arrows resize the text column while plain
    // arrows keep browsing the selected word.
    if (panel && key.ctrl && (key.leftArrow || key.rightArrow)) {
      setWidthFrac((f) => f + (key.rightArrow ? 0.08 : -0.08));
      return;
    }
    if (panel && panel.kind === 'entry' && (input === ',' || input === '.')) {
      const count = Array.isArray(panel.result.entry!.senses) ? panel.result.entry!.senses.length : 0;
      if (!count) return;
      // sense walk rewrites the entry in place — keep the user's scroll slot
      // (clamped by LookupPanel); snapping to the top yanks them off the
      // translation they were reading
      setPanel({ ...panel, senseIdx: Math.max(0, Math.min(count - 1, panel.senseIdx + (input === '.' ? 1 : -1))) });
      return;
    }
    if (panel) {
      if (input === 'a') { toggleAudio(); return; }
      if (lookupParent && (key.escape || key.backspace)) { backToWord(); return; }
      if (key.return && baseWord) { void translateAt(wordCursor, 'base'); return; }
      if (input === '[') { setPanelScroll((s) => Math.max(0, s - panelHeight())); return; }
      if (input === ']') { setPanelScroll((s) => Math.min(panelMaxScroll(), s + panelHeight())); return; }
      if (key.pageUp || input === 'k' || input === 'K') { setPanelScroll((s) => Math.max(0, s - (key.pageUp ? panelHeight() : 1))); return; }
      if (key.pageDown || input === 'j' || input === 'J') { setPanelScroll((s) => Math.min(panelMaxScroll(), s + (key.pageDown ? panelHeight() : 1))); return; }
    }
    if (key.escape) {
      if (panel) { lookupSeq.current++; setPanel(null); setAnalysis(null); setAnalysisNote(undefined); return; }
      if (wordBuf) { setWordBuf(''); setNotice(''); return; } // first esc clears the typeahead
      setMode('read');
      setNotice('');
      return;
    }
    if (panel && input === 'q') { persistNow(); onExit(); return; }

    const move = (dLine: number, dWord: number): void => {
      const next = moveWordCursor(lines, wordCursor, dLine, dWord);
      setWordBuf('');
      setWordCursor(next);
      setNotice('');
      if (panel) void translateAt(next);
    };
    if (key.upArrow) { move(-1, 0); return; }
    if (key.downArrow) { move(1, 0); return; }
    if (key.leftArrow || (panel && input === 'h')) { move(0, -1); return; }
    if (key.rightArrow || (panel && input === 'l')) { move(0, 1); return; }

    if (key.return) { void translateAt(wordCursor); return; }
    if (input === (panel ? 's' : 'S')) { setWordBuf(''); void saveSelection(); return; }
    if (input === (panel ? 'e' : 'E')) { void translateAt(wordCursor, 'explain'); return; }
    if (input === (panel ? 'p' : 'P')) { void translateAt(wordCursor, 'phrase'); return; }
    if (input === 'F') {
      setWordBuf('');
      setFarsiOn(!farsiOn);
      savePrefs({ farsi: !farsiOn });
      setNotice(`Persian translations ${farsiOn ? 'off' : 'on'}.`);
      return;
    }
    if (!panel) {
      if (input === '[') { setWidthFrac((f) => f - 0.08); return; }
      if (input === ']') { setWidthFrac((f) => f + 0.08); return; }
      if (key.backspace || key.delete) { setWordBuf((b) => b.slice(0, -1)); return; }
      const chunk = printableChunk(input);
      if (chunk && !key.ctrl && !key.meta) { setWordBuf((b) => (b + chunk).slice(0, 24)); return; }
    }
  }

  function selectionAt(cursor: WordCursor): { word: string; sentence: string } | null {
    const hit = wordAt(lines, cursor);
    if (!hit) return null;
    const token = cleanWordToken(hit.word.text);
    if (!token) return null;
    const para = paragraphOf(lines, cursor.line);
    const occurrence = nthOccurrenceBefore(para.text, para.wordsBefore + hit.word.wordIdx, token);
    const sentence = sentenceForOccurrence(para.text, occurrence, token) ?? para.text.slice(0, 300);
    return { word: hit.word.text, sentence: sentence.replace(/(^| )## /g, '$1') };
  }

  async function translateAt(cursor: WordCursor, action: 'define' | 'explain' | 'phrase' | 'base' = 'define'): Promise<void> {
    setWordBuf('');
    const sel = action !== 'define' && panel && panel.kind !== 'loading' ? panel : selectionAt(cursor);
    if (!sel) { setNotice('Select a word first.'); return; }
    const neighbors = neighborsOf(lines, cursor);
    const word = action === 'phrase'
      ? (panel?.kind === 'entry' ? panel.result.phraseCandidates : detectPhrases(sel.word, neighbors))[0]
      : action === 'base' ? baseWord : sel.word;
    if (!word) { setNotice('No phrase found here.'); return; }
    if (action === 'base' && panel) {
      setLookupParent({ panel, scroll: panelScroll, analysis, note: analysisNote });
    } else if (action !== 'explain') setLookupParent(undefined);
    const seq = ++lookupSeq.current;
    setNotice('');
    setPanel({ kind: 'loading', word });
    setPanelScroll(0);
    setAnalysis(null);
    setAnalysisNote(undefined);
    try {
      const cfg = await loadConfig();
      if (seq !== lookupSeq.current) return;
      setAudioEnabled(cfg.dict.audio !== false);
      const res = await lookup(word, cfg.dict, action === 'base' || action === 'phrase' || (lookupParent && action === 'explain') ? undefined : neighbors);
      if (seq !== lookupSeq.current) return; // a newer selection superseded this one
      if (res.entry && res.entry.senses.length) {
        const lemma = res.entry.lemma;
        setPanel({ kind: 'entry', word, lemma, result: res, senseIdx: 0, sentence: sel.sentence });
        if (action === 'explain') void runExplain(word, res.entry, sel.sentence, cfg);
      } else {
        setPanel({ kind: 'notfound', word, sentence: sel.sentence, note: res.note });
      }
    } catch (e) {
      // a failed lookup is a message, never a broken reader
      if (seq === lookupSeq.current) {
        setPanel({ kind: 'notfound', word, sentence: sel.sentence, note: `Lookup failed. ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` });
      }
    }
  }

  // The optional translation follows the visible entry, even if F was pressed
  // while the dictionary was loading. Ignore a late response after selection changes.
  const translateWord = farsiOn && panel && panel.kind !== 'loading' && !panel.farsi ? panel.word : null;
  useEffect(() => {
    if (!translateWord) return;
    let cancelled = false;
    void (async () => {
      const cfg = await loadConfig();
      if (cancelled) return;
      const farsi = await fetchFarsi(cleanWordToken(translateWord).toLowerCase(), cfg.dict);
      if (!cancelled && farsi) setPanel(p => p?.word === translateWord ? { ...p, farsi } : p);
    })();
    return () => { cancelled = true; };
  }, [translateWord]);

  async function runExplain(word: string, entry: import('../dict/types.js').DictEntry | null, sentence: string, cfg: Awaited<ReturnType<typeof loadConfig>>): Promise<void> {
    const seq = lookupSeq.current;
    setAnalysisNote('Getting an explanation…');
    try {
      const out = await explainInContext(word, entry, sentence, cfg);
      if (seq !== lookupSeq.current) return;
      setAnalysis(out.analysis);
      setAnalysisNote(out.unavailable);
    } catch (e) {
      if (seq === lookupSeq.current) setAnalysisNote(`explanation failed: ${e instanceof Error ? e.message.slice(0, 80) : String(e)}`);
    }
  }

  async function saveSelection(): Promise<void> {
    if (panel?.kind === 'loading') { setNotice('Wait for the definition to load.'); return; }
    const entryPanel = panel?.kind === 'entry' ? panel : null;
    const sel = panel ?? selectionAt(wordCursor);
    if (!sel) { setNotice('Select a word first.'); return; }
    // Quick-save can use an existing definition without starting an online lookup.
    const entry = panel ? entryPanel?.result.entry : (await lookup(sel.word, { ...(await loadConfig()).dict, online: false })).entry;
    const sense = entry?.senses[entryPanel?.senseIdx ?? 0];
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
      ? `Saved “${cleanWordToken(sel.word)}” to vocabulary.`
      : `Already saved “${cleanWordToken(sel.word)}”.`);
  }

  async function openNotebook(): Promise<void> {
    const entries = await loadVocabulary();
    setNotebook({ entries, idx: 0, detail: null });
    setMode('notebook');
    setNotice('');
  }

  function notebookInput(input: string, key: Key): void {
    const nb = notebook;
    if (!nb) { setMode('read'); return; }
    const max = Math.max(0, nb.entries.length - 1);
    if (key.escape || input === 'V' || input === 'q') { setMode('read'); setNotice(''); return; }
    const move = key.upArrow || input === 'k' || (key.tab && key.shift) ? -1
      : key.downArrow || input === 'j' || key.tab ? 1 : key.pageUp ? -pickWin : key.pageDown ? pickWin : 0;
    if (move && nb.detail) setDetailScroll(Math.max(0, Math.min(detailMax, detailStart + move)));
    else if (move) setNotebook({ ...nb, idx: Math.max(0, Math.min(max, nb.idx + move)) });
    if (key.return && nb.entries[nb.idx]) {
      setDetailScroll(0);
      setNotebook({ ...nb, detail: nb.detail ? null : nb.entries[nb.idx] });
    }
    if (input === 'd' && nb.entries[nb.idx]) {
      void (async () => {
        await removeVocabEntry(nb.entries[nb.idx]!.id);
        const entries = await loadVocabulary();
        setNotebook({ entries, idx: Math.min(nb.idx, Math.max(0, entries.length - 1)), detail: null });
        setNotice(`Removed “${nb.entries[nb.idx]!.word}” from vocabulary.`);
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
          setNotice('Note saved.');
        })();
      } else setMode('notebook');
      return;
    }
    const chunk = printableChunk(input);
    if (chunk && !key.ctrl && !key.meta) setNoteBuf((b) => b + chunk);
  }

  function renderLine(line: string, absLine: number): string {
    const imageLine = imageLayoutId(line);
    if (imageLine) {
      const image = sec?.images?.find(item => item.id === imageLine.id);
      if (imageLine.row === -1) return image?.caption ? t.dim(truncVisual(image.caption, sourceWidth)) : '';
      const art = terminalImages.get(imageLine.id)?.[imageLine.row];
      if (art) return art;
      if (imageLine.row === 0) return t.secondary(truncVisual(`Image: ${image?.alt || image?.caption || 'Illustration'}`, sourceWidth));
      if (imageLine.row === 1) return t.dim('Image preview unavailable in this terminal.');
      return '';
    }
    const heading = line.startsWith('## ');
    const display = heading ? line.slice(3) : line;
    const style = !heading ? t.text : absLine === 0 ? t.label : t.subheading;
    const word = mode === 'word' && absLine === wordCursor.line ? wordsOfLine(line)[wordCursor.word] : null;
    if (word) {
      const start = Math.max(0, word.start - (heading ? 3 : 0));
      const end = start + word.text.length;
      return style(display.slice(0, start)) + t.now(display.slice(start, end)) + style(display.slice(end));
    }
    if (query && mode !== 'word') {
      const start = display.toLowerCase().indexOf(query.toLowerCase());
      if (start >= 0) {
        const active = matches[matchIdx]?.sectionIdx === secIdx && matches[matchIdx]?.lineOff === absLine;
        const end = start + query.length;
        return style(display.slice(0, start)) + (active ? t.now : t.highlight)(display.slice(start, end)) + style(display.slice(end));
      }
    }
    return style(display);
  }

  // Latest committed position. advance/back must never mutate other state
  // INSIDE a setLineOff updater: updaters must be pure and React may replay
  // them (interrupted renders, StrictMode) — each replay of the old
  // `setSecIdx` inside the updater queued ANOTHER section jump, so a scroll
  // landing on a chunk edge could skip whole chapters. Both parts of the
  // position are now set at top level, and posRef mirrors optimistically so
  // back-to-back calls (momentum bursts) read fresh values.
  const posRef = useRef({ secIdx, lineOff });
  posRef.current = { secIdx, lineOff };

  function advance(n: number): void {
    const { secIdx: s, lineOff: off } = posRef.current;
    // the tail page is the flow anchor: once the chunk's last lines are all on
    // screen, one more step moves to the next chapter. Scrolling into a
    // half-empty tail page first (off + n past lines.length) produced presses
    // that moved NOTHING visible before the hop — worse right after widening,
    // when the chunk shrinks to a screen or two.
    const maxOff = Math.max(0, lines.length - page);
    const cur = Math.min(off, maxOff);
    const next = cur + n;
    // A large step (page-size) from mid-chunk overshoots the tail page — land
    // on it instead of skipping its unseen lines; only a step taken while the
    // end is ALREADY on screen flows to the next chapter.
    const endVisible = cur + page >= lines.length;
    if (next > maxOff && !endVisible) {
      setLineOff(maxOff);
      posRef.current = { secIdx: s, lineOff: maxOff };
      return;
    }
    if (next > maxOff && s < sections.length - 1) {
      setSecIdx(s + 1);
      setLineOff(0);
      posRef.current = { secIdx: s + 1, lineOff: 0 };
      return;
    }
    if (next > maxOff) {
      if (autoScroll) { setAutoScroll(false); setNotice('End of book.'); }
      setLineOff(maxOff);
      posRef.current = { secIdx: s, lineOff: maxOff };
      return;
    }
    setLineOff(next);
    posRef.current = { secIdx: s, lineOff: next };
  }

  /** Mirror of advance: scrolling up past a chunk's start flows into the previous chunk's tail. */
  function back(n: number): void {
    const { secIdx: s, lineOff: off } = posRef.current;
    const prev = Math.min(off, Math.max(0, lines.length - page)) - n;
    if (prev >= 0) {
      setLineOff(prev);
      posRef.current = { secIdx: s, lineOff: prev };
      return;
    }
    if (s > 0) {
      const prevLines = layoutSection(sections[s - 1]!, textW).length;
      setSecIdx(s - 1);
      // land on the previous chunk's TAIL PAGE — a full screen of its end —
      // matching advance's tail-page anchor; |prev| lines from the absolute
      // end showed a mostly-empty screen
      setLineOff(Math.max(0, prevLines - page));
      posRef.current = { secIdx: s - 1, lineOff: Math.max(0, prevLines - page) };
      return;
    }
    setLineOff(0);
    posRef.current = { secIdx: s, lineOff: 0 };
  }

  function smoothScrollBy(delta: number): void {
    if (!delta) return;
    const current = scrollAnimationRef.current;
    const direction = delta > 0 ? 1 : -1;
    if (current && current.direction === direction) {
      // momentum cap: terminals coalesce a flick into bursts of wheel reports;
      // without a ceiling the animation keeps stepping long after the gesture
      // ended, carrying the view across chunk boundaries nobody asked for
      current.remaining = Math.min(current.remaining + Math.abs(delta), page * 2);
      return;
    }
    if (current?.timer) clearTimeout(current.timer);
    const animation: ScrollAnimation = {
      direction,
      remaining: Math.abs(delta),
      timer: null,
    };
    scrollAnimationRef.current = animation;
    const step = (): void => {
      if (scrollAnimationRef.current !== animation) return;
      const before = posRef.current.secIdx;
      (animation.direction > 0 ? advanceRef.current : backRef.current)(1);
      animation.remaining -= 1;
      // Park at the last full page. A new gesture at the edge can cross once.
      const painted = paintedRef.current;
      const edge = animation.direction > 0 ? Math.max(0, painted.lines.length - painted.page) : 0;
      if (posRef.current.secIdx !== before || posRef.current.lineOff === edge || !animation.remaining) {
        scrollAnimationRef.current = null;
        return;
      }
      animation.timer = setTimeout(step, 16);
    };
    // the first step is deferred one frame, not run synchronously: a flick's
    // coalesced wheel ticks arrive in one burst — running the first step
    // immediately would cross a short chunk's edge at once, end the gesture,
    // and let the remaining ticks start fresh gestures that skip chapter by
    // chapter. Deferred, they coalesce into ONE animation that crosses once.
    animation.timer = setTimeout(step, 16);
  }

  function stopSmoothScroll(): void {
    const animation = scrollAnimationRef.current;
    if (animation?.timer) clearTimeout(animation.timer);
    scrollAnimationRef.current = null;
  }

  function bookmark(): void {
    if (!sec) return;
    if (marked) { setNotice('Already bookmarked.'); return; }
    const excerpt = lines.slice(firstLine, firstLine + page).find(line => line.trim())?.replace(/^## /, '');
    const label = excerpt || sec.title || pageLabel || `Section ${secIdx + 1}`;
    const bm: Bookmark = { sectionId: sec.stableId, sectionIdx: secIdx, lineOff, textWidth: textW, anchor: anchorForLine(sec, sourceWidth, lineOff), label: trunc(label, 90), createdAt: Date.now() };
    const next = [bm, ...bookmarks].slice(0, 50);
    setBookmarks(next);
    persistNow(next);
    setNotice("Bookmark saved. ' opens marks.");
  }

  function persistNow(marks = bookmarks): void {
    if (!sec || !progressReady.current || savingRef.current || remoteProgress) return;
    const location = { sectionId: sec.stableId, sectionIdx: secIdx, lineOff, textWidth: sourceWidth, anchor: anchorForLine(sec, sourceWidth, lineOff) };
    const signature = JSON.stringify([location, marks, widthFrac, sectionProgress]);
    if (signature === savedSignature.current) return;
    savingRef.current = true;
    void saveProgress({ bookId: doc.bookId, format: doc.format, fingerprint, writer: writerRef.current,
      location, ...readingStats(doc, location), bookmarks: marks, prefs: { columnFrac: widthFrac }, sections: sectionProgress, updatedAt: Date.now() }, revisionRef.current)
      .then(saved => { revisionRef.current = saved.revision ?? 0; savedSignature.current = signature; })
      .catch(error => {
        if (error instanceof ProgressConflict && error.current) setRemoteProgress(error.current);
        else setNotice('Progress could not be saved. Check that your state folder is writable.');
      }).finally(() => { savingRef.current = false; });
  }

  function searchInput(input: string, key: Key): void {
    if (key.escape) { setMode('read'); return; }
    if (key.backspace || key.delete) { setSearchBuf((b) => b.slice(0, -1)); return; }
    if (key.return) {
      if (!searchBuf.trim()) { setMode('read'); return; } // empty query = just close the prompt
      const found = findMatches(doc, searchBuf, textW);
      setQuery(found.length ? searchBuf.trim() : '');
      setMatches(found);
      setMatchIdx(0);
      setMode('read');
      if (found.length === 0) { setNotice(searchBuf.trim().length < 2 ? 'Enter at least two characters.' : `No matches for “${searchBuf.trim()}”`); return; }
      goTo(found[0]);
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
  }

  function pickList(): { items: string[]; badges?: string[] } {
    if (mode === 'theme') {
      // light-terminal themes first (the default scheme), then dark-terminal
      // ones — two explicit groups, the user's pick is always manual
      const names = themeNamesGrouped().ordered;
      return { items: names, badges: names.map((n) => THEMES[n]!.description) };
    }
    if (mode === 'font') {
      const list = fontList ?? [];
      return { items: list.map((f) => f.name), badges: list.map((f) => f.tier) };
    }
    if (mode === 'toc') return { items: sidebarEntries.map(e => e.title), badges: sidebarWithPct.map(e => e.pct === null ? '' : `${e.pct}%`) };
    return { items: bookmarks.map(b => b.label ?? 'Bookmark'), badges: bookmarks.map(b => `§ ${b.sectionIdx + 1}`) };
  }

  function pickerInput(input: string, key: Key): void {
    const { items } = picker!;
    const max = Math.max(0, items.length - 1);
    if (key.escape || input === 'q') {
      // closing without ⏎ cancels the live preview: restore the entry theme
      if (mode === 'theme' && themeBase) previewTheme(themeBase);
      setThemeBase(null);
      setMode('read');
      return;
    }
    const move = (delta: number): void => {
      const next = Math.max(0, Math.min(max, pickIdx + delta));
      if (next === pickIdx) return;
      setPickIdx(next);
      if (mode === 'theme') previewTheme(items[next]!); // apply under the cursor, live
    };
    if (key.upArrow || input === 'k' || (key.tab && key.shift)) { move(-1); return; }
    if (key.downArrow || input === 'j' || key.tab) { move(1); return; }
    if (key.home) { move(-pickIdx); return; }
    if (key.end) { move(max - pickIdx); return; }
    if (key.pageUp) { move(-pickWin); return; }
    if (key.pageDown) { move(pickWin); return; }
    if (key.return && items.length > 0) {
      const idx = Math.min(pickIdx, max);
      if (mode === 'theme') { pickTheme(items[idx]!); setThemeBase(null); }
      else if (mode === 'font') pickFont(items[idx]!);
      else if (mode === 'toc') {
        const entry = sidebarEntries[idx];
        if (entry) jumpToSection(entry.sectionIdx);
      } else {
        const bm = bookmarks[idx];
        if (bm) {
          const sidx = sections.findIndex((s) => s.stableId === bm.sectionId);
          if (sidx >= 0) { setSecIdx(sidx); setLineOff(savedLine(sections[sidx], bm, textW)); setNotice(`→ ${trunc(bm.label ?? 'bookmark', 48)}`); }
          else setNotice('This bookmark points to a missing section.');
        }
        setMode('read');
      }
    }
  }

  /**
   * Live theme preview: apply the theme under the picker cursor WITHOUT saving
   * prefs — ⏎ commits via pickTheme, esc reverts to the entry theme.
   */
  function previewTheme(name: string): void {
    if (name === getThemeName()) return;
    setActiveTheme(name);
    setThemeTick((x) => x + 1);
  }

  function pickTheme(name: string): void {
    if (!setActiveTheme(name)) return;
    savePrefs({ theme: name });
    setThemeTick((x) => x + 1);
    setNotice(`Saved ${name} for the library and all books.`);
    setMode('read');
  }

  async function pickFont(family: string): Promise<void> {
    savePrefs({ font: family });
    const applied = await applyTerminalFont(family, { size: fontPt });
    setNotice(applied
      ? `Applied ${family}${fontPt ? ` at ${fontPt} pt` : ''}.`
      : `Saved ${family}. Set it in terminal settings.`);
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
      setNotice(`Saved ${next} pt. Press F to choose a font.`);
      return;
    }
    const applied = await applyTerminalFont(prefs.font, { size: next });
    setNotice(applied
      ? `${prefs.font} at ${next} pt`
      : `Saved ${next} pt. Use terminal zoom to resize text.`);
  }

  function jumpMatch(dir: 1 | -1): void {
    if (matches.length === 0) { setNotice('Press / to search the book.'); return; }
    const next = (matchIdx + dir + matches.length) % matches.length;
    setMatchIdx(next);
    goTo(matches[next]);
    setNotice('');
  }

  function goTo(m: BookMatch): void {
    setSecIdx(m.sectionIdx);
    setLineOff(m.lineOff);
  }

  /** A chapter jump also closes any lookup attached to the previous page. */
  function jumpToSection(idx: number): void {
    if (idx < 0 || idx >= sections.length) return;
    lookupSeq.current++;
    setNotice('');
    setSecIdx(idx);
    setLineOff(0);
    setPanel(null);
    setLookupParent(undefined);
    setAnalysis(null);
    setAnalysisNote(undefined);
    setWordBuf('');
    setMode('read');
  }

  async function startOcr(): Promise<void> {
    if (!doc.needsOcr || ocrState === 'running') return;
    setOcrState('running');
    setNotice('');
    try {
      const { ocrToolAvailable, ocrPdf } = await import('../reader/formats/pdf-ocr.js');
      if (!(await ocrToolAvailable())) {
        setOcrState('unavailable');
        setNotice('OCR unavailable. Install ocrmypdf and Tesseract.');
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
        images: doc.sections.flatMap(section => section.images ?? []).filter(image => image.page === s.page),
        page: s.page,
      }));
      setOcrDoc({ ...doc, sections: ocrSections, needsOcr: false, warnings: [...doc.warnings, ...warnings, 'OCR text may contain errors.'] });
      setOcrState('done');
      setSecIdx(0); setLineOff(0); setQuery(''); setMatches([]);
      setNotice(`OCR found ${v.words} words.`);
    } catch (e) {
      setOcrState('failed');
      setNotice(`OCR failed: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
    }
  }

  const title = oneLine(doc.meta.title ?? '') || 'Untitled';
  const chapter = oneLine(sec?.title ?? doc.toc[currentChapter]?.title ?? '');
  const pageLabel = sec?.page ? (sec.pageEnd && sec.pageEnd !== sec.page ? `pp. ${sec.page}–${sec.pageEnd}` : `p. ${sec.page}`) : '';
  const markLines = useMemo(() => sec ? bookmarks.filter(mark => mark.sectionId === sec.stableId)
    .map(mark => savedLine(sec, mark, textW)) : [], [sec, bookmarks, textW]);
  const marked = markLines.includes(lineOff);
  const pct = readingPercent(sections.length, secIdx, lineOff, lines.length);
  const sidebarRows = frameH - 2;
  const dialog = windowSize(frameW, frameH, mode === 'theme' ? 58 : mode === 'help' ? 72 : 66);
  const pickWin = Math.max(1, dialog.capacity - Number(mode === 'font'));
  const detailRows = mode === 'notebook' && notebook?.detail ? vocabularyDetail(notebook.detail, dialog.inner) : [];
  const detailMax = Math.max(0, detailRows.length - pickWin);
  const detailStart = Math.min(detailScroll, detailMax);

  // E can open a narrower page. Measure the explanation in the new panel,
  // including any setup message when explanations are disabled.
  useLayoutEffect(() => {
    if (!analysis && !analysisNote) return;
    const { lines, explainStart } = panelContent();
    const height = panelHeight();
    setPanelScroll(scroll => revealExplainScroll(scroll, height, lines.length, explainStart));
  }, [analysis, analysisNote]);

  // Search results are line offsets, which only apply at the width used for the search.
  const searchWidth = useRef(textW);
  useEffect(() => {
    if (mode !== 'read') return;
    if (query && searchWidth.current !== textW) {
      const found = findMatches(doc, query, textW);
      setMatches(found);
      // The first painted line still belongs to the old width at this point.
      setMatchIdx(index => Math.max(0, Math.min(index, found.length - 1)));
      if (!found.length) { setQuery(''); setNotice('No matches at this column width.'); }
    }
    searchWidth.current = textW;
  }, [mode, textW, query, doc]);
  const shortcuts = mode === 'help' ? helpLines(dialog.width) : [];
  const helpPage = dialog.capacity;
  const helpMax = Math.max(0, shortcuts.length - helpPage);
  const helpStart = Math.min(helpScroll, helpMax);

  // live per-chapter progress: how deep into the current chunk the view has
  // reached — feeds the sidebar percentages and is persisted for next time
  const seen = Math.min(lines.length, rsvp ? lineOff + 1 : firstLine + page);
  useEffect(() => {
    if (!sec || lines.length === 0) return;
    setSectionProgress((m) => {
      const prev = m[sec.stableId];
      if (prev && prev.maxLine >= seen && prev.lines === lines.length) return m;
      const previous = prev?.lines ? Math.round(Math.min(1, prev.maxLine / prev.lines) * lines.length) : 0;
      return { ...m, [sec.stableId]: { maxLine: Math.max(previous, seen), lines: lines.length } };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sec, lines, seen]);

  // Keep the current chapter visible when the viewport changes.
  useEffect(() => {
    const idx = currentEntry;
    if (idx < 0) return;
    setSidebarScroll((s) => {
      if (idx < s) return idx;
      if (idx >= s + sidebarRows) return Math.max(0, idx - sidebarRows + 1);
      return Math.min(s, Math.max(0, sidebarEntries.length - sidebarRows));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEntry, sidebarEntries.length, sidebarRows, sbW]);

  // A PDF chapter may span many chunks. Its furthest point includes the
  // chunks before the one being read, plus the visible fraction of that chunk.
  const sidebarWithPct: SidebarEntry[] = sidebarEntries.map((e) => {
    const end = Math.min(e.endSectionIdx ?? e.sectionIdx, sections.length - 1);
    for (let i = end; i >= e.sectionIdx; i--) {
      const p = sectionProgress[sections[i].stableId];
      if (p?.lines) return { ...e, pct: readingPercent(end - e.sectionIdx + 1, i - e.sectionIdx, p.maxLine, p.lines) };
    }
    return e;
  });
  const picker = mode === 'toc' || mode === 'marks' || mode === 'theme' || mode === 'font' ? pickList() : null;

  // The handler reads the last committed layout so clicks use the visible page.
  const geometry = { ...layout, sec, lineOff, firstLine, lines, mode, entries: sidebarWithPct, scroll: sidebarScroll, panelOpen: !!panel };
  const paintedRef = useRef(geometry);
  useLayoutEffect(() => {
    const before = paintedRef.current;
    paintedRef.current = geometry;
    // A resume or a jump supplies its own position. For a resize, use the text
    // that was on screen before the new column was laid out.
    if (rsvp || before.textW === textW || before.sec !== sec || before.lineOff !== lineOff) return;
    if (mode === 'word' || (mode === 'help' && helpReturnModeRef.current === 'word')) {
      const next = reflowWord(before.lines, lines, wordCursor);
      setWordCursor(next);
      const offset = reflowAnchor(wordCursor.line, before.firstLine, page, next.line);
      setLineOff(Math.min(offset, Math.max(0, lines.length - page)));
    } else {
      setLineOff(reflowLine(before.lines, lines, lineOff));
    }
  });
  const mouseHandlerRef = useRef<(e: MouseEvent) => void>(() => {});
  mouseHandlerRef.current = (e) => {
    const g = paintedRef.current;
    const overSidebar = g.sbW > 0 && e.x >= g.margin && e.x < g.margin + g.sbW;
    if (g.mode !== 'read' && g.mode !== 'word') return;
    if (e.kind === 'wheel-up' || e.kind === 'wheel-down') {
      if (overSidebar) {
        const max = Math.max(0, g.entries.length - (g.frameH - 2));
        setSidebarScroll((s) => Math.max(0, Math.min(max, s + (e.kind === 'wheel-down' ? 2 : -2))));
        return;
      }
      if (g.panelOpen) {
        stopSmoothScroll();
        setPanelScroll((s) => Math.max(0, Math.min(panelMaxScroll(), s + (e.kind === 'wheel-down' ? 3 : -3))));
        return;
      }
      smoothScrollBy(e.kind === 'wheel-down' ? 2 : -2);
      return;
    }
    if (e.kind !== 'down') return;
    stopSmoothScroll();
    if (g.panelOpen) {
      const left = g.popupLookup ? g.frameLeft + Math.floor((g.frameW - g.panelW) / 2) : cols - g.margin - g.panelW;
      if (e.x >= left && e.x < left + g.panelW) {
        const content = panelContent();
        const height = Math.min(content.lines.length, panelHeight());
        const top = g.header + (g.popupLookup ? Math.max(0, Math.floor((g.frameH - height - 3) / 2)) : 0);
        const row = e.y - top - 1;
        const start = Math.min(panelScroll, content.lines.length - height);
        if (row >= 0 && row < height) content.actions.get(start + row)?.();
        return;
      }
      if (g.popupLookup) return;
    }
    if (overSidebar) {
      // sidebar column: rows start below the frame's top edge
      const row = e.y - g.header - 1;
      const entry = g.entries[row + g.scroll];
      if (row >= 0 && row < g.frameH - 2 && entry) jumpToSection(entry.sectionIdx);
      return;
    }
    const col = e.x - g.frameLeft - g.gutter;
    const contentRow = e.y - g.contentTop;
    if (process.env.BATREADER_MOUSE_DEBUG || process.env.BOOKFIND_MOUSE_DEBUG) {
      const dbgLine = g.lines[g.firstLine + contentRow];
      setNotice(`DBG y${e.y} r${contentRow} lo${g.firstLine} c${col} ct${g.contentTop} | ${dbgLine !== undefined ? truncVisual(dbgLine.replace(/^## /, ''), 24) : 'off-screen'}`);
    }
    if (contentRow < 0 || contentRow >= g.page || col < 0 || col >= g.textW) return;
    const absLine = g.firstLine + contentRow;
    if (absLine >= g.lines.length) return;
    const line = g.lines[absLine]!;
    // Word offsets are UTF-16 indices. The mouse reports terminal cells.
    const cell = col - headingIndent(line, g.textW) + (line.startsWith('## ') ? 3 : 0);
    const colInLine = sliceAnsi(line, 0, Math.max(0, cell)).length;
    const words = wordsOfLine(line);
    if (words.length === 0) return;
    // a click between words, off by a column, or anywhere else on a text line
    // still means "this line" — snap to the nearest word instead of dying
    const hit = words.find((w) => colInLine >= w.start && colInLine < w.end) ?? nearestWord(words, colInLine);
    if (!hit || !cleanWordToken(hit.text)) return;
    const cursor: WordCursor = { line: absLine, word: hit.wordIdx };
    setPanel(null);
    setAnalysis(null);
    setAnalysisNote(undefined);
    setWordCursor(cursor);
    setWordBuf('');
    setMode('word');
    void translateAt(cursor);
  };
  useEffect(() => {
    const router = getMouseRouter();
    if (!router) return;
    const off = router.subscribe((e) => mouseHandlerRef.current(e));
    return () => { off(); router.setEnabled(false); };
  }, []);
  // capture follows the toggle — without it terminals send no mouse bytes and
  // native text selection (Shift+drag) works as usual
  useEffect(() => {
    const router = getMouseRouter();
    if (router) router.setEnabled(mouseOn);
  }, [mouseOn]);

  // live typeahead (word select, panel closed): whenever the buffer changes,
  // land the word cursor on the first on-screen match — no match → the cursor
  // holds; the prompt shows the match count
  const wordHit = mode === 'word' && !panel && wordBuf ? findWordOnPage(lines, firstLine, page, wordBuf) : null;
  useEffect(() => {
    if (mode !== 'word' || panel || !wordBuf) return;
    if (wordHit) setWordCursor(wordHit.match);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, panel, wordBuf, lineOff, page, lines]);

  useEffect(() => {
    if (mode !== 'word') return;
    if (wordCursor.line < firstLine) setLineOff(Math.max(0, wordCursor.line));
    else if (wordCursor.line >= firstLine + page) setLineOff(Math.max(0, wordCursor.line - page + 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, wordCursor, firstLine, page]);

  if (!screenReader && (cols < 20 || rows < 6)) return <Text>{t.secondary(trunc('Enlarge terminal', cols))}</Text>;

  const sectionCount = sections.length ? `${secIdx + 1}/${sections.length}` : '';
  const position = sectionCount && frameW >= 46 ? `Section ${sectionCount}` : sectionCount;
  const topEdge = frameTop({ title: sbW && chapter ? chapter : title, right: quiet ? `${pct}%` : position, width: frameW });
  const blank = pageRow('', frameW, gutter);
  const bodyRows = readingRows();
  const pad = Array<string>(padding).fill(blank);
  const bg = [topEdge, ...pad, ...bodyRows, ...pad, frameBottom(frameW)];
  const actions: Command[] = [];
  if (mode === 'read') {
    if (marked || bookmarks.length) actions.push(["'", marked ? 'Bookmarked' : `Marks (${bookmarks.length})`]);
    if (!marked && sec) actions.push(['M', 'Bookmark']);
    actions.push(['q', backToLibrary ? 'Library' : 'Close']);
  }
  const popup = readerWindow();
  const controls = commands();
  if (screenReader) {
    if (popup) return popup;
    const text = bodyRows.map(row => stripVTControlCharacters(row).slice(1, -1).trim());
    const selected = mode === 'word' && wordAt(lines, wordCursor)?.word.text;
    const status = [title, doc.meta.author, chapter, sectionCount ? `Section ${secIdx + 1} of ${sections.length}` : '', `${pct}% of book`];
    return <Text>{[status.filter(Boolean).join(', '), ...text, selected ? `Selected, ${selected}` : '',
      stripVTControlCharacters(contextLine()), stripVTControlCharacters(controls)].filter(Boolean).join('\n')}</Text>;
  }
  return (
    <Box flexDirection="column" width={cols} height={rows} backgroundColor={currentBg()}>
      {header === 2 && <Text> </Text>}
      {header > 0 && <Text>{center(runningHead(railWidth, doc.format, doc.meta.author ?? '', actions), cols)}</Text>}
      <Box flexDirection="row" height={frameH} paddingLeft={margin}>
        {sbW > 0 && <Box flexDirection="column" width={sbW}>
          <ErrorBarrier label="contents">
            <Sidebar title={title} entries={sidebarWithPct} currentSectionIdx={secIdx} width={sbW} rows={sidebarRows} scroll={sidebarScroll} />
          </ErrorBarrier>
        </Box>}
        <Box flexDirection="column" marginLeft={frameLeft - margin - sbW} width={frameW}>
          {popup ?? bg.map((row, i) => <Text key={i}>{row}</Text>)}
        </Box>
        {panel && !popupLookup && <Box flexDirection="column" marginLeft={cols - margin - panelW - frameLeft - frameW} width={panelW}>
          <ErrorBarrier label="lookup panel"><LookupPanel /></ErrorBarrier>
        </Box>}
      </Box>
      {footer >= 2 && <Text>{center(readingPlace(railWidth, contextLine(), pct), cols)}</Text>}
      {footer > 0 && <Text>{center(controls, cols)}</Text>}
      {footer === 3 && <Text> </Text>}
    </Box>
  );

  function contextLine(): string {
    const budget = placeBudget(railWidth, pct);
    if (ocrState === 'running') return t.secondary(trunc('Running OCR…', budget));
    if (mode === 'search') return t.label('Find  ') + t.text(tail(searchBuf, budget - 7) + '▌');
    if (mode === 'word' && !panel && wordBuf) {
      const count = wordHit ? `${wordHit.count} found` : 'No match';
      const result = budget > 22 ? `   ${count}` : '';
      return t.label('Word  ') + t.text(tail(wordBuf, budget - 7 - result.length) + '▌') + t.secondary(result);
    }
    if (remoteProgress) return t.warning(trunc('Another session has newer progress. R Resume it / K Keep this position', budget));
    if (notice) return t.dimItalic(trunc(oneLine(notice), budget));
    if (mode === 'rsvp' && rsvp) return t.accent(trunc(`${wpm} wpm  ·  ${rsvp.playing ? 'Playing' : 'Paused'}  ·  ${rsvp.i + 1}/${rsvp.tokens.length}`, budget));
    if (mode === 'word' && !panel) return t.secondary(trunc('Type the first letters of a word to select it.', budget));
    if (autoScroll && mode === 'read') return t.accent(trunc(`Auto-scroll  ·  ${lps} lines/s`, budget));
    if (query && mode === 'read') return t.highlight(trunc(`${matchIdx + 1}/${matches.length}  ·  “${query}”`, budget));
    const end = Math.min(lines.length, firstLine + page);
    const showChapter = chapter && !sbW && (!sec?.title || firstLine > 0);
    const location = pageLabel || (end ? `Lines ${firstLine + 1}–${end} of ${lines.length}` : '');
    const label = showChapter ? `▸ ${chapter}` : location;
    const detail = showChapter && pageLabel ? `  ·  ${pageLabel}`
      : end && lines.length > page ? `  ·  ${Math.round(100 * end / lines.length)}% of section` : '';
    const room = detail && budget >= visualWidth(detail) + 14 ? budget - visualWidth(detail) : budget;
    return (showChapter ? t.highlight : t.secondary)(trunc(label, room)) + (room < budget ? t.secondary(detail) : '');
  }

  function commands(): string {
    const bar = (primary: Command, rest: Command[], end?: Command) => commandRow(railWidth, primary, rest, end);
    if (mode === 'search') return bar(['Enter', 'Find'], [], ['Esc', 'Cancel']);
    if (mode === 'rsvp') return bar(['Space', rsvp?.playing ? 'Pause' : 'Play'], [['←→', 'Step'], ['↑↓', 'Speed'], ['?', 'Help']], ['Esc', 'Back']);
    if (mode === 'word') return panel
      ? bar(['s', 'Save'], [['j/k', 'Scroll'], ['e', 'Explain'], ['←→', 'Word'], [',/.', 'Meaning'], ['p', 'Phrase'], ['?', 'Help']], ['Esc', lookupParent ? 'Back' : 'Close'])
      : bar(['Enter', 'Translate'], [['←→', 'Word'], ['↑↓', 'Line'], ['S', 'Save'], ['?', 'Help']], ['Esc', wordBuf ? 'Clear' : 'Back']);
    if (mode === 'note-input') return bar(['Enter', 'Save note'], [], ['Esc', 'Cancel']);
    if (mode === 'notebook') return bar(['Esc', 'Close'], notebook?.entries.length ? [['n', 'Note'], ['d', 'Delete']] : []);
    if (mode === 'help') return bar(['Esc', 'Close help'], [['↑↓', 'Scroll'], ['PgUp/PgDn', 'Page']], ['?', 'Close']);
    if (picker) return bar(['↑↓', mode === 'theme' ? 'Preview' : 'Move'], [['PgUp/PgDn', 'Page'], ['Home/End', 'First/last']]);
    if (autoScroll) return bar(['Space', 'Pause'], [['↑↓', 'Speed'], ['S', 'Stop']]);
    if (query) return bar(['n', 'Next'], [['N', 'Previous'], ['/', 'Find']], ['Esc', 'Clear']);
    const keys: Command[] = [['z', 'Focus'], ['c', sbW ? 'Hide chapters' : 'Chapters'], ['/', 'Find'], ['w', 'Word'], ['T', 'Theme'], ['t', 'Contents'], ['S', 'Auto-scroll']];
    if (!header) keys.unshift(['q', backToLibrary ? 'Library' : 'Close']);
    return bar(doc.needsOcr && ocrState === 'idle' ? ['O', 'OCR'] : ['Space', 'Page'], keys);
  }

  function readingRows(): string[] {
    if (rsvp) {
      const tok = rsvp.tokens[rsvp.i]!;
      const context = rsvp.playing ? '' : lines[tok.lineIdx]?.replace(/^## /, '') ?? '';
      return speedRows(tok.word, tok.orp, context, textW, page).map(row => pageRow(row, frameW, gutter));
    }
    const body = lines.slice(firstLine, firstLine + page).map((line, i) => {
      const index = firstLine + i;
      if (!line) return blank;
      return pageRow(renderLine(line, index), frameW, gutter + headingIndent(line, textW));
    });
    if (!body.length || (doc.needsOcr && !lines.some(line => line.trim()))) {
      body.length = 0;
      const label = sec?.page
        ? (sec.pageEnd && sec.pageEnd !== sec.page ? `on pages ${sec.page}–${sec.pageEnd}` : `on page ${sec.page}`)
        : sec ? 'in this section' : 'in this book';
      const message = (str: string, style = t.text) => {
        for (const line of wrapText(str, textW)) body.push(pageRow(center(style(line), textW), frameW, gutter));
      };
      message(`No readable text ${label}.`, t.label);
      if (doc.needsOcr && ocrState !== 'running') {
        const hint = ocrState === 'unavailable' ? 'Install ocrmypdf to read scans.' : 'Press O to run OCR on this PDF.';
        message(hint);
      } else if (secIdx + 1 < sections.length && !doc.needsOcr) {
        message('Press > for the next section.');
      }
      body.unshift(...Array<string>(Math.max(0, Math.floor((page - body.length) / 2))).fill(blank));
    }
    while (body.length < page) body.push(blank);
    return body.slice(0, page);
  }

  /** Full keyboard reference — grouped, scrollable through every terminal height. */
  function helpLines(colW: number): string[] {
    return shortcutRows([
      ['START HERE', [
        ['↑↓ / wheel', 'Scroll the page'],
        ['Click a word', 'Show its translation'],
        ['? / Esc', 'Close help'],
      ]],
      ['READING VIEW', [
        ['j / k', 'Scroll down or up one line'],
        ['Space / PgDn', 'Page down or pause auto-scroll'],
        ['PgUp / b', 'Page up'],
        ['< / >', 'Previous or next section'],
        ['g / G', 'First or last section'],
        ['z', 'Hide or restore the reading controls'],
        ['c', 'Show chapters beside the page or in a narrow window'],
        ['t', 'Open the table of contents'],
        ["' / M", 'View bookmarks or set one here'],
        ['/', 'Find text in the book'],
        ['n / N', 'Next or previous match. Esc clears the search.'],
        ['[ / ] or ←→', 'Narrow or widen the reading column'],
        ['T', 'Choose a theme'],
        ['F', 'Choose a font'],
        ['+ / -', 'Change font size in supported terminals'],
        ['V', 'Open saved vocabulary'],
        ['q / Esc', 'Save your place and close the book'],
      ]],
      ['SPEED READING', [
        ['R', 'Read one word at a time. Space pauses, ←→ steps.'],
        ['S', 'Start or stop auto-scroll'],
        ['↑↓', 'Adjust speed in either mode'],
        ['Esc', 'Return from single-word reading to the page'],
      ]],
      ['WORD LOOKUP', [
        ['w / f', 'Select a word. Type its first letters to jump.'],
        ['↑↓ / ←→', 'Move by line or word'],
        ['Enter', 'Look up the selected word'],
        ['S / E / P', 'Save, explain or find a phrase with the panel closed'],
        ['F', 'Turn Persian translations on or off'],
        ['Esc', 'Clear typed letters or leave word selection'],
      ]],
      ['TRANSLATION PANEL', [
        ['↑↓ / ←→', 'Select by line or word in the book'],
        ['Ctrl+←/→', 'Narrow or widen the reading column'],
        ['j / k', 'Scroll the translation by one line'],
        ['[ / ]', 'Page through the translation, like PgUp / PgDn'],
        [', / .', 'Previous or next meaning'],
        ['a', 'Listen to the word or stop playback'],
        ['Enter', 'Look up the linked word in this meaning'],
        ['s / e / p', 'Save, explain or find a phrase'],
        ['Esc', 'Return to the original word or close the panel'],
      ]],
      ['MOUSE', [
        ['m', 'Turn mouse support on or off'],
        ['Shift+drag', 'Select text in the terminal'],
        ['Click', 'Jump to a chapter or translate a word'],
        ['Wheel', 'Scroll the chapter list, open translation or book'],
      ]],
      ['OTHER', [
        ['O', 'Run OCR on a scanned PDF with ocrmypdf'],
      ]],
    ], colW - 4);
  }

  function readerWindow(): React.ReactElement | null {
    const { width, inner } = dialog;
    const window = (name: string, lines: string[], keys: Command[], right?: string) => (
      <LibraryWindow bg={bg} cols={frameW} width={width} title={name} right={right} lines={lines} footer={hints(inner, keys)} />
    );
    if (mode === 'help') {
      const slice = shortcuts.slice(helpStart, helpStart + helpPage);
      const count = `${helpStart + 1}–${helpStart + slice.length}/${shortcuts.length}`;
      return window('READER SHORTCUTS', slice, [['Esc/?', 'Close'], ['↑↓', 'Scroll'], ['PgUp/PgDn', 'Page']], count);
    }
    if (panel && (popupLookup || screenReader)) {
      const content = panelContent().lines;
      const start = Math.min(panelScroll, Math.max(0, content.length - panelHeight()));
      const visible = content.slice(start, start + panelHeight());
      const count = content.length > panelHeight() ? `${start + 1}–${start + visible.length}/${content.length}` : '';
      return <LibraryWindow bg={bg} cols={frameW} width={panelW} title="DICTIONARY" right={count}
        lines={visible} footer={hints(panelW - 4, [['Esc', lookupParent ? 'Back' : 'Close'], ['j/k', 'Scroll'], ['s', 'Save']])} />;
    }
    if (mode === 'note-input') {
      return window('NOTE', [t.label(trunc(notebook?.entries[notebook.idx]?.word ?? '', inner)), t.text(tail(noteBuf, inner - 1) + '▌')], [['Enter', 'Save'], ['Esc', 'Cancel']]);
    }
    if (mode === 'notebook' && notebook) {
      const { entries, idx, detail } = notebook;
      if (!entries.length) return window('VOCABULARY', wrapText('No saved words yet. Press w to select a word, then S to save it.', inner).slice(0, pickWin).map(t.secondary), [['Esc', 'Back']]);
      if (detail) {
        const slice = detailRows.slice(detailStart, detailStart + pickWin);
        return window('VOCABULARY', slice, [['Enter', 'List'], ['↑↓', 'Scroll'], ['n', 'Note'], ['Esc', 'Close']],
          detailMax ? `${detailStart + 1}–${detailStart + slice.length}/${detailRows.length}` : '');
      }
      const start = Math.max(0, Math.min(idx - Math.floor(pickWin / 2), entries.length - pickWin));
      const view = entries.slice(start, start + pickWin).map((entry, i) => {
        const selected = i + start === idx;
        const text = oneLine(`${entry.word}  ·  ${entry.definition}`);
        return (selected ? t.now : t.text)((selected ? '▸ ' : '  ') + padRow(trunc(text, inner - 2), inner - 2));
      });
      return window('VOCABULARY', view, [['Enter', 'Details'], ['n', 'Note'], ['d', 'Delete'], ['Esc', 'Close']], `${idx + 1} of ${entries.length}`);
    }
    if (!picker || !(mode === 'toc' || mode === 'marks' || mode === 'theme' || mode === 'font')) return null;
    const { items, badges } = picker!;
    const winStart = Math.max(0, Math.min(pickIdx - Math.floor(pickWin / 2), Math.max(0, items.length - pickWin)));
    const heading = { toc: 'TABLE OF CONTENTS', marks: 'BOOKMARKS', theme: 'THEME', font: 'FONT' }[mode];
    const position = items.length ? `${pickIdx + 1} of ${items.length}` : '';
    const visibleItems = items.slice(winStart, winStart + pickWin);
    const canSwitch = mode === 'font' && fontSwitchSupported();
    const fontMessage = fontList === undefined ? 'Loading system fonts…'
      : fontList === null ? 'Install fontconfig to list fonts.'
      : !items.length ? 'No system fonts found.'
      : canSwitch ? 'Reading fonts appear first.' : 'Apply the font in terminal settings.';
    const action = mode === 'theme' ? 'Save' : mode === 'font' ? (canSwitch ? 'Apply' : 'Save') : 'Jump';
    const keys: Command[] = [['Esc', mode === 'theme' ? 'Revert' : 'Back']];
    if (items.length) keys.unshift(['Enter', action]);
    const view = visibleItems.map((item, i) => {
      const abs = winStart + i;
      const selected = abs === pickIdx;
      const badge = mode === 'theme' && inner < 53 ? THEMES[item].scheme : badges?.[abs];
      const label = badge && badge !== 'other' && inner > 16 ? `  ${badge}` : '';
      const available = inner - 2 - visualWidth(label);
      const name = padRow(trunc(oneLine(item), available), available);
      return selected ? t.now('▸ ' + name + label) : t.text('  ' + name) + t.secondary(label);
    });
    if (mode === 'font') view.unshift(t.secondary(trunc(fontMessage, inner)));
    return window(heading, view, keys, position);
  }

  // The docked panel reserves two borders and a command or scroll row.
  function panelHeight(): number {
    return popupLookup || screenReader ? dialog.capacity : frameH - 3;
  }

  function panelMaxScroll(): number {
    return Math.max(0, panelContent().lines.length - panelHeight());
  }

  function lookupWrap(txt: string | undefined, pw: number): string[] {
    const safe = typeof txt === 'string' ? txt : txt === undefined || txt === null ? '' : String(txt);
    return wrapText(safe.replace(/\s+/g, ' '), pw);
  }

  // The ASCII prefix keeps the line left-aligned. The terminal orders the Persian run.
  function pushFarsi(out: string[], farsi: import('../dict/types.js').FarsiTranslation | undefined, base: number): void {
    if (!farsiOn || !farsi?.text) return;
    out.push('');
    lookupWrap(farsi.text, base - 5).forEach((l, i) => out.push(i === 0 ? t.accent(` FA · ${l}`) : t.accent(`     ${l}`)));
    if (farsi.others) lookupWrap(farsi.others, base - 4).forEach((l) => out.push(t.dim(`   ${l}`)));
  }

  function panelContent() {
    const actions = new Map<number, () => void>();
    if (!panel) return { lines: [], explainStart: -1, actions };
    const ai = analysis;
    const base = Math.max(12, panelW - 4);
    const out: string[] = [];
    let explainStart = -1;
    // Keep clickable rows paired with the wrapped text, including in the popup.
    const action = (label: string, run: () => void) => {
      for (const line of lookupWrap(label, base)) {
        actions.set(out.length, run);
        out.push(t.accent(line));
      }
    };
    const controls = () => {
      if (audioEnabled) action(playing ? 'a  Stop audio' : 'a  Listen', toggleAudio);
      action('e  Explain this word in context', () => void translateAt(wordCursor, 'explain'));
      if (audioError) lookupWrap(audioError, base).forEach(line => out.push(t.warning(line)));
      if (baseWord) action(`Enter  Look up “${baseWord}”`, () => void translateAt(wordCursor, 'base'));
    };
    if (lookupParent) action(`Esc  Back to “${cleanWordToken(lookupParent.panel.word)}”`, backToWord);
    if (panel.kind === 'loading') {
      lookupWrap(`Looking up “${panel.word}”…`, base).forEach(line => out.push(t.secondary(line)));
      controls();
      return { lines: out, explainStart, actions };
    }
    if (panel.kind === 'notfound') {
      out.push(t.warning(trunc(panel.word, base)));
      controls();
      lookupWrap(panel.note || 'No definition found.', base).forEach(line => out.push(t.secondary(line)));
      pushFarsi(out, panel.farsi, base);
      return { lines: out, explainStart, actions };
    }
    const entry = panel.result.entry!;
    const rawSenses: unknown = entry.senses;
    const senses: Array<{ pos?: string; definition?: string; examples?: string[]; synonyms?: string[]; }> =
      Array.isArray(rawSenses) ? rawSenses as never[] : [{ definition: '(entry has no usable definition)' }];
    const sense = senses[Math.max(0, Math.min(panel.senseIdx, senses.length - 1))] ?? senses[0]!;

    const headword = cleanWordToken(panel.word);
    const headText = headword + (typeof entry.phonetic === 'string' ? `  ${entry.phonetic}` : '');
    lookupWrap(headText, base).forEach(line => out.push(t.label(line)));
    controls();
    if (panel.result.phraseCandidates.length) {
      action(`p  Look up “${panel.result.phraseCandidates[0]!}”`, () => void translateAt(wordCursor, 'phrase'));
    }
    if (entry.lemma && entry.lemma !== headword.toLowerCase() && entry.lemma !== baseWord) {
      lookupWrap(`From ${entry.lemma}`, base).forEach(line => out.push(t.secondary(line)));
    }
    if (typeof sense.pos === 'string') lookupWrap(sense.pos, base - 2).forEach((l) => out.push(t.accent(` ${l}`)));
    lookupWrap(typeof sense.definition === 'string' ? sense.definition : '(definition missing)', base - 2)
      .forEach((l) => out.push(t.text(` ${l}`)));
    pushFarsi(out, panel.farsi, base);

    if (sense.examples?.length) {
      out.push('');
      lookupWrap(sense.examples[0]!, base - 8).forEach((l, i) => out.push(t.dimItalic(`   ${i === 0 ? 'e.g. ' : '     '}${l}`)));
    }
    if (panel.sentence) {
      out.push('');
      lookupWrap(`“${panel.sentence}”`, base - 2).forEach((l) => out.push(t.dim(` ${l}`)));
    }
    if (ai) {
      explainStart = out.length;
      out.push('');
      lookupWrap(ai.explanation, base - 5).forEach((l, i) => out.push(i === 0 ? t.highlight(` AI · ${l}`) : t.highlight(`     ${l}`)));
      if (ai.paraphrase) lookupWrap(ai.paraphrase, base - 4).forEach((l) => out.push(t.secondary(`    ${l}`)));
      if (ai.examples.length) {
        out.push(t.secondary('    Three more examples:'));
        ai.examples.forEach((example, index) => lookupWrap(`${index + 1}. ${example}`, base - 7).forEach((l, i) => out.push(t.secondary(`    ${i === 0 ? '' : '   '}${l}`))));
      }
      if (ai.idiom) lookupWrap(ai.idiom, base - 4).forEach((l) => out.push(t.warning(`    ${l}`)));
      if (ai.ambiguous) out.push(t.warning('    multiple readings are plausible here'));
    } else if (analysisNote) {
      explainStart = out.length;
      out.push('');
      lookupWrap(analysisNote, base - 4).forEach((l, i) => out.push(t.dim(` ${i === 0 ? '' : '  '}${l}`)));
    }
    if (sense.synonyms?.length) {
      out.push('');
      lookupWrap(sense.synonyms.join(', '), base - 11).forEach((l, i) => out.push(t.secondary(` ${i === 0 ? 'synonyms: ' : '          '}${l}`)));
    }
    if (senses.length > 1) {
      out.push('');
      lookupWrap(`sense ${Math.min(panel.senseIdx, senses.length - 1) + 1}/${senses.length} · ,/. more meanings`, base - 1)
        .forEach((l) => out.push(t.dim(` ${l}`)));
    }
    out.push('');
    lookupWrap(`source: ${[...(entry.sources ?? []), ...(ai ? [`ai:${ai.model}`] : [])].join(' + ')}`, base - 1)
      .forEach((l) => out.push(t.dim(` ${l}`)));
    if (ai) lookupWrap('AI generated the explanation.', base - 2).forEach((l) => out.push(t.dim(` ${l}`)));
    return { lines: out, explainStart, actions };
  }

  function LookupPanel(): React.ReactElement {
    if (!panel) return <></>;
    const body = panelHeight();
    const { lines } = panelContent();
    const maxScroll = Math.max(0, lines.length - body);
    const start = Math.max(0, Math.min(panelScroll, maxScroll));
    const slice = lines.slice(start, start + body);
    return (
      <Box flexDirection="column">
        <Text>{frameTop({ title: 'DICTIONARY', width: panelW })}</Text>
        {slice.map((l, i) => <Text key={i}>{frameRow(l, panelW)}</Text>)}
        {/* keep the panel full-height: short entries pad to the body budget so
            the bottom edge sits at the terminal's last row like the other frames */}
        {body > slice.length && Array.from({ length: body - slice.length }, (_, i) => <Text key={`p${i}`}>{frameRow('', panelW)}</Text>)}
        <Text>{frameRow(maxScroll > 0
          ? t.secondary(`${start + 1}–${start + slice.length} of ${lines.length}`)
          : hints(panelW - 4, [['e', 'Explain'], ['s', 'Save'], ['p', 'Phrase']]), panelW)}</Text>
        <Text>{frameBottom(panelW)}</Text>
      </Box>
    );
  }

}

function savedLine(section: DocSection, location: ProgressLocation, width: number): number {
  if (location.anchor) return lineForAnchor(section, width, location.anchor);
  const { textWidth, lineOff } = location;
  if (!textWidth || textWidth === width || !lineOff) return Math.max(0, lineOff);
  return reflowLine(layoutSection(section, textWidth), layoutSection(section, width), lineOff);
}

function vocabularyDetail(entry: VocabEntry, width: number): string[] {
  const wrap = (text: string, style = t.text) => wrapText(oneLine(text), width).map(line => style(line));
  const word = [entry.word, entry.lemma !== entry.word && entry.lemma, entry.sensePos].filter(Boolean).join('  ·  ');
  const source = [entry.bookTitle, entry.location, new Date(entry.addedAt).toLocaleDateString()].filter(Boolean).join('  ·  ');
  return [...wrap(word, t.label), ...wrap(entry.definition), '', ...wrap(`“${entry.sentence}”`, t.dimItalic),
    ...(entry.note ? ['', ...wrap(entry.note, t.accent)] : []), '', ...wrap(source, t.secondary)];
}

function trunc(s: string, n: number): string { return truncVisual(s, n); }

/**
 * The word closest to a click column, when the click itself landed on a space
 * or drifted off a word's edge (terminal cell rounding, mouse scaling).
 * Distance is measured to the word's nearer edge; a tie (the click sits
 * exactly between two words) prefers the word on the right — a click just
 * before a word's first letter meant that word. The caller guarantees a
 * non-empty line, so a click anywhere on a text row resolves to a word.
 */
function nearestWord(words: LineWord[], col: number): LineWord | null {
  let best: LineWord | null = null;
  let bestDist = Infinity;
  for (const w of words) {
    const d = col < w.start ? w.start - col : col >= w.end ? col - w.end + 1 : 0;
    if (d < bestDist || (d === bestDist && best !== null && w.start > best.start)) { bestDist = d; best = w; }
  }
  return best;
}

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
    if (this.state.err) return <Text>{t.error(` ${this.props.label}: ${this.state.err}. Press Esc to close.`)}</Text>;
    return this.props.children;
  }
}
