# bookfind — terminal book finder & fast-reading reader

Search the whole web plus your own trusted sources for books, verify what's
*actually* readable before you waste a click, and read in a terminal reader
built for speed — RSVP speed-reading included.

## Install & run

```bash
npm install          # in the project directory
npm run build        # compiles to dist/
npm link             # puts `bookfind` on your PATH (~/.local/bin)
```

Requires Node ≥ 20.6. Optional: `ocrmypdf` + tesseract for OCR of scanned PDFs.

```bash
bookfind                       # interactive: type a title, Enter
bookfind "iliad by homer"      # straight into search
bookfind --json "iliad"        # machine-readable output (no TUI)
bookfind                       # Home: Search / My Library / Sources / Settings
bookfind read <url>            # open the reader directly on a book URL
bookfind read <local-path>     # or on a local book file
bookfind import <path...>      # copy local books into the library for offline reading
bookfind cache                 # prune verification + content caches
bookfind bench                 # ranking benchmark
```

## How search works

Every query fans out to all providers concurrently (Open Library, Project
Gutenberg, Google Books, Anna's Archive, DuckDuckGo, plus your own
`sources.yaml` domains/URL patterns), with query formulation rounds, adaptive
expansion, and explicit budgets (fast / balanced / exhaustive profiles).
Candidates are deduplicated by canonical URL, screened for relevance, then
**verified**: redirects, content sniffing, EPUB/PDF structure validation, HTML
full-text vs preview vs paywall classification — never trusting HTTP 200 or a
file extension. Results carry one of:

`FULL_TEXT · DIRECT_DOWNLOAD · ONLINE_READER · PARTIAL_PREVIEW · RESTRICTED · UNAVAILABLE · UNVERIFIED`

Ranking is availability-gated and explainable (press `e` on any row for the
score breakdown and reason codes); domain trust never overrides evidence that
a resource is unavailable. If fewer than 100 eligible results exist, you get
fewer — the list is never padded.

## Library — your books stay on disk

The app opens on your **library**: every book you've ever opened is saved
locally (content + provenance + reading position). From the library:

| key | action |
|---|---|
| `⏎` | **read/resume** — opens instantly from the local copy, right where you left off; no re-download |
| `d` | delete (press again to confirm) — removes the book, its cached copy *and* its progress |
| `i` | **import a book from this device** — type a path to a local .txt/.epub/.pdf/.html/.md file |
| `o` | open the original source page in your browser |
| `/` | search for a new book |
| `q` | quit |

## Results ledger keys

Search is **live**: the pool appears as soon as providers report, and each
finished availability check re-fuses and re-sorts the list in place — your
selected row stays selected while the ordering updates around it. Grab a book
the moment you like one:

| key | action |
|---|---|
| `⏎` | **grab this book** — opens the reader and stops the search immediately |
| `j`/`k`, arrows, pgup/pgdn | move — scrolling reveals more rows (infinite scroll); once you steer, the cursor stays yours even as rows re-sort |
| `f` / `d` / `o` / `a` | filter: full text / direct download / online reader / all |
| `e` | explain view: dimension scores, reason codes, verification evidence |
| `esc` | leave the search (stops it) back to the library |
| `x` | open the original page in your browser |

## Reader keys

| key | action |
|---|---|
| `j`/`k`, space/pgdn, b | scroll (line/page) — reaching a chunk's edge flows into the next/previous chunk |
| `<` `>` `g` `G` | previous/next chapter, start, end |
| `t` / `'` | table of contents / bookmarks — navigate and jump with ⏎ |
| `m` | set a bookmark |
| `/` | search inside the book; `n`/`N` next/previous match |
| `R` | **RSVP speed-reading** — words flashed at your fixation point |
| `S` | **paced auto-scroll** — hands-free reading at N lines/s |
| `T` / `F` | theme picker (7 themes incl. light-terminal ones) / font picker (system fonts, reading-grade first) |
| `+` / `-` | font size (where the terminal accepts font switching; otherwise zoom your terminal) |
| `←` `→` (or `[` `]`) | narrower/wider centered text column — stays centered, scales with your font |
| `O` | opt-in OCR for scanned PDFs (needs `ocrmypdf`) |
| `w` | **word select** — move ←→ over words, ↑↓ over lines, `⏎` dictionary lookup, `e` AI context explanation, `s` save to vocabulary |
| `V` | vocabulary notebook — browse, view context, edit notes (`n`), delete (`d`) |
| `?` | full keyboard overlay (all shortcuts, grouped) |
| `q` | exit — progress, bookmarks and prefs save automatically |

## Dictionary & vocabulary

