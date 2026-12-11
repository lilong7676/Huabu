// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * Inbox persistence: one JSON document under `<dataDir>/inbox/state.json`.
 * Volumes are small (a person's own conversations), so the whole state stays
 * in memory and is written atomically, debounced, after every change.
 */

import { join } from 'node:path';

import { getDataDir } from '../../data-dir.js';
import { atomicWriteJson, mkdirp, readJson } from '../../utils/fs.js';
import { getLogger } from '../../utils/logger.js';

import type {
  InboxBinding,
  InboxConversationStatus,
  InboxMessage,
  InboxMode,
  InboxNodeRef,
  InboxOutgoing,
  InboxSettings,
} from '@huabu/shared/inbox';

const log = getLogger('inbox');

/** Messages kept per conversation (older ones are dropped from the store). */
const MAX_MESSAGES = 60;
/** How long a seen item id is remembered for de-duplication. */
const SEEN_TTL_MS = 14 * 86_400_000;

/** Mention names are looked up when the draft is shown, not stored. */
export interface StoredOutgoing extends Omit<InboxOutgoing, 'mentions'> {
  /** Slack draft id in the composer, when the draft was placed there. */
  draftId: string | null;
  /** Written in a full-mode turn and not held: goes out when the turn ends. */
  autoSend: boolean;
}

export interface StoredBinding extends InboxBinding {
  threadId: string;
}

export interface StoredConversation {
  id: string;
  source: 'slack';
  channelId: string;
  channelName: string | null;
  isDm: boolean;
  threadTs: string | null;
  peerId: string | null;
  peerName: string | null;
  status: InboxConversationStatus;
  statusNote: string | null;
  createdAt: number;
  updatedAt: number;
  lastAt: number;
  lastText: string;
  binding: StoredBinding | null;
  outgoing: StoredOutgoing | null;
  messages: InboxMessage[];
  /** The newest message ts the bound node has been given. */
  deliveredTs: string | null;
  /** Why the previous node handed it back, for the next triage. */
  handoffNote: string | null;
  /** Ids of messages not yet delivered to the bound node. */
  pending: string[];
  /** Following stops after this time without news (ms epoch). */
  followUntil: number | null;
  /** The node marked the conversation in its latest turn (draft/done/…). */
  actedInTurn: boolean;
  /** Mode set on this conversation; null follows its node, then global. */
  mode: InboxMode | null;
  /** The mode in force when the running (or last) node turn started. */
  turnMode: InboxMode | null;
}

/** Status Frames: needs the user, being handled, ended. */
export type InboxFrame = 'needs' | 'active' | 'done';

export interface InboxMeta {
  /** Messages older than this (Slack seconds) are never collected. */
  since: number | null;
  /** Where the last search catch-up began (Slack seconds). */
  searchCursor: number | null;
  users: Record<string, { name: string | null; bot: boolean; at: number }>;
  channels: Record<string, { name: string | null; at: number }>;
  inboxSpace: Omit<InboxNodeRef, 'nodeId'> | null;
  triageNode: InboxNodeRef | null;
  triageThreadId: string | null;
  rulesNode: InboxNodeRef | null;
  /** The column Frame the status Frames are stacked in. */
  stackFrame: InboxNodeRef | null;
  /** The status Frames of the Inbox Space. */
  frames: Record<InboxFrame, InboxNodeRef | null>;
  /** The Frame the Inbox last put each node it created in, by node id. */
  placed: Record<string, InboxFrame>;
  /** Mode set on a node (`canvasId/nodeId`), for all its conversations. */
  nodeModes: Record<string, InboxMode>;
  /** The global mode last seen in force, to tell timetable switches. */
  modeSeen: { manual: InboxMode; mode: InboxMode } | null;
  account: {
    teamName: string;
    userId: string;
    userName: string | null;
    workspaceUrl: string;
  } | null;
}

interface StateFile {
  version: 1;
  settings: InboxSettings;
  conversations: Record<string, StoredConversation>;
  seen: Record<string, number>;
  meta: InboxMeta;
}

export const DEFAULT_SETTINGS: InboxSettings = {
  enabled: true,
  realtime: true,
  followReplies: true,
  profileId: null,
  handlingNotes: '',
  followDays: 3,
  mode: 'semi',
  autoFull: null,
  signReplies: true,
  notify: {
    approval: true,
    question: true,
    error: true,
    connection: true,
    autoSent: true,
  },
};

function emptyState(): StateFile {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS, notify: { ...DEFAULT_SETTINGS.notify } },
    conversations: {},
    seen: {},
    meta: {
      since: null,
      searchCursor: null,
      users: {},
      channels: {},
      inboxSpace: null,
      triageNode: null,
      triageThreadId: null,
      rulesNode: null,
      stackFrame: null,
      frames: { needs: null, active: null, done: null },
      placed: {},
      nodeModes: {},
      modeSeen: null,
      account: null,
    },
  };
}

export class InboxStore {
  private state: StateFile;
  private timer: NodeJS.Timeout | null = null;
  /** Called after a conversation is stored. */
  onPut: ((conv: StoredConversation) => void) | null = null;
  private readonly file: string;

  constructor(dir: string = join(getDataDir(), 'inbox')) {
    mkdirp(dir);
    this.file = join(dir, 'state.json');
    const loaded = readJson<StateFile>(this.file);
    const base = emptyState();
    this.state = loaded
      ? {
          ...base,
          ...loaded,
          settings: {
            ...base.settings,
            ...loaded.settings,
            notify: { ...base.settings.notify, ...loaded.settings?.notify },
          },
          meta: { ...base.meta, ...loaded.meta },
        }
      : base;
  }

  get settings(): InboxSettings {
    return this.state.settings;
  }

  setSettings(next: InboxSettings): void {
    this.state.settings = next;
    this.save();
  }

  get meta(): InboxMeta {
    return this.state.meta;
  }

  updateMeta(patch: Partial<InboxMeta>): void {
    Object.assign(this.state.meta, patch);
    this.save();
  }

  conversations(): StoredConversation[] {
    return Object.values(this.state.conversations);
  }

  get(id: string): StoredConversation | undefined {
    return this.state.conversations[id];
  }

  put(conv: StoredConversation): void {
    if (conv.messages.length > MAX_MESSAGES)
      conv.messages = conv.messages.slice(-MAX_MESSAGES);
    this.state.conversations[conv.id] = conv;
    this.save();
    this.onPut?.(conv);
  }

  /** Mark an item seen; false when it was already seen. */
  markSeen(itemId: string, now = Date.now()): boolean {
    if (this.state.seen[itemId]) return false;
    this.state.seen[itemId] = now;
    this.save();
    return true;
  }

  hasSeen(itemId: string): boolean {
    return Boolean(this.state.seen[itemId]);
  }

  /** Persist soon; many changes in a burst become one write. */
  save(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 200);
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const cutoff = Date.now() - SEEN_TTL_MS;
    for (const [k, at] of Object.entries(this.state.seen))
      if (at < cutoff) delete this.state.seen[k];
    try {
      atomicWriteJson(this.file, this.state);
    } catch (err) {
      log.error({ err }, '[inbox] could not write state');
    }
  }
}
