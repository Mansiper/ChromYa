# ChromYa Privacy Policy

_Last updated: 2026-12-17_

ChromYa is a browser extension with no server of its own. The developer does not collect, receive, sell or share any of your data.

## What stays on your device

- **Settings, quick links, PiP window size** are stored locally with `chrome.storage`.
- **Imported books and cached read-aloud audio** are stored locally in your browser's IndexedDB.
- **Mouse gestures, picture-in-picture and the new tab page** run entirely in your browser. Page content is not recorded or transmitted.
- **Site icons** on the new tab page come from Chrome's own favicon service.
- **Search** from the new tab page is handed to your default search engine through `chrome.search`.

## Optional features that send data to third parties

These are **off by default**. They work only if you enable them in Options and enter **your own API key**:

| Feature | Data sent | Recipient |
|---|---|---|
| Cloud voice (read-aloud, translation popup "Listen") | The text being read aloud | The engine you pick in Options: OpenAI (`api.openai.com`), ElevenLabs (`api.elevenlabs.io`), Google Cloud (`texttospeech.googleapis.com`), or the server URL you enter for a custom OpenAI-compatible voice server |
| AI ad removal | Text of the article being read | OpenAI or Anthropic (`api.anthropic.com`) |
| AI translation | The text you select to translate | OpenAI or Anthropic |

The text is sent directly from your browser to the provider you chose, under your own account. It is subject to that provider's privacy policy. Your API keys are stored locally and sent only to that provider.

The built-in Chrome translator, if used, runs on-device. The local **Kokoro** voice also runs on-device: no text leaves your computer, but the first use downloads the open model files (about 90 MB) from Hugging Face (`huggingface.co`); no personal data is sent in that request.

## Permissions

Each permission is used only for the feature described in the extension's listing: tab control and PiP (`tabs`, `webNavigation`), page scripts for read-aloud and translation (`scripting`, access to all sites), settings and local data (`storage`, `unlimitedStorage`), new tab icons and search (`favicon`, `search`), and right-click menu items (`contextMenus`).

## Data use commitments

- No data is sold or transferred to third parties outside the opt-in features above.
- No data is used for purposes unrelated to the extension's functionality.
- No data is used to determine creditworthiness or for lending.

## Contact

Questions: open an issue at https://github.com/Mansiper/ChromYa/issues
