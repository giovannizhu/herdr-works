# Engine is a local inference endpoint; Voice owns the microphone

An Engine is any local HTTP endpoint that accepts audio and returns text, shaped like `whisper-server`'s `/inference`. Voice itself captures the microphone, runs voice-activity detection, decides where Segments end, and posts audio to the Engine; v1 ships one Engine (whisper.cpp with `large-v3-turbo-q5_0` and Silero VAD). We chose this over letting each Engine stream on its own (such as `whisper-stream`, which opens the microphone itself) because Herdr's `exec` cannot read a child's output as it streams or stop it, and because every streaming Engine would otherwise re-solve microphone permission, silence detection and stopping in its own way, which would make "replaceable Engine" a promise in name only.

## Consequences

- Streaming Preview comes from Voice re-sending the growing audio of the current Segment to a warm Engine (about 0.6 s per pass with `-ac 512` on an M4), not from the Engine pushing text.
- An Engine that cannot take a prompt still works; it just ignores Hints.
