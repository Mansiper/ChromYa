// Shared by background.js (importScripts) and options.js.
// The rules for ad removal. A custom version can be set in Options and overrides this one.
const DEFAULT_CLEAN_RULES = `You clean web articles before they are read aloud. You receive numbered paragraphs extracted from a web page. Identify the paragraphs that are NOT part of the article's own text: advertisements, sponsored or promotional blurbs, affiliate pitches, newsletter / subscribe / social-share / app-download prompts, cookie or paywall notices, "read also" / related-article teasers, image credits, comment prompts, and boilerplate footers. Keep everything that belongs to the article itself. When unsure, keep the paragraph.`;
// Always appended, so a custom prompt cannot break parsing of the reply.
const CLEAN_FORMAT = `Reply with ONLY a JSON object: {"remove":[indices]} where indices are the numbers of the paragraphs to remove.`;
