# ChromYa

A Chrome extension (Manifest V3, Chrome 134+; the translator needs Chrome 138+). No build step. External services are used only if you enable them: cloud voices (OpenAI, ElevenLabs, Google Cloud, your own server), AI ad removal, AI translation.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this folder.
3. Optional: on the extension's card enable **Allow access to file URLs** (needed to open local `.epub` / `.fb2` files by double-click or from `file://`).
4. After editing any file, press the reload icon on the extension's card (and reload open pages).
5. Open **Options** and press **Save** once, so the settings are stored.
6. Hotkeys are only *suggested* by the extension and applied on a fresh install. Check or change them at `chrome://extensions/shortcuts`.

| Hotkey | Action |
|---|---|
| Alt+Shift+L | Read article / selection aloud (again to stop) |
| Alt+Shift+Y | Translate selected text |

## Packaging for the Chrome Web Store

From this folder, build the upload package (`manifest.json` must be at the zip root; `README.md` and `icon.png` are not needed):

```powershell
tar -a -cf ..\ChromYa.zip manifest.json icons vendor *.js *.html *.css
```

Upload `ChromYa.zip` in the Chrome Web Store developer dashboard. In the Privacy tab, justify each permission (`<all_urls>`, `tabs`, `scripting`, `webNavigation`, ...) and state that text is sent to OpenAI / Anthropic only if the user enables those features and adds their own key. Bump `version` in `manifest.json` for every new upload.

## Features

### Mouse gestures
Hold the **right mouse button**, drag, release. Nothing is drawn on screen; the context menu is suppressed after a gesture.

| Gesture | Action |
|---|---|
| ↓ then → | Close tab |
| ↑ then → | New tab |
| ↑ then ↓ | Reload |
| ↓ | Scroll one page down |
| ↑ | Scroll one page up |
| ← | Back |
| → | Forward |

Gestures also work on the new-tab page and inside iframes. They do not work on `chrome://` pages, the Web Store or the PDF viewer.

