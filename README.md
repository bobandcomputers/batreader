# batreader

Read your own EPUBs, PDFs, Markdown, HTML and plain text in the terminal or a browser. batreader keeps a local copy of each book and remembers where you stopped, even if you move the original file.

## Install

Choose one [release download](https://github.com/bobandcomputers/batreader/releases/latest) for your computer. The installers include Node.js, select x64 or ARM64 automatically and install just for your account. No administrator access required.

| System | Download | Install |
| --- | --- | --- |
| Windows 10 or later | [Windows Setup](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-Windows-Setup.exe) | Double-click the `.exe` and follow Setup. |
| macOS 13.5 or later | [macOS ZIP](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-macOS.zip) | Unzip it, then double-click `Install batreader.command`. |
| Linux with glibc 2.28 or later | [Linux installer](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-linux.sh) | Open a terminal in the download folder and run `sh batreader-linux.sh`. |

Open **batreader Web** from your apps, or open a new terminal and run `batreader web`. Choose **Add a book** (the **+** on phones). Keep the terminal open while reading. Press `Ctrl+C` there to stop the server.

Prefer the terminal? Run `batreader` and press `?` for the keyboard guide. Check your installation with `batreader --version`.

## Configure batreader

Run `batreader config` to choose a theme, terminal mouse controls, reading speeds, online English lookup, recorded pronunciations, Persian translations and optional AI explanations. Press **Enter** to keep a setting. Review your choices and type **y** to save, or **q** to cancel. You can run the wizard again at any time.

## Look up and hear a word

Click or tap a word. In the terminal you can also press **w**, type the first few letters and press **Enter**.

| Action | Terminal dictionary | Browser |
| --- | --- | --- |
| Hear the word or stop playback | **a** | **Listen** or **Stop** |
| Follow a definition such as “plural of man” | **Enter** on the linked meaning | **Look up “man”** |
| Return to the original word | **Esc** | **Back to “men”** |
| Save the displayed meaning with the original sentence | **s** | **Save this meaning** |

In the terminal, use **,** and **.** to switch meanings. You can also click the actions in the dictionary. Pronunciations are recorded English speech from Wiktionary (Wikimedia Commons) and Free Dictionary API. Availability varies by word. The first listen needs an internet connection; recordings are cached for replay offline. See [pronunciation setup](docs/installation.md#word-pronunciation) for terminal audio players.

## Update or uninstall

Close batreader and stop any running browser reader with `Ctrl+C`. To update, run the latest installer again. To uninstall, open a terminal and run:

```sh
batreader uninstall
```

On Windows you can also use **Settings → Apps → Installed apps → batreader → Uninstall**. Both updating and uninstalling keep your books, progress, bookmarks, preferences and vocabulary.

See the [installation guide](docs/installation.md) for shortcuts, backups, command troubleshooting and optional data removal.

## Browser reader

Run `batreader web` for the library or `batreader read "My Book.epub" --web` for a single book. The terminal and browser share reading progress, bookmarks, vocabulary and theme. Each browser remembers its own fonts and highlights.

### Read on your phone or tablet

Put your phone and the computer with your books on the same trusted local network. On the computer, run:

```sh
batreader web --lan-http
```

Scan the QR code printed in the terminal with your phone. The LAN command leaves the host browser closed, and your phone opens the paired library in its browser. Keep the computer awake and leave batreader running while you read. Press `Ctrl+C` in the computer's terminal to stop.

<img src="docs/screenshots/mobile-reader.png" alt="The Time Machine open in batreader's phone reader, with the reading page and controls visible" width="390">

In the phone reader, tap **Aa → Typeface → Load system fonts** to see fonts installed on the computer hosting batreader. On HTTPS, browsers that support local font access can also list fonts installed on your phone after you grant permission. Otherwise, type an installed font's family name under **Use a font by name**. Host fonts load onto your phone when selected, so you do not need to install them there. Font, size, spacing and highlights are saved separately in each browser.

For HTTPS setup and more phone controls, see the [phone and tablet guide](docs/browser-reader.md#read-from-a-phone-or-tablet).

## Terminal reader

![Four books on the shelf, with The Time Machine selected at 33% and one bookmark](docs/screenshots/bookshelf.png)

You can read offline, search a book and bookmark passages.

![Chapter V of The Time Machine in the light theme, with the chapter list and reading progress on the left](docs/screenshots/reader.png)

EPUB illustrations and embedded PDF images appear alongside selectable text. With [Poppler installed on the host](docs/installation.md#if-a-pdf-diagram-is-missing), batreader can also crop some captioned PDF diagrams into separate images. Captions and accessible descriptions are preserved. A color terminal can display supported images and uses an alt-text fallback when an image cannot be displayed.

When you meet an unfamiliar word, look it up without leaving the page.

![The word “strange” highlighted in the dark theme, with the definition “unusual, unexpected, or hard to explain” beside the text](docs/screenshots/dictionary.png)

Save the definition with the sentence you found it in, then add a note in your vocabulary notebook.

![The notebook entry for “strange” pairs the original sentence with the note “Why are the Eloi so afraid of the dark?”](docs/screenshots/vocabulary.png)
