# Maintain an Independent Persistent Workspace Registry

Herdr destroys a space as soon as its last tab closes, which erases inactive project directories from `spaces()` unless the user keeps idle shell processes running in the background. Arbor persists its own Workspace Registry and Session History under `data/herdr-works/arbor/` so closing all live terminals transitions a project into an in-place Dormant Workspace inside its real directory group—preserving spatial layout and resume history at zero background process cost until the user explicitly archives it.
