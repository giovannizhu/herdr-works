# Translate

The piece that lets a user read a coding agent's terminal output in their own language, and write back to the agent in the agent's language, without leaving the terminal. Kit-wide terms such as Piece are defined in the root `GLOSSARY.md`.

## Language

**Translate**:
The piece in this kit that overlays translated agent output on the focused terminal and translates the user's replies before they reach the agent.
_Avoid_: Translator plugin, i18n

**Reading Language**:
The language the user wants to read agent output in.
_Avoid_: Source language, target language, UI language

**Agent Language**:
The language the user's replies are translated into before they reach the agent.
_Avoid_: Source language, target language

**Target Terminal**:
The terminal whose output the Loupe currently translates: always the terminal that holds focus, wherever it lives.
_Avoid_: Active pane, current tab

### The Loupe

**Loupe**:
The floating, full-width translated view laid over the Target Terminal, aligned row for row with the text beneath it.
_Avoid_: Veil, Curtain, Overlay panel

**X-Ray Peek**:
Temporarily seeing through the Loupe to the untranslated terminal text beneath it.
_Avoid_: Toggle, hide, preview

**Yield**:
The Loupe stepping aside so a click or the rest of a scroll gesture reaches the terminal under it natively, then coming back re-projected once the screen and the pointer have settled. A click on the Loupe body, a wheel over it, or the terminal moving under it by someone else's hand starts one.
_Avoid_: Passthrough, hide, dismiss, click-through

**Paused Pill**:
All that is left of the Loupe during a Yield: a small chip where its HUD was that says it is paused, brings the Loupe back on a click, and closes it with ✕.
_Avoid_: Ghost HUD, placeholder

**Translation Slot**:
One logical paragraph of terminal output and the range of terminal rows it occupies, translated as a unit.
_Avoid_: Block, line, chunk

**Passthrough Slot**:
A Translation Slot shown untranslated because it is not prose (code, diffs, stack traces, prompts, rules, tool summaries). It still anchors alignment.
_Avoid_: PASS, skipped slot

**Shielded Span**:
A piece of text inside a Translation Slot (code, a path, a flag, a URL, an identifier, a Protected Term) that must come back from translation verbatim.
_Avoid_: Placeholder, escaped text

**Line Structure**:
The hard line breaks, list markers, and indentation of a Translation Slot, kept through translation: only each line's words are sent, its marker and indentation are put back, and the line is drawn with them in a column of their own so a wrapped item hangs under its first word.
_Avoid_: Formatting, markdown, layout

**Soft Wrap**:
A row break that only fits text to the terminal's width: one the terminal made (a `wrapped` row), or one an agent made itself where the next word would not have fit. Translations flow across it.
_Avoid_: Line break, newline

**Protected Term**:
A word or name the user has declared must never be translated.
_Avoid_: Glossary entry, stop word

**Loupe Engine**:
The GPUI-free core that turns terminal rows, geometry, and known translations into the slots the Loupe draws and the work it still needs translated.
_Avoid_: Renderer, parser

**Loupe Session**:
The GPUI-free core that owns cross-window Loupe, Gesture, Restart Marker, Settings, and Paused Pill lifecycle state and transitions—surface resolution, poll orchestration, Yield and settle timing, press-vs-drag and gesture snapping, X-Ray Peek keyboard focus and focus-loss cleanup, scroll and alternate-screen paging carry, and automatic opener-hold/release handoffs—behind an injected host seam.
_Owner_: `core/loupe-session.js`
_Avoid_: Window manager, view controller, session singleton

**Translation Service**:
The core that sends paragraphs and replies to Google with their Shielded Spans protected, and owns the cache and the usage meter.
_Avoid_: Translator, API client

**Translation Runtime**:
The GPUI-free core that owns Translate's stateful translation lifecycle—startup hydration and retry, early settings replay, credentials and ADC probes, opener-close holding, in-flight deduplication and abandonment, manual-only dispatch gating, debounced cache and usage persistence, Cost Breaker unfolding, and reply translation—behind an injected host seam.
_Owner_: `core/translation-runtime.js`
_Avoid_: Runtime singleton, state store

### Replying

**Composer**:
The collapsible input attached to the Loupe where the user writes a reply in any language that reaches the agent in the Agent Language.
_Avoid_: Input box, chat box, prompt bar

### Cost

**Cost Breaker**:
The rule that a very long paragraph is only partly translated until the user asks for the rest.
_Avoid_: Truncation, limit

**Soft Cap**:
The monthly amount of billed characters after which the user is warned and may switch to manual-only translation. It warns; it never blocks.
_Avoid_: Quota, hard limit, budget
