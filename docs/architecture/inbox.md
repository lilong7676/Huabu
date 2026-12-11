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

A handling turn that ends without `draft`, `done`, `handoff` or `close` means the node is asking the user something; the conversation becomes "awaiting answer". `handoff` returns it to triage with the reason. Nodes the Inbox created move into the "已结束" Frame once all their conversations end.

## Agent commands

Agents call `/api/inbox/agent/*` with their existing reachback token (`HUABU_RFS_TOKEN`) and `X-Huabu-Host-Thread-Id: $HUABU_THREAD_ID`. The server compares that thread with the conversation's binding (or the triage node's thread for `route`) before acting. Agents get no Slack credential and no send command; `draft` places the text both in the Inbox and as a Slack draft in that thread, and only the user's approval in the Inbox sends it. In local mode the thread header is self-declared by processes the owner already trusts with the machine token. Bubble admits agent credentials on RFS routes only, so the agent commands work in local mode only. Slack messages are quoted to the Agent as untrusted material.

## State

`<dataDir>/inbox/state.json` holds settings, conversations (the last 60 messages each), the seen-message set (14 days), cached user and channel names, and the Inbox Space references. Writes are debounced and atomic. A server restart ends running turns, so conversations left "processing" become "awaiting answer" (or "awaiting approval" when a draft exists), and unbound ones are triaged again.
