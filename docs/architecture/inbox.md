# Inbox

The Inbox watches an outside channel for conversations that need the user, hands each one to an Agent node on a canvas, and keeps the user in charge of every reply. Slack is the only channel today; the core speaks a channel-neutral `InboxSource` shape so another channel can be added beside it. The product requirements live in [docs/proposals/inbox.md](../proposals/inbox.md).

```text
Slack web client session (xoxc token + d cookie, SecretStore)
  -> SlackSource: websocket (realtime) + search catch-up every 5 min
  -> InboxService: de-duplicate, merge a 1 s burst, route
       bound conversation   -> its Agent node (one turn at a time per node)
       unbound conversation -> the "Inbox 分诊" Agent node in the Inbox Space
  -> Agent node: read / file / draft / done / handoff / close over /api/inbox/agent/*
  -> Inbox page: the user approves, edits or discards the draft; only then does the server send
     (full mode: the server sends a draft itself when the node's turn ends)
```

## Code layout

Everything lives in its own folders so upstream syncs rarely touch it: `apps/server/src/modules/inbox/` (service, store, prompts, Slack source), `apps/desktop/src/inbox/` (sign-in window and the utility-process bridge), `apps/web/src/features/inbox/` (page, entry buttons, texts) and `packages/shared/src/types/api/inbox.ts` (wire types, exported as `@huabu/shared/inbox`). The core files only register it: one plugin line in `apps/server/src/app.ts`, one bridge call in `apps/desktop/src/main.ts`, the `/inbox` route in `apps/web/src/App.tsx`, an entry button on Home and in the desktop tab bar, and the subpath export in `packages/shared/package.json`. `apps/server/src/modules/inbox/huabu.ts` is the only file that calls Huabu internals (Spaces, canvas commands, Agent nodes, conversation turns); when upstream renames one of those, that file is where the fix goes.

## Slack session and credentials

Sign-in happens in a desktop window with its own persistent session partition (`persist:huabu-inbox-slack`). The window loads the Slack web client; once a workspace is signed in, the main process reads the `xoxc-` token from the client's `localConfig_v2` and the `d` cookie from the partition, closes the window and posts the pair to the server over the utility-process channel. The server keeps it in the SecretStore as `integration:inbox-slack:session`. No renderer sees it, no Agent process receives it, and logs never contain it (`redact()` masks tokens in socket errors). The window denies every permission request and download. Sign-in needs the desktop host; the browser build answers `409 desktop_only`.

The websocket and Web API calls mimic the Slack web client (the approach of slackcli and luoxiu/slk, both MIT): `wss://wss-primary.slack.com` with the `d` cookie and `Origin: https://app.slack.com`, a 30 s ping, reconnect with 1 s → 30 s backoff, and `force_reload` treated as "this client version is no longer accepted". Three drops within 10 minutes, or 3 minutes without a connection, degrade the source to polling for 15 minutes. Search catch-up (`to:me`, `<@me>`) runs every 5 minutes regardless, so a missed websocket frame costs at most one interval.

## What counts as "for me"

A direct message, an `@me`, or a reply in a thread the user is following. Following starts when the user (or the Inbox on their behalf) speaks in a thread and lasts `followDays` (default 3) after the last message. In a followed thread, a message counts when it answers the user: the people the user's last turn mentioned or replied to, or anyone when the user started the thread. Messages from bots and from the user themself never start a conversation; the user's own messages clear the pending draft and move the conversation to "following".

## Routing and triage

Each conversation is bound to at most one Agent node (`workspaceId`, `canvasId`, `nodeId`, `threadId`). A bound conversation goes straight to its node; per node, turns run one at a time, and a turn waits while the user is talking to that node. An unbound conversation goes to the triage node, a visible Agent node in the Inbox Space, in batches of up to three. Its turn lists candidate nodes from every Space and Workspace (active in the last 30 days, at most 50, each with title, Space, last activity, the conversations it already owns, and references such as ticket keys and links found in its content) and the rules from the Space's "分诊规则" Note. The triage node answers by calling `route` for each conversation, either to an existing node or to a new node it names; a turn that ends without a decision marks the conversation as an error the user resolves by hand. The user can move any conversation to another node, a new node, or back to triage from the Inbox page.

