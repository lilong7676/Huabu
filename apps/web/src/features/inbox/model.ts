// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * Pure helpers for presenting Inbox conversations: list groups and their
 * order (docs/proposals/inbox.md §7.4), status tones, and display strings.
 */

import type { InboxText } from './text';
import type { Tone } from '@/components/Common/Button';
import type {
  InboxConversation,
  InboxConversationStatus,
  InboxNodeRef,
  InboxSourceState,
} from '@huabu/shared/inbox';

export type InboxGroup = 'needsMe' | 'active' | 'done';
export type InboxFilter = 'all' | InboxGroup;

export const INBOX_GROUPS: readonly InboxGroup[] = [
  'needsMe',
  'active',
  'done',
];

const STATUS_GROUP: Record<InboxConversationStatus, InboxGroup> = {
  error: 'needsMe',
  awaiting_approval: 'needsMe',
  awaiting_answer: 'needsMe',
  triaging: 'active',
  processing: 'active',
  following: 'active',
  no_reply: 'done',
  closed: 'done',
};

/** Urgency inside "needs me": error > awaiting approval > awaiting answer. */
const URGENCY: Partial<Record<InboxConversationStatus, number>> = {
  error: 0,
  awaiting_approval: 1,
  awaiting_answer: 2,
};

export function groupConversations(
  conversations: readonly InboxConversation[],
): Record<InboxGroup, InboxConversation[]> {
  const groups: Record<InboxGroup, InboxConversation[]> = {
    needsMe: [],
    active: [],
    done: [],
  };
  for (const conversation of conversations)
    groups[STATUS_GROUP[conversation.status]].push(conversation);
  const byLatest = (a: InboxConversation, b: InboxConversation) =>
    b.lastAt - a.lastAt;
  groups.needsMe.sort(
    (a, b) =>
      (URGENCY[a.status] ?? 9) - (URGENCY[b.status] ?? 9) || byLatest(a, b),
  );
  groups.active.sort(byLatest);
  groups.done.sort(byLatest);
  return groups;
}

export interface StatusAppearance {
  tone: Tone;
  /** Show a spinner instead of a dot (work in progress). */
  busy: boolean;
}

export function statusAppearance(
  status: InboxConversationStatus,
): StatusAppearance {
  switch (status) {
    case 'awaiting_approval':
      return { tone: 'warning', busy: false };
    case 'awaiting_answer':
      return { tone: 'info', busy: false };
    case 'error':
      return { tone: 'danger', busy: false };
    case 'triaging':
    case 'processing':
      return { tone: 'neutral', busy: true };
    default:
      return { tone: 'neutral', busy: false };
  }
}

export function sourceStateTone(state: InboxSourceState): Tone {
  switch (state) {
    case 'realtime':
      return 'success';
    case 'connecting':
    case 'polling':
    case 'unsupported_version':
      return 'warning';
    case 'auth_failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** Solid dot color per tone. */
export const TONE_DOT: Record<Tone, string> = {
  neutral: 'bg-fg-subtle',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
};

/** Text color per tone. */
export const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-fg-muted',
  info: 'text-info-fg',
  success: 'text-success-fg',
  warning: 'text-warning-fg',
  danger: 'text-danger-fg',
};

/** "#channel · thread", "#channel" or "私信". */
export function conversationPlace(
  conversation: InboxConversation,
  text: InboxText,
): string {
  if (conversation.isDm) return text.dm;
  const channel = `#${conversation.channelName ?? conversation.channelId}`;
  return conversation.threadTs ? `${channel} · ${text.thread}` : channel;
}

/** Deep link to a node; on desktop Home it opens the Space's own Tab. */
export function nodePath(ref: Pick<InboxNodeRef, 'canvasId' | 'nodeId'>) {
  return `/canvas/${encodeURIComponent(ref.canvasId)}?node=${encodeURIComponent(ref.nodeId)}`;
}

const MENTION = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g;

/** A draft's Slack `<@U…>` mentions as `@name`, for reading and editing. */
export function mentionsToNames(
  text: string,
  names: Readonly<Record<string, string>>,
): string {
  return text.replace(MENTION, (all, id: string) =>
    names[id] ? `@${names[id]}` : all,
  );
}

/** Back from `mentionsToNames`: each `@name` the draft had becomes `<@U…>`. */
export function namesToMentions(
  text: string,
  names: Readonly<Record<string, string>>,
): string {
  // Longest first, so one name that starts another is not taken for it.
  const entries = Object.entries(names).sort(
    ([, a], [, b]) => b.length - a.length,
  );
  let out = text;
  for (const [id, name] of entries)
    out = out.split(`@${name}`).join(`<@${id}>`);
  return out;
}

/** Only `http(s)` links from the Server are rendered as links. */
export function safeExternalUrl(link: string): string | null {
  try {
    const url = new URL(link);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function errorMessage(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
