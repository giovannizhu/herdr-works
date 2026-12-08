# Decouple Spatial Directory Tree from Top Focus Dock

Grouping Workspaces by their real filesystem hierarchy gives stable spatial context, but scatters concurrently active projects across distant branches of a deep folder tree. Rather than extracting pinned Workspaces out of their parent folders in the left sidebar or keeping Herdr's single-space top tab bar, Arbor keeps the left tree strictly faithful to machine and folder paths while repurposing the top bar slot as a cross-directory Focus Dock: manually ordered Pinned Items sit on the left and a bounded, slot-stable list of Recent Sessions (MRU, deduplicated against pinned Sessions) sits on the right, rendered in either wheel-scrollable single-row or wrapped multi-row mode while leaving urgent blocked/done triage to the sidebar Inbox and per-pane context to the pane header.

Amended by [ADR 0009](0009-sidebar-pins-rise-within-their-parent.md): pins now also rise within their parent in the sidebar.
