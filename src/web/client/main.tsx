import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChangeEvent, FormEvent, MouseEvent, ReactNode, CSSProperties } from 'react';
import {
  Bookmark as BookmarkIcon, BookOpen, ChevronLeft, ChevronRight, Ellipsis, House, Library as LibraryIcon,
  List, Moon, PenLine, Plus, Search, Settings2, Sun, Volume2,
} from 'lucide-react';
import { readingStats, readingText } from '../../reader/reading-stats.js';
import { wordLinks } from '../../dict/lemmatize.js';
import type { LookupResult } from '../../dict/types.js';
import { HighlightsList, useHighlights } from './highlights.js';

type Palette = Record<string, string>;
interface Theme { name: string; description: string; family?: string; scheme: 'light' | 'dark'; palette: Palette }
interface TextAnchor { block: number; offset: number }
interface Location { sectionId?: string; sectionIdx: number; lineOff: number; anchor?: TextAnchor }
interface Bookmark extends Location { sectionId: string; label?: string; createdAt: number }
interface ProgressRecord {
  bookId: string;
  format: string;
  fingerprint: string;
  location: Location;
  percent?: number;
  minutesLeft?: number;
  bookmarks?: Bookmark[];
  updatedAt: number;
  revision?: number;
  writer?: string;
}
interface SectionImage { id: string; alt: string; caption?: string; afterBlock: number; width?: number; height?: number; mediaType: string; page?: number }
interface Section { stableId: string; kind: string; title?: string; blocks: string[]; images?: SectionImage[]; page?: number; pageEnd?: number }
interface ReaderDocument {
  bookId: string;
  format: string;
  meta: { title?: string; author?: string };
  toc: Array<{ title: string; sectionIdx: number }>;
  sections: Section[];
  warnings: string[];
  needsOcr?: boolean;
}
interface BookSummary {
  bookId: string;
  title: string;
  author?: string;
  format: string;
  sections: number;
  lastOpenedAt: number;
  progress?: ProgressRecord;
  cover: boolean;
}
interface SharedPrefs { theme: string; farsi: boolean }
interface Bootstrap { prefs: SharedPrefs; progress: Record<string, ProgressRecord>; themes: Record<string, Theme>; lan: boolean }
interface BookResponse { doc: ReaderDocument; fingerprint: string; progress?: ProgressRecord }
interface VocabularyEntry {
  id: string;
  word: string;
  lemma: string;
  sensePos?: string;
  definition: string;
  sentence: string;
  bookTitle?: string;
  location?: string;
  note?: string;
  review?: string;
  addedAt: number;
}
interface LookupTarget extends TextAnchor { sectionIdx: number; phrase?: boolean; baseWord?: string }
interface LookupResponse {
  word: string;
  sentence: string;
  result: LookupResult;
  audioEnabled?: boolean;
  farsi?: { text: string; others?: string } | null;
  pendingOnline?: boolean;
  farsiPending?: boolean;
}
interface Explanation { analysis: null | { explanation: string; paraphrase?: string; examples: string[]; idiom?: string; ambiguous?: boolean; senseIndex: number | null; aiGenerated: true }; unavailable?: string }
interface FarsiResponse { farsi: { text: string; others?: string } | null }

class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly detail?: unknown) { super(message); }
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', ...init });
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new ApiError(response.status, payload?.error ?? `Request failed (${response.status}).`, payload);
  return payload as T;
}

function json(method: string, value: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) };
}

type Route = { page: 'library' } | { page: 'reader'; bookId: string } | { page: 'pair'; code?: string };

function routeFromHash(): Route {
  const values = new URLSearchParams(window.location.hash.slice(1));
  const code = values.get('pair');
  if (code) return { page: 'pair', code };
  const bookId = values.get('book');
  return bookId ? { page: 'reader', bookId } : { page: 'library' };
}

