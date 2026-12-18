# Terminal rows are the sole source of text and geometry

The Loupe must show translated text aligned row for row with what the terminal displays. Translate reads both the text and its row positions only from `herdr.terminalRows()` on the Target Terminal, rather than from agent transcript files (as Arbor does), because the rendered rows are the only source that already matches the screen 1:1, works the same for every agent harness, and works on remote `<machine>/t7` terminals without SSH polling.

## Considered Options

- **Agent transcripts** (Arbor's adapters): cleaner paragraphs and roles, but about 2,000 lines of per-harness parsing plus remote file polling, and a second mapping step from transcript text back to screen rows.
- **Both, merged**: the most accurate, but two sources that can disagree about what is on screen.

## Consequences

- Paragraphs, code, and prompts are recovered heuristically from plain cells. `terminalRows()` carries no colors or styles, so classification relies on text shape alone.
- Colors and bold are lost in translation, but Line Structure is not: hard breaks, list markers, and indentation are plain cell text. Coding agents wrap their own output, so nearly every row is a hard break; a row break is taken for a Soft Wrap when the next row's first word would not have fit on the row before it.
- The segmenter sits behind one interface so a transcript-backed source can be added later, if plain-screen heuristics prove insufficient.
