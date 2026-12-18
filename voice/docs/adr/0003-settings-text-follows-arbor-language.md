# Voice settings text follows Arbor's language; the Capsule stays English for now

Voice settings appear as a tab inside Arbor Settings (Arbor ADR 0017), next to tabs that already follow Arbor's display language. An English Voice tab among translated tabs would read as broken, so the Settings text uses the same pattern as agy-auto-resume (its ADR 0003): one built-in catalog per Arbor language (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`) in `core/locales/`, a copy of the same GPUI-free `core/i18n.js` runtime, and the locale read from Arbor's shared `herdr-works.arbor.settings` at render time, so a language change applies without reopening. A parity test keeps every catalog's keys and placeholders equal to English. The tab title is translated through `arborSettings.titles` in `mod.json`.

We left the Capsule, its setup texts and the toasts in English for this ticket: they are short, many are built in `core/dictation.js` and the setup code, and moving them to catalogs is a separate change with its own tests.

## Consequences

- Every new Settings string needs an entry in all eight catalogs, or the i18n test fails.
- A person with Arbor in Japanese sees a Japanese Voice tab but an English Capsule until the Capsule moves to the catalogs too.
- Without Arbor (no shared locale), Settings fall back to English.