A handling turn that ends without `draft`, `done`, `handoff` or `close` means the node is asking the user something; the conversation becomes "awaiting answer". `handoff` returns it to triage with the reason.

The Inbox Space is laid out for the edges: the triage node and the "分诊规则" Note on the left, and to their right one column Frame ("对话") stacking three column Frames, "待你处理" (a conversation of the node waits for approval or an answer, or failed), "进行中" (being handled, or answered and following) and "已结束" (all its conversations ended). A node the triage node creates lives in the Inbox Space, in the Frame its most urgent conversation calls for, newest on top, with an edge from the triage node while it is unfinished; entering "已结束" removes the edge. The Inbox records where it put each node (`meta.placed`) and moves a node again only when that Frame changes, so one the user moved by hand stays put until then. "整理画布" on the Inbox page (`POST /api/inbox/tidy`) puts the triage node, Note and Frames back in place and every node it created back in its Frame, with edges by the same rule. A node in another Space stays where it is and has no edge, since edges do not cross Spaces.

## Agent commands

Agents call `/api/inbox/agent/*` with their existing reachback token (`HUABU_RFS_TOKEN`) and `X-Huabu-Host-Thread-Id: $HUABU_THREAD_ID`. The server compares that thread with the conversation's binding (or the triage node's thread for `route`) before acting. Agents get no Slack credential and no send command; `draft` places the text both in the Inbox and as a Slack draft in that thread, and in semi mode only the user's approval in the Inbox sends it. An agent credential (the machine token included) is refused on every route outside `/agent/*` and `/skill`, so an Agent cannot send, approve, switch modes or change settings, whatever a Slack message asks it to do. In local mode the thread header is self-declared by processes the owner already trusts with the machine token. Bubble admits agent credentials on RFS routes only, so the agent commands work in local mode only. Slack messages are quoted to the Agent as untrusted material.

## Modes

Semi mode (the default) waits for the user's approval on every reply. Full mode sends a reply the node submits with `draft` when the node's turn ends, unless the node passes `hold`. The mode in force for a conversation is its own setting, else its node's (`meta.nodeModes`, for every conversation that node handles), else the global one; the global one is `settings.mode`, or full inside an `autoFull` window (minutes from local midnight, weekdays unless `weekends`) while `settings.mode` is semi. `mode.ts` holds these rules, after Sidekick's.

A turn keeps the mode it started with (`turnMode`), and the node prompt states it; in full mode the prompt raises the bar and tells the node to ask or hold when unsure. A draft becomes `autoSend` only when written in a full-mode turn without `hold`. It is sent after the turn returns successfully; a failed turn, a restart, a handoff during the turn, or the user's own reply in Slack leave it waiting for approval or drop it. Switching to full mode never sends drafts already waiting. Full mode holds a reply that looks like a credential (Slack token, private key, cloud or API key, JWT) for approval instead of sending it. With `signReplies`, sent replies carry a Block Kit context line saying whether the user approved them or full mode sent them unseen. Every auto-sent reply raises a desktop notification, and so does a switch the timetable makes (checked every 30 s; `meta.modeSeen` tells it from a switch by hand).

Nodes submit drafts with `~/.huabu/bin/huabu-inbox-draft <conversation> [--hold]`, the text in a heredoc. The Inbox rewrites this script on every start; it accepts nothing else and posts only to the local Inbox. A Claude Code agent in auto mode refuses a full-mode draft (it sends as the user unseen), so full mode needs the user to allow exactly this command in their agent's settings, e.g. `"Bash(/Users/<me>/.huabu/bin/huabu-inbox-draft *)"` in `~/.claude/settings.json`. A broader `curl` rule would also let any extra URL or flag through.

## State

`<dataDir>/inbox/state.json` holds settings, conversations (the last 60 messages each), the seen-message set (14 days), cached user and channel names, node modes, and the Inbox Space references. Writes are debounced and atomic. A server restart ends running turns, so conversations left "processing" become "awaiting answer" (or "awaiting approval" when a draft exists), and unbound ones are triaged again.