### Automatic picture-in-picture
When you **switch to another tab** while a video is playing, the video moves to a floating window (Chrome's Document PiP, triggered through the Media Session `enterpictureinpicture` action). Chrome may require allowing "Automatic picture-in-picture" for a site in its site settings.

- Opens **only on a real tab switch**. Opening or focusing another window while the video's tab is still the selected tab does not open it.
- **Hover button:** a ⧉ button appears in the top-right corner of any video (at least 120×70 px) when the mouse is over it. Click it to open that video in PiP, even if it is paused. A window opened this way stays open when you return to the tab (it does not close automatically); close it with ✕ or ↩. It follows the auto-PiP switch in Options and uses the same window type (custom / native).
- **Window size is remembered:** the size when you close the window is saved and used the next time (custom window only; not for fullscreen or the native PiP window).
- **Title** of the video shown in the top-left corner while the mouse is over the window.
- **Play / pause:** click the video, Space or `K`, or the button.
- **Seek:** `←` / `→` (5 s, hold Shift for 10 s), the −10 / +10 buttons, the seek bar.
- **Volume:** `↑` / `↓`; `M` mutes.
- **Speed:** click the speed button, or `<` / `>` or `,` / `.` (0.5× – 3×; work in any keyboard layout).
- **Fullscreen:** `F`, double-click, or the button.
- **↩ Back to tab:** switches to the tab (switching back yourself also closes the window and puts the video back).
- **✕ Close:** closes the window; the video keeps playing in its tab.
- Controls fade out when the mouse is idle.
- When the video **ends** and nothing new starts within **20 seconds** (e.g. no autoplay of a next video), the window closes by itself. Pausing by hand never closes it.
- Options page: switch to Chrome's *native* PiP window (draggable from anywhere, but no custom controls).

Limits: the window can only be moved by Chrome's title bar (pages cannot move or hide it), and some sites may not tolerate their `<video>` being moved.

### New tab
- Replaces the new-tab page with a board of quick links and a search / address box.
- **Alt+1 … Alt+9** open the first nine links.
- **✎** edit mode: add, edit, delete and drag-to-reorder links (any number of links).
- **🖼** background image from a local file, with a dimming slider.
- **📖** opens the book reader.
- A blank new tab **closes itself** as soon as you switch to another tab; there is never more than the one you are looking at.

### Read article aloud
Click the toolbar button or press **Alt+Shift+L** (again to stop, any time). A small panel appears in the bottom-right corner above the page and shows each stage: getting the text, analyzing / removing ads, sending text to the voice, then the sentence being read.

- Extracts the article (Mozilla Readability); language is detected automatically (Russian / English).
- **Selected text:** if text is selected, only the selection is analyzed and read. A checkbox in Options sends the selection **straight to the voice** with no ad filtering or AI analysis.
- **Voice engine** (Options; also used by the 🔊 Listen button of the translation popup, which speaks the translation in the target language):
  - **Browser** – the system voice, free, all languages.
  - **Kokoro (local)** – open-weights Kokoro-82M running inside the extension (WebAssembly, no key, no server). English only; other languages fall back to the browser voice. The model (~90 MB) is downloaded once on first use. CPU-only, so expect about real-time speed or slower on weak machines.
  - **OpenAI** text-to-speech (default model `gpt-4o-mini-tts`, voice `coral`; both changeable).
  - **Custom server** – any OpenAI-compatible `/audio/speech` endpoint: base URL, optional key, model, voice. Covers free self-hosted models (e.g. Kokoro-FastAPI at `http://localhost:8880/v1`, openedai-speech / Piper, LocalAI) and hosted services with that API. This is the way to get free local voices for languages Kokoro lacks (e.g. Russian).
  - **ElevenLabs** – API key, voice ID, model (default `eleven_multilingual_v2`).
  - **Google Cloud Text-to-Speech** – API key, optional voice name; the language is taken from the text.
  If an OpenAI key is saved and the engine was never chosen, OpenAI is used. If the chosen engine is not set up or fails, the browser voice is used. OpenAI voices detect the language from the text; the next two chunks are pre-fetched so playback does not stall, and if OpenAI fails the reader falls back to the browser voice. Realtime models (`gpt-realtime-*`) cannot be used, only text-to-speech models.
- **Cost:** text is sent in chunks of up to ~700 characters (each request is capped at 4000), once each. Stopping early sends nothing more, except the two chunks already pre-fetched. Changing the speed sends nothing. `tts-1` is generally cheaper than `gpt-4o-mini-tts`; the browser voice is free.
- **Audio cache** (Options, on by default): generated speech is stored in the browser (IndexedDB, up to 400 clips, oldest evicted first), keyed by engine + model + voice + text, so re-reading or going back is free (not used for the local Kokoro voice). Options shows the clip count and has a **Clear cache** button.
- Floating panel: previous / next paragraph, pause, speed, stop.
- Ads and promo blocks are skipped: simple keyword filtering always, plus an LLM if you add a key in Options: **Anthropic** (default model `claude-haiku-5-5`) or **OpenAI** (default `gpt-4o-mini`); models are changeable. Keys are stored only in this browser. OpenAI voice and ad removal share the same OpenAI key and use your API credits.
- **Custom ad-removal rules:** the *System message* box in Options replaces the built-in rules; empty means the built-in rules are used. **Insert built-in rules to edit** fills the box with the original text. The reply-format instruction (`{"remove":[indices]}`) is always appended automatically.

### Translate selected text
Select text and press **Alt+Shift+Y**, or right-click → **Translate selection**. A small popup opens next to the selection (Esc, ✕ or a click outside closes it).

- Uses Chrome's built-in on-device **Translator API**: free, no key, works offline after a language pack is downloaded. The source language is detected automatically (Chrome's language detector, or a simple script check).
- **Translate into:** set in Options (language code, default `ru`). Text already in that language is translated into English (or Russian if English is the target).
- **Switch languages in the popup:** the header has *from* (Auto-detect or a language) and *to* drop-downs and a **⇄** swap button; changing them re-translates immediately (picking a *to* language is saved as the new default target, the same setting as in Options; the *from* language and ⇄ swaps apply to that popup only). **Improve with AI** uses the selected target language and, for a single word or short phrase, lists all its meanings grouped by part of speech.
- The first time a language pair is used the popup shows **Download and translate** (Chrome needs a click to start the download).
- Buttons: **Copy**; **🔊 Listen** (the voice engine chosen in Options, or the browser voice); **✨ Improve with AI** (re-translates with your configured chat model; uses tokens, and also works when the built-in translator is unavailable).

### Features on/off
Options → **Features** has a checkbox for mouse gestures, auto picture-in-picture, read aloud, translate, the book reader and the blank-tab cleanup. Gestures and PiP switches apply to open pages immediately; the others apply on the next action. Turning off auto-PiP hands the page's own auto-PiP handler back to the site. The new-tab replacement cannot be switched off from inside the extension; disable or remove the extension to get Chrome's page back.

