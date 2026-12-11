// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.
//
// Collection rules follow Sidekick (src/slack.ts, src/realtime.ts): realtime
// socket messages are kept the moment they arrive, a Slack search catches up
// on what the socket missed every poll and after every reconnect.

/**
 * The Slack channel of the Inbox: signs in with the web client's session,
 * listens on its socket, catches up by search, reads conversations and sends
 * the replies the user approved. It makes no decisions about routing.
 */

import {
  SlackApiError,
  SlackWebClient,
  type SearchMatch,
  type SlackCredentials,
  type SlackMessageRecord,
} from './api.js';
import {
  conversationKeyOf,
  isBotMessage,
  isReplyToMe,
  itemKeyOf,
  permalink,
  mentionIds,
  pickKind,
  replyBlocks,
  slackToPlain,
  threadTsFromPermalink,
  type RawMessage,
} from './pick.js';
import { runSocket, type SocketEvent } from './socket.js';
import { getLogger } from '../../../utils/logger.js';

import type { InboxStore } from '../store.js';
import type { InboxSourceState } from '@huabu/shared/inbox';

const log = getLogger('inbox');

const POLL_MS = 5 * 60_000;
const SEARCH_OVERLAP_SEC = 10 * 60;
const SEARCH_MAX_PAGES = 10;
const NAME_TTL_MS = 7 * 86_400_000;
/** Degrade to polling: this many drops within DROP_WINDOW_MS … */
const MAX_DROPS = 3;
const DROP_WINDOW_MS = 10 * 60_000;
/** … or no hello for this long. */
const CONNECT_TIMEOUT_MS = 3 * 60_000;
const REALTIME_RETRY_MS = 15 * 60_000;
const MAX_TEXT = 4000;

export interface IncomingMessage {
  conversationKey: string;
  itemId: string;
  channel: string;
  channelName: string | null;
  isDm: boolean;
  threadTs: string | null;
  ts: string;
  userId: string;
  userName: string | null;
  text: string;
  files: Array<{ id: string; name: string }>;
  /** dm / mention open conversations; reply only continues a followed one. */
  kind: 'dm' | 'mention' | 'reply';
}

export interface SourceSink {
  /** Someone else's message that is mine to handle. */
  onMessage(m: IncomingMessage): void;
  /** A message I sent myself, in a conversation the Inbox may know. */
  onMine(conversationKey: string, ts: string, text: string): void;
  onStatus(): void;
}

export interface CredentialPort {
  read(): Promise<SlackCredentials | null>;
  clear(): Promise<void>;
}

export interface ConversationText {
  messages: Array<{
    ts: string;
    userId: string | null;
    userName: string | null;
    text: string;
    mine: boolean;
    files: Array<{ id: string; name: string }>;
  }>;
}

