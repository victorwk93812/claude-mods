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
- `/concepts map` opens a zoomable map in your browser (needs Node)

Highlighting and hover cards need the fullscreen terminal view. Answers, summaries and concept detection use your normal Claude usage.

Panes are drawn in the terminal, not on claude.ai or a phone, so questions you send from there stay in the main chat. The browser map works there, in a tab of its own.

## The browser map

`/concepts map` shows a link, which works until the session ends. Without the Tailscale setting below it is served on this machine only; if the machine is remote, the pane also gives the `ssh` command that brings the map to your own computer.

- Click a concept to read its whole chat. **‹ Graph** or the browser's Back returns to the map.
- Type a follow-up under the chat. The session answers it on your Claude usage and saves it like any other, and the terminal stays where it was.
- Click an underlined term to go to that concept. Terms without a page yet are plain text.
- **Open in terminal** shows the concept in the Concepts pane.

## Settings

Set these in `/config`, or with the commands below. Restart Claude Code after using a command.

**Notes session** (optional): the name of another Claude Code session that files your finished notes. When it is set, **Docs** on a concept can send a draft there after you check it. When it is empty, drafts are only saved to `.agent-summaries/`.

Set it in Claude Code, with the session's name exactly as it is listed:

```
/plugin configure concept-wiki@victorwk93812-mods
```

Or from a shell, with your session's name in place of `My notes`:

```
echo '{"notesSession":"My notes"}' | claude plugin configure concept-wiki@victorwk93812-mods --values-stdin
```

The **Docs** view then shows a **Send to** button once a draft is ready.

**Map on Tailscale** (off by default): also share the browser map on your [tailnet](https://tailscale.com/kb/1136/tailnet), so you can open it on a phone or another computer. Turn it on with `/plugin configure` as above, or from a shell:

```
echo '{"mapOnTailscale":"true"}' | claude plugin configure concept-wiki@victorwk93812-mods --values-stdin
```

`/concepts map` then shows a second link, such as `https://machine.example.ts.net:8747/?t=…`. **Anyone in your tailnet who has that link can read your concepts and ask questions on your Claude usage, until the session ends.** It is never put on the public internet.

- It needs Tailscale running, with MagicDNS and HTTPS on for the tailnet. If the pane says this user may not change Tailscale, run `sudo tailscale set --operator=$USER` once.
- It uses `tailscale serve` on the first free port from 8747 to 8756, and leaves your other served sites alone. The link goes away with the session.

## Your data

`.concepts/` holds your questions and the answers, and is ignored by git at first. Delete `.concepts/.gitignore` to commit it, after checking it for anything private.
