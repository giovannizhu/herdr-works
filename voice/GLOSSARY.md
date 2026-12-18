# Voice

Local speech-to-text dictation into a coding agent's input box. Text appears while the person is still talking, and nothing leaves the machine.

## Language

**Dictation**:
One stretch of speaking, from the moment the person starts it until they stop or cancel it.
_Avoid_: Recording, session, take

**Target**:
The agent terminal that had focus when a Dictation started; every Segment of that Dictation belongs to it and to no other terminal.
_Avoid_: Destination, focused pane

**Preview**:
The words of the current Dictation that are not yet final and may still change; shown only in the overlay, never in the Target.
_Avoid_: Partial, draft, interim result

**Segment**:
A piece of the Dictation the Engine has made final at a pause in speech.
_Avoid_: Chunk, sentence, utterance

**Commit**:
Putting one Segment into the Target's input box, at its cursor, without pressing Enter. A committed Segment is never revised by Voice.
_Avoid_: Send, insert, submit, type

**Pending Segment**:
A final Segment waiting to be committed because its Target does not have focus right now.
_Avoid_: Queued text, buffer

**Engine**:
The replaceable local recognizer that turns speech into text.
_Avoid_: Model, backend, provider

**Hint**:
Words given to the Engine before it listens so it spells project names right: a bilingual lead-in, the git branch, recently changed file names, and the person's own Vocabulary.
_Avoid_: Prompt, context, bias

**Vocabulary**:
The person's own list of words for Hints, one per line, kept in Voice settings.
_Avoid_: Dictionary, custom words

**Voice settings**:
Where the person starts with Voice and changes it: setup, the speech model, the shortcut, the Capsule, the Vocabulary. Its own mod (`voice-settings`), shown as a dialog opened from the palette or the Capsule's gear, and as the Voice tab in Arbor Settings; it works before any Capsule has opened.
_Avoid_: preferences, options

**Setup Run**:
One run of the missing setup steps (programs, the speech model in use, the voice detector), or the download of one Speech model the person installs. There is only one at a time, whichever surface started it; Voice settings and the Capsule both show its step and progress, and either carries it on when the other closes.
_Avoid_: install, installation job

**Speech model**:
A whisper.cpp model file from Voice's fixed catalog, each pinned by size and SHA-256. In Voice settings each one is in one of these states: **not installed** (Install downloads it), **installed** (Voice's own copy in its models folder: Use, Remove), **found on this Mac** (a file elsewhere whose size and SHA-256 match the catalog; Use reads it where it is, never copied). Several may be installed at once; exactly one, or none, is **in use**: the one the Engine recognizes with. Removing the model in use leaves **no model** until the person uses or installs another.
_Avoid_: weights, checkpoint