function navigate(route: Route, replace = false): void {
  const hash = route.page === 'reader' ? `#book=${encodeURIComponent(route.bookId)}` : route.page === 'pair' && route.code ? `#pair=${encodeURIComponent(route.code)}` : '';
  const url = `${window.location.pathname}${window.location.search}${hash}`;
  if (replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function App() {
  const [route, setRoute] = useState<Route>(() => routeFromHash());
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [books, setBooks] = useState<BookSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [vocabularyVersion, setVocabularyVersion] = useState(0);
  const pairingComplete = useRef(false);

  const refreshLibrary = useCallback(async () => {
    const result = await api<BookSummary[]>('/api/library');
    setBooks(result);
    return result;
  }, []);

  const refresh = useCallback(async () => {
    const current = await api<Bootstrap>('/api/bootstrap');
    await refreshLibrary();
    setBootstrap(current);
    setError('');
    return current;
  }, [refreshLibrary]);

  useEffect(() => {
    const onRoute = () => {
      const next = routeFromHash();
      setRoute(next);
      if (next.page === 'library' && bootstrap) void refreshLibrary().catch(() => undefined);
    };
    window.addEventListener('hashchange', onRoute);
    window.addEventListener('popstate', onRoute);
    return () => {
      window.removeEventListener('hashchange', onRoute);
      window.removeEventListener('popstate', onRoute);
    };
  }, [Boolean(bootstrap), refreshLibrary]);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    void refresh().catch((reason: unknown) => {
      if (!mounted || pairingComplete.current) return;
      if (reason instanceof ApiError && reason.status === 401) {
        const current = routeFromHash();
        setRoute(current.page === 'pair' ? current : { page: 'pair' });
      }
      else setError(reason instanceof Error ? reason.message : 'The library could not be opened.');
    }).finally(() => { if (mounted && !pairingComplete.current) setLoading(false); });
    return () => { mounted = false; };
  }, [refresh]);

  useEffect(() => {
    if (!bootstrap) return;
    const events = new EventSource('/api/events');
    events.onmessage = event => {
      try {
        const data = JSON.parse(event.data) as Partial<Bootstrap> & { libraryChanged?: boolean; vocabularyChanged?: boolean };
        if (data.prefs || data.progress) {
          setBootstrap(previous => previous ? {
            ...previous,
            prefs: data.prefs ?? previous.prefs,
            progress: data.progress ? { ...previous.progress, ...data.progress } : previous.progress,
          } : previous);
          if (data.progress) setBooks(previous => previous.map(book => data.progress?.[book.bookId] ? { ...book, progress: data.progress[book.bookId] } : book));
        }
        if (data.libraryChanged) void refreshLibrary().catch(() => undefined);
        if (data.vocabularyChanged) setVocabularyVersion(value => value + 1);
      } catch { /* Ignore an incomplete event and wait for the next shared-state update. */ }
    };
    return () => events.close();
  }, [Boolean(bootstrap), refreshLibrary]);

  useEffect(() => {
    const paired = Boolean(bootstrap);
    const onVisible = () => { if (document.visibilityState === 'visible' && paired) void refresh().catch(() => undefined); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [Boolean(bootstrap), refresh]);

  useLayoutEffect(() => {
    if (!bootstrap) return;
    const theme = bootstrap.themes[bootstrap.prefs.theme];
    if (!theme) return;
    const root = document.documentElement;
    const palette = theme.palette;
    const paper = bootstrap.prefs.theme === 'paper';
    const background = paper ? '#f6efe5' : palette.bg;
    root.style.setProperty('--bg', background);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
    root.style.setProperty('--text', palette.text ?? '#2b2620');
    root.style.setProperty('--secondary', palette.secondary ?? '#57503f');
    root.style.setProperty('--accent', palette.accent ?? '#1f615a');
    root.style.setProperty('--label', palette.label ?? '#8f3a2b');
    root.style.setProperty('--rule', palette.rule ?? '#948a78');
    root.style.setProperty('--error', palette.error ?? '#a03d2c');
    root.style.setProperty('--panel', mixColor(background, palette.text, paper ? 0.055 : 0.07));
    root.style.setProperty('--scheme', theme.scheme);
    root.style.colorScheme = theme.scheme;
    root.dataset.scheme = theme.scheme;
  }, [bootstrap?.prefs.theme, bootstrap?.themes]);

  useLayoutEffect(() => {
    const prefs = loadWebPrefs();
    const root = document.documentElement;
    root.style.setProperty('--reading-font', fontStack(prefs.font, prefs.fontCategory));
    root.style.setProperty('--reading-size', `${prefs.size}px`);
    root.style.setProperty('--reading-line', prefs.line.toFixed(2));
    root.style.setProperty('--reading-width', `${prefs.width}rem`);
    root.style.setProperty('--reading-align', prefs.align);
  }, []);

  const pairComplete = useCallback(async () => {
    pairingComplete.current = true;
    const bookId = new URLSearchParams(window.location.hash.slice(1)).get('book');
    const destination: Route = bookId ? { page: 'reader', bookId } : { page: 'library' };
    navigate(destination, true);
    setRoute(destination);
    setLoading(true);
    try { await refresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'The library could not be opened.'); }
    finally { setLoading(false); }
  }, [refresh]);

  const updateSharedPrefs = useCallback(async (next: Partial<SharedPrefs>) => {
    const saved = await api<SharedPrefs>('/api/prefs', json('PATCH', next));
    setBootstrap(previous => previous ? { ...previous, prefs: saved } : previous);
  }, []);

  if (route.page === 'pair' || (!bootstrap && !loading && !error)) {
    return <PairPage initialCode={route.page === 'pair' ? route.code : undefined} onPaired={pairComplete} />;
  }

  if (loading && !bootstrap) return <main className="page-message" role="status">Opening your library…</main>;
  if (error && !bootstrap) return <main className="page-message"><h1>Your library could not open</h1><p className="error">{error}</p><button type="button" onClick={() => { setError(''); setLoading(true); void refresh().catch(e => setError(e instanceof Error ? e.message : 'The library could not be opened.')).finally(() => setLoading(false)); }}>Try again</button></main>;
  if (!bootstrap) return null;
  const shared = bootstrap;
  const common = {
    bootstrap: shared,
    books,
    onOpenBook: (bookId: string) => navigate({ page: 'reader', bookId }),
    onShowVocabulary: () => setVocabularyVersion(value => value + 1),
    vocabularyVersion,
    onPrefs: updateSharedPrefs,
    onReloadLibrary: refreshLibrary,
    onDisconnect: async () => {
      await api('/api/logout', { method: 'POST' });
      setBootstrap(null);
      setBooks([]);
      setRoute({ page: 'pair' });
      navigate({ page: 'pair' }, true);
    },
  };

  if (route.page === 'reader') {
    return <BookReader key={route.bookId} bookId={route.bookId} bootstrap={shared} onLibrary={() => navigate({ page: 'library' })} onPrefs={updateSharedPrefs} vocabularyVersion={vocabularyVersion} onVocabularyChanged={() => setVocabularyVersion(value => value + 1)} />;
  }
  return <Library {...common} />;
}

function PairPage({ initialCode, onPaired }: { initialCode?: string; onPaired: () => Promise<void> }) {
  const [code, setCode] = useState(initialCode ?? '');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const alreadyTried = useRef(false);

  const pair = useCallback(async (value: string) => {
    setWorking(true);
    setError('');
    try {
      await api('/api/pair', json('POST', { code: value.trim() }));
      await onPaired();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The device could not be paired.'); }
    finally { setWorking(false); }
  }, [onPaired]);

  useEffect(() => {
    if (initialCode && !alreadyTried.current) {
      alreadyTried.current = true;
      void pair(initialCode);
    }
  }, [initialCode, pair]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void pair(code);
  }

  return <main className="pair-page">
    <a className="skip-link" href="#pair-code">Skip to pairing</a>
    <div className="wordmark">bat<span>reader</span></div>
    <h1>Pair this device</h1>
    <p>Enter the one time code printed by the computer running batreader. Your books stay on that computer.</p>
    <form onSubmit={submit}>
      <label htmlFor="pair-code">Pairing code</label>
      <input id="pair-code" autoComplete="one-time-code" value={code} onChange={event => setCode(event.target.value)} maxLength={100} required />
      <button className="primary" type="submit" disabled={working || !code.trim()}>{working ? 'Pairing…' : 'Pair device'}</button>
    </form>
    {error && <p className="error-box" role="alert">{error}</p>}
    <footer>For phone access, keep the computer awake and connected to the same network.</footer>
  </main>;
}

const icons = {
  listen: Volume2, search: Search, back: ChevronLeft, next: ChevronRight, bookmark: BookmarkIcon,
  marker: PenLine, more: Ellipsis, home: House, shelves: LibraryIcon, list: List, book: BookOpen,
  add: Plus, settings: Settings2, sun: Sun, moon: Moon,
};
function Icon({ name }: { name: keyof typeof icons }) {
  const Glyph = icons[name];
  return <Glyph aria-hidden="true" size={21} strokeWidth={1.65} />;
}

let libraryEntranceShown = false;

function Library(props: {
  bootstrap: Bootstrap;
  books: BookSummary[];
  onOpenBook: (bookId: string) => void;
  onShowVocabulary: () => void;
  vocabularyVersion: number;
  onPrefs: (next: Partial<SharedPrefs>) => Promise<void>;
  onReloadLibrary: () => Promise<BookSummary[]>;
  onDisconnect: () => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [panel, setPanel] = useState<'appearance' | 'vocabulary' | 'details' | null>(null);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useLayoutEffect(() => { window.scrollTo(0, 0); }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return props.books;
    return props.books.filter(book => `${book.title} ${book.author ?? ''} ${book.format}`.toLocaleLowerCase().includes(q));
  }, [props.books, query]);
  const { continuing, libraryBooks } = useMemo(() => {
    const recent = [...filtered].sort((a, b) => (b.progress?.updatedAt ?? b.lastOpenedAt) - (a.progress?.updatedAt ?? a.lastOpenedAt));
    const featured = !query.trim() && !all && (recent.find(book => book.progress?.location && book.progress.percent !== 100) ?? recent[0]);
    return featured ? { continuing: [featured], libraryBooks: recent.filter(book => book !== featured) }
      : { continuing: [], libraryBooks: recent.sort((a, b) => a.title.localeCompare(b.title)) };
  }, [filtered, all, query]);
  const featured = continuing[0];
  const [entranceDelays, setEntranceDelays] = useState<Map<string, number> | null>(null);
  const entranceBookIds = useRef<string[]>([]);

  useLayoutEffect(() => {
    const bookIds = [...continuing, ...libraryBooks].map(book => book.bookId);
    if (libraryEntranceShown) {
      if (bookIds.length !== entranceBookIds.current.length || bookIds.some((id, index) => id !== entranceBookIds.current[index])) setEntranceDelays(null);
      return;
    }
    if (!bookIds.length) return;
    libraryEntranceShown = true;
    entranceBookIds.current = bookIds;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const stagger = Math.min(120, 1200 / Math.max(1, bookIds.length - 1));
    setEntranceDelays(new Map(bookIds.map((id, index) => [id, 350 + index * stagger])));
  }, [continuing, libraryBooks]);

  useEffect(() => {
    if (!entranceDelays) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const stopEntrance = () => { if (motion.matches) setEntranceDelays(null); };
    motion.addEventListener('change', stopEntrance);
    stopEntrance();
    return () => motion.removeEventListener('change', stopEntrance);
  }, [Boolean(entranceDelays)]);

  function finishEntrance(bookId: string) {
    setEntranceDelays(previous => {
      if (!previous?.has(bookId)) return previous;
      const next = new Map(previous);
      next.delete(bookId);
      return next.size ? next : null;
    });
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImporting(true); setError(''); setMessage('Adding the book…');
    try {
      const result = await api<{ bookId: string }>('/api/import', {
        method: 'POST',
        headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
        body: await file.arrayBuffer(),
      });
      await props.onReloadLibrary();
      setMessage('Book added to this library.');
      props.onOpenBook(result.bookId);
    } catch (reason) {
      setMessage(''); setError(reason instanceof Error ? reason.message : 'The book could not be added.');
    } finally { setImporting(false); }
  }

  async function disconnect() {
    try { await props.onDisconnect(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'This device could not be disconnected.'); }
  }

  function switchShelf() {
    setAll(!all);
    setSearchOpen(false);
    setQuery('');
    window.scrollTo(0, 0);
  }

  return <>
    <a className="skip-link" href="#books">Skip to your books</a>
    <header className="library-bar">
      <nav className="header-actions" aria-label="Library actions">
        <button type="button" onClick={switchShelf} aria-label={all ? 'Back to recent books' : 'View all books'} title={all ? 'Recent' : 'All books'}><Icon name={all ? 'home' : 'shelves'}/><span>{all ? 'Recent' : 'All books'}</span></button>
        <label className={`file-picker${importing ? ' is-disabled' : ''}`} title="Add a book"><Icon name="add"/>
          <span>{importing ? 'Adding…' : 'Add a book'}</span>
          <input aria-label="Choose a book to add" type="file" accept=".epub,.pdf,.txt,.md,.markdown,.html,.htm" disabled={importing} onChange={event => void importFile(event)} />
        </label>
        <button type="button" onClick={() => setPanel('vocabulary')} aria-label="Vocabulary" title="Vocabulary"><Icon name="book"/><span>Vocabulary</span></button>
        <button type="button" onClick={() => setPanel('appearance')} aria-label="Preferences" title="Preferences"><Icon name="settings"/><span>Preferences</span></button>
      </nav>
    </header>
    <main id="books" className="library-page">
      <div className="library-heading">
        <div><h1>My Library</h1><p className="muted">{continuing[0]?.progress ? 'Pick up where you left off' : all ? 'All books, A to Z' : 'Books on this computer'}</p></div>
        <button className="round-action" aria-label={searchOpen ? 'Close search' : 'Search library'} aria-expanded={searchOpen} onClick={() => { setSearchOpen(!searchOpen); setQuery(''); }}>{searchOpen ? '✕' : <Icon name="search"/>}</button>
      </div>
      {searchOpen && <label className="library-search">Find a book<input autoFocus type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Title or author" /></label>}
      {message && <p className="page-message-inline" role="status">{message}</p>}
      {error && <p className="error-box" role="alert">{error}</p>}
      {props.books.length === 0 ? <section className="empty-state">
        <h2>The shelves are empty</h2>
        <p>Add an EPUB, PDF, text, Markdown, or HTML book from this device, or import one in the terminal.</p>
        <label className={`button primary file-picker${importing ? ' is-disabled' : ''}`}>
          <span>{importing ? 'Adding…' : 'Choose a book'}</span>
          <input aria-label="Choose a book to add" type="file" accept=".epub,.pdf,.txt,.md,.markdown,.html,.htm" disabled={importing} onChange={event => void importFile(event)} />
        </label>
      </section> : filtered.length === 0 ? <section className="empty-state"><h2>No matching books</h2><p>Try another title, author, or file type.</p><button type="button" onClick={() => setQuery('')}>Clear search</button></section> : <>
        {featured && <Shelf title={featured.progress ? 'Continue reading' : 'Start reading'} books={continuing} onOpenBook={props.onOpenBook} entranceDelays={entranceDelays} onEntranceEnd={finishEntrance} onDetails={() => setPanel('details')} />}
        {libraryBooks.length > 0 && <Shelf title={query.trim() ? 'Results' : all ? 'All books' : 'Recent'} books={libraryBooks} onOpenBook={props.onOpenBook} entranceDelays={entranceDelays} onEntranceEnd={finishEntrance} toggle={!query.trim() ? switchShelf : undefined} />}
      </>}
    </main>
    {panel === 'details' && featured && <Panel title="Book details" onClose={() => setPanel(null)}>
      {dismiss => <div className="book-info">
        <BookCover book={featured}/>
        <h3 dir="auto">{featured.title}</h3>
        {featured.author && <p dir="auto">{featured.author}</p>}
        <p className="muted small">{formatLabel(featured.format)}{featured.sections > 0 && ` · ${featured.sections} ${featured.sections === 1 ? 'section' : 'sections'}`}</p>
        {featured.progress && <>
          <BookPosition book={featured} featured />
          <p className="muted small">Last read {new Date(featured.progress.updatedAt).toLocaleString()}</p>
        </>}
        <button className="primary" onClick={() => dismiss(() => props.onOpenBook(featured.bookId))}>{featured.progress ? 'Continue Reading' : 'Start Reading'}</button>
      </div>}
    </Panel>}
    {panel === 'appearance' && <Panel title="Library preferences" onClose={() => setPanel(null)}>
      <SharedAppearance bootstrap={props.bootstrap} onPrefs={props.onPrefs} />
      <footer className="library-footer">
        <span>{props.bootstrap.lan ? 'This device is paired over your local network.' : 'Reading progress and vocabulary use the same library as the terminal.'}</span>
        {props.bootstrap.lan && <span>The host computer must stay awake while you read.</span>}
      </footer>
      <button type="button" onClick={() => void disconnect()}>Disconnect</button>
    </Panel>}
    {panel === 'vocabulary' && <Panel title="Vocabulary" onClose={() => setPanel(null)}>
      <VocabularyPanel version={props.vocabularyVersion} />
    </Panel>}
  </>;
}

function Shelf({ title, books, onOpenBook, onDetails, entranceDelays, onEntranceEnd, toggle }: {
  title: string;
  books: BookSummary[];
  onOpenBook: (bookId: string) => void;
  onDetails?: () => void;
  entranceDelays: ReadonlyMap<string, number> | null;
  onEntranceEnd: (bookId: string) => void;
  toggle?: () => void;
}) {
  return <section className={`shelf${onDetails ? ' resume-collection' : ''}`} aria-label={title}>
    {!onDetails && <div className="shelf-header"><h2>{title}</h2>{toggle ? <button onClick={toggle}>{title === 'Recent' ? 'View all' : 'Recent'}</button> : <span>{books.length}</span>}</div>}
    <div className="shelf-track">
      {books.map(book => <article
        className={`book${entranceDelays?.has(book.bookId) ? ' book-entrance' : ''}`}
        key={book.bookId}
        style={entranceDelays?.has(book.bookId) ? { animationDelay: `${entranceDelays.get(book.bookId)}ms` } : undefined}
        onAnimationEnd={event => { if (event.target === event.currentTarget && event.animationName === 'library-book-enter') onEntranceEnd(book.bookId); }}
        onFocusCapture={() => onEntranceEnd(book.bookId)}
      >
        <button className="book-button" type="button" onClick={() => onOpenBook(book.bookId)}>
          <BookCover book={book} />
          <span className="book-details">
            <span className="book-title" dir="auto">{book.title}</span>
            {book.author && <span className="book-author" dir="auto">{book.author}</span>}
            <BookPosition book={book} featured={!!onDetails}/>
          </span>
          {onDetails && <span className="resume-action">{book.progress ? 'Continue Reading' : 'Start Reading'}<Icon name="next"/></span>}
        </button>
        {onDetails && <button className="book-options" aria-label={`Book details for ${book.title}`} onClick={onDetails}><Icon name="more"/></button>}
      </article>)}
    </div>
  </section>;
}

function BookPosition({ book, featured }: { book: BookSummary; featured: boolean }) {
  const { percent, minutesLeft, location } = book.progress ?? {};
  const section = location ? `Section ${location.sectionIdx + 1}${book.sections > 1 ? ` of ${book.sections}` : ''}` : book.format.toUpperCase();
  const position = percent === 100 ? 'Finished' : percent != null ? `${percent}%` : section;
  return <span className="book-progress">
    {featured && percent != null && <span>{position}</span>}
    {percent != null && <progress value={percent} max={100} aria-label="Reading progress"/>}
    {featured ? minutesLeft && percent !== 100 ? `~${minutesLeft} min left in section` : section : position}
  </span>;
}

function BookCover({ book }: { book: BookSummary }) {
  const [failed, setFailed] = useState(false);
  return <span className="book-cover" data-binding={book.bookId.charCodeAt(0) % 5} aria-hidden="true">
    <span className="cover-type">{book.format}</span>
    <span className="cover-title">{book.title}</span>
    {book.author && <span className="cover-author">{book.author}</span>}
    {book.cover && !failed && <img src={`/api/books/${encodeURIComponent(book.bookId)}/cover`} width="200" height="300" alt="" onError={() => setFailed(true)} />}
  </span>;
}

function SharedAppearance({ bootstrap, onPrefs, includeLookup = true }: { bootstrap: Bootstrap; onPrefs: (next: Partial<SharedPrefs>) => Promise<void>; includeLookup?: boolean }) {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function update(prefs: Partial<SharedPrefs>) {
    setSaving(true); setError('');
    try { await onPrefs(prefs); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'The preference could not be saved.'); }
    finally { setSaving(false); }
  }

  return <>
    <p>{includeLookup ? 'These preferences are shared with the terminal and paired devices.' : 'Page theme is shared with the terminal and paired devices.'}</p>
    <fieldset className="theme-fieldset">
      <legend>{includeLookup ? 'Shared color theme' : 'Page theme'}</legend>
      <ThemeChoices themes={bootstrap.themes} selected={bootstrap.prefs.theme} onSelect={theme => void update({ theme })} />
    </fieldset>
    {includeLookup && <label className="check-label"><input type="checkbox" checked={bootstrap.prefs.farsi} onChange={event => void update({ farsi: event.target.checked })} /> Include Persian translations in word lookups</label>}
    {saving && <p className="muted small" role="status">Saving preference…</p>}
    {error && <p className="error-box" role="alert">{error}</p>}
  </>;
}

function ThemeChoices({ themes, selected, onSelect }: { themes: Record<string, Theme>; selected: string; onSelect: (theme: string) => void }) {
  return <div className="theme-list">
    {Object.entries(themes).map(([key, theme]) => <button type="button" key={key} className="theme-choice" aria-pressed={selected === key} onClick={() => onSelect(key)}>
      <span className="theme-copy"><strong>{theme.name}</strong><small>{theme.description}</small><span className={`theme-scheme scheme-${theme.scheme}`}>{theme.scheme}</span></span>
      <span className="theme-swatch" aria-hidden="true" style={{ background: theme.palette.bg, borderColor: theme.palette.rule }}><i style={{ background: theme.palette.text }} /><i style={{ background: theme.palette.accent }} /></span>
    </button>)}
  </div>;
}

type DismissPanel = (afterClose?: () => void) => void;

function Panel({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: ReactNode | ((dismiss: DismissPanel) => ReactNode);
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // Resolve the offscreen position before the first paint, including on
    // browsers that don't support @starting-style for dialog backdrops.
    dialog.getBoundingClientRect();
    dialog.setAttribute('data-visible', '');
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  function dismiss(afterClose?: () => void) {
    const dialog = ref.current;
    if (!dialog?.open || !dialog.hasAttribute('data-visible')) return;
    dialog.removeAttribute('data-visible');
    // Include ::backdrop, which clears after the slide, but ignore animations
    // on controls inside the drawer. Reduced motion skips both transitions.
    const exits = dialog.getAnimations({ subtree: true }).filter(animation =>
      animation.effect instanceof KeyframeEffect && animation.effect.target === dialog);
    const finish = () => {
      if (!dialog.open) return;
      dialog.close();
      afterClose?.();
    };
    if (!exits.length) finish();
    else void Promise.allSettled(exits.map(animation => animation.finished)).then(finish);
  }

  return <dialog ref={ref} aria-labelledby="panel-title" onClose={onClose} onCancel={event => { event.preventDefault(); dismiss(); }} onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <header className="dialog-header"><h2 id="panel-title">{title}</h2><button type="button" onClick={() => dismiss()} aria-label={`Close ${title}`}><span aria-hidden="true">×</span></button></header>
    <div className="dialog-body">{typeof children === 'function' ? children(dismiss) : children}</div>
  </dialog>;
}

type FontCategory = 'serif' | 'sans';
type FontView = FontCategory | 'favorites';
type WebPrefs = { font: string; fontCategory: FontCategory; fontCategories: Record<string, FontCategory>; fontFavorites: string[]; fontSource: 'host' | 'system'; size: number; line: number; width: number; align: 'start' | 'justify'; dropCap: boolean };
const DEFAULT_WEB_PREFS: WebPrefs = { font: 'Georgia', fontCategory: 'serif', fontCategories: {}, fontFavorites: [], fontSource: 'system', size: 21, line: 1.75, width: 36, align: 'start', dropCap: false };
const WEB_PREFS_KEY = 'batreader.web-reader.v1';

function loadWebPrefs(): WebPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(WEB_PREFS_KEY) ?? 'null') as Partial<WebPrefs> | null;
    if (!saved) return DEFAULT_WEB_PREFS;
    const legacyFont = saved?.font;
    const font = legacyFont === 'serif' ? 'Georgia' : legacyFont === 'sans' ? 'Arial' : legacyFont === 'system' ? 'system-ui' : cleanFontFamily(legacyFont) || DEFAULT_WEB_PREFS.font;
    const rawCategories = saved?.fontCategories && typeof saved.fontCategories === 'object' ? saved.fontCategories : {};
    const fontCategories = Object.fromEntries(Object.entries(rawCategories).filter((entry): entry is [string, FontCategory] => {
      const [family, category] = entry;
      return Boolean(cleanFontFamily(family)) && (category === 'serif' || category === 'sans');
    }));
    const rawFavorites = Array.isArray(saved?.fontFavorites) ? saved.fontFavorites : [];
    const fontFavorites = [...new Map(rawFavorites.map(family => {
      const clean = cleanFontFamily(family);
      return [clean.toLocaleLowerCase(), clean] as const;
    }).filter(([key, family]) => Boolean(key) && Boolean(family))).values()];
    const hasSavedFamilyCategory = Object.keys(fontCategories).some(family => family.toLocaleLowerCase() === font.toLocaleLowerCase());
    const fontSource = saved?.fontSource === 'host' || saved?.fontSource === 'system'
      ? saved.fontSource
      : ['serif', 'sans', 'system'].includes(String(legacyFont))
        || (['georgia', 'arial', 'system-ui'].includes(font.toLocaleLowerCase()) && !hasSavedFamilyCategory)
        ? 'system'
        : 'host';
    return {
      font,
      fontCategory: saved?.fontCategory === 'serif' || saved?.fontCategory === 'sans'
        ? saved.fontCategory
        : legacyFont === 'sans' || legacyFont === 'system' ? 'sans' : guessFontCategory(font),
      fontCategories,
      fontFavorites,
      fontSource,
      size: clampNumber(saved?.size, 16, 32, DEFAULT_WEB_PREFS.size),
      line: clampNumber(saved?.line, 1.3, 2.2, DEFAULT_WEB_PREFS.line),
      width: clampNumber(saved?.width, 26, 52, DEFAULT_WEB_PREFS.width),
      align: saved?.align === 'justify' ? 'justify' : 'start',
      dropCap: saved?.dropCap === true,
    };
  } catch { return DEFAULT_WEB_PREFS; }
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function mediaDimensions(image: SectionImage): { width: number; height: number } {
  const width = image.width && image.width > 0 ? image.width : 800;
  const height = image.height && image.height > 0 ? image.height : Math.round(width * .75);
  return { width, height };
}

function BookImage({ bookId, image }: { bookId: string; image: SectionImage }) {
  const dimensions = mediaDimensions(image);
  const alt = image.alt || image.caption || 'Book illustration';
  return <BookImageFigure bookId={bookId} image={image} dimensions={dimensions} alt={alt} />;
}

function BookImageFigure({ bookId, image, dimensions, alt }: { bookId: string; image: SectionImage; dimensions: { width: number; height: number }; alt: string }) {
  const [error, setError] = useState('');
  return <figure className="book-figure">
    {error ? <div className="book-media-fallback" role="status"><strong>{alt}</strong><span>{error}</span></div>
      : <img src={`/api/books/${encodeURIComponent(bookId)}/media/${encodeURIComponent(image.id)}`} alt={alt} width={dimensions.width} height={dimensions.height} loading="lazy" decoding="async" onError={() => setError('This book image could not be loaded.')} />}
    {image.caption && <figcaption>{image.caption}</figcaption>}
  </figure>;
}

function BookReader({ bookId, bootstrap, onLibrary, onPrefs, vocabularyVersion, onVocabularyChanged }: {
  bookId: string;
  bootstrap: Bootstrap;
  onLibrary: () => void;
  onPrefs: (next: Partial<SharedPrefs>) => Promise<void>;
  vocabularyVersion: number;
  onVocabularyChanged: () => void;
}) {
  const [opened, setOpened] = useState<BookResponse | null>(null);
  const openedRef = useRef<BookResponse | null>(null);
  const [loadingError, setLoadingError] = useState('');
  const [sectionIdx, setSectionIdx] = useState(0);
  const [progress, setProgress] = useState<ProgressRecord | undefined>();
  const recordRef = useRef<ProgressRecord | undefined>(undefined);
  const [remoteProgress, setRemoteProgress] = useState<ProgressRecord | undefined>();
  const remoteRef = useRef<ProgressRecord | undefined>(undefined);
  const [webPrefs, setWebPrefs] = useState<WebPrefs>(() => loadWebPrefs());
  const [panel, setPanel] = useState<'appearance' | 'contents' | 'search' | 'dictionary' | 'vocabulary' | 'highlights' | null>(null);
  const [syncStatus, setSyncStatus] = useState('');
  const [toast, setToast] = useState('');
  const highlights = useHighlights(opened?.fingerprint, sectionIdx, setToast);
  const [lookupState, setLookupState] = useState<LookupState>({ status: 'idle' });
  const lookupAbort = useRef<AbortController | undefined>(undefined);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchRan, setSearchRan] = useState(false);
  const [writer] = useState(() => {
    try {
      const existing = localStorage.getItem('batreader.web-writer');
      if (existing) return existing;
      const next = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem('batreader.web-writer', next);
      return next;
    } catch { return `${Date.now()}-${Math.random().toString(36).slice(2)}`; }
  });
  const bootstrapRef = useRef(bootstrap);
  bootstrapRef.current = bootstrap;
  const sectionRef = useRef(0);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const saveTimer = useRef<number | undefined>(undefined);
  const ignoreScrollUntil = useRef(0);
  const jumpRef = useRef<Location | undefined>(undefined);
  const [controlsPinned, setControlsPinned] = useState(() => {
    try { return localStorage.getItem('batreader.controlsPinned') === 'true'; } catch { return false; }
  });
  const [immersive, setImmersive] = useState(false);
  useEffect(() => {
    if (panel !== 'dictionary') lookupAbort.current?.abort();
  }, [panel]);
  useEffect(() => () => lookupAbort.current?.abort(), []);
  function togglePin() {
    setControlsPinned(!controlsPinned);
    try { localStorage.setItem('batreader.controlsPinned', String(!controlsPinned)); } catch { /* Session only. */ }
  }

  useEffect(() => {
    setImmersive(false);
    if (!opened || panel || controlsPinned || remoteProgress) return;
    let origin = window.scrollY;
    let hidden = false;
    const reveal = () => { origin = window.scrollY; hidden = false; setImmersive(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Tab') reveal();
    };
    const onScroll = () => {
      const y = Math.max(0, window.scrollY);
      if (Date.now() < ignoreScrollUntil.current || y < 64 || y < origin - 12 ||
          document.querySelector('.reader-more[open], .reader-header :focus-visible, .reader-dock :focus-visible')) {
        reveal();
      } else if (hidden) {
        origin = Math.max(origin, y);
      } else if (y > origin + 40) {
        origin = y;
        hidden = true;
        setImmersive(true);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('keydown', onKey);
    };
  }, [opened, sectionIdx, panel, controlsPinned, remoteProgress]);
  const lookupBase = useRef<LookupTarget | undefined>(undefined);
  const [lookupParent, setLookupParent] = useState<string>();

  function installBook(result: BookResponse) {
    const external = bootstrapRef.current.progress[bookId];
    const initial = (external?.revision ?? 0) > (result.progress?.revision ?? 0) ? external : result.progress;
    openedRef.current = result;
    setOpened(result);
    recordRef.current = initial;
    setProgress(initial);
    const startAt = initial?.location ?? { sectionIdx: 0, lineOff: 0, anchor: { block: 0, offset: 0 } };
    sectionRef.current = startAt.sectionIdx;
    setSectionIdx(startAt.sectionIdx);
    jumpRef.current = startAt;
    setSyncStatus(initial ? 'Saved position restored' : '');
  }

  const saveRecord = useCallback(async (location: Location, bookmarks?: Bookmark[], announce = false) => {
    const currentRemote = remoteRef.current;
    const currentRecord = recordRef.current;
    if (currentRemote && (currentRemote.revision ?? 0) > (currentRecord?.revision ?? 0)) {
      setSyncStatus('Waiting for a reading handoff');
      return;
    }
    setSyncStatus('Saving…');
    try {
      const saved = await api<ProgressRecord>(`/api/books/${encodeURIComponent(bookId)}/progress`, json('PUT', {
        revision: currentRecord?.revision ?? 0,
        location,
        bookmarks: bookmarks ?? currentRecord?.bookmarks ?? [],
        writer,
      }));
      recordRef.current = saved;
      setProgress(saved);
      setSyncStatus('Saved');
      if (announce) setToast('Bookmark added to Contents.');
      setRemoteProgress(undefined); remoteRef.current = undefined;
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        const current = (reason.detail as { current?: ProgressRecord } | undefined)?.current;
        if (current) { remoteRef.current = current; setRemoteProgress(current); }
        setSyncStatus('Another session has newer progress');
      } else {
        setSyncStatus('Could not save');
        setToast(reason instanceof Error ? reason.message : 'Reading progress could not be saved.');
      }
    }
  }, [bookId, writer]);

  const queueSave = useCallback((location: Location, bookmarks?: Bookmark[], announce = false) => {
    saveQueue.current = saveQueue.current.then(() => saveRecord(location, bookmarks, announce), () => saveRecord(location, bookmarks, announce));
    return saveQueue.current;
  }, [saveRecord]);

  useEffect(() => {
    let alive = true;
    openedRef.current = null;
    setOpened(null); setLoadingError(''); setSyncStatus('');
    void api<BookResponse>(`/api/books/${encodeURIComponent(bookId)}`).then(result => {
      if (!alive) return;
      installBook(result);
    }).catch(reason => { if (alive) setLoadingError(reason instanceof Error ? reason.message : 'This book could not be opened.'); });
    return () => { alive = false; if (saveTimer.current) window.clearTimeout(saveTimer.current); };
  }, [bookId]);

  useEffect(() => {
    const external = bootstrap.progress[bookId];
    if (!external || !opened || external.writer === `web-${writer}`) return;
    if ((external.revision ?? 0) > (recordRef.current?.revision ?? 0)) {
      remoteRef.current = external;
      setRemoteProgress(external);
      setSyncStatus('Another session saved a newer position');
    }
  }, [bootstrap.progress, bookId, opened, writer]);

  useEffect(() => {
    try { localStorage.setItem(WEB_PREFS_KEY, JSON.stringify(webPrefs)); } catch { /* Reader preferences still work for this tab. */ }
  }, [webPrefs]);

  useEffect(() => {
    if (webPrefs.fontSource !== 'host') return;
    void restoreHostFont(webPrefs.font).catch(() => undefined);
  }, [webPrefs.font, webPrefs.fontSource]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useLayoutEffect(() => {
    if (!opened || !jumpRef.current || jumpRef.current.sectionIdx !== sectionIdx) return;
    const target = jumpRef.current;
    jumpRef.current = undefined;
    scrollToLocation(target);
  }, [opened, sectionIdx]);

  useEffect(() => {
    if (!opened) return;
    const onScroll = () => {
      if (Date.now() < ignoreScrollUntil.current) return;
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        saveTimer.current = undefined;
        const location = visibleLocation(opened.doc, sectionRef.current);
        if (location) void queueSave(location);
      }, 900);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); if (saveTimer.current) window.clearTimeout(saveTimer.current); saveTimer.current = undefined; };
  }, [opened, queueSave]);

  useLayoutEffect(() => () => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    const current = openedRef.current;
    if (!current) return;
    const location = visibleLocation(current.doc, sectionRef.current);
    if (location) void queueSave(location);
  }, [queueSave]);

  useEffect(() => { sectionRef.current = sectionIdx; }, [sectionIdx]);

  const doc = opened?.doc;
  const section = doc?.sections[sectionIdx];
  const bookmarks = progress?.bookmarks ?? [];
  const { percent: percentage, minutesLeft } = useMemo(() => doc
    ? readingStats(doc, progress?.location.sectionIdx === sectionIdx ? progress.location : { sectionIdx })
    : { percent: 0, minutesLeft: 0 }, [doc, sectionIdx, progress?.location]);
  useEffect(() => {
    document.title = doc?.meta.title ? `${doc.meta.title} · batreader` : 'Books · batreader';
    return () => { document.title = 'Books · batreader'; };
  }, [doc?.meta.title]);
  const readingStyle = {
    '--reading-size': `${webPrefs.size}px`,
    '--reading-line': webPrefs.line.toFixed(2),
    '--reading-width': `${webPrefs.width}rem`,
    '--reading-font': fontStack(webPrefs.font, webPrefs.fontCategory),
    '--reading-align': webPrefs.align,
  } as CSSProperties;

  function changeWebPrefs(next: Partial<WebPrefs>) {
    setWebPrefs(current => {
      const updated = { ...current, ...next };
      const root = document.documentElement;
      root.style.setProperty('--reading-font', fontStack(updated.font, updated.fontCategory));
      root.style.setProperty('--reading-size', `${updated.size}px`);
      root.style.setProperty('--reading-line', updated.line.toFixed(2));
      root.style.setProperty('--reading-width', `${updated.width}rem`);
      root.style.setProperty('--reading-align', updated.align);
      return updated;
    });
  }

  function goToLocation(location: Location, save = false) {
    if (!doc) return;
    setImmersive(false);
    const bounded = { ...location, sectionIdx: Math.max(0, Math.min(doc.sections.length - 1, location.sectionIdx)) };
    ignoreScrollUntil.current = Date.now() + 600;
    jumpRef.current = bounded;
    setSectionIdx(bounded.sectionIdx);
    if (bounded.sectionIdx === sectionRef.current) {
      requestAnimationFrame(() => scrollToLocation(bounded));
    }
    if (save) void queueSave(bounded);
  }

  function changeSection(next: number) {
    if (!doc || next < 0 || next >= doc.sections.length) return;
    const target = { sectionIdx: next, sectionId: doc.sections[next]?.stableId, lineOff: 0, anchor: { block: 0, offset: 0 } };
    goToLocation(target, true);
  }

  function addBookmark() {
    if (!doc) return;
    if (bookmarks.length >= 50) { setToast('This book already has 50 bookmarks.'); return; }
    const location = visibleLocation(doc, sectionIdx) ?? { sectionIdx, sectionId: section?.stableId, lineOff: 0, anchor: { block: 0, offset: 0 } };
    const label = locationLabel(doc.sections[location.sectionIdx], location.sectionIdx);
    const next = [...bookmarks, { ...location, sectionId: doc.sections[location.sectionIdx]?.stableId ?? '', label, createdAt: Date.now() }];
    void queueSave(location, next, true);
  }

  function resolveRemote(useRemote: boolean) {
    const remote = remoteRef.current;
    if (!remote) return;
    remoteRef.current = undefined;
    setRemoteProgress(undefined);
    recordRef.current = remote;
    setProgress(remote);
    if (useRemote) goToLocation(remote.location);
    else {
      const location = visibleLocation(doc!, sectionRef.current) ?? { sectionIdx: sectionRef.current, lineOff: 0, anchor: { block: 0, offset: 0 } };
      void queueSave(location, remote.bookmarks ?? []);
    }
  }

  function openDictionary(event: MouseEvent<HTMLDivElement>) {
    if (!doc || window.getSelection()?.isCollapsed === false) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-block]');
    if (!target) return;
    const caret = caretAtPoint(event.clientX, event.clientY);
    if (!caret || !target.contains(caret.startContainer)) return;
    const offset = textOffset(target, caret.startContainer, caret.startOffset);
    const block = Number(target.dataset.block);
    setPanel('dictionary');
    void requestLookup({ sectionIdx, block, offset });
  }

  async function requestLookup(base: LookupTarget, parent?: string) {
    lookupAbort.current?.abort();
    const controller = new AbortController();
    lookupAbort.current = controller;
    lookupBase.current = base;
    setLookupParent(parent);
    setLookupState({ status: 'loading' });
    try {
      const path = `/api/books/${encodeURIComponent(bookId)}`;
      const data = await api<LookupResponse>(`${path}/lookup`, { ...json('POST', base), signal: controller.signal });
      if (controller.signal.aborted || base !== lookupBase.current) return;
      const query = new URLSearchParams(Object.entries(base).map(([k, v]) => [k, String(v)]));
      const audioSrc = data.audioEnabled ? `${path}/pronunciation?${query}` : undefined;
      setLookupState({ status: 'ready', data, audioSrc, farsiLoading: Boolean(data.farsiPending) });
      if (data.pendingOnline) void requestOnlineLookup(base, controller.signal);
      if (data.farsiPending) void requestFarsiLookup(base, controller.signal);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (base === lookupBase.current) setLookupState({ status: 'error', error: reason instanceof Error ? reason.message : 'Lookup failed.' });
    }
  }

  async function requestOnlineLookup(base: LookupTarget, signal: AbortSignal) {
    try {
      const data = await api<LookupResponse>(`/api/books/${encodeURIComponent(bookId)}/lookup-online`, { ...json('POST', base), signal });
      if (signal.aborted || base !== lookupBase.current) return;
      setLookupState(current => current.data ? { ...current, data: { ...current.data, ...data, pendingOnline: false } } : current);
    } catch (reason) {
      if (signal.aborted || base !== lookupBase.current) return;
      setLookupState(current => current.data ? { ...current, data: { ...current.data, pendingOnline: false, result: { ...current.data.result, note: reason instanceof Error ? reason.message : 'Online lookup failed.' } } } : current);
    }
  }

  async function requestFarsiLookup(base: LookupTarget, signal: AbortSignal) {
    try {
      const data = await api<FarsiResponse>(`/api/books/${encodeURIComponent(bookId)}/farsi`, { ...json('POST', base), signal });
      if (signal.aborted || base !== lookupBase.current) return;
      setLookupState(current => current.data ? { ...current, farsiLoading: false, data: { ...current.data, farsi: data.farsi, farsiPending: false } } : current);
    } catch {
      if (signal.aborted || base !== lookupBase.current) return;
      setLookupState(current => ({ ...current, farsiLoading: false }));
    }
  }

  function followLookup(target?: { phrase: true } | { baseWord: string }) {
    if (!lookupBase.current) return;
    const { sectionIdx, block, offset } = lookupBase.current;
    void requestLookup({ sectionIdx, block, offset, ...target }, target ? lookupState.data?.word : undefined);
  }

  function explainWord() {
    const base = lookupBase.current;
    if (!base || !lookupState.data) return;
    setLookupState(current => ({ ...current, explaining: true, explanation: undefined }));
    void api<Explanation>(`/api/books/${encodeURIComponent(bookId)}/explain`, json('POST', base)).then(explanation => {
      if (base === lookupBase.current) setLookupState(current => ({ ...current, explaining: false, explanation }));
    }).catch(reason => {
      if (base === lookupBase.current) setLookupState(current => ({ ...current, explaining: false, explanation: { analysis: null, unavailable: reason instanceof Error ? reason.message : 'No explanation is available.' } }));
    });
  }

  function saveWord(sense: number) {
    const base = lookupBase.current;
    if (!base || !lookupState.data) return;
    setLookupState(current => ({ ...current, saving: true, savedSense: sense, saved: 'Saving…' }));
    void api<{ saved: boolean; entry: VocabularyEntry }>(`/api/books/${encodeURIComponent(bookId)}/vocabulary`, json('POST', { ...base, sense })).then(result => {
      if (base === lookupBase.current) setLookupState(current => ({ ...current, saving: false, saved: result.saved ? 'Saved to vocabulary.' : 'Already in vocabulary.' }));
      if (result.saved) onVocabularyChanged();
    }).catch(reason => {
      if (base === lookupBase.current) setLookupState(current => ({ ...current, saving: false, saved: reason instanceof Error ? reason.message : 'The word could not be saved.' }));
    });
  }

  const searchResults = useMemo(() => doc && searchRan ? searchDocument(doc, searchQuery) : [], [doc, searchQuery, searchRan]);

  if (loadingError) return <main className="page-message"><a href="#books" onClick={event => { event.preventDefault(); onLibrary(); }}>Back to library</a><h1>This book could not open</h1><p className="error">{loadingError}</p><button type="button" onClick={() => { setLoadingError(''); openedRef.current = null; setOpened(null); void api<BookResponse>(`/api/books/${encodeURIComponent(bookId)}`).then(installBook).catch(e => setLoadingError(e instanceof Error ? e.message : 'This book could not be opened.')); }}>Try again</button></main>;
  if (!doc) return <main className="page-message" role="status">Opening the book…</main>;
  if (!section) return <main className="page-message"><a href="#books" onClick={event => { event.preventDefault(); onLibrary(); }}>Back to library</a><h1>This book has no readable sections</h1><p>The file opened, but batreader could not find text to display.</p></main>;

  const readingContent: ReactNode[] = [];
  const sectionImages = [...(section.images ?? [])].sort((a, b) => a.afterBlock - b.afterBlock);
  let imageIndex = 0;
  for (let block = 0; block <= section.blocks.length; block++) {
    while (sectionImages[imageIndex]?.afterBlock === block) {
      const image = sectionImages[imageIndex]!;
      readingContent.push(<BookImage key={`${section.stableId}-image-${imageIndex}`} bookId={bookId} image={image} />);
      imageIndex++;
    }
    if (block >= section.blocks.length) break;
    const raw = section.blocks[block]!;
    const heading = raw.startsWith('## ');
    const text = highlights.render(readingText(raw), block);
    readingContent.push(heading
      ? <h2 key={`${section.stableId}-${block}`} data-block={block} dir="auto">{text}</h2>
      : <p key={`${section.stableId}-${block}`} data-block={block} dir="auto">{text}</p>);
  }

  const controls = { controlsPinned, onTogglePin: togglePin };
  const chapter = section.title?.match(/^(chapter\s+(?:\d+|[ivxlcdm]+))\b[\s:–—.-]+(.+)$/is);
  const chapterName = chapter?.[2] || section.title || doc.meta.title || locationLabel(section, sectionIdx);
  const unit = section.kind === 'chapter' ? 'Chapter' : 'Section';
  const label = chapter?.[1] ?? (section.page ? locationLabel(section, sectionIdx) : `${unit} ${sectionIdx + 1}`);
  const highlightButton = <button type="button" className="highlight-action" data-selecting={highlights.selecting} onPointerDown={event => { if (highlights.selecting) event.preventDefault(); }}
    onClick={() => highlights.selecting ? highlights.add() : setPanel('highlights')}>
    <Icon name="marker"/><span className="tool-label">{highlights.selecting ? 'Highlight' : 'Highlights'}</span>
  </button>;
  function quickTheme(scheme: Theme['scheme']) {
    const current = bootstrap.themes[bootstrap.prefs.theme];
    if (!current) return;
    const family = current.family ?? bootstrap.prefs.theme;
    const match = Object.entries(bootstrap.themes).find(([key, theme]) =>
      (theme.family ?? key) === family && theme.scheme === scheme,
    );
    if (match && match[0] !== bootstrap.prefs.theme) {
      void onPrefs({ theme: match[0] }).catch(() => setToast('Could not change the theme.'));
    }
  }
  const activeTheme = bootstrap.themes[bootstrap.prefs.theme];
  const activeFamily = activeTheme?.family ?? bootstrap.prefs.theme;
  return <div style={readingStyle} className={`reader-shell${webPrefs.dropCap ? ' drop-cap' : ''}${immersive && !highlights.selecting && syncStatus !== 'Could not save' ? ' immersive' : ''}`} onFocusCapture={event => {
    if (event.target.closest('.reader-header, .reader-dock')) setImmersive(false);
  }}>
    <a className="skip-link" href="#book-text" onClick={event => {
      event.preventDefault();
      document.getElementById('book-text')?.focus({ preventScroll: true });
    }}>Skip to the book</a>
    <header className="reader-header">
      <button className="round-action" type="button" onClick={onLibrary} aria-label="Back to library" title="Back to library"><Icon name="back"/></button>
      <nav className="page-tools" aria-label="Book tools">
        <button onClick={() => setPanel('appearance')} aria-label="Adjust reading appearance" title="Reading settings" aria-haspopup="dialog">Aa</button>
        <button onClick={() => setPanel('contents')} aria-label="Open contents and bookmarks" title="Contents and bookmarks" aria-haspopup="dialog"><Icon name="list"/></button>
        <button onClick={addBookmark} aria-label="Bookmark this position" title="Bookmark this position"><Icon name="bookmark"/></button>
      </nav>
      <div className="reader-title"><strong title={doc.meta.title || 'Untitled book'}>{doc.meta.title || 'Untitled book'}</strong><span>{doc.meta.author || formatLabel(doc.format)}</span></div>
      <div className="reader-status" aria-live="polite"><span>{percentage}% read</span><span className="reader-sync-status" data-error={syncStatus === 'Could not save'}>{syncStatus || 'Not saved yet'}</span></div>
      <nav className="reader-tools" aria-label="More book actions">
        <button type="button" onClick={() => { setSearchRan(false); setSearchQuery(''); setPanel('search'); }} aria-label="Search this book"><Icon name="search"/>Search</button>
        <button type="button" onClick={() => setPanel('highlights')} aria-label="Open highlights"><Icon name="marker"/>Highlights</button>
        <ReaderMenu {...controls} onSearch={() => { setSearchRan(false); setSearchQuery(''); setPanel('search'); }} onVocabulary={() => setPanel('vocabulary')} onBookmark={addBookmark}/>
      </nav>
      <progress className="reader-progress" value={percentage} max="100" aria-label={`Reading progress, ${percentage}%`} />
    </header>

    {remoteProgress && <aside className="handoff" role="status">
      <p>Another reading session saved a newer position at {locationLabel(doc.sections[remoteProgress.location.sectionIdx], remoteProgress.location.sectionIdx)}.</p>
      <button type="button" onClick={() => resolveRemote(true)}>Use that position</button>
      <button type="button" onClick={() => resolveRemote(false)}>Keep this position</button>
    </aside>}
    {doc.warnings.length > 0 && <aside className="reader-warnings" aria-label="Book notices">{doc.warnings.map((warning, index) => <p key={`${warning}-${index}`}>{warning}</p>)}</aside>}

    <main id="book-text" tabIndex={-1} key={section.stableId} className="reading-page" style={readingStyle}>
      <p className="chapter-label">{label.toLowerCase() === chapterName.toLowerCase() ? doc.meta.title || formatLabel(doc.format) : label}</p>
      <h1 className="chapter-title" dir="auto">{chapterName}</h1>
      {section.blocks.length === 0 && sectionImages.length === 0 ? <p className="empty-state">This section has no extractable text or images.</p> : <div className="book-text" dir="auto" onClick={openDictionary}>{readingContent}</div>}
      <nav className="chapter-nav" aria-label="Book sections">
        <button type="button" disabled={sectionIdx === 0} onClick={() => changeSection(sectionIdx - 1)}>Previous section</button>
        <button type="button" disabled={sectionIdx >= doc.sections.length - 1} onClick={() => changeSection(sectionIdx + 1)}>Next section</button>
      </nav>
    </main>

    <footer className="reader-dock">
      {highlightButton}
      <div className="page-position">
        <progress value={percentage} max="100" aria-label="Reading progress"/>
        <span>{percentage}%</span>
        <span>{unit} {sectionIdx + 1} of {doc.sections.length}</span>
        <span title="Estimated at 220 words per minute">{minutesLeft ? `~${minutesLeft} min left` : formatLabel(doc.format)}</span>
      </div>
      <nav className="page-options" aria-label="Reading controls">
        <button aria-label={`Light theme (${activeFamily})`} title={`Switch ${activeFamily} to its light variant`} aria-pressed={activeTheme?.scheme === 'light'} onClick={() => quickTheme('light')}><Icon name="sun"/></button>
        <ReaderMenu {...controls} onVocabulary={() => setPanel('vocabulary')} onSearch={() => { setSearchRan(false); setSearchQuery(''); setPanel('search'); }}/>
        <button aria-label={`Dark theme (${activeFamily})`} title={`Switch ${activeFamily} to its dark variant`} aria-pressed={activeTheme?.scheme === 'dark'} onClick={() => quickTheme('dark')}><Icon name="moon"/></button>
      </nav>
    </footer>
    {toast && <div className="reader-toast" role="status">{toast}</div>}

    {panel === 'highlights' && <Panel title="Highlights" onClose={() => setPanel(null)}>
      {dismiss => <HighlightsList sections={doc.sections} highlights={highlights} onJump={(index, anchor) =>
        dismiss(() => goToLocation({ sectionIdx: index, sectionId: doc.sections[index]?.stableId, lineOff: 0, anchor }, true))}/>}
    </Panel>}
    {panel === 'appearance' && <Panel title="Reading settings" onClose={() => setPanel(null)}>
      <ReadingSettings bootstrap={bootstrap} onPrefs={onPrefs} value={webPrefs} onChange={changeWebPrefs} preview={readingText(section.blocks.find(block => !block.startsWith('## ') && block.length > 60) ?? section.blocks[0] ?? section.title ?? '')} />
    </Panel>}
    {panel === 'contents' && <Panel title="Contents and bookmarks" onClose={() => setPanel(null)}>
      {dismiss => <>
        <ol className="contents-list">
          {doc.toc.length > 0 ? doc.toc.map((item, index) => <li key={`${item.sectionIdx}-${index}`}>
            <button type="button" aria-current={item.sectionIdx === sectionIdx ? 'location' : undefined} onClick={() => dismiss(() => changeSection(item.sectionIdx))}>{item.title}</button>
          </li>) : doc.sections.map((item, index) => <li key={item.stableId}>
            <button type="button" aria-current={index === sectionIdx ? 'location' : undefined} onClick={() => dismiss(() => changeSection(index))}>{locationLabel(item, index)}</button>
          </li>)}
        </ol>
        {bookmarks.length > 0 && <section className="panel-subsection"><h3>Bookmarks</h3><ol className="contents-list">
          {bookmarks.map((bookmark, index) => <li key={`${bookmark.createdAt}-${index}`}>
            <button type="button" onClick={() => dismiss(() => goToLocation(bookmark))}>{bookmark.label || locationLabel(doc.sections[bookmark.sectionIdx], bookmark.sectionIdx)}</button>
          </li>)}
        </ol></section>}
        {bookmarks.length === 0 && <p className="muted">No bookmarks in this book yet.</p>}
      </>}
    </Panel>}
    {panel === 'search' && <Panel title="Search this book" onClose={() => setPanel(null)}>
      {dismiss => <>
        <form className="search-form" onSubmit={event => { event.preventDefault(); setSearchRan(true); }}>
          <div><label htmlFor="book-search">Find a word or phrase</label><input id="book-search" type="search" value={searchQuery} onChange={event => setSearchQuery(event.target.value)} autoFocus /></div>
          <button className="primary" type="submit">Search</button>
        </form>
        {!searchRan ? <p className="muted">Search the text stored with this book.</p> : searchQuery.trim().length < 2 ? <p role="status">Enter at least two characters.</p> : searchResults.length === 0 ? <p role="status">No matches in this book.</p> : <div className="search-results" aria-live="polite">
          {searchResults.map((result, index) => <button className="search-result" type="button" key={`${result.sectionIdx}-${result.block}-${index}`} onClick={() => dismiss(() => goToLocation({
            sectionIdx: result.sectionIdx, sectionId: doc.sections[result.sectionIdx]?.stableId, lineOff: 0, anchor: { block: result.block, offset: result.offset },
          }))}><strong>{locationLabel(doc.sections[result.sectionIdx], result.sectionIdx)}</strong>{result.excerpt}</button>)}
        </div>}
      </>}
    </Panel>}
    {panel === 'dictionary' && <Panel title="Word lookup" onClose={() => setPanel(null)}>
      {lookupParent && <button className="lookup-back" type="button" onClick={() => followLookup()}><Icon name="back"/>Back to “{lookupParent}”</button>}
      <DictionaryPanel state={lookupState} onBase={lookupParent ? undefined : baseWord => followLookup({ baseWord })} onPhrase={() => followLookup({ phrase: true })} onExplain={explainWord} onSave={saveWord} />
    </Panel>}
    {panel === 'vocabulary' && <Panel title="Vocabulary" onClose={() => setPanel(null)}>
      <VocabularyPanel version={vocabularyVersion} />
    </Panel>}
  </div>;
}

