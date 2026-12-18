# Session Recency Uses Only the Core-Shared Last State Change

Status: accepted

Unpinned Sessions used to sort by a client-local "last meaningful activity" time. An in-memory tracker seeded it from the agent's `since`, then from client-local `tab.changed_at` / `settled_at` / `working_since`, and finally from `now`. After that it advanced on local status or title diffs. The same Workspace therefore showed different orders on different devices, and again after every restart: a freshly launched client put a three-hour-old idle plain terminal (seeded with `now`) above an agent that had finished ten minutes earlier. Arbor now orders unpinned Sessions only by their **Last State Change**: the largest herdr-core `since` across every agent in the Session, which all clients share. Sessions without one (plain terminals, agents on cores that omit `since`) follow in `tabIndex` order. No local time ever fills the gap. The same value drives every recency consumer: Inbox ordering, Quick Switcher recency, the Session a Workspace or Branch Group click focuses, and the To-Do tie-break. "Active <age>" labels are hidden when a Session has no Last State Change. The local tracker only measures working durations. Pinned Items keep their manual order ([ADR 0009](0009-sidebar-pins-rise-within-their-parent.md)).

## Considered Options

- **Fixed tab order, like the Narrow Rail**: identical everywhere, but the expanded tree would stop surfacing recent work and leave that job to the Inbox and Quick Switcher.
- **Repair the local tracker** (drop the `now` fallback, follow `since` as it advances): better, but title changes and transitions missed while a client is suspended would still be recorded on one device only.
- **A user-facing sort setting**: postponed. Every recency consumer would have to support two meanings, and nobody has asked for fixed order yet.

## Consequences

A plain terminal you just typed in does not rise, because typing is not a state change herdr-core shares. Title changes no longer reorder rows. Freezing the order while the pointer is over the sidebar is a separate concern: the Order Hold (see `GLOSSARY.md`) only delays this order while the pointer rests on the sidebar and never changes what it is.
