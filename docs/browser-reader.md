# Browser reader

The browser reader is a second interface to the batreader library on the host computer. It uses the same saved books, reading progress, bookmarks, dictionary cache, vocabulary notebook, and color theme as the terminal reader.

## Open the browser reader

Start the library in your default browser:

```sh
batreader web
```

Open one local book directly:

```sh
batreader read ./books/the-time-machine.epub --web
```

The browser can also add an EPUB, PDF, text, Markdown, or HTML file from the device you are using. The file is copied into the batreader library on the computer running the server.

The local server listens on `127.0.0.1` by default. To print its address without opening a browser, add `--no-open`:

```sh
batreader web --no-open
```

## Read from a phone or tablet

LAN access is opt-in. HTTPS is recommended and requires a certificate trusted by the devices that will connect. The certificate needs a subject alternative name for the host name or IP address used on those devices.

```sh
batreader web --lan --cert ./reader-cert.pem --key ./reader-key.pem
```

On a trusted local network, you can use plain HTTP without a certificate:

```sh
batreader web --lan-http
```

The terminal prints the host address, a pairing code, and a QR code. With `--lan-http`, the host browser stays closed; connect the phone to the same reachable network and scan the QR code. HTTPS devices may ask you to trust the certificate first. The host computer must stay awake and the server must keep running while another device reads.

For HTTPS mode, install and trust the certificate through your device's normal certificate settings before continuing. Do not bypass a certificate warning. Allow inbound access to the selected port on a private network if the computer firewall asks. Do not forward the port through your router.

The pairing code grants access to the host's batreader library. Keep it private. A paired browser stays authorized for up to 12 hours, and stopping the server disconnects active browsers. Use **Preferences → Disconnect** in the library to revoke that browser sooner.

## Reading on a phone

Open the featured book to resume reading, or tap **View all** for the alphabetical library. Tap the three dots on the featured book for its details. The library shows a percentage and estimated time left in the current section when available. The estimate assumes 220 words per minute.

The reader keeps the selected theme and reading typeface. Every color theme has a light and dark variant, so the sun and moon controls at the bottom preserve the current theme family while changing its brightness. Tap **Aa** to adjust the text, or choose **Theme** to change the shared palette. The same controls keep their shape as the palette, typeface, size, line spacing, and column width change.

The list opens contents and bookmarks, and the bookmark button saves your position. Scroll down to hide controls and up to bring them back. Between the sun and moon buttons, open **More reading controls** for search, saved words, or **Keep controls visible**.

EPUB illustrations and embedded PDF photos appear alongside selectable text. For some PDFs, batreader can also recognize a diagram by its caption and drawing bounds. It renders just that region as an image when you reach it, and keeps the caption in the text. This requires Poppler's `pdftoppm` on the computer running batreader. EPUB images and embedded PDF photos work without Poppler. Diagrams with no recognizable caption or bounds may be missed.

Scanned PDFs can show their embedded page images. OCR remains a separate, optional terminal action. Images stay on the host and are served only to paired browsers.

Tap a word to look it up. To mark a passage, select the text and choose **Highlight**. Open **Highlights** to return to a passage or remove it. Highlights are stored in this browser, separately from the bookmarks shared with other devices.

Choose **Listen** to hear a recorded English pronunciation on your device. The host caches available recordings for later use. If a meaning says “plural of man,” choose **Look up “man”** to read or hear the singular. **Save this meaning** keeps the sentence from the book. **Back to “men”** returns to the original entry without moving the page.

## Shared state and reading settings

- Books, bookmarks, reading progress, vocabulary, dictionary results, Persian translation preference, and color theme are shared through the host computer.
- Font, favorite fonts, size, line spacing, column width, paragraph alignment, and drop caps are stored separately by each browser. A phone can use larger text without changing the desktop browser or terminal font.
- If another device saves newer progress for the same book, the current reader offers a choice to move to that position or keep the position on this device. The page does not jump on its own.
- The host keeps the book files. A phone needs the host to be running and reachable to continue reading. Uncached online dictionary results need an internet connection.
- Scanned PDFs with little extractable text are identified in the reader. Their original pages are available in the browser; OCR remains a separate opt-in terminal action.

The service binds only to localhost unless `--lan` or `--lan-http` is supplied. `--lan` uses HTTPS; `--lan-http` uses plain HTTP. Both modes require device pairing and use same-origin requests and a host allowlist. Do not forward the port through your router.