function ReaderMenu({ onSearch, onVocabulary, onBookmark, controlsPinned, onTogglePin }: {
  controlsPinned: boolean;
  onTogglePin: () => void;
  onSearch?: () => void;
  onVocabulary: () => void;
  onBookmark?: () => void;
}) {
  const more = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      if (more.current?.open && event.target instanceof Node && !more.current.contains(event.target)) more.current.open = false;
    };
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !more.current?.open) return;
      event.preventDefault();
      more.current.open = false;
      more.current.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissWithEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissWithEscape);
    };
  }, []);

  function closeMore() {
    if (!more.current) return;
    more.current.open = false;
    more.current.querySelector('summary')?.focus();
  }

  return <details ref={more} className="reader-more" onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
    <summary aria-label="More reading controls" title="More reading controls">{onSearch ? <Icon name="settings"/> : 'More'}</summary>
    <div className="reader-more-menu">
      {onSearch && <button type="button" onClick={() => { closeMore(); onSearch(); }}>Search this book</button>}
      <button type="button" onClick={() => { closeMore(); onVocabulary(); }}>Saved words</button>
      {onBookmark && <button type="button" onClick={() => { closeMore(); onBookmark(); }}>Bookmark this position</button>}
      <button type="button" aria-pressed={controlsPinned} onClick={() => { closeMore(); onTogglePin(); }}>{controlsPinned ? '✓ ' : ''}Keep controls visible</button>
    </div>
  </details>;
}

