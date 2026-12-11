// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * Which Slack messages are mine to handle. Pure functions, unit-tested.
 *
 * Only two kinds open a conversation:
 *   - a 1:1 DM to me (its threads included)
 *   - a message that @-mentions me personally (channel, group DM or thread)
 * In a thread the Inbox already follows, a reply "to me" also counts even
 * without an @: see isReplyToMe(). Everything else (@here / @channel / user
 * groups, group-DM chatter, my own messages, bots) is not.
 */

export interface RawMessage {
  channel: string;
  ts: string;
  threadTs?: string;
  user?: string;
  botId?: string;
  subtype?: string;
  text?: string;
}

export type PickKind = 'dm' | 'mention';

/** Slackbot posts as USLACK, which users.info does not know. */
const SLACKBOT = 'USLACK';

/** In an addressed set: my turn opened the thread, so any reply answers me. */
export const ANYONE = '*';

/**
 * Whether a message comes from a bot. Its bot_id alone does not say: a person
 * who sends through an assistant app posts as themselves with the app's
 * bot_id. So the author's account decides; an author not looked up yet is a
 * bot when the message carries a bot_id.
 */
export function isBotMessage(
  m: Pick<RawMessage, 'user' | 'botId' | 'subtype'>,
  botUser: (id: string) => boolean | undefined,
): boolean {
  if (m.subtype === 'bot_message' || !m.user || m.user === SLACKBOT)
    return true;
  return botUser(m.user) ?? Boolean(m.botId);
}

export function mentionsMe(text: string | undefined, meId: string): boolean {
  return (text ?? '').includes(`<@${meId}>`);
}

/** Whether a message opens or continues a conversation for me, and as what. */
export function pickKind(
  m: RawMessage,
  meId: string,
  botUser: (id: string) => boolean | undefined,
): PickKind | null {
  if (m.user === meId || isBotMessage(m, botUser)) return null;
  if (m.channel.startsWith('D')) return 'dm';
  return mentionsMe(m.text, meId) ? 'mention' : null;
}

export function mentionedUsers(text: string | undefined): Set<string> {
  return new Set(
    [...(text ?? '').matchAll(/<@([UW][A-Z0-9]+)>/g)].map((m) => m[1]!),
  );
}

/**
 * The conversation a message belongs to. A thread is keyed by its root; a
 * top-level message in a DM belongs to the DM itself (replies go to the DM's
 * main view); a top-level mention in a channel opens a thread on itself.
 */
export function conversationKeyOf(m: RawMessage): {
  key: string;
  channel: string;
  threadTs: string | null;
} {
  if (m.threadTs && m.threadTs !== m.ts)
    return {
      key: `slack:${m.channel}:${m.threadTs}`,
      channel: m.channel,
      threadTs: m.threadTs,
    };
  if (m.channel.startsWith('D') && !m.threadTs)
    return { key: `slack:${m.channel}`, channel: m.channel, threadTs: null };
  return {
    key: `slack:${m.channel}:${m.ts}`,
    channel: m.channel,
    threadTs: m.ts,
  };
}

export function itemKeyOf(m: Pick<RawMessage, 'channel' | 'ts'>): string {
  return `slack:${m.channel}:${m.ts}`;
}

export function permalink(
  origin: string,
  channel: string,
  ts: string,
  threadTs?: string | null,
): string {
  const base = `${origin}/archives/${channel}/p${ts.replace('.', '')}`;
  return threadTs && threadTs !== ts
    ? `${base}?thread_ts=${threadTs}&cid=${channel}`
    : base;
}

/** The thread root a search result's permalink names, if any. */
export function threadTsFromPermalink(url: string | undefined): string | null {
  const m = /[?&]thread_ts=(\d{10}\.\d{6})/.exec(url ?? '');
  return m?.[1] ?? null;
}

