---
title: "WaTUI: shipping a WhatsApp client for the terminal in a day with Claude Code"
date: 2026-12-24 20:30:00 +0530
description: How I took WaTUI, my Go terminal client for WhatsApp, from a stalled side project to v0.7.0 in one day with Claude Code. Covers the architecture, the bugs that only showed up on real devices, and what worked when pairing with an AI coding agent.
tags: [Go, TUI, WhatsApp, Claude Code, AI-assisted development]
---

**WaTUI** is a WhatsApp client for the terminal, written in Go. I started it in January 2026, and within two weeks it had a Bubble Tea interface, QR-code login and a first UI. Then it sat untouched for ten months.

On 24 December I picked it up again with [Claude Code](https://claude.com/claude-code), with one request: port the best features of [gtchakama/wa-tui](https://github.com/gtchakama/wa-tui), a terminal WhatsApp client written in Node.js, into my Go project. About thirteen hours, roughly 33 prompts, five pull requests and seven release candidates later, **v0.7.0** was out.

This post covers how WaTUI is built, the bugs that only showed up on real devices, and what I learned about working with an AI coding agent on a real project.

<figure>
  <img src="{{ '/assets/img/watui/chat.png' | relative_url }}" width="1054" height="610" alt="WaTUI in a terminal: a chat list on the left, an open direct chat in the middle and a meta pane on the right, in blue on a dark background">
  <figcaption>WaTUI v0.7.0, showing demo data from its mock bridge. All names and numbers are made up.</figcaption>
</figure>

{: .callout .callout-warning}
**An unofficial client.** WaTUI talks to WhatsApp through [whatsmeow](https://github.com/tulir/whatsmeow), an open-source Go implementation of the WhatsApp Web multi-device protocol. WaTUI is a personal project, not affiliated with WhatsApp, and unofficial clients can break WhatsApp's terms of service. Use one at your own risk.

* TOC
{:toc}

## What WaTUI does

- **Keyboard-first browsing:** a chat list with all, direct, group and unread views, three sort orders, a preview pane, and pages that fit the window.
- **A fuzzy finder** (`/` or `Ctrl+K`) across every chat and the open chat's messages.
- **Live updates and notifications:** new messages arrive without a restart, with unread badges, a sound and a desktop notification for chats you aren't looking at.
- **Writing:** quoted replies, per-chat drafts and read receipts.
- **Media:** photos, videos, voice notes and documents appear as cards; `d` downloads one and `Ctrl+O` opens it.
- **Seven colour palettes**, including a light one, previewed live.
- **Runs anywhere Go does**, from a Mac to a Chromebook's Linux terminal, at any size from 60×18 up.

<figure>
  <img src="{{ '/assets/img/watui/search.png' | relative_url }}" width="1054" height="610" loading="lazy" alt="WaTUI's search box over the chat view, listing matching chats and matching messages in separate sections">
  <figcaption>The fuzzy finder searches chats and messages at once.</figcaption>
</figure>

## Architecture: a TUI and a bridge

WaTUI is two programs that talk over HTTP on localhost:

```text
+--------------------------+    REST over HTTP    +----------------------------+
| watui (terminal UI)      | -------------------> | bridge                     |
| Bubble Tea, Lip Gloss    |    localhost:8080    | whatsmeow, SQLite          |
| rendering, keys, polling | <------------------- | session, history, media    |
+--------------------------+                      +----------------------------+
```

- The **bridge** holds the WhatsApp session. It's a separate Go module that started from the bridge in [lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp) (MIT). It uses whatsmeow for the protocol, keeps message history in SQLite, downloads media and serves a small REST API.
- The **TUI** is a [Bubble Tea](https://github.com/charmbracelet/bubbletea) app, built on the Elm architecture (model, update, view) and styled with [Lip Gloss](https://github.com/charmbracelet/lipgloss). It never touches the protocol.

The split came out of a bug in the first version. In January, whatsmeow ran inside the TUI, and QR login froze the terminal: a Bubble Tea command sat in an endless `select` waiting for QR events, so the UI stopped handling keys, even `Ctrl+C`. **Bubble Tea commands must not block.** With the protocol in its own process, the TUI only ever makes short HTTP calls, and either side can restart without the other.

The API is small:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/chats` | Chats, newest first, with the last message and unread count |
| `GET /api/messages` | A chat's history, with media and quoted-reply fields |
| `POST /api/send` | Send a message, optionally as a reply |
| `POST /api/download` | Download a message's media |
| `GET /api/updates?after=<cursor>` | Messages stored since the cursor, for live updates |
| `POST /api/read` | Clear a chat's unread count and send read receipts |
| `GET /api/auth` | Login state and the QR code |

Live updates are plain polling: every two seconds the TUI asks for messages after the last cursor it saw. On localhost that's cheap, and much simpler than keeping a socket alive.

Both modules use **pure-Go SQLite** ([modernc.org/sqlite](https://pkg.go.dev/modernc.org/sqlite)), so they build with `CGO_ENABLED=0`. That one choice turns static Linux ARM binaries for a Chromebook into a one-line cross-compile, with no C toolchain.

## One day, five pull requests

| PR | What it delivered | Release candidates |
| --- | --- | --- |
| #2 | wa-tui's use cases in Go, Linux ARM release builds, updated dependencies, tests and CI | rc.1, rc.2 |
| #3 | A mock bridge and a full interface redesign | rc.3 |
| #4 | Keyboard shortcuts that work on every keyboard | rc.4 |
| #5 | wa-tui's look, contact names instead of numbers, and a rendering fix for emoji | rc.5, rc.6 |
| #6 | Working media downloads, and the end of a 75-second stall | rc.7 |

Then `v0.7.0`, tagged from `main`.

The rhythm that made this work: **Claude Code built and verified; I tested on real devices.** Every change went out as a pre-release tag (`v0.7.0-rc.N`). A release workflow built static arm64 and armv7 binaries, wrote checksums and attached them to a GitHub pre-release. I installed the build on my Chromebook, used it on my own account, and reported back in a sentence or two. Only then did a pull request merge.

### Porting, not transplanting

wa-tui is a Node.js app built on neo-blessed and whatsapp-web.js, which drives a headless Chrome. Claude Code cloned it into a scratch folder, read its roughly 7,000 lines without running any of its code, and rewrote the features in Go against WaTUI's own bridge API. The bridge gained what those features needed: chats ordered by recency with unread counts, message IDs and media fields, an updates feed, mark-as-read and quoted replies. WaTUI's colour palettes, and later its look, follow wa-tui (ISC licence), with credit in the README and the code.

Two features were left out on purpose:

- **Typing indicators**, because the bridge would have to appear online, and WhatsApp stops notifying your phone while you're online elsewhere.
- **wa-tui's Chrome installer**, because WaTUI doesn't use a browser.

Reading the code closely also turned up bugs that had been there since January. The app's entry point had never been committed, because a bare `watui` line in `.gitignore` also matched `cmd/watui/`. Pressing `q` quit the app while you were typing. The second page of chats opened the wrong chat. `/api/chats` returned 20 chats in random order. And three tests were already failing.

## The bugs worth writing up

### "Client outdated (405)"

The first release candidate's bridge, built on a whatsmeow from January, could no longer log in: WhatsApp answered with a **405 "client outdated"**. whatsmeow ships with a fixed WhatsApp Web version number, which goes stale between its releases, and WhatsApp rejects web clients older than its current minimum.

Updating whatsmeow fixed it for now. Making the bridge recover by itself fixes it for the next time: on a 405, it reads the version web.whatsapp.com serves today, switches to it and connects once more.

```go
// connectWithVersionRetry runs connect. If WhatsApp answers 405, it moves to
// the current WhatsApp Web version and runs connect once more.
func connectWithVersionRetry(ctx context.Context, logger waLog.Logger, connect func() error, reset func()) error {
	err := connect()
	if !errors.Is(err, errClientOutdated) {
		return err
	}
	changed, ferr := refreshWAVersion(ctx, logger) // whatsmeow.GetLatestVersion + store.SetWAVersion
	if ferr != nil {
		return fmt.Errorf("%w: %v", errClientOutdated, ferr)
	}
	if !changed {
		return fmt.Errorf("%w and web.whatsapp.com offers no newer version; update whatsmeow and rebuild the bridge", errClientOutdated)
	}
	reset()
	return connect()
}
```

The same logic covers QR pairing, saved sessions at startup and reconnects while running, since whatsmeow doesn't reconnect by itself after a 405.

### PgUp never worked

Chromebooks have no F-keys, no `PgUp`/`PgDn` and no `Home`/`End`. Compact 75% and 65% keyboards and Mac laptops hide them behind `Fn`. macOS takes `Ctrl+↑/↓` for Mission Control, and ChromeOS can turn `Alt+↑/↓` into page keys. So now every action has a key that **every** keyboard has: letters, `Space`, `Enter`, `Esc`, `Tab`, the arrows and `Ctrl`+letter. The old keys still work as extras.

Along the way, it turned out `PgUp` and `PgDn` had never worked on any keyboard. The code matched `"pageup"`, but Bubble Tea names the key `"pgup"`:

```go
// Scrolling the open chat needs no PgUp/PgDn or Home/End keys
case " ", "pgdown":
	m.chatPane.PageDown()
	m.followBottom = m.chatPane.AtBottom()

case "b", "pgup":
	m.chatPane.PageUp()
	m.followBottom = false
```

### Numbers instead of names

Chats and group senders showed phone numbers, or worse, long internal IDs dressed up as phone numbers. wa-tui got names right, so the question was why WaTUI didn't. There were four root causes:

1. **The first name stuck.** The bridge stored a chat's name once. On first sync that was usually the bare number, because whatsmeow dispatches the history sync before it stores that sync's push names, and the address book arrives later as one bulk snapshot without per-contact events.
2. **Too few sources.** Direct chats used only the address-book full name.
3. **Two kinds of ID.** Many chats and senders are addressed by a LID (`…@lid`, WhatsApp's privacy-preserving linked ID), but the address book is keyed by phone number, so lookups by LID found nothing.
4. **The TUI turned LIDs into "+digits"**, which looked like phone numbers but weren't.

The fix resolves names when they're **read**, not when they're stored. It tries the address-book full name, then the first name, then a business's verified name, then the name the person set for themselves, checking both the LID and the phone number. Group names come from group subjects. Placeholder names are refreshed after every sync, and if the address book was never synced, the bridge fetches it once.

### The screen that smashed itself

"The UI is getting smashed when I scroll using j/k" was my report from the Chromebook. Moving through chats bent the borders and shifted every row below a certain line.

The cause: **terminals disagree about how wide some characters are.** Skin-tone emoji, keycaps, flags, emoji families and Indic vowel signs can be drawn a cell wider or narrower than the layout counted ([Unicode UAX #11](https://www.unicode.org/reports/tr11/) leaves plenty of room for disagreement). A line one cell too wide wraps, and every row after it moves down.

The first fix measured more carefully, per code point, and clamped long lines. It wasn't enough, because there's always another terminal that measures differently. So I asked Claude Code to think out of the box, and the second fix stopped depending on the terminal agreeing at all:

1. **Turn off auto-wrap** (DECAWM) while WaTUI runs, and leave the last column empty, so an over-wide line is clipped instead of wrapping onto the next row:

   ```go
   fmt.Fprint(os.Stdout, "\x1b[?7l")                    // auto-wrap off
   return func() { fmt.Fprint(os.Stdout, "\x1b[?7h") } // back on at exit
   ```

2. **Anchor uncertain text.** Before each stretch of text that terminals may disagree on, erase exactly the cells the layout gave it (ECH, `ESC [ n X`). After it, move the cursor to the column where the layout says it ends (CHA, `ESC [ n G`). Whatever width the terminal used, the next border starts in the right column.
3. **Measure generously:** per code point, with each flag letter counted as two cells, so the layout never plans less room than a terminal draws.
4. **Sanitise message text** before drawing it. Escape sequences, control characters, bidi overrides, zero-width marks, variation selectors and skin-tone modifiers are removed; the emoji themselves stay. That's a security fix as much as a layout one: a chat message should never be able to send escape sequences to your terminal.

Tests now render messages full of tricky text at several sizes, and a small terminal simulator checks that borders stay put whether the terminal draws those characters narrower or wider than expected.

### A 75-second stall from one status update

After the contact-names change, the bridge sometimes went quiet for over a minute. The log said `Node handling is taking long ... took 1m15s`.

whatsmeow marks status updates (`status@broadcast`) as group messages. So the new name resolver asked WhatsApp for the "group info" of `status@broadcast`. WhatsApp never answers that, so the request ran into whatsmeow's 75-second timeout. And because whatsmeow handles incoming events one at a time, **no other message was processed** while it waited.

The fix was small. Subjects are now looked up only for real groups (`@g.us`), broadcast chats are named locally, and the lookup runs in the background with a 20-second limit:

```go
switch {
case msg.Info.Chat.Server == types.GroupServer:
	name = groupSubject(messageStore, groupSource(client), msg.Info.Chat, "")
case msg.Info.Chat.Server == types.BroadcastServer:
	// Status updates and broadcast lists: whatsmeow flags them as group
	// messages, but they have no subject, and the poster doesn't name the chat
	name = broadcastName(msg.Info.Chat)
case msg.Info.IsFromMe:
	name = messageStore.names.KnownChatName(ctx, msg.Info.Chat)
default:
	name = messageStore.names.KnownChatName(ctx, msg.Info.Chat, pushName)
}
```

The lesson generalises: **in an event handler that blocks the whole pipeline, any network call is a potential outage.**

### Media downloads that were never signed

Downloads failed. The bridge built each media file's "direct path" by cutting the query string off WhatsApp's CDN URL, but that query string (`oh=`, `oe=`) is the URL's **signature and expiry**. The whatsmeow version in use builds the download URL from the direct path alone, so every request went out unsigned.

The fix keeps the direct path exactly as WhatsApp sends it, in a new database column, and rebuilds it for older rows with the query string kept. While in there, the download path got the hardening it needed:

- **Expired media is recovered.** On a 403, 404 or 410, the bridge sends a media retry receipt asking your phone to upload the file again, waits up to 45 seconds, and downloads the new copy.
- **Sender-chosen file names are cleaned**, so a document named `../../.bashrc` can't write outside the bridge's folder.
- **Writes are atomic**: a temporary name, then a rename, so an interrupted download is never mistaken for a finished one. File names are prefixed with the message ID, so two photos from the same second don't collide.
- **Failures explain themselves.** The TUI waits up to six minutes instead of 30 seconds, and shows the bridge's reason when a download fails.

## Testing without touching WhatsApp

The single most useful thing built that day was a **mock bridge**: an in-memory server that speaks the same REST API, with 15 made-up chats over ten days, every media type, quoted replies and unread counts. It auto-replies in direct chats and can inject random incoming messages. Names are fictional and numbers use the reserved 555-01xx range, which is why every screenshot in this post is safe to publish. `make demo` runs WaTUI against it.

With the mock in place, the suite grew from 27 test functions to 141, about 4,000 lines of tests, including:

- **UI flows against the mock**, through the real HTTP client: sending a reply, receiving an auto-reply by polling, marking a chat read, a live message arriving in another chat, and a download.
- **Layout invariants at five sizes**, from 60×18 to 160×48: every frame exactly fills the terminal, and no line is wider than it.
- **Snapshot rendering:** a test writes each screen as ANSI frames, a small script turns them into HTML, and a headless browser renders PNGs. Claude Code reviewed its own screenshots and fixed what it saw, such as heavy avatar blocks and weak light-theme colours.

Beyond the test suite, it checked changes the way I would have:

- running the **real binary in a pseudo-terminal** against the mock and checking keys and screens;
- running the **arm64 build in an emulated arm64 container** (Podman), the closest stand-in for my Chromebook;
- reproducing the rendering bug in a **terminal emulator library** (pyte);
- and, for a flaky login bug, a **mutation check**. A value receiver silently dropped the login start time, so the app sometimes fell back to the login screen. After the fix, it re-introduced the bug to confirm the new regression test fails. The flaky test went from passing about half its runs to 8 out of 8.

CI runs `go vet`, the tests and a build for both modules on Ubuntu and macOS, plus a Linux ARM build. Pushing a tag runs the release workflow.

<figure>
  <img src="{{ '/assets/img/watui/themes.png' | relative_url }}" width="1054" height="610" loading="lazy" alt="WaTUI's palette picker: a list of seven palettes on the left and a live preview of the green Matrix palette on the right">
  <figcaption>Seven palettes, previewed live. The choice is saved in <code>~/.watui/settings.json</code>.</figcaption>
</figure>

## Working with Claude Code

The whole day ran in a single Claude Code session: about 33 prompts, most of them a sentence long, over roughly 13 hours, of which the model was working for about four and a half. A few things made the difference.

**Concrete references beat adjectives.** "The UI is still lackluster. Can you redo the UI completely and make it professional" got a competent, generic redesign that I didn't love. "Try to mimic the UI in wa-tui as much as possible" got the look I wanted. Point at the thing you want.

**Ask for a different approach, not a harder push.** The first emoji fix measured characters more carefully. Asking it to "think out of the box" produced the fix that worked: stop relying on the terminal to agree.

**Run independent work in parallel.** The wa-tui look and the contact-names fix touched different code, so I asked for them in two worktrees at once. Two sub-agents worked in separate git worktrees on their own branches. The main session then verified each branch, trial-merged them and opened one combined pull request.

**Keep a human gate on anything outward-facing.** I have a standing rule: no pull request without my explicit go-ahead. Claude Code asked before every pull request, tag and merge, and I did all the real-device testing myself.

It wasn't flawless:

- It told me GitHub would retarget a stacked pull request to `main` when the one below it merged. It didn't: #3 merged into #2's branch, and #4 had to carry it into `main`. Merge the lower PR first, then retarget the upper one (`gh pr edit <number> --base main`) before merging it.
- The first release candidate shipped with a ten-month-old whatsmeow, which is what surfaced the 405.
- The stall fix was pushed to #5's branch after I had already merged #5, so it needed a pull request of its own.

## Lessons learned

1. **Split the protocol from the UI.** A UI that only makes short HTTP calls can't be frozen by the protocol, and mocking the other side becomes easy.
2. **Build the mock early.** It paid for itself in tests, demos, screenshots and shareable data within the hour.
3. **Ship release candidates to the real device.** Emulators and containers caught a lot; my Chromebook caught the rest.
4. **Assume terminals disagree.** Design rendering so that a wrong width can't spread.
5. **Treat protocol libraries as perishable.** Stale client versions break logins, so detect it and recover.
6. **Never block the event pipeline.** One slow network call in a sequential handler stalls everything behind it.
7. **Don't strip what you don't understand.** The "noise" in that URL was its signature.
8. **Sanitise everything you draw.** Chat text is untrusted input to your terminal.
9. **With an AI agent, be specific and ask for evidence.** Reference designs, real logs and verification it can show you beat adjectives every time.

## Credits and further reading

- [gtchakama/wa-tui](https://github.com/gtchakama/wa-tui) (ISC): the features and look that WaTUI v0.7.0 follows
- [lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp) (MIT): where WaTUI's bridge started
- [whatsmeow](https://pkg.go.dev/go.mau.fi/whatsmeow): WhatsApp Web's multi-device protocol in Go
- [Bubble Tea](https://github.com/charmbracelet/bubbletea) and [Lip Gloss](https://github.com/charmbracelet/lipgloss): the TUI framework and styling
- [modernc.org/sqlite](https://pkg.go.dev/modernc.org/sqlite): SQLite without cgo
- [XTerm control sequences](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html) (DECAWM, ECH, CHA) and [Unicode UAX #11, East Asian Width](https://www.unicode.org/reports/tr11/)

*WaTUI's source code isn't public yet.*