type LocalFontRecord = { family: string };
type FontAccessWindow = Window & { queryLocalFonts?: () => Promise<LocalFontRecord[]> };
type HostFontRecord = { family: string; faces: Array<{ id: string; style: 'normal' | 'italic'; weight: number }> };

function preferredHostFace(fonts: HostFontRecord[], family: string): HostFontRecord['faces'][number] | undefined {
  const hostFont = fonts.find(item => item.family.toLocaleLowerCase() === family.toLocaleLowerCase());
  return hostFont?.faces.find(item => item.style === 'normal' && item.weight === 400)
    ?? hostFont?.faces.find(item => item.style === 'normal')
    ?? hostFont?.faces[0];
}

const loadedHostFontIds = new Set<string>();
const loadedHostFontFamilies = new Set<string>();
const hostFontLoads = new Map<string, Promise<void>>();

async function ensureHostFontLoaded(family: string, face: HostFontRecord['faces'][number]): Promise<void> {
  if (loadedHostFontIds.has(face.id)) return;
  let loading = hostFontLoads.get(face.id);
  if (!loading) {
    loading = (async () => {
      const response = await fetch(`/api/fonts/${encodeURIComponent(face.id)}`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('The host font file could not be opened.');
      const fontFace = new FontFace(family, await response.arrayBuffer(), { style: face.style, weight: String(face.weight) });
      await fontFace.load();
      document.fonts.add(fontFace);
      loadedHostFontIds.add(face.id);
      loadedHostFontFamilies.add(family.toLocaleLowerCase());
    })();
    hostFontLoads.set(face.id, loading);
    void loading.catch(() => {
      if (hostFontLoads.get(face.id) === loading) hostFontLoads.delete(face.id);
    });
  }
  await loading;
}

async function restoreHostFont(family: string): Promise<void> {
  const normalized = cleanFontFamily(family);
  if (!normalized || loadedHostFontFamilies.has(normalized.toLocaleLowerCase())) return;
  const catalog = await api<HostFontRecord[]>(`/api/fonts?family=${encodeURIComponent(normalized)}`);
  const face = preferredHostFace(catalog, normalized);
  if (face) await ensureHostFontLoaded(normalized, face);
}

function ReadingSettings({ bootstrap, onPrefs, value, onChange, preview }: { bootstrap: Bootstrap; onPrefs: (next: Partial<SharedPrefs>) => Promise<void>; value: WebPrefs; onChange: (next: Partial<WebPrefs>) => void; preview: string }) {
  const [view, setView] = useState<'text' | 'theme'>('text');
  return <>
    <div className="settings-switch choice-row" role="group" aria-label="Reading settings section">
      <button type="button" aria-pressed={view === 'text'} onClick={() => setView('text')}>Text</button>
      <button type="button" aria-pressed={view === 'theme'} onClick={() => setView('theme')}>Theme</button>
    </div>
    <div hidden={view !== 'text'}>
      <ReaderAppearance value={value} onChange={onChange} preview={preview} />
    </div>
    <div hidden={view !== 'theme'}>
      <SharedAppearance bootstrap={bootstrap} onPrefs={onPrefs} includeLookup={false} />
    </div>
  </>;
}

function ReaderAppearance({ value, onChange, preview }: { value: WebPrefs; onChange: (next: Partial<WebPrefs>) => void; preview: string }) {
  const [fonts, setFonts] = useState<string[]>([]);
  const [hostFonts, setHostFonts] = useState<HostFontRecord[]>([]);
  const [fontStatus, setFontStatus] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'error'>('idle');
  const [fontMessage, setFontMessage] = useState('');
  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [fontPreviewStatus, setFontPreviewStatus] = useState<Record<string, 'loading' | 'ready' | 'error'>>({});
  const [fontView, setFontView] = useState<FontView>(value.fontCategory);
  const [search, setSearch] = useState('');
  const [familyName, setFamilyName] = useState(value.font);
  const [loadingFamily, setLoadingFamily] = useState<string | null>(null);
  const fontListRef = useRef<HTMLUListElement>(null);
  const queryLocalFonts = (window as FontAccessWindow).queryLocalFonts;
  const canListFonts = window.isSecureContext && typeof queryLocalFonts === 'function';
  const fontCategory = (family: string) => value.fontCategories[family] ?? guessFontCategory(family);
  const favoriteKeys = useMemo(() => new Set(value.fontFavorites.map(family => family.toLocaleLowerCase())), [value.fontFavorites]);
  const fontFamilies = useMemo(() => [...new Set([...fonts, ...Object.keys(value.fontCategories), ...value.fontFavorites])].sort((a, b) => a.localeCompare(b)), [fonts, value.fontCategories, value.fontFavorites]);
  const showFontCollection = fontStatus === 'ready' || fontFamilies.length > 0;
  const hostFacesByFamily = useMemo(() => new Map(hostFonts.map(font => [font.family.toLocaleLowerCase(), preferredHostFace(hostFonts, font.family)])), [hostFonts]);
  const categoryCounts = {
    favorites: fontFamilies.filter(family => favoriteKeys.has(family.toLocaleLowerCase())).length,
    serif: fontFamilies.filter(family => fontCategory(family) === 'serif').length,
    sans: fontFamilies.filter(family => fontCategory(family) === 'sans').length,
  };
  const visibleFonts = useMemo(() => fontFamilies.filter(family => (fontView === 'favorites' ? favoriteKeys.has(family.toLocaleLowerCase()) : fontCategory(family) === fontView) && family.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [fontFamilies, value.fontCategories, fontView, favoriteKeys, search]);

  useEffect(() => {
    const list = fontListRef.current;
    if (!fontPickerOpen || !list || !visibleFonts.length) return;
    let active = true;
    const loadPreview = (element: Element) => {
      const family = (element as HTMLElement).dataset.fontFamily;
      if (!family) return;
      const face = hostFacesByFamily.get(family.toLocaleLowerCase());
      if (!face || loadedHostFontIds.has(face.id)) {
        if (face && active) setFontPreviewStatus(current => current[family] === 'ready' ? current : { ...current, [family]: 'ready' });
        return;
      }
      setFontPreviewStatus(current => current[family] === 'loading' ? current : { ...current, [family]: 'loading' });
      void ensureHostFontLoaded(family, face).then(() => {
        if (active) setFontPreviewStatus(current => ({ ...current, [family]: 'ready' }));
      }).catch(() => {
        if (active) setFontPreviewStatus(current => ({ ...current, [family]: 'error' }));
      });
    };

    if (typeof IntersectionObserver === 'undefined') {
      [...list.querySelectorAll('.system-font-choice[data-font-family]')].slice(0, 8).forEach(loadPreview);
      return () => { active = false; };
    }

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        loadPreview(entry.target);
      }
    }, { root: list, rootMargin: '120px 0px' });
    list.querySelectorAll('.system-font-choice[data-font-family]').forEach(element => observer.observe(element));
    return () => { active = false; observer.disconnect(); };
  }, [fontPickerOpen, visibleFonts, hostFacesByFamily]);

  async function discoverFonts() {
    setFontStatus('loading');
    setFontMessage('');
    let localFamilies: string[] = [];
    let localError = '';
    try {
      if (canListFonts) {
        const families = await queryLocalFonts!.call(window);
        localFamilies = families.map(item => cleanFontFamily(item.family)).filter(Boolean);
      }
    } catch (reason) {
      localError = reason instanceof DOMException && reason.name === 'NotAllowedError'
        ? 'Browser font permission was not granted.'
        : 'This browser could not list its own fonts.';
    }
    try {
      const catalog = await api<HostFontRecord[]>('/api/fonts');
      setHostFonts(catalog);
      const unique = new Map<string, string>();
      for (const family of [...localFamilies, ...catalog.map(item => item.family)]) {
        const clean = cleanFontFamily(family);
        if (clean && !unique.has(clean.toLocaleLowerCase())) unique.set(clean.toLocaleLowerCase(), clean);
      }
      const list = [...unique.values()].sort((a, b) => a.localeCompare(b));
      setFonts(list);
      setFontStatus(list.length ? 'ready' : 'empty');
      if (catalog.length && !localFamilies.length) setFontMessage('Showing fonts from the host computer. Selected fonts load into this reader.');
      else if (!list.length) setFontMessage(localError || 'No system fonts were found. Enter a family name below.');
      else if (localError) setFontMessage(`${localError} Showing fonts from the host computer.`);
    } catch {
      setHostFonts([]);
      const list = [...new Set(localFamilies)].sort((a, b) => a.localeCompare(b));
      setFonts(list);
      setFontStatus(list.length ? 'ready' : 'error');
      setFontMessage(list.length ? 'Could not load host fonts. Showing fonts from this device.' : 'Fonts could not be listed. Enter a family name below.');
    }
  }

  async function useFont(rawFamily: string) {
    const family = cleanFontFamily(rawFamily);
    if (!family || loadingFamily) return;
    const chosenCategory = fontCategory(family);
    const face = hostFacesByFamily.get(family.toLocaleLowerCase());
    const isDeviceFont = fonts.some(item => item.toLocaleLowerCase() === family.toLocaleLowerCase()) && !face;
    setLoadingFamily(family);
    setFontMessage('');
    try {
      if (face) await ensureHostFontLoaded(family, face);
    } catch {
      setFontMessage(`The host could not load ${family}. The browser will use an installed fallback if available.`);
    }
    onChange({ font: family, fontCategory: chosenCategory, fontCategories: { ...value.fontCategories, [family]: chosenCategory }, fontSource: isDeviceFont ? 'system' : 'host' });
    setFamilyName(family);
    setLoadingFamily(null);
  }

  function moveFont(family: string, nextCategory: FontCategory) {
    const fontCategories = { ...value.fontCategories, [family]: nextCategory };
    if (value.font.toLocaleLowerCase() === family.toLocaleLowerCase()) {
      onChange({ fontCategories, fontCategory: nextCategory });
      setFontView(nextCategory);
    } else onChange({ fontCategories });
  }

  function toggleFavorite(family: string) {
    const clean = cleanFontFamily(family);
    if (!clean) return;
    const existing = value.fontFavorites.find(item => item.toLocaleLowerCase() === clean.toLocaleLowerCase());
    const fontFavorites = existing
      ? value.fontFavorites.filter(item => item.toLocaleLowerCase() !== clean.toLocaleLowerCase())
      : [...value.fontFavorites, clean];
    onChange({ fontFavorites });
  }

  return <section className="reader-settings">
    {preview && <div className="typography-preview">
      <span className="muted small">{value.font} · {value.size}px</span>
      <p dir="auto" style={{ fontFamily: fontStack(value.font, value.fontCategory), fontSize: value.size, lineHeight: value.line, textAlign: value.align }}>{preview.length > 180 ? `${preview.slice(0, 180)}…` : preview}</p>
    </div>}
    <div className="quick-reading-controls">
      <RangeSetting id="reading-size" label="Text size" value={value.size} min={16} max={32} suffix="px" onChange={next => onChange({ size: next })} />
      <RangeSetting id="reading-line" label="Line spacing" value={value.line} min={1.3} max={2.2} step={0.05} formatter={next => next.toFixed(2)} onChange={next => onChange({ line: next })} />
      <RangeSetting id="reading-width" label="Text column width" value={value.width} min={26} max={52} suffix="rem" onChange={next => onChange({ width: next })} />
    </div>
    <details className="font-picker-details" onToggle={event => setFontPickerOpen(event.currentTarget.open)}>
      <summary><span>Typeface</span><strong style={{ fontFamily: fontStack(value.font, value.fontCategory) }}>{value.font}</strong><span className="muted small">Change font</span></summary>
      {fontPickerOpen && <div className="font-picker-content">
        <fieldset className="setting-fieldset font-picker"><legend>Reading typeface</legend>
          <p className="muted small">Choose a font to apply it. Move families between Serif and Sans serif as needed.</p>
          <div className="font-access-row">
            <button type="button" onClick={() => void discoverFonts()} disabled={fontStatus === 'loading'}>
              {fontStatus === 'loading' ? 'Loading fonts…' : fontStatus === 'ready' ? 'Reload system fonts' : 'Load system fonts'}
            </button>
            <span className="muted small" role="status">{fontStatus === 'ready' ? `${fontFamilies.length} font families available.` : ''}</span>
          </div>
          {fontMessage && <p className="muted small" role="status">{fontMessage}</p>}
          {fontStatus === 'idle' && <p className="muted small">Your browser may ask permission to list its fonts. Fonts from the host are available too.</p>}
          {showFontCollection && <>
            <div className="choice-row font-category-row" role="group" aria-label="Font collection">
              <button type="button" className={fontView === 'favorites' ? 'selected' : ''} aria-pressed={fontView === 'favorites'} onClick={() => setFontView('favorites')}>Favorites ({categoryCounts.favorites})</button>
              <button type="button" className={fontView === 'serif' ? 'selected' : ''} aria-pressed={fontView === 'serif'} onClick={() => setFontView('serif')}>Serif ({categoryCounts.serif})</button>
              <button type="button" className={fontView === 'sans' ? 'selected' : ''} aria-pressed={fontView === 'sans'} onClick={() => setFontView('sans')}>Sans serif ({categoryCounts.sans})</button>
            </div>
            <label className="font-filter-label" htmlFor="font-filter">Filter fonts</label>
            <input id="font-filter" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={fontView === 'favorites' ? 'Find a favorite family' : `Find a ${fontView === 'serif' ? 'serif' : 'sans serif'} family`} />
            {visibleFonts.length ? <ul ref={fontListRef} className="system-font-list">
              {visibleFonts.map(family => {
                const currentCategory = fontCategory(family);
                const nextCategory: FontCategory = currentCategory === 'serif' ? 'sans' : 'serif';
                const selected = value.font.toLocaleLowerCase() === family.toLocaleLowerCase();
                const favorite = favoriteKeys.has(family.toLocaleLowerCase());
                const face = hostFacesByFamily.get(family.toLocaleLowerCase());
                const fontPreview = fontPreviewStatus[family];
                return <li key={family} className="system-font-row">
                  <button type="button" className={`system-font-choice${selected ? ' selected' : ''}`} aria-pressed={selected} disabled={loadingFamily !== null} data-font-family={face ? family : undefined} style={{ fontFamily: fontStack(family, currentCategory) }} onClick={() => void useFont(family)}>
                    <span className="system-font-name">{family}</span>
                    <span className="system-font-sample">{loadingFamily === family || fontPreview === 'loading' ? 'Loading preview…' : fontPreview === 'error' ? 'Preview unavailable, using fallback' : 'The quiet library · 012345'}</span>
                  </button>
                  <div className="font-row-actions">
                    <button type="button" className={`font-favorite-button${favorite ? ' selected' : ''}`} aria-pressed={favorite} onClick={() => toggleFavorite(family)}>{favorite ? 'Remove favorite' : 'Favorite'}</button>
                    <button type="button" className="font-move-button" onClick={() => moveFont(family, nextCategory)}>Move to {nextCategory === 'serif' ? 'Serif' : 'Sans serif'}</button>
                  </div>
                </li>;
              })}
            </ul> : <p className="muted small">{fontFamilies.length ? 'No fonts match this filter in the selected category.' : 'Load system fonts to browse the available families.'}</p>}
          </>}
          <form className="manual-font-form" onSubmit={event => { event.preventDefault(); void useFont(familyName); }}>
            <label htmlFor="font-family-name">Use a font by name</label>
            <div className="manual-font-row">
              <input id="font-family-name" list="system-font-families" value={familyName} onChange={event => setFamilyName(event.target.value)} placeholder={fontView === 'serif' ? 'For example, Georgia' : 'For example, Arial'} />
              <datalist id="system-font-families">{fontFamilies.map(family => <option key={family} value={family} />)}</datalist>
              <button className="primary" type="submit" disabled={!cleanFontFamily(familyName) || loadingFamily !== null}>Use font</button>
            </div>
            <p className="muted small">Font names, categories, and favorites are saved in this browser.</p>
          </form>
        </fieldset>
      </div>}
    </details>
    <fieldset className="setting-fieldset"><legend>Paragraph alignment</legend><div className="choice-row">
      <button type="button" className={value.align === 'start' ? 'selected' : ''} aria-pressed={value.align === 'start'} onClick={() => onChange({ align: 'start' })}>Natural</button>
      <button type="button" className={value.align === 'justify' ? 'selected' : ''} aria-pressed={value.align === 'justify'} onClick={() => onChange({ align: 'justify' })}>Justified</button>
    </div></fieldset>
    <label className="check-label"><input type="checkbox" checked={value.dropCap} onChange={event => onChange({ dropCap: event.target.checked })} /> Use a drop cap at the start of a section</label>
  </section>;
}

