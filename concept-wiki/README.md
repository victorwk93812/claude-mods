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
- `/concepts map` puts the project on a page for your browser, with a zoomable map (needs Node), and gives a link that signs a browser in once; `/concepts map reset` signs every browser out
- `/concepts map service` gives the command that keeps that page up when no session is open

The Concepts pane has four views, named in its top line: **Concepts**, **Map**, **Review** and **Brief**. Click a name, or move with Tab and press Enter.

**Concepts** lists what you have, each concept under the one it came up in. A sign in front says how you stand with it. The end of the row says `due`, `unclear`, or how long ago you opened it:

| Sign | Meaning |
| --- | --- |
| `●` | due for review |
| `?` | unclear: you marked it, or a question about it is still open |
| `✓` | you recalled it in a review |
| `…` | an answer is being written |

Point at a row to read its summary and open questions under the list, and click it to open its chat. `▾` folds a branch. **Continue with** goes back to the concept you opened last. In a low pane the list has all the room, and the details are left out.

In a **chat**, the top line is the way back: click any concept in it. Type a question at the bottom, or use the row above it:

- **Dig into code** has the project's own code read for the concept.
- **Still unclear** marks it with `?`, until you press **Clear now**.
- **Docs** writes a note from the chat, for you to check and save.
- **To main chat** puts the concept into your prompt.
- **Delete**, at the far end, removes a concept you made by mistake. It asks once, and **Undo** is under the list for the next 10 minutes. See [Deleted concepts](#deleted-concepts).

**Review** asks about one concept after another until none is due. Each grade says when the concept comes back, such as `Got it · 7d`. While the pane has the keys, Enter takes the suggested grade.

Highlighting and hover details need the fullscreen terminal view. Answers, summaries and concept detection use your normal Claude usage.

Panes are drawn in the terminal, not on claude.ai or a phone, so questions you send from there stay in the main chat. The browser map works there, in a tab of its own: send `/concepts map` in the chat, and open the link it answers with.

## The browser map

The map needs [Node](https://nodejs.org) as `node` on your `PATH`, on the machine where Claude Code runs. Claude Code doesn't bring one along. Version 24 passes all checks, and version 18 is too old. Without Node, the rest of the mod works as usual.

Run `/concepts map` in a project. It answers in the chat with a sign-in link for each way to the page that works. Open one of them, and bookmark the page: the address is the same for all your projects, and from one session to the next. The browser stays signed in, so the address alone is enough from then on.

Each browser has to be signed in once at each address. There are two kinds of link for that:

| | In the chat | In the Concepts pane, under **Map** |
| --- | --- | --- |
| What it is | a link that works once | **Copy sign-in link**, or a QR code |
| How long it works | 10 minutes at most. It ends sooner when it is used, when four newer ones are made, with `/concepts map reset`, or when the session or service that serves the page stops | until `/concepts map reset` |
| For another browser | run `/concepts map` again | use the same link |

The page opens on the list of your projects. Each shows whether it is online or offline, how many concepts it has, and how many are due or still unclear. A project is added when a session puts it on the page. With no concepts yet, it is listed only while that session is open: open it there and press **New concept** to make the first. Once it has one, it stays.

- **Online** means that a session with this mod is open there and on the page. You can read, ask and start concepts. Several projects can be online at once.
- **Offline** means you can only read. To ask, open Claude Code in that project.
- **Hide** takes a project off the list. It deletes nothing: the concepts stay in the project, a bookmark of it still opens, and a button at the end of the list shows what is hidden, so that you can bring it back.

Click a project to open it. **‹ Projects** or the browser's Back returns to the list, and you can bookmark a project or a concept. Your concepts are shown in one of two ways, and the page remembers which you chose:

- **Map** draws them as dots with lines between them. Drag to move, scroll or pinch to zoom, and point at a concept to see what it is and what it is linked to. A dot you drag stays where you put it, in that browser. The buttons in the corner zoom, bring the whole map into view, and arrange it anew.
- **Outline** lists the same concepts as an indented tree. It is what a phone shows first.

Click a concept to read it beside the map: what it is, the passage it came from, where it sits, and its whole chat. Drag the edge to make the text wider, or press the button with the two arrows to give it the whole page. There you can:

- Type a follow-up. The answer fades in as it is written, and is saved like any other. The terminal stays where it was. Enter sends, and Shift+Enter makes a new line; on a phone Enter makes a new line. What you have half typed waits with its concept until you close the tab.
- Scroll up while it is being written, and it leaves you there. **Latest** brings you back to the end.
- **Stop** the answer. What was written so far is kept.
- Mark a concept as **Still unclear**, or clear the mark.
- Click an underlined term to go to that concept. A dashed term with a **+** has no page yet: clicking it makes one, with the passage it came from.
- **Copy** a piece of code or a whole answer.
- Press **Open in terminal** to show the concept in the Concepts pane.
- **Delete** the concept. It asks once, and then offers **Undo** until you close that, delete another, leave the project or reload the page. See [Deleted concepts](#deleted-concepts).

**New concept** starts one from a title, with a passage and a question if you like. **Find** (Ctrl+K, ⌘K or `/`) jumps to a concept by any of its names, to another project, or to a new concept, without the mouse. Esc closes what is open. The round button at the top right switches between the system's colours, light and dark.

**Stop**, **Still unclear** and **Delete** are there when the session in that project has a version of this mod that can do them. After an update, restart the sessions that are open.

Answers use your Claude usage, and at most three are written at once in a project.

Code is coloured for about twenty languages. Formulas are shown as they were written, in LaTeX. On a phone, **Add to Home screen** in the browser's menu gives the page an icon of its own.

### Each machine has its own page

A page lists the projects of the machine it runs on, and no others. Nothing is sent between machines. With three of them it can look like this:

| Claude Code runs on | You are at | You open |
| --- | --- | --- |
| your own computer | that computer | `http://127.0.0.1:4747/` |
| `machine`, a home server in your tailnet | any device in the tailnet | `https://machine.example.ts.net:8747/` |
| `server`, outside the tailnet | your own computer, over SSH | `http://127.0.0.1:4748/` |
| | a phone, through your own computer | `https://computer.example.ts.net:8748/` |
| `cluster`, another one outside | your own computer, over SSH | `http://127.0.0.1:4749/` |
| | a phone, through your own computer | `https://computer.example.ts.net:8749/` |

```
your own computer
  127.0.0.1:4747 ─────────────────────────────────► projects on your computer
  127.0.0.1:4748 ── SSH ──► socket on server ─────► projects on server
  127.0.0.1:4749 ── SSH ──► socket on cluster ────► projects on cluster

a phone in your tailnet
  machine:8747 ──► port 4747 there ───────────────► projects on machine
  computer:8748 ─► port 4748 there ── SSH ────────► projects on server
  computer:8749 ─► port 4749 there ── SSH ────────► projects on cluster
```

- **Numbers.** 4747 is a machine's own map. Give each server you reach over SSH the next free number on your computer, and in the tailnet the same last digits with 87 in front.
- **Signing in.** Every address is signed in once by itself, in each browser, with a link from the machine that its projects are on.
- **What works now.** The map in the Concepts pane shows the ways to the page of that machine, which of them work, and the commands for the others. Once one leads there from elsewhere, the others are a line each: **How** opens the commands, and closes them again.

### With Tailscale

For a machine that is [in your tailnet](https://tailscale.com/kb/1242/tailscale-serve) and that you don't share. Run this on it once:

```
sudo tailscale serve --bg --https=8747 http://127.0.0.1:4747
```

The mod finds this route by itself and never changes your Tailscale settings. It ignores a route opened to the internet with Funnel. To undo it, run `sudo tailscale serve --https=8747 off`.

### Over SSH

`LocalForward` has SSH open a port on your own computer, and pass on whatever connects there to a place on the server. A browser at `127.0.0.1:4748` then talks to the map on the server. Put it in `~/.ssh/config` on your own computer, under the host you connect to, and connect again:

```
Host server
  LocalForward 4748 /home/you/.local/state/concept-wiki/map-server.sock

Host cluster
  HostName node1
  ProxyJump login.example.org
  LocalForward 4749 /home/you/.local/state/concept-wiki/map-node1.sock
```

- **The path** is in the Concepts pane until the forward works, ready to copy, or under **How**. It stays the same from one session to the next.
- **A socket and not a port**, as other users of the server can take a port, but can't get into your folder.
- **The connection has to end where Claude Code runs.** On a cluster that is one node, often behind a login node: `ProxyJump` goes through that. A home folder that the nodes share shows the socket's file on all of them, but it answers only on the one in its name.
- **It works while you are connected.** To keep it open without a terminal, run `ssh -N server`.
- **To check it**, run `curl -I http://127.0.0.1:4748/` on your own computer. Any line that starts with `HTTP/1.1` means that it leads to the map. `401 Unauthorized` is fine: only the key is missing.

For one time, `ssh -L 4748:/home/you/.local/state/concept-wiki/map-server.sock server` does the same without the config.

If it doesn't work:

| You see | Why |
| --- | --- |
| `Address already in use` when you connect | Another connection has the port. If that goes to the same server, all is well for as long as it is open. Else give this server another number. A `LocalForward` under a pattern such as `Host node*` has every node ask for the same one: put it under one name. |
| `Could not connect to server` from `curl` | Nothing forwards the port: you aren't connected, or connected before you added the line. |
| `Connection reset by peer` from `curl`, and `open failed` in the terminal with SSH | SSH got to the server, and not to the socket. Either no session with a map is open there, or the path is wrong. A `~` doesn't work in it. Or the connection ends on another node, or the server's administrator turned this off with `AllowStreamLocalForwarding` or `DisableForwarding`. |

A line from before version 0.3.0 ends in `127.0.0.1:4747`. Change that to the socket.

### On a phone

**For a machine in your tailnet**, install the Tailscale app on the phone and sign in to the same tailnet. Then sign the phone in, in one of two ways:

- **From the chat**, when you use the session on your phone: send `/concepts map`, and tap the link for your tailnet. It signs in the browser that it opens in. If your app shows pages in a window of its own, copy the link into your usual browser instead.
- **From the terminal**: press **Show QR code** in the Concepts pane, and scan it with the phone's camera. It holds the key, so hide it afterwards.

Then use **Add to Home screen** in the phone's browser.

**For a server outside the tailnet**, go through your own computer, with that in the tailnet and connected to the server as above. Run this on your own computer once:

```
sudo tailscale serve --bg --https=8748 http://127.0.0.1:4748
```

It prints an address like `https://computer.example.ts.net:8748/`. Open that on the phone: it says that this browser isn't signed in, and the map on the server now knows the name. Check that it is your own computer's, as the link gives access to whoever has that name:

- **From the chat**: `/concepts map` names it, with the command that says it is yours, such as `/concepts map trust computer.example.ts.net:8748`. That answers with a link for the phone. It takes only the name that is seen at that moment, and counts for as long as the session is open.
- **From the terminal**: press **It's my computer** in the Concepts pane, and then **Show QR code**.

For a second server do the same with 8749 and 4749. It works only while your computer is on and connected to the server. To undo it, run `sudo tailscale serve --https=8748 off`.

**Without Tailscale**, an SSH app that can forward a port to a socket should do, such as OpenSSH in Termux on Android with the same lines in its config. The address is then `http://127.0.0.1:4748/` on the phone. This one has not been tried.

### Which session answers

One of your open sessions serves the page, and the others join it. When that one ends, another takes over within a few seconds, at the same address. When the last one ends, the page is gone until you open a session with a map again, unless you set up the service below.

- A question goes to the session that is open in its project. With two sessions in one project, it goes to the one where you ran `/concepts map` last, else to the newest.
- If a session closes while it is answering, the page says so.
- If another program has the port, the page gets another port for the time being, and the pane says so. SSH works as before.
- A session that still runs version 0.3.0 shows only its own project. `/concepts map` in a newer session takes the address from it.
- While a session or service of a version before 0.5.1 serves the page, the chat gives the address without a sign-in link, and says what to restart or run again. The link in the Concepts pane works as before.

### Keeping the page up

With the service, the page is there when no session is open, to read all your projects. It is optional, and needs Linux with systemd.

Run `/concepts map service`, and then the command it gives you in a shell. The command sets up a systemd user unit, `concept-wiki-map.service`, with a copy of the files it needs in `~/.local/state/concept-wiki/service/`. It says what it did and how to undo it.

- After you update this mod, run the command again. The Concepts pane reminds you when the versions differ.
- To keep the service running while you are logged out, run `loginctl enable-linger`.
- With `status` in place of `install`, the command says how the service is. With `uninstall`, it removes the service, and leaves your concepts, the list and the key.
- With `run`, it serves the page in the terminal until you stop it. Use that where there is no systemd.

On a machine you share with others you don't need the service: reach the page over SSH while you work there.

### Who can use it

Anyone who has the key and can reach the address can read the concepts of all your projects, and ask questions on your Claude usage where one is online. Without the key, the page shows nothing of yours. If a sign-in link may have got out, run `/concepts map reset`: it makes a new key, and every browser has to sign in again.

The link in the Concepts pane holds that key. The one in the chat doesn't, as what is in a chat is kept elsewhere too while Remote Control is on. It holds a code instead, which the page swaps for the key. Whoever opens it first within its 10 minutes, and can reach the address, gets the lasting key. After that the link is worth nothing, wherever it is still written. So if a link that you never opened doesn't work any more before its time, somebody else may have used it: run `/concepts map reset`.

On a machine you share, reach the map over SSH with the socket. Another user can't put a page of their own in its place. They can do that at the port while neither a session of yours nor the service is running, and a signed-in browser would then give them the key, so don't use the port there, with Tailscale or without. The machine's administrators can read everything either way.

The page answers only to names it knows: `127.0.0.1` and `localhost`, those of its Tailscale routes and, by the socket, any machine's name in a tailnet, as your own computer may pass it on there. Such a name gets no sign-in link, in the pane or the chat, until the key has come in with it, or you have said that it is yours.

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

**Map port** (4747): the port of the browser map on this machine, from 1024 to 65535. If you change it, change the Tailscale setup to match, and run the service's command again if you use the service. All your projects share one page, at the port of the session or service that serves it.

**Start the map with the session** (off by default): put a project that already has concepts online whenever you open a terminal session in it, so that the bookmark works and you can ask there without `/concepts map`. A project with no concepts yet goes online as soon as you make its first in the terminal.

From a shell, both values are written as text:

```
echo '{"mapPort":"4750","mapWithSession":"true"}' | claude plugin configure concept-wiki@victorwk93812-mods --values-stdin
```

## Deleted concepts

Deleting a concept takes its note and its whole chat out of the project, and nothing else. The concepts under it move to the one above it, or stand alone when there is none. Where another answer links to it, the term is one without a concept again. An answer that is being written is stopped first, and what there is of it goes along.

Nothing is erased. The note moves to `.concepts/trash/`, as `<concept>.<number>.md`, and **Undo** brings it back with its links, as far as the concepts at the other end are still there. If you have made a new concept of the same name since, that one stays, and the deleted one is left in the trash.

The files there are plain Markdown, and stay until you remove them. To erase what you deleted for good, remove the folder `.concepts/trash/`.

## Your data

`.concepts/` holds your questions and the answers, and is ignored by git at first. Delete `.concepts/.gitignore` to commit it, after checking it for anything private. That goes for `.concepts/trash/` as well, which holds what you deleted.

The browser map's key, its sockets, the list of your projects (`projects-<machine>.json`) and the port that SSH last used (`far-<machine>.json`) are in `~/.local/state/concept-wiki/`, or under `$XDG_STATE_HOME` when that is set.
