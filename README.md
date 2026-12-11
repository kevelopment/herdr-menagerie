# herdr-menagerie

Personal Herdr app config: the Menagerie mods (board, fleet sidebar, ⌘K search, F2 rename), the
`menagerie-main` and `menagerie` layouts, Catppuccin themes, keys. Everything else is Herdr's shipped mods.

Restore on a machine with Herdr installed:

    git clone <repo> /tmp/herdr-menagerie && rsync -a /tmp/herdr-menagerie/ ~/.config/herdr-app/
    ln -sf ~/.config/herdr-app/mods/menagerie/bin/herd ~/.local/bin/herd
    ln -sf ~/.config/herdr-app/mods/menagerie/bin/herd-slack-sync ~/.local/bin/herd-slack-sync

Then pick the `menagerie-main` layout. Tasks live outside the repo, in
the Obsidian vault ~/2ndbrain: `board.md` (Kanban; lane = status) and `tasks/<id>.md`
(override with MENAGERIE_VAULT). Cards added in Obsidian become eggs; dragging one to
"Needs Refinement" grooms it.
