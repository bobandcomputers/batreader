# batreader

Read your own EPUBs, text-based PDFs, Markdown, HTML and plain text in the terminal or a browser. batreader keeps a local copy of each book and remembers where you stopped, even if you move the original file.

## Install

Choose one [release download](https://github.com/bobandcomputers/batreader/releases/latest) for your computer. The installers include Node.js, select x64 or ARM64 automatically and install just for your account. No administrator access required.

| System | Download | Install |
| --- | --- | --- |
| Windows 10 or later | [Windows Setup](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-Windows-Setup.exe) | Double-click the `.exe` and follow Setup. |
| macOS 13.5 or later | [macOS ZIP](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-macOS.zip) | Unzip it, then double-click `Install batreader.command`. |
| Linux with glibc 2.28 or later | [Linux installer](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-linux.sh) | Open a terminal in the download folder and run `sh batreader-linux.sh`. |

Open **batreader Web** from your apps, or open a new terminal and run `batreader web`. Choose **Add a book** (the **+** on phones). Keep the terminal open while reading. Press `Ctrl+C` there to stop the server.

Prefer the terminal? Run `batreader` and press `?` for the keyboard guide. Check your installation with `batreader --version`.

## Update or uninstall

Close batreader and stop any running browser reader with `Ctrl+C`. To update, run the latest installer again. To uninstall, open a terminal and run:

```sh
batreader uninstall
```

On Windows you can also use **Settings → Apps → Installed apps → batreader → Uninstall**. Both updating and uninstalling keep your books, progress, bookmarks, preferences and vocabulary.

See the [installation guide](docs/installation.md) for shortcuts, backups, command troubleshooting and optional data removal.

## Browser reader

Run `batreader web` for the library or `batreader read "My Book.epub" --web` for a single book. The terminal and browser share reading progress, bookmarks, vocabulary and theme. Each browser remembers its own fonts and highlights.

To read on a phone or tablet, follow the [local network setup](docs/browser-reader.md#read-from-a-phone-or-tablet). The computer hosting your books must stay awake and connected.

## Terminal reader

![Four books on the shelf, with The Time Machine selected at 33% and one bookmark](docs/screenshots/bookshelf.png)

You can read offline, search a book and bookmark passages.

![Chapter V of The Time Machine in the light theme, with the chapter list and reading progress on the left](docs/screenshots/reader.png)

When you meet an unfamiliar word, look it up without leaving the page.

![The word “strange” highlighted in the dark theme, with the definition “unusual, unexpected, or hard to explain” beside the text](docs/screenshots/dictionary.png)

Save the definition with the sentence you found it in, then add a note in your vocabulary notebook.

![The notebook entry for “strange” pairs the original sentence with the note “Why are the Eloi so afraid of the dark?”](docs/screenshots/vocabulary.png)