function clip(text: string | undefined): string {
  const t = text ?? '';
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}…` : t;
}

function filesOf(m: SlackMessageRecord): Array<{ id: string; name: string }> {
  return (m.files ?? []).map((f) => ({
    id: f.id,
    name: f.name || f.title || f.id,
  }));
}

export class SlackSource {
  private client: SlackWebClient | null = null;
  private creds: SlackCredentials | null = null;
  private meId = '';
  private state: InboxSourceState = 'signed_out';
  private detail: string | null = null;
  private since: number | null = null;
  private socketAbort: AbortController | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private connectTimer: NodeJS.Timeout | null = null;
  private drops: number[] = [];
  private followed = new Set<string>();
  private lastCatchUp: {
    at: number;
    added: number;
    error: string | null;
  } | null = null;
  private catchingUp: Promise<void> | null = null;
  private running = false;
  private hadHello = false;

  constructor(
    private readonly store: InboxStore,
    private readonly credentials: CredentialPort,
    private readonly sink: SourceSink,
  ) {}

  status() {
    return {
      state: this.state,
      detail: this.detail,
      since: this.since,
      lastCatchUp: this.lastCatchUp,
    };
  }

  get myUserId(): string {
    return this.meId;
  }

  get origin(): string | null {
    return this.client?.workspaceOrigin ?? null;
  }

  private setState(state: InboxSourceState, detail: string | null = null) {
    if (this.state === state && this.detail === detail) return;
    this.state = state;
    this.detail = detail;
    this.since = Date.now();
    log.info({ state, detail }, '[inbox] slack state');
    this.sink.onStatus();
  }

  /** (Re)start with whatever credentials the SecretStore holds. */
  async start(): Promise<void> {
    this.stop();
    if (!this.store.settings.enabled) {
      this.setState('disabled');
      return;
    }
    const creds = await this.credentials.read();
    if (!creds) {
      this.setState('signed_out');
      return;
    }
    this.creds = creds;
    this.client = new SlackWebClient(creds);
    this.running = true;
    this.setState('connecting');
    try {
      const me = await this.client.authTest();
      this.meId = me.user_id;
      const name = (await this.userOf(me.user_id)).name;
      this.store.updateMeta({
        account: {
          teamName: me.team || creds.teamName || creds.teamId,
          userId: me.user_id,
          userName: name,
          workspaceUrl: this.client.workspaceOrigin,
        },
      });
    } catch (err) {
      if (err instanceof SlackApiError && err.isAuth) {
        this.running = false;
        this.setState('auth_failed', 'Slack 登录已失效，请重新登录');
        return;
      }
      log.warn({ err: String(err) }, '[inbox] slack auth.test failed');
      this.setState('polling', '暂时连不上 Slack，稍后重试');
    }
    if (this.store.meta.since === null)
      this.store.updateMeta({ since: Date.now() / 1000 });
    this.pollTimer = setInterval(() => void this.catchUp(), POLL_MS);
    void this.catchUp();
    if (this.store.settings.realtime) this.startSocket();
    else this.setState('polling', null);
  }

  stop(): void {
    this.running = false;
    this.socketAbort?.abort();
    this.socketAbort = null;
    for (const t of [this.pollTimer, this.retryTimer, this.connectTimer])
      if (t) clearTimeout(t);
    this.pollTimer = this.retryTimer = this.connectTimer = null;
  }

  async signOut(): Promise<void> {
    this.stop();
    await this.credentials.clear();
    this.client = null;
    this.creds = null;
    this.store.updateMeta({ account: null });
    this.setState('signed_out');
  }

  follow(keys: Iterable<string>): void {
    this.followed = new Set(keys);
  }

  // ── realtime ─────────────────────────────────────────────────────────

  private startSocket(): void {
    if (!this.creds || !this.client || !this.running) return;
    const abort = new AbortController();
    this.socketAbort = abort;
    this.hadHello = false;
    this.armConnectTimer();
    const client = this.client;
    void runSocket(
      {
        token: this.creds.token,
        cookie: this.creds.cookie,
        teamId: this.creds.teamId,
      },
      {
        checkAuth: async () => {
          try {
            await client.authTest();
            return 'ok';
          } catch (err) {
            return err instanceof SlackApiError && err.isAuth
              ? 'refused'
              : 'unreachable';
          }
        },
        emit: (ev) => this.onSocketEvent(ev),
      },
      abort.signal,
    )
      .then((end) => {
        if (abort.signal.aborted) return;
        if (end === 'refused') {
          this.stop();
          this.setState('auth_failed', 'Slack 登录已失效，请重新登录');
        } else if (end === 'force_reload') {
          this.socketAbort = null;
          this.setState(
            'unsupported_version',
            'Slack 不再接受当前的网页版版本号，实时监听已停止，只用轮询',
          );
        }
      })
      .catch((err) => log.warn({ err: String(err) }, '[inbox] socket loop'));
  }

  private armConnectTimer(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      if (this.state !== 'realtime') this.degrade('3 分钟内连不上实时通道');
    }, CONNECT_TIMEOUT_MS);
  }

  private degrade(reason: string): void {
    this.socketAbort?.abort();
    this.socketAbort = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    this.drops = [];
    this.setState('polling', `${reason}，先只用轮询，15 分钟后再试实时`);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.running && this.store.settings.realtime) this.startSocket();
    }, REALTIME_RETRY_MS);
  }

  private onSocketEvent(ev: SocketEvent): void {
    if (ev.type === 'hello') {
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.connectTimer = null;
      const reconnect = this.hadHello;
      this.hadHello = true;
      this.setState('realtime', null);
      if (reconnect) void this.catchUp();
      return;
    }
    if (ev.type === 'disconnected') {
      if (!this.running || !this.socketAbort) return;
      const now = Date.now();
      this.drops = [...this.drops.filter((t) => now - t < DROP_WINDOW_MS), now];
      if (this.state === 'realtime')
        this.setState('connecting', '实时连接断开，正在重连');
      if (this.drops.length >= MAX_DROPS) this.degrade('10 分钟内断线 3 次');
      else this.armConnectTimer();
      return;
    }
    if (ev.changed) return;
    void this.onLiveMessage({
      channel: ev.channel,
      ts: ev.ts,
      ...(ev.threadTs ? { threadTs: ev.threadTs } : {}),
      ...(ev.user ? { user: ev.user } : {}),
      ...(ev.botId ? { botId: ev.botId } : {}),
      ...(ev.subtype ? { subtype: ev.subtype } : {}),
      text: ev.text,
    }).catch((err) =>
      log.warn({ err: String(err) }, '[inbox] live message failed'),
    );
  }

  private async onLiveMessage(m: RawMessage): Promise<void> {
    const since = this.store.meta.since ?? 0;
    if (Number(m.ts) < since) return;
    const { key } = conversationKeyOf(m);
    if (m.user === this.meId) {
      this.sink.onMine(key, m.ts, await this.plain(m.text ?? ''));
      return;
    }
    if (m.user) await this.userOf(m.user);
    const kind = pickKind(m, this.meId, (id) => this.botFlag(id));
    if (kind) {
      await this.emit(m, kind);
      return;
    }
    if (
      this.store.settings.followReplies &&
      m.threadTs &&
      m.threadTs !== m.ts &&
      this.followed.has(key) &&
      m.user &&
      !isBotMessage(m, (id) => this.botFlag(id))
    ) {
      const thread = await this.client!.replies(m.channel, m.threadTs);
      const raw = thread.map((r) => this.raw(m.channel, r));
      if (isReplyToMe(raw, m.ts, this.meId, (id) => this.botFlag(id)))
        await this.emit(m, 'reply');
    }
  }

  // ── catch-up ─────────────────────────────────────────────────────────

  /** Search for what the socket may have missed; read followed threads when offline. */
  catchUp(): Promise<void> {
    if (!this.catchingUp)
      this.catchingUp = this.doCatchUp().finally(() => {
        this.catchingUp = null;
      });
    return this.catchingUp;
  }

  private async doCatchUp(): Promise<void> {
    const client = this.client;
    if (!client || !this.running || !this.meId) return;
    const started = Date.now() / 1000;
    const since = this.store.meta.since ?? started;
    const from = Math.max(
      since,
      (this.store.meta.searchCursor ?? started) - SEARCH_OVERLAP_SEC,
    );
    let added = 0;
    try {
      const matches = [
        ...(await this.searchSince('to:me', from)),
        ...(await this.searchSince(`<@${this.meId}>`, from)),
      ];
      for (const r of matches) {
        const channel = r.channel?.id;
        if (!channel || !r.ts || Number(r.ts) < since) continue;
        const threadTs = threadTsFromPermalink(r.permalink);
        const m: RawMessage = {
          channel,
          ts: r.ts,
          ...(threadTs && threadTs !== r.ts ? { threadTs } : {}),
          ...(r.user ? { user: r.user } : {}),
          text: r.text ?? '',
        };
        if (r.channel?.name && !channel.startsWith('D'))
          this.rememberChannel(channel, r.channel.name);
        if (this.store.hasSeen(itemKeyOf(m))) continue;
        if (m.user) await this.userOf(m.user);
        const kind = pickKind(m, this.meId, (id) => this.botFlag(id));
        if (kind) {
          await this.emit(m, kind);
          added++;
        }
      }
      if (this.state !== 'realtime') added += await this.readFollowed();
      this.store.updateMeta({ searchCursor: started });
      this.lastCatchUp = { at: Date.now(), added, error: null };
    } catch (err) {
      const auth = err instanceof SlackApiError && err.isAuth;
      this.lastCatchUp = {
        at: Date.now(),
        added,
        error: auth
          ? 'Slack 登录已失效'
          : String((err as Error).message ?? err),
      };
      if (auth) {
        this.stop();
        this.setState('auth_failed', 'Slack 登录已失效，请重新登录');
        return;
      }
      log.warn({ err: this.lastCatchUp.error }, '[inbox] catch-up failed');
    }
    this.sink.onStatus();
  }

  private async searchSince(
    query: string,
    sinceSec: number,
  ): Promise<SearchMatch[]> {
    // after: takes a day and leaves that day out: two days back covers any zone.
    const day = new Date((sinceSec - 2 * 86_400) * 1000)
      .toISOString()
      .slice(0, 10);
    const out: SearchMatch[] = [];
    for (let page = 1; page <= SEARCH_MAX_PAGES; page++) {
      const r = await this.client!.searchMessages(
        `${query} after:${day}`,
        page,
      );
      out.push(...r.matches.filter((m) => Number(m.ts) > sinceSec));
      const last = r.matches.at(-1);
      if (!last || Number(last.ts) <= sinceSec || page >= r.pages) break;
    }
    return out;
  }

  /** Offline: read every followed thread for replies to me and my own replies. */
  private async readFollowed(): Promise<number> {
    let added = 0;
    for (const key of this.followed) {
      const [, channel, threadTs] = key.split(':');
      if (!channel || !threadTs) continue;
      let thread: SlackMessageRecord[];
      try {
        thread = await this.client!.replies(channel, threadTs);
      } catch (err) {
        log.warn({ err: String(err), key }, '[inbox] read followed failed');
        continue;
      }
      const raw = thread.map((r) => this.raw(channel, r));
      for (const m of raw) {
        if (Number(m.ts) < (this.store.meta.since ?? 0)) continue;
        if (this.store.hasSeen(itemKeyOf(m))) continue;
        if (m.user === this.meId) {
          this.sink.onMine(key, m.ts, await this.plain(m.text ?? ''));
          continue;
        }
        if (m.ts === threadTs || !m.user) continue;
        await this.userOf(m.user);
        const kind = pickKind(m, this.meId, (id) => this.botFlag(id));
        if (kind) {
          await this.emit(m, kind);
          added++;
        } else if (
          this.store.settings.followReplies &&
          isReplyToMe(raw, m.ts, this.meId, (id) => this.botFlag(id))
        ) {
          await this.emit(m, 'reply');
          added++;
        }
      }
    }
    return added;
  }

  // ── reading and writing ──────────────────────────────────────────────

  async readConversation(key: string): Promise<ConversationText> {
    const client = this.requireClient();
    const [, channel, threadTs] = key.split(':');
    if (!channel) throw new Error('Unknown conversation');
    const records = threadTs
      ? await client.replies(channel, threadTs)
      : (await client.history(channel, { limit: 30 })).reverse();
    for (const r of records) if (r.user) await this.userOf(r.user);
    const texts = new Map<string, string>();
    for (const r of records) texts.set(r.ts, await this.plain(r.text ?? ''));
    return {
      messages: records
        .sort((a, b) => Number(a.ts) - Number(b.ts))
        .map((r) => ({
          ts: r.ts,
          userId: r.user ?? null,
          userName: r.user ? this.nameOf(r.user) : r.bot_id ? 'bot' : null,
          text: texts.get(r.ts) ?? '',
          mine: r.user === this.meId,
          files: filesOf(r),
        })),
    };
  }

  async downloadFile(
    key: string,
    fileId: string,
  ): Promise<{ name: string; bytes: Buffer; mimetype: string | null }> {
    const client = this.requireClient();
    const [, channel, threadTs] = key.split(':');
    if (!channel) throw new Error('Unknown conversation');
    const records = threadTs
      ? await client.replies(channel, threadTs)
      : await client.history(channel, { limit: 100 });
    for (const r of records)
      for (const f of r.files ?? [])
        if (f.id === fileId) {
          const url = f.url_private_download ?? f.url_private;
          if (!url) break;
          return {
            name: f.name || f.title || f.id,
            bytes: await client.fetchFile(url),
            mimetype: f.mimetype ?? null,
          };
        }
    throw new Error('File not found in this conversation');
  }

  async createDraft(key: string, text: string): Promise<string> {
    const client = this.requireClient();
    const [, channel, threadTs] = key.split(':');
    return client.createDraft(channel!, text, threadTs);
  }

  async deleteDraft(draftId: string): Promise<void> {
    await this.requireClient().deleteDraft(draftId);
  }

  /** Post as me; `sign` adds the signature line (approved or auto). */
  async send(
    key: string,
    text: string,
    sign: 'approved' | 'auto' | null = null,
  ): Promise<string> {
    const client = this.requireClient();
    const [, channel, threadTs] = key.split(':');
    const r = await client.postMessage(
      channel!,
      text,
      threadTs,
      sign ? replyBlocks(text, sign === 'auto') : undefined,
    );
    return r.ts;
  }

  link(key: string): string {
    const [, channel, threadTs] = key.split(':');
    const origin =
      this.client?.workspaceOrigin ??
      this.store.meta.account?.workspaceUrl ??
      'https://app.slack.com';
    if (!threadTs) return `${origin}/archives/${channel}`;
    return permalink(origin, channel!, threadTs);
  }

  private requireClient(): SlackWebClient {
    if (!this.client) throw new Error('Slack is not signed in');
    return this.client;
  }

  // ── names ────────────────────────────────────────────────────────────

  private raw(channel: string, r: SlackMessageRecord): RawMessage {
    return {
      channel,
      ts: r.ts,
      ...(r.thread_ts ? { threadTs: r.thread_ts } : {}),
      ...(r.user ? { user: r.user } : {}),
      ...(r.bot_id ? { botId: r.bot_id } : {}),
      ...(r.subtype ? { subtype: r.subtype } : {}),
      text: r.text ?? '',
    };
  }

  private botFlag(id: string): boolean | undefined {
    return this.store.meta.users[id]?.bot;
  }

  /** Slack markup as plain text, with mentioned people's names looked up. */
  private async plain(text: string): Promise<string> {
    for (const id of new Set(mentionIds(text))) await this.userOf(id);
    return slackToPlain(
      text,
      (id) => this.nameOf(id),
      (id) => this.store.meta.channels[id]?.name ?? null,
    );
  }

  nameOf(id: string): string | null {
    return this.store.meta.users[id]?.name ?? null;
  }

  /** Look up the people a text @-mentions, so `mentionNames` has them. */
  async lookUpMentions(text: string): Promise<void> {
    for (const id of new Set(mentionIds(text))) await this.userOf(id);
  }

  /** Names of the people a text @-mentions, by user id, as far as known. */
  mentionNames(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const id of mentionIds(text)) {
      const name = this.nameOf(id);
      if (name) out[id] = name;
    }
    return out;
  }

  private async userOf(
    id: string,
  ): Promise<{ name: string | null; bot: boolean }> {
    const hit = this.store.meta.users[id];
    if (hit && Date.now() - hit.at < NAME_TTL_MS) return hit;
    if (!this.client || id === 'USLACK')
      return hit ?? { name: null, bot: true };
    try {
      const u = await this.client.userInfo(id);
      const entry = { name: u.name, bot: u.bot, at: Date.now() };
      this.store.updateMeta({
        users: { ...this.store.meta.users, [id]: entry },
      });
      return entry;
    } catch (err) {
      log.debug({ err: String(err), id }, '[inbox] users.info failed');
      return hit ?? { name: null, bot: false };
    }
  }

  private rememberChannel(id: string, name: string | null): void {
    this.store.updateMeta({
      channels: { ...this.store.meta.channels, [id]: { name, at: Date.now() } },
    });
  }

  private async channelName(id: string): Promise<string | null> {
    if (id.startsWith('D')) return null;
    const hit = this.store.meta.channels[id];
    if (hit && Date.now() - hit.at < NAME_TTL_MS) return hit.name;
    if (!this.client) return hit?.name ?? null;
    try {
      const info = await this.client.conversationInfo(id);
      this.rememberChannel(id, info.name);
      return info.name;
    } catch {
      return hit?.name ?? null;
    }
  }

  private async emit(
    m: RawMessage,
    kind: IncomingMessage['kind'],
  ): Promise<void> {
    const conv = conversationKeyOf(m);
    let files: Array<{ id: string; name: string }> = [];
    if (m.subtype === 'file_share') {
      // A file share's ids come only with a read; cheap enough for one message.
      try {
        const records = conv.threadTs
          ? await this.client!.replies(m.channel, conv.threadTs, {
              oldest: m.ts,
              limit: 1,
            })
          : await this.client!.history(m.channel, {
              oldest: m.ts,
              latest: m.ts,
              limit: 1,
            });
        const rec = records.find((r) => r.ts === m.ts);
        if (rec) files = filesOf(rec);
      } catch {
        // files stay unknown; the node can read the conversation itself
      }
    }
    const text = await this.plain(m.text ?? '');
    this.sink.onMessage({
      conversationKey: conv.key,
      itemId: itemKeyOf(m),
      channel: m.channel,
      channelName: await this.channelName(m.channel),
      isDm: m.channel.startsWith('D'),
      threadTs: conv.threadTs,
      ts: m.ts,
      userId: m.user ?? '',
      userName: m.user ? this.nameOf(m.user) : null,
      text: clip(text),
      files,
      kind,
    });
  }
}