### Book reader (EPUB, FB2, FB2.ZIP)
- Opens by clicking a link to a book file, opening a local file in a tab, the 📖 button, **Open file…**, or drag & drop.
- One- or two-page view, page numbers with total, page seek slider, percentage, type a page number to jump.
- Table of contents panel (☰) with current chapter highlighted; footnote links with a ↩ back button.
- Light / sepia / dark themes, font size, serif / sans, fullscreen.
- Keys: arrows, Space / Shift+Space, PageUp / PageDown, Home / End, `+` / `-`, `T` theme, `C` contents. Use the mouse wheel to turn pages (clicking the text does nothing).
- Remembers the last page of every book (survives font and window-size changes) and keeps a library of the last 30 books for one-click reopening.
- **Translate and read aloud:** select text in the book and press Alt+Shift+Y (or right-click → Translate selection) for the translation popup. Press the toolbar button / Alt+Shift+L to read aloud from the top of the current page to the end of the book (or only the selection, if any). Same voice and translation settings as on web pages; the text is not sent for ad removal.
- Book content is rebuilt from an allow-list of tags (no scripts, no publisher styles).
- Not supported: DRM, MOBI/AZW, embedded fonts.

## Options
Open from `chrome://extensions` → Details → Extension options:
- Feature on/off checkboxes; translation target language.
- PiP window type (custom / native).
- Voice engine and its settings (Kokoro / OpenAI / custom server / ElevenLabs / Google), audio cache, "selected text straight to the voice".
- Ad-removal provider (Anthropic / OpenAI), custom system message, API keys and models.

## Known restrictions
- **Pages where extensions cannot run:** `chrome://` pages, the Chrome Web Store, the built-in PDF viewer. Gestures, read aloud and translate do nothing there.
- **Read aloud / translate selection** read only the main document's selection with the hotkey (iframes work from the translate context menu). Text selected inside `<input>` / `<textarea>` is supported for translate only.
- **Translator API:** needs Chrome 138+ and probably a secure (`https://`) page; otherwise the popup says it is unavailable and offers the AI button. Not every language pair is supported. I could not confirm it runs from an extension content script, so test it on a real page.
- **OpenAI speech:** max 4000 characters per request (the article is chunked automatically); needs a text-to-speech model, not a realtime model; the voice can differ very slightly between chunks. Replaying is free only while the audio cache is on.
- **Autoplay:** if the browser blocks audio, the panel shows "Press ▶ to start".
- **Auto-PiP** depends on Chrome's "Automatic picture-in-picture" site setting; the Document PiP window can only be moved by Chrome's title bar; some sites do not tolerate their `<video>` being moved.
- **Hotkeys** are suggestions applied at install time; they can be taken by Chrome or another extension and must then be set at `chrome://extensions/shortcuts`. Alt+Shift+R is Chrome's own reading mode and is not used.
- **Context menu:** the translation cannot be shown inside the right-click menu itself (Chrome extensions cannot change a menu label per selection), only in the popup it opens.
- **Gestures** use the right mouse button; the context menu is suppressed only after a drag.
- **New tab:** the extension replaces the page for as long as it is installed.
- **Book reader:** no DRM, MOBI/AZW or embedded fonts.
- **Keys** are stored in plain `chrome.storage.local` in this browser profile.


## Files

| File | Purpose |
|---|---|
| `manifest.json` | Extension manifest |
| `background.js` | Gestures' tab actions, blank-tab cleanup, book-link interception, context menu / hotkeys, AI requests, speech requests + cache |
| `defaults.js` | Built-in ad-removal rules (shared by background and options) |
| `audiocache.js` | IndexedDB cache of generated speech |
| `translate.js` | Translate-selection popup (injected on demand) |
| `gestures.js` | Mouse gestures (content script) and bridge for `pip.js` |
| `pip.js` | Auto picture-in-picture (runs in the page's main world) |
| `newtab.html/css/js` | New-tab page |
| `reader.js` | Read-aloud (injected on demand) |
| `book.html/css/js`, `bookformats.js` | Book reader and EPUB / FB2 parsers |
| `options.html/js` | Options page |
| `icons/` | Extension icons (16 / 48 / 128 px), resized from `icon.png` |
| `icon.png` | Source artwork (1254×1254), not included in the package |
| `vendor/` | Readability and JSZip |

## License
[MIT](LICENSE). Bundled third-party libraries keep their own licenses: Readability.js (Apache 2.0) and JSZip (MIT); see [`vendor/LICENSES.md`](vendor/LICENSES.md).
