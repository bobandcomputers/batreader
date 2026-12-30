# Install, update or remove batreader

Download one installer from the [latest release](https://github.com/bobandcomputers/batreader/releases/latest). Each installer includes its own Node.js runtime for x64 and ARM64. Once downloaded, it works offline. Use the account you plan to read with. You do not need administrator rights or `sudo`.

## Windows 10 or later

1. Download [batreader-Windows-Setup.exe](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-Windows-Setup.exe).
2. Double-click the file and follow Setup.
3. In Start, choose **batreader** for the terminal or **batreader Web** for the browser.

## macOS 13.5 or later

1. Download [batreader-macOS.zip](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-macOS.zip) and double-click the ZIP to extract it.
2. Double-click `Install batreader.command`. Wait for Terminal to report the installed version.
3. In Finder, choose **Go → Home → Applications**, then open `batreader.command` or `batreader Web.command`.

## Linux with glibc 2.28 or later

Download [batreader-linux.sh](https://github.com/bobandcomputers/batreader/releases/latest/download/batreader-linux.sh). Open a terminal in the folder containing the downloaded file and run:

```sh
sh batreader-linux.sh
```

The installer adds **batreader** and **batreader Web** to your desktop's applications menu. You can also start either reader in a new terminal. The installer needs standard tools including `tar` and `gzip`.

## Check the installation and open a book

Open a **new** terminal or PowerShell window and run `batreader --version`. It should print the version on the release page. You can now delete the downloaded installer.

| What you want to do | Command |
| --- | --- |
| Open your library in the terminal | `batreader` |
| Run the configuration wizard | `batreader config` |
| Open your library in the browser | `batreader web` |
| Open a book directly in the browser | `batreader read "My Book.epub" --web` |
| Add a book for offline reading | `batreader import "My Book.epub"` |
| Export your saved words | `batreader vocab --export vocabulary.json` |

Replace `My Book.epub` with your file's name or full path. In the browser, you can also choose **Add a book**. The browser reader runs on your computer. Keep its terminal open and press `Ctrl+C` there when you're done. For phone setup, see the [browser reader guide](browser-reader.md).

## Configuration

Run `batreader config` on the host computer. Press **Enter** to keep each setting and confirm with **y** at the end. Theme, Persian translations and terminal controls use the existing reader preferences. The wizard updates `dict.online`, `dict.audio` and the optional explanation settings in `~/.config/batreader/config.yaml`. A `batreader.yaml` in the folder where you start the reader can override those YAML settings.

Online English lookup sends words to dictionary providers. Persian translations use a separate connection to Abadis. AI explanations support OpenAI-compatible providers: configure the API base URL, model name and API key environment variable with `batreader config`, then set that environment variable in the environment running batreader. The default is OpenAI's API with `OPENAI_API_KEY`. Choosing **Explain** sends the word, definitions and surrounding sentence to the configured provider. For offline reading, turn off online English lookup, Persian translations and AI explanations. Cached definitions and recordings remain available.

## Word pronunciation

Open the dictionary and press **a** in the terminal or choose **Listen** in the browser. The browser plays audio on the device you're reading on. The terminal tries `afplay` on macOS, Windows Media Player on Windows, and `ffplay`, `mpv` or `mpg123` on supported systems. On Linux, install one of these players with your package manager if needed. `ffplay` is usually included with FFmpeg.

Use `batreader config` to turn **Listen** on or off. Only requested recordings are downloaded. Some entries have pronunciation symbols but no recording.

## Update

Quit batreader and stop any browser reader with `Ctrl+C` in its terminal. Run the new installer for the same account. There's no need to uninstall first. Open a new terminal and run `batreader --version` to check the update.

## Uninstall

Quit batreader and stop any browser reader with `Ctrl+C`. From the account that installed the app, run:

```sh
batreader uninstall
```

On Windows, confirm the uninstaller when it opens. You can also select **batreader → Uninstall** in **Settings → Apps → Installed apps** (on Windows 10, **Apps & features**).

This removes the installed app, its bundled runtime, shortcuts and the path entries added by the installer. Open a new terminal for path changes to take effect. Your original files and saved library stay on the computer. Reinstall under the same account to use them again.

## If the command isn't found

Close and reopen your terminal first. If that doesn't help, use the full path below. Replace `--version` with `web` to read or `uninstall` to remove the app.

**Linux or macOS:**

```sh
"$HOME/.local/lib/batreader/bin/batreader" --version
```

**Windows PowerShell:**

```powershell
& "$env:LOCALAPPDATA\Programs\batreader\bin\batreader.cmd" --version
```

If the full path works but `batreader` runs another version, check `type -a batreader` on Linux or macOS, or `Get-Command batreader -All` in PowerShell. The `uninstall` command belongs to the release installers. For a separate npm global installation or link, use `npm uninstall -g batreader` with the same npm installation that added it.

## If the browser doesn't open

Run `batreader web --no-open`, then open the printed address and enter the pairing code shown in the same terminal.

If port 4317 is busy, stop any previous reader with `Ctrl+C` in its terminal. If another app needs that port, use `batreader web --port 4318` or `batreader read "My Book.epub" --web --port 4318`. Use the same address and port each time to see your browser's saved highlights and font settings.

## If a PDF diagram is missing

Some PDFs draw diagrams as lines and shapes. To let batreader render supported diagrams, install Poppler on the computer running batreader and make sure `pdftoppm -v` works in a new terminal. On Debian or Ubuntu, Poppler's command-line tools are in the `poppler-utils` package. On macOS with Homebrew, run `brew install poppler`. Restart the reader after installing it. You can still read PDF text and embedded photos without Poppler.

## Back up or delete saved data

Uninstalling keeps these folders. To back up your library, stop both readers and copy the folders to a safe location. To erase the data after uninstalling, delete only the batreader folders you no longer need. **The cache can contain your only remaining copy of an imported book.**

| Contents | Linux and macOS | Windows |
| --- | --- | --- |
| Library index, progress, bookmarks, preferences and vocabulary | `~/.local/state/batreader` | `%USERPROFILE%\.local\state\batreader` |
| Saved books and dictionary cache | `~/.cache/batreader` | `%USERPROFILE%\.cache\batreader` |
| Optional user configuration | `~/.config/batreader` | `%USERPROFILE%\.config\batreader` |

If you set `BATREADER_STATE` or `BATREADER_CACHE`, use those locations instead. Browser highlights and reading preferences live in each browser's site data for the address and port you used. Clearing that site's data removes them.
