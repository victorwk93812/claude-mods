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
- `/concepts map` serves a zoomable map for your browser (needs Node); `/concepts map reset` signs every browser out

Highlighting and hover cards need the fullscreen terminal view. Answers, summaries and concept detection use your normal Claude usage.

Panes are drawn in the terminal, not on claude.ai or a phone, so questions you send from there stay in the main chat. The browser map works there, in a tab of its own.

## The browser map

Run `/concepts map` in a project. The Concepts pane then shows two things:

- **An address to bookmark.** It stays the same from one session to the next.
- **A sign-in link**, which is that address with a key in it. Open it once in each browser you use. The key stays in that browser, and the address alone is enough from then on.

In the map you can:

- Click a concept to read its whole chat. **‹ Graph** or the browser's Back returns to the map.
- Type a follow-up under the chat, and watch the answer as it is written. It is saved like any other, and the terminal stays where it was.
- Click an underlined term to go to that concept. A dashed term with a **+** has no page yet: clicking it makes one, with the passage it came from.
- Press **New concept** to start from a title, with a passage and a question if you like.
- Press **Open in terminal** to show the concept in the Concepts pane.

Answers use your Claude usage, and at most three are written at once.

### From another computer or a phone

The map is served only on the machine that runs Claude Code: at `127.0.0.1:4747`, and at a socket for SSH, which is a file that only you can reach. Set up one of these, once.

**With [Tailscale](https://tailscale.com/kb/1242/tailscale-serve)**, on the machine that runs Claude Code:

```
sudo tailscale serve --bg --https=8747 http://127.0.0.1:4747
```

The address is then like `https://machine.example.ts.net:8747/`, on any device in your tailnet. The mod finds this route by itself and never changes your Tailscale settings. It ignores a route opened to the internet with Funnel. To undo it, run `sudo tailscale serve --https=8747 off`.

**With SSH**, in `~/.ssh/config` on your own computer, under the host you connect to:

```
LocalForward 4747 /home/you/.local/state/concept-wiki/map-machine.sock
```

The Concepts pane shows the exact path, in the `ssh` command under the address. It stays the same from one session to the next. Write it in full, as `~` doesn't work for the far side of `LocalForward`.

While you are connected, the address is `http://127.0.0.1:4747/`. If your own computer runs a map too, or uses that port for something else, start the line with `LocalForward 4748` and change the number in the sign-in link to match.

If your line ends in `127.0.0.1:4747`, from before version 0.3.0, change it to the socket.

### Which session answers

The map works only while a session with this mod is open. One session at a time answers at the address, and the page shows its project's name.

- `/concepts map` gives the address to the session you run it in.
- The session that had it waits, and takes it back when the other one ends.
- If another program has the port, the map gets another port for that session alone, and the pane says so. SSH works as before.

### Who can use it

Anyone who has the key and can reach the address can read your concepts and ask questions on your Claude usage. Without the key, the page shows nothing of yours. If a sign-in link may have got out, run `/concepts map reset`: it makes a new key, and every browser has to sign in again.

On a machine you share, reach the map over SSH with the socket. Another user can't put a page of their own in its place. They can do that at the port while none of your sessions is running, and a signed-in browser would then give them the key, so don't use the port there, with Tailscale or without. The machine's administrators can read everything either way.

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

**Map port** (4747): the port of the browser map on this machine, from 1024 to 65535. If you change it, change the Tailscale setup to match.

**Start the map with the session** (off by default): serve the map whenever a terminal session is open in a project that already has concepts, so the bookmark works without `/concepts map`. If another session has the address, this one waits for it.

From a shell, both values are written as text:

```
echo '{"mapPort":"4750","mapWithSession":"true"}' | claude plugin configure concept-wiki@victorwk93812-mods --values-stdin
```

## Your data

`.concepts/` holds your questions and the answers, and is ignored by git at first. Delete `.concepts/.gitignore` to commit it, after checking it for anything private.

The browser map's key and sockets are in `~/.local/state/concept-wiki/`, or under `$XDG_STATE_HOME` when that is set.