function RangeSetting({ id, label, value, min, max, step = 1, suffix = '', formatter, onChange }: { id: string; label: string; value: number; min: number; max: number; step?: number; suffix?: string; formatter?: (value: number) => string; onChange: (value: number) => void }) {
  return <div className="field">
    <label htmlFor={id}>{label}<output htmlFor={id}>{formatter ? formatter(value) : value}{suffix}</output></label>
    <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={event => onChange(Number(event.target.value))} />
  </div>;
}

function ListenButton({ word, src }: { word: string; src: string }) {
  const player = useRef<HTMLAudioElement | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  function stop() {
    const audio = player.current;
    player.current = null;
    if (!audio) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  useEffect(() => stop, []);
  function toggle() {
    if (player.current) { stop(); setStatus('idle'); return; }
    const audio = new Audio(src);
    player.current = audio;
    setStatus('loading');
    audio.onplaying = () => { if (player.current === audio) setStatus('playing'); };
    audio.onended = () => { if (player.current === audio) { stop(); setStatus('idle'); } };
    const fail = () => { if (player.current === audio) { stop(); setStatus('error'); } };
    audio.onerror = fail;
    void audio.play().catch(fail);
  }
  const active = status === 'loading' || status === 'playing';
  return <>
    <button className="listen-button" type="button" onClick={toggle} aria-label={`${active ? 'Stop' : 'Listen to'} ${word}`}>
      <Icon name="listen"/>{status === 'loading' ? 'Loading…' : active ? 'Stop' : 'Listen'}
    </button>
    {status === 'error' && <span className="muted small" role="status">Pronunciation unavailable. Try again later.</span>}
  </>;
}

function DictionaryPanel({ state, onBase, onPhrase, onExplain, onSave }: { state: LookupState; onBase?: (word: string) => void; onPhrase: () => void; onExplain: () => void; onSave: (sense: number) => void }) {
  const [expanded, setExpanded] = useState(false);
  if (state.status === 'loading') return <p role="status">Looking up the word…</p>;
  if (state.status === 'error') return <p className="error-box" role="alert">{state.error}</p>;
  const data = state.data;
  if (!data) return <p>Select a word in the book to look it up.</p>;
  const onlinePending = data.pendingOnline === true;
  const entry = data.result.entry;
  const links = onBase ? wordLinks(data.word, entry, data.farsi) : [];
  function baseLink(sense?: number) {
    const link = links.find(item => item.sense === sense);
    return link && <button type="button" className="lookup-link" onClick={() => { setExpanded(false); onBase?.(link.word); }}>Look up “{link.word}”<Icon name="next"/></button>;
  }
  return <>
    <div className="dictionary-heading">
      <h3 className="dictionary-word" aria-live="polite">{data.word}</h3>
      {state.audioSrc && <ListenButton key={state.audioSrc} src={state.audioSrc} word={data.word}/>}
    </div>
    {entry?.phonetic && <p className="dictionary-phonetic">{entry.phonetic}</p>}
    {baseLink()}
    {onlinePending && <p className="muted" role="status">Checking online dictionaries…</p>}
    {expanded && <blockquote className="sentence">{data.sentence}</blockquote>}
    {entry ? <>
      {entry.partial && <p className="muted">This dictionary result may be incomplete.</p>}
      {entry.senses.map((sense, index) => <section className="sense" key={`${sense.pos}-${index}`}>
        <p className="sense-definition"><span className={`part-of-speech pos-${(sense.pos || 'meaning').toLowerCase().replace(/[^a-z]+/g, '-')}`}>{sense.pos || `Meaning ${index + 1}`}</span><span>{sense.definition}</span></p>
        {baseLink(index)}
        {sense.examples?.length ? <details className="sense-examples"><summary>Examples ({sense.examples.length})</summary><ul>{sense.examples.map((example, i) => <li key={i}>{example}</li>)}</ul></details> : !links.some(link => link.sense === index) && <p className="sense-example-missing">Examples unavailable for this meaning</p>}
        {expanded && sense.synonyms?.length ? <p className="muted small">Similar: {sense.synonyms.join(', ')}</p> : null}
        <button type="button" disabled={state.saving} onClick={() => onSave(index)}>Save this meaning</button>
        {state.savedSense === index && <p role="status">{state.saved}</p>}
      </section>)}
      <p className="muted small">Source: {entry.sources.join(', ') || 'local dictionary'}</p>
    </> : <p>{data.result.note || 'No definition was found.'}</p>}
    {expanded && data.result.phraseCandidates[0] && <div className="dictionary-actions"><button type="button" onClick={() => { setExpanded(false); onPhrase(); }}>Look up “{data.result.phraseCandidates[0]}”</button></div>}
    {state.farsiLoading && <p className="muted" role="status">Loading Persian translation…</p>}
    {data.farsi && <section className="translation"><h3>Persian</h3><p className="farsi-text" lang="fa" dir="rtl">{data.farsi.text}</p>{data.farsi.others && <p className="farsi-text muted" lang="fa" dir="rtl">{data.farsi.others}</p>}</section>}
    <button type="button" className="lookup-toggle" aria-expanded={expanded} onClick={event => {
      setExpanded(!expanded);
      event.currentTarget.closest('.dialog-body')?.scrollTo(0, 0);
    }}>{expanded ? 'Show less' : `Full entry and context${entry && entry.senses.length > 1 ? ` (${entry.senses.length} meanings)` : ''}`}</button>
    <div className="dictionary-actions"><button type="button" className="primary" disabled={state.explaining} onClick={onExplain}>{state.explaining ? 'Explaining…' : 'Explain this word in context'}</button></div>
    {state.explanation?.analysis ? <section className="explanation"><h3>Context explanation · AI generated</h3><p>{state.explanation.analysis.explanation}</p>{state.explanation.analysis.paraphrase && <p><strong>In other words:</strong> {state.explanation.analysis.paraphrase}</p>}{state.explanation.analysis.idiom && <p>{state.explanation.analysis.idiom}</p>}<h4>Three more examples</h4><ol>{state.explanation.analysis.examples.map((example, i) => <li key={i}>{example}</li>)}</ol></section> : state.explanation?.unavailable ? <p className="muted small" role="status">{state.explanation.unavailable}</p> : null}
  </>;
}

type LookupState = { status: 'idle' | 'loading' | 'error' | 'ready'; data?: LookupResponse; audioSrc?: string; error?: string; explanation?: Explanation; explaining?: boolean; saved?: string; savedSense?: number; saving?: boolean; farsiLoading?: boolean };

function VocabularyPanel({ version }: { version: number }) {
  const [entries, setEntries] = useState<VocabularyEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const reload = useCallback(() => {
    setLoading(true); setError('');
    void api<VocabularyEntry[]>('/api/vocabulary').then(value => { setEntries(value); setNotes(Object.fromEntries(value.map(entry => [entry.id, entry.note ?? '']))); }).catch(reason => setError(reason instanceof Error ? reason.message : 'Vocabulary could not be opened.')).finally(() => setLoading(false));
  }, []);
  useEffect(() => { reload(); }, [reload, version]);

  const filtered = entries.filter(entry => `${entry.word} ${entry.lemma} ${entry.definition} ${entry.note ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  async function saveNote(entry: VocabularyEntry) {
    setSaving(entry.id); setError(''); setMessage('');
    try {
      await api(`/api/vocabulary/${encodeURIComponent(entry.id)}`, json('PATCH', { note: notes[entry.id] ?? '' }));
      setMessage(`Note saved for ${entry.word}.`);
      setEntries(current => current.map(item => item.id === entry.id ? { ...item, note: notes[entry.id] ?? '' } : item));
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The note could not be saved.'); }
    finally { setSaving(null); }
  }

  if (loading) return <p role="status">Opening saved words…</p>;
  if (error && entries.length === 0) return <div><p className="error-box" role="alert">{error}</p><button type="button" onClick={reload}>Try again</button></div>;
  return <>
    <label className="vocabulary-search">Filter saved words<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
    {message && <p role="status">{message}</p>}{error && <p className="error-box" role="alert">{error}</p>}
    {entries.length === 0 ? <p className="muted">No saved words yet. Select a word in a book and save a meaning.</p> : filtered.length === 0 ? <p role="status">No saved words match that search.</p> : filtered.map(entry => <article className="notebook-entry" key={entry.id}>
      <h3>{entry.word}</h3>
      {entry.sensePos && <p className="muted small">{entry.sensePos}</p>}
      <p>{entry.definition}</p>
      <blockquote>{entry.sentence}</blockquote>
      {entry.bookTitle && <p className="muted small">{entry.bookTitle}{entry.location ? ` · ${entry.location}` : ''}</p>}
      <label htmlFor={`note-${entry.id}`}>Note</label><textarea id={`note-${entry.id}`} value={notes[entry.id] ?? ''} onChange={event => setNotes(current => ({ ...current, [entry.id]: event.target.value }))} maxLength={4000} />
      <div className="inline-actions"><button type="button" onClick={() => void saveNote(entry)} disabled={saving === entry.id}>{saving === entry.id ? 'Saving…' : 'Save note'}</button>{entry.review && <span className="muted small">{entry.review}</span>}</div>
    </article>)}
  </>;
}

function searchDocument(doc: ReaderDocument, query: string): Array<{ sectionIdx: number; block: number; offset: number; excerpt: string }> {
  const q = query.trim().toLocaleLowerCase();
  if (q.length < 2) return [];
  const results: Array<{ sectionIdx: number; block: number; offset: number; excerpt: string }> = [];
  for (let sectionIdx = 0; sectionIdx < doc.sections.length && results.length < 100; sectionIdx++) {
    const section = doc.sections[sectionIdx]!;
    for (let block = 0; block < section.blocks.length && results.length < 100; block++) {
      const text = readingText(section.blocks[block]!);
      const lower = text.toLocaleLowerCase();
      let from = 0;
      while (from <= lower.length - q.length && results.length < 100) {
        const offset = lower.indexOf(q, from);
        if (offset < 0) break;
        const start = Math.max(0, offset - 48);
        const end = Math.min(text.length, offset + q.length + 72);
        results.push({ sectionIdx, block, offset, excerpt: `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}` });
        from = offset + q.length;
      }
    }
  }
  return results;
}

function visibleLocation(doc: ReaderDocument, sectionIdx: number): Location | undefined {
  const section = doc.sections[sectionIdx];
  if (!section) return undefined;
  const blocks = [...document.querySelectorAll<HTMLElement>('.book-text [data-block]')];
  if (!blocks.length || window.scrollY <= 0) return { sectionIdx, sectionId: section.stableId, lineOff: 0, anchor: { block: 0, offset: 0 } };
  const top = document.querySelector('.reader-header')?.getBoundingClientRect().bottom ?? 0;
  const element = blocks.find(block => block.getBoundingClientRect().bottom > top + 12) ?? blocks[blocks.length - 1]!;
  const block = Number(element.dataset.block) || 0;
  const rect = element.getBoundingClientRect();
  const caret = caretAtPoint(Math.max(rect.left + 8, Math.min(rect.right - 8, window.innerWidth / 2)), Math.max(top + 12, Math.min(rect.bottom - 2, Math.max(rect.top + 2, top + 12))));
  const offset = caret && element.contains(caret.startContainer) ? textOffset(element, caret.startContainer, caret.startOffset) : 0;
  return { sectionIdx, sectionId: section.stableId, lineOff: 0, anchor: { block, offset } };
}

function scrollToLocation(location: Location): void {
  if (location.anchor?.block === 0 && location.anchor.offset === 0) {
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }
  const element = document.querySelector<HTMLElement>(`.book-text [data-block="${location.anchor?.block ?? 0}"]`);
  if (!element) { window.scrollTo({ top: 0, behavior: 'instant' }); return; }
  const headerBottom = document.querySelector<HTMLElement>('.reader-header')?.offsetHeight ?? 0;
  const topInset = headerBottom + (window.matchMedia('(max-width: 768px)').matches ? 2 : 16);
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  let offset = Math.max(0, location.anchor?.offset ?? 0);
  while (node && offset > (node.textContent?.length ?? 0)) {
    offset -= node.textContent?.length ?? 0;
    node = walker.nextNode();
  }
  if (node) {
    const range = document.createRange();
    range.setStart(node, Math.min(offset, node.textContent?.length ?? 0));
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.height) { window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - topInset), behavior: 'instant' }); return; }
  }
  window.scrollTo({ top: Math.max(0, window.scrollY + element.getBoundingClientRect().top - topInset), behavior: 'instant' });
}

function caretAtPoint(x: number, y: number): Range | undefined {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const range = doc.caretRangeFromPoint?.(x, y);
  if (range) return range;
  const position = doc.caretPositionFromPoint?.(x, y);
  if (!position) return undefined;
  const result = document.createRange();
  result.setStart(position.offsetNode, position.offset);
  result.collapse(true);
  return result;
}

function textOffset(parent: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(parent);
  try { range.setEnd(node, offset); return range.toString().length; }
  catch { return 0; }
}

function locationLabel(section: Section | undefined, index: number): string {
  if (!section) return `Section ${index + 1}`;
  if (section.title) return section.title;
  if (section.page) return section.pageEnd && section.pageEnd > section.page ? `Pages ${section.page}–${section.pageEnd}` : `Page ${section.page}`;
  return `Section ${index + 1}`;
}

function formatLabel(format: string): string { return format.toLocaleUpperCase(); }
function cleanFontFamily(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) : '';
}

function guessFontCategory(family: string): FontCategory {
  const name = family.toLocaleLowerCase();
  if (/\b(sans(?:[- ]serif)?|arial|helvetica|verdana|tahoma|trebuchet|calibri|aptos|segoe|roboto|inter|lato|open sans|noto sans|liberation sans|dejavu sans|source sans|ubuntu|futura|gill sans|frutiger|univers|optima|candara|corbel|myriad)\b/.test(name)) return 'sans';
  if (/\b(serif|times|georgia|garamond|baskerville|palatino|cambria|charter|constantia|caslon|bodoni|didot|bookman|century schoolbook|rockwell|liberation serif|noto serif|dejavu serif|source serif|pt serif|lora|merriweather|crimson|literata)\b/.test(name)) return 'serif';
  return 'sans';
}

function fontStack(family: string, category: FontCategory): string {
  const safe = cleanFontFamily(family) || (category === 'serif' ? 'Georgia' : 'Arial');
  if (safe === 'system-ui') return 'system-ui, sans-serif';
  const quoted = safe.replace(/["\\]/g, '\\$&');
  return `"${quoted}", ${category === 'serif' ? 'serif' : 'sans-serif'}`;
}

function mixColor(background: string, foreground: string, amount: number): string {
  const parse = (color: string) => color.match(/[a-f\d]{2}/gi)?.slice(0, 3).map(channel => Number.parseInt(channel, 16));
  const bg = parse(background), fg = parse(foreground);
  if (!bg || bg.length !== 3 || !fg || fg.length !== 3) return background;
  return `#${bg.map((channel, index) => Math.round(channel * (1 - amount) + fg[index]! * amount).toString(16).padStart(2, '0')).join('')}`;
}

createRoot(document.getElementById('root')!).render(<App />);