Press `w` in the reader and the word cursor appears on the page (punctuation-only
tokens are skipped automatically). Lookup is layered, so it works offline:

1. persistent local cache (every definition ever seen, with negative caching)
2. built-in seed dataset — high-frequency words, core verbs, common phrasal verbs
3. optional online lookup (dictionaryapi.dev, keyless, 6s timeout) — cached forever after first hit
4. optional AI context analysis — **off unless you enable `llm.enabled` (or `BOOKFIND_LLM=1`) with `OPENAI_API_KEY`**

While the lookup panel is open, the panel scrolls to its full available height:
`PgUp`/`PgDn` (or `J`/`K`) move through definitions, the AI explanation and
synonyms without losing the word under the cursor; `↑↓` still move the word
cursor to select the next word; `[`/`]` walk senses.

The panel distinguishes sourced definitions from AI interpretation, always
labeled (`source: seed` vs `AI · … — generated, not a dictionary definition`).
Inflections resolve through a candidate lemmatizer (went → go, knives → knife,
running → run), and phrase candidates are detected from neighboring words:
select "gave" beside "up" and the panel offers **give up** (`p` to view).
Selecting the same word in a different sentence gets a different contextual
explanation — context is part of the cache key, and only the word + its
sentence (never the book) is ever sent to the LLM.

The vocabulary notebook lives at `~/.local/state/cli-book-finder/vocabulary.json`.
Same word + same meaning + same context = one entry; the same word in a
different sentence is kept separately.

```bash
bookfind vocab                      # list saved words
bookfind vocab --search "heavy"     # search word/definition/note/context
bookfind vocab --export vocab.json  # portable JSON (format: bookfind-vocabulary/1)
```

Reading position survives restarts, including when a document's content
changed (resumes at the nearest reliable anchor). WPM and scroll speed persist
across sessions.

### Fast reading

- **RSVP (`R`)**: one word at a time at 100–1200 wpm (default 400), with the
  optimal-recognition-point letter highlighted. Punctuation gets extra display
  time; paragraph breaks get a longer beat. `↑↓` adjusts speed live, `←→`
  steps word-by-word while paused, `space` pauses, `esc` returns to the text
  at exactly the word you stopped on.
- **Auto-scroll (`S`)**: the page advances itself at 2–20 lines/s, adjustable
  on the fly with `↑↓`; `space` pauses, `S` resumes.

### Themes & fonts

`T` switches between charcoal (default), sepia, nord, midnight, solar, and
the light-terminal schemes `paper` and `contrast` — light terminals auto-start
on `paper` when the system reports a light background. Saved globally.

`F` lists every font installed on your system via fontconfig, ranked
best-for-reading first. **Honest limitation:** apps can only switch fonts on
terminals that implement the font-switch escape code (OSC 50) — today that's
**kitty and WezTerm**. On any other terminal (GNOME Terminal, Konsole,
Alacritty, xterm, …) the picker saves your choice and tells you plainly: set
that font in the terminal's own preferences. This is a terminal limitation, not
a missing feature. The same applies to font size (`+`/`-` sends the size for
supporting terminals; elsewhere use your terminal's zoom, usually
`Ctrl+=`/`Ctrl+-`).

## Configuration

Precedence: defaults → `~/.config/bookfind/sources.yaml` → `./bookfind.yaml` /
`./sources.yaml` (project overrides user).

```yaml
domains:
  - { pattern: gutenberg.org, trust: 0.95, label: Project Gutenberg }
urlPatterns: []          # probed directly as candidate resources
preferredLanguage: en
preferredFormats: [epub, html, txt, pdf]
```

Trust boosts ranking but can never bypass safety checks (SSRF guard, redirect
caps, size limits) or verification. Search depth profiles, ranking weights,
verification concurrency/TTL/limits and reader OCR settings are all in
`src/config.ts` defaults and overridable via the same YAML files.

## Architecture (src/)

- `providers/` — one module per source; independent of verification
- `orchestrate/` — scheduler, query expansion, candidate aggregation
- `rank/` — stage A filters, stage B relevance, stage C availability fusion, optional LLM re-rank
- `verify/` — probe pipeline, EPUB/PDF validators, page classifier, cache, rate limits
- `content/` — the single guarded HTTP choke point (SSRF pinning, bounded reads, redirect caps)
- `reader/` — document model, format readers (EPUB/PDF/TXT/HTML), RSVP + auto-scroll, progress, prefs, fonts, OCR
- `ui/` — Ink screens: results ledger, reader, theme system
- `bench/` — ranking benchmark with recorded fixtures

## Development

```bash
npm test     # unit tests (node:test)
npm run dev  # run from source (tsx)
npm run build && npm link
```
