# concept-wiki

A concept graph beside your Claude Code session. Highlight or quote something, ask about it, and the question opens in a window of its own instead of filling the main chat. Terms in each answer lead to further concepts. Everything is saved in the project's `.concepts/` folder, so you can come back weeks later.

## Install

In a Claude Code terminal session:

```
/plugin install concept-wiki --marketplace victorwk93812/claude-mods
```

## Use

- `/concepts` opens the graph; `/concepts <term>` opens or adds one concept
- `/concepts this` uses the text you highlighted
- `/concepts review` asks a short recall question about concepts that are due
- `/concepts brief` writes a talk-through of the project
- `/concepts map` serves a zoomable map on this machine only (needs Node)

Highlighting and hover cards need the fullscreen terminal view. Answers, summaries and concept detection use your normal Claude usage.

## Settings

**Notes session** (optional): the name of another Claude Code session that files your finished notes. When it is set, **Docs** on a concept can send a draft there after you check it. When it is empty, drafts are only saved to `.agent-summaries/`.

Set it in Claude Code, with the session's name exactly as it is listed:

```
/plugin configure concept-wiki@victorwk93812-mods
```

Or from a shell, with your session's name in place of `My notes`:

```
echo '{"notesSession":"My notes"}' | claude plugin configure concept-wiki@victorwk93812-mods --values-stdin
```

Restart Claude Code afterwards. The **Docs** view then shows a **Send to** button once a draft is ready.

## Your data

`.concepts/` holds your questions and the answers, and is ignored by git at first. Delete `.concepts/.gitignore` to commit it, after checking it for anything private.
