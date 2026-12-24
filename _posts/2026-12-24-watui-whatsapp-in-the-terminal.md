---
title: "WaTUI: WhatsApp in the terminal, built for a sluggish Chromebook"
date: 2026-12-24 20:30:00 +0530
description: WhatsApp Web got too slow on my Chromebook, so I built a WhatsApp client for the terminal in Go. How it works, the six bugs worth knowing about, and what they taught me.
tags: [Go, TUI, WhatsApp, Chromebook]
---

WhatsApp Web got so sluggish on my Chromebook that it was hard to use. A terminal barely uses any resources, so I built a WhatsApp client for it: **WaTUI**, written in Go.

<figure>
  <img src="{{ '/assets/img/watui/chat.png' | relative_url }}" width="1054" height="610" alt="WaTUI in a terminal: a chat list on the left, an open direct chat in the middle and a meta pane on the right, in blue on a dark background">
  <figcaption>WaTUI v0.7.0 with demo data. All names and numbers are made up.</figcaption>
</figure>

<ul class="stat-strip" aria-label="WaTUI in numbers">
  <li><strong>1 day</strong><span>from a stalled side project to v0.7.0</span></li>
  <li><strong>7</strong><span>release candidates tested on the Chromebook</span></li>
  <li><strong>141</strong><span>tests, up from 27</span></li>
  <li><strong>0</strong><span>browsers, and no cgo</span></li>
</ul>

## What it does

- **Fuzzy search** across every chat and message (`/`)
- **Live updates**, unread badges and desktop notifications
- **Quoted replies**, per-chat drafts and media downloads
- **Seven colour palettes**, previewed live
- **Shortcuts that work on any keyboard**, even a Chromebook's, which has no PgUp, Home or F-keys

<div class="figure-grid">
  <figure>
    <img src="{{ '/assets/img/watui/search.png' | relative_url }}" width="1054" height="610" loading="lazy" alt="WaTUI's search box over the chat view, listing matching chats and messages">
    <figcaption>Search chats and messages at once</figcaption>
  </figure>
  <figure>
    <img src="{{ '/assets/img/watui/themes.png' | relative_url }}" width="1054" height="610" loading="lazy" alt="WaTUI's palette picker previewing the green Matrix palette">
    <figcaption>Palettes, previewed live</figcaption>
  </figure>
</div>

## How it's built

<div class="flow" role="img" aria-label="WaTUI, the terminal UI, talks REST on localhost to the bridge, which talks to WhatsApp">
  <div class="flow-node"><strong>WaTUI</strong><span>terminal UI · Bubble Tea</span></div>
  <div class="flow-link">REST on localhost<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><line x1="6" y1="5" x2="94" y2="5" stroke-width="1.5"/><path d="M0 5 8 1v8zM100 5 92 1v8z" stroke="none"/></svg></div>
  <div class="flow-node flow-node-accent"><strong>Bridge</strong><span>whatsmeow · SQLite · the session</span></div>
  <div class="flow-link">WhatsApp protocol<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><line x1="6" y1="5" x2="94" y2="5" stroke-width="1.5"/><path d="M0 5 8 1v8zM100 5 92 1v8z" stroke="none"/></svg></div>
  <div class="flow-node"><strong>WhatsApp</strong><span>servers</span></div>
</div>

- **Two processes.** The bridge holds the WhatsApp session, and the UI only makes short HTTP calls, so the protocol can never freeze it. The first version ran both in one process, and QR login froze the terminal.
- **Pure Go, no cgo.** Pure-Go SQLite turns static ARM binaries for the Chromebook into a one-line cross-compile.
- **Polling, not sockets.** The UI asks for new messages every two seconds. On localhost, that's plenty.

The UI uses [Bubble Tea](https://github.com/charmbracelet/bubbletea) and [Lip Gloss](https://github.com/charmbracelet/lipgloss); the bridge uses [whatsmeow](https://github.com/tulir/whatsmeow) and started from [lharries/whatsapp-mcp](https://github.com/lharries/whatsapp-mcp).

## One day to v0.7.0

After ten months untouched, I picked WaTUI up on 24 December to bring over the best features of [gtchakama/wa-tui](https://github.com/gtchakama/wa-tui), a terminal client written in Node.js. Every change shipped as a release candidate, and I tested each one on the Chromebook before merging. By the end of the day, v0.7.0 was out.

## Six bugs worth knowing about

| Symptom | Root cause | Fix |
| --- | --- | --- |
| Login failed with **405 "client outdated"** | whatsmeow's built-in WhatsApp Web version had gone stale | On a 405, fetch the current version and reconnect |
| **PgUp never worked** | The code matched `"pageup"`, but Bubble Tea sends `"pgup"` | Every action now uses keys that all keyboards have |
| **Phone numbers instead of names** | The first name seen, often the bare number, stuck; and contacts addressed by WhatsApp's private IDs never matched the address book | Resolve names when they're read, under both IDs |
| **Emoji smashed the screen** | Terminals disagree on emoji widths, so one over-wide line wrapped and shifted every row below it | Turn auto-wrap off, and re-anchor the cursor after risky text |
| **75-second freezes** | Status updates look like group messages; asking for their group info never returns, and whatsmeow handles one event at a time | Look up real groups only, in the background |
| **Media downloads failed** | The bridge stripped the CDN URL's query string, which is its signature | Keep the path exactly as WhatsApp sends it |
{: .bug-table}

My favourite is the emoji fix. Instead of predicting how wide every terminal draws a 👍🏽, WaTUI stops depending on it:

```go
fmt.Fprint(os.Stdout, "\x1b[?7l") // auto-wrap off: clip, never wrap
```

After any text a terminal might draw wider or narrower, WaTUI moves the cursor to the column the layout expects, with the CHA escape code, so borders stay straight whatever the terminal does. Message text is also stripped of escape sequences, so a chat message can never control your terminal.

## Testing without WhatsApp

A **mock bridge** serves the same API with 15 made-up chats, auto-replies and random incoming messages. It drives the UI tests, which check every screen at five sizes from 60×18 to 160×48. It also powers `make demo` and every screenshot on this page. The real Chromebook still caught what the mock couldn't, which is why every change went through a release candidate.

## What I'd tell myself next time

- **Split the protocol from the UI.** Then nothing on the network can freeze the screen.
- **Build the mock first.** It pays off in tests, demos and screenshots.
- **Test release candidates on the real device.** That's where the emoji bug lived.
- **Treat protocol libraries as perishable.** A stale client version breaks login.
- **Never block an event loop on the network.** One slow call stalled everything.
- **Design from a reference, not an adjective.** "Make it professional" gave me generic; "like wa-tui" gave me what I wanted.

{: .callout}
WaTUI is an unofficial client, not affiliated with WhatsApp, and unofficial clients can break WhatsApp's terms, so use one at your own risk. Its features and look follow [wa-tui](https://github.com/gtchakama/wa-tui) (ISC). The source is on GitHub at [sanjeevik89/watui](https://github.com/sanjeevik89/watui) under the MIT licence.