/**
 * Whether `target` (someone else's message in a thread I follow) is to me:
 * it @-mentions me, or its author is someone my latest turn before it
 * addressed. My messages in a row are one turn; a turn addresses the people
 * it @-mentions and the author of the message it answers, or ANYONE when the
 * turn opens the thread.
 */
export function isReplyToMe(
  thread: RawMessage[],
  targetTs: string,
  meId: string,
  botUser: (id: string) => boolean | undefined = () => undefined,
): boolean {
  const sorted = [...thread].sort((a, b) => Number(a.ts) - Number(b.ts));
  const target = sorted.find((m) => m.ts === targetTs);
  if (!target || !target.user || target.user === meId) return false;
  if (mentionsMe(target.text, meId)) return true;
  let turn: Set<string> | null = null;
  let addressed: Set<string> | null = null;
  let before: string | null = null;
  for (const m of sorted) {
    if (m.ts === targetTs) break;
    if (isBotMessage(m, botUser) || !m.user) continue;
    if (m.user === meId) {
      const root = !m.threadTs || m.threadTs === m.ts;
      turn ??= new Set(root ? [ANYONE] : before ? [before] : []);
      for (const u of mentionedUsers(m.text)) if (u !== meId) turn.add(u);
      addressed = turn;
      continue;
    }
    turn = null;
    before = m.user;
  }
  return Boolean(
    addressed && (addressed.has(ANYONE) || addressed.has(target.user)),
  );
}

const ENTITY = /<([@#!])([^>|]+)(?:\|([^>]*))?>|<([^>|]+)(?:\|([^>]*))?>/g;

/** The user ids a message's `<@U…>` mentions point at. */
export function mentionIds(text: string): string[] {
  return [...text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map(
    (m) => m[1] as string,
  );
}

/**
 * Slack's message markup as plain text: `<@U1>` → `@name`, `<#C1|dev>` →
 * `#dev`, `<!here>` → `@here`, `<url|label>` → `label (url)`, and the three
 * HTML entities Slack escapes.
 */
export function slackToPlain(
  text: string,
  nameOf: (userId: string) => string | null,
  channelOf: (channelId: string) => string | null = () => null,
): string {
  const plain = text.replace(
    ENTITY,
    (
      _all,
      sigil?: string,
      id?: string,
      label?: string,
      url?: string,
      urlLabel?: string,
    ) => {
      if (sigil === '@' && id) return `@${nameOf(id) ?? label ?? id}`;
      if (sigil === '#' && id) return `#${label || channelOf(id) || id}`;
      if (sigil === '!' && id) {
        if (label) return label;
        return `@${id.split('^')[0]}`;
      }
      if (!url) return _all;
      const target = url.replace(/^mailto:/, '');
      if (!urlLabel || urlLabel === target || url.endsWith(`//${urlLabel}`))
        return target;
      return `${urlLabel} (${target})`;
    },
  );
  return plain
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export const SIGN_APPROVED =
  ':speaking_head_in_silhouette: Drafted by Huabu · approved by me';
export const SIGN_AUTO =
  ':speaking_head_in_silhouette: Auto-reply by Huabu · not yet reviewed by me';
const SECTION_MAX = 3000; // Slack's limit for one section's text

/**
 * A reply as Block Kit: a grey signature line, then the text in sections
 * small enough for Slack (after Sidekick's `replyBlocks`).
 */
export function replyBlocks(text: string, auto: boolean): unknown[] {
  const sections: string[] = [];
  let rest = text;
  while (rest.length > SECTION_MAX) {
    const cut = rest.lastIndexOf('\n', SECTION_MAX);
    const at = cut > SECTION_MAX / 2 ? cut : SECTION_MAX;
    sections.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n/, '');
  }
  sections.push(rest);
  return [
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: auto ? SIGN_AUTO : SIGN_APPROVED }],
    },
    ...sections.map((t) => ({
      type: 'section',
      text: { type: 'mrkdwn', text: t },
    })),
  ];
}
