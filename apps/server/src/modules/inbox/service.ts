// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * The Inbox core, independent of any channel: de-duplication, two-level
 * routing (bound → the node; unbound → the triage node), merging bursts,
 * one turn at a time per node, conversation status, the outgoing message the
 * user approves, following and notifications. See docs/proposals/inbox.md.
 */

import { randomUUID } from 'node:crypto';

import {
  hasDesktopHost,
  notifyDesktop,
  requestDesktopSlackLogin,
  slackCredentials,
} from './desktop.js';
import { installDraftScript } from './draft-script.js';
import {
  activeWorkspace,
  createAgentNode,
  createInboxSpace,
  execute,
  inWorkspace,
  listAllAgentNodes,
  spaceGraph,
  readNode,
  runTurn,
  spaceExists,
  type AgentNodeInfo,
} from './huabu.js';
import {
  globalMode,
  looksLikeSecret,
  resolveMode,
  timetableSwitch,
} from './mode.js';
import { nodeTurn, transcript, triageTurn } from './prompts.js';
import { SlackSource, type IncomingMessage } from './slack/source.js';
import {
  InboxStore,
  type InboxFrame,
  type StoredBinding,
  type StoredConversation,
} from './store.js';
import { getLogger } from '../../utils/logger.js';

import type { CanvasCommand, CanvasNodeId, Point } from '@huabu/shared';
import type {
  InboxCandidate,
  InboxConversation,
  InboxConversationDetail,
  InboxConversationStatus,
  InboxMessage,
  InboxMode,
  InboxModeSource,
  InboxNodeRef,
  InboxSettings,
  InboxStatus,
} from '@huabu/shared/inbox';

const log = getLogger('inbox');

const MERGE_MS = 1000;
const TRIAGE_BATCH = 3;
const CANDIDATE_DAYS = 30;
const MAX_CANDIDATES = 50;
const SWEEP_MS = 10 * 60_000;
const INBOX_SPACE_TITLE = 'Inbox · Slack';
const TRIAGE_TITLE = 'Inbox 分诊';
const ARRANGE_MS = 500;
/**
 * The Inbox Space: triage node and rules Note on the left, and to their right
 * one column Frame stacking the status Frames, so every edge from the triage
 * node runs right into a node with nothing in between.
 */
const LAYOUT = {
  triage: { x: 0, y: 0 },
  rules: { x: 0, y: 200 },
  stack: { x: 600, y: 0 },
};
const STACK_TITLE = '对话';
const FRAMES: Record<InboxFrame, { title: string; order: number }> = {
  needs: { title: '待你处理', order: 0 },
  active: { title: '进行中', order: 1 },
  done: { title: '已结束', order: 2 },
};
const FRAME_KEYS = Object.keys(FRAMES) as InboxFrame[];
/** Far above any child: a node moved in this high lands first in its column. */
const TOP_OF_FRAME = -100_000;
/** Where a status Frame goes in the stack so the three keep their order. */
const stackSlot = (key: InboxFrame) => ({
  x: 0,
  y: TOP_OF_FRAME * (FRAME_KEYS.length - FRAMES[key].order),
});
const DEFAULT_RULES = [
  '# 分诊规则',
  '',
  '1. 同一个人追问同一件事，交给原来的节点。',
  '2. 候选里没有明显相关的节点，就新建。',
].join('\n');

const NEEDS_ME: InboxConversationStatus[] = [
  'error',
  'awaiting_approval',
  'awaiting_answer',
];
const ENDED: InboxConversationStatus[] = ['no_reply', 'closed'];

/** The Frame for a node, from the statuses of the conversations it holds. */
export function frameFor(statuses: InboxConversationStatus[]): InboxFrame {
  if (statuses.some((s) => NEEDS_ME.includes(s))) return 'needs';
  if (statuses.some((s) => !ENDED.includes(s))) return 'active';
  return 'done';
}

export class InboxError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function lastMessageId(c: StoredConversation): string | null {
  return c.messages.at(-1)?.id ?? null;
}

const REFERENCE = /https?:\/\/[^\s)>\]]+|\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;

export class InboxService {
  readonly store = new InboxStore();
  readonly source: SlackSource;
  private mergeTimers = new Map<string, NodeJS.Timeout>();
  private nodeChains = new Map<string, Promise<void>>();
  private triageQueue: string[] = [];
  private triageRunning = false;
  private sentTs = new Set<string>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private modeTimer: NodeJS.Timeout | null = null;
  private lastSourceState: string | null = null;
  private setup: Promise<void> | null = null;
  private arrangeTimer: NodeJS.Timeout | null = null;
  private arranging: Promise<void> = Promise.resolve();
  private signingIn = false;

  constructor() {
    this.source = new SlackSource(this.store, slackCredentials, {
      onMessage: (m) => this.onMessage(m),
      onMine: (key, ts, text) => this.onMine(key, ts, text),
      onStatus: () => this.onSourceStatus(),
    });
  }

  async start(): Promise<void> {
    // A server restart ends every running turn: say so instead of hanging.
    for (const c of this.store.conversations()) {
      // A full-mode draft whose turn died is not sent unseen.
      if (c.outgoing?.autoSend) c.outgoing.autoSend = false;
      c.turnMode = null;
      if (c.status === 'processing' && !c.pending.length) {
        c.status = c.outgoing ? 'awaiting_approval' : 'awaiting_answer';
        c.statusNote = null;
      }
      this.store.put(c);
      if (c.status === 'triaging' && !c.binding) this.triageQueue.push(c.id);
      else if (c.pending.length && c.binding) this.scheduleDispatch(c.id);
    }
    this.refreshFollow();
    this.store.onPut = () => this.scheduleArrange();
    await installDraftScript().catch((err) =>
      log.warn({ err: String(err) }, '[inbox] draft command not installed'),
    );
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_MS);
    this.checkTimetable();
    this.modeTimer = setInterval(() => this.checkTimetable(), 30_000);
    await this.source.start();
    if (this.store.meta.inboxSpace)
      void this.ensureSetup()
        .then(() => this.arrange())
        .catch((err) =>
          log.warn({ err: String(err) }, '[inbox] Inbox Space check failed'),
        );
    if (this.triageQueue.length) void this.pumpTriage();
  }

  stop(): void {
    this.source.stop();
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.modeTimer) clearInterval(this.modeTimer);
    if (this.arrangeTimer) clearTimeout(this.arrangeTimer);
    this.store.onPut = null;
    for (const t of this.mergeTimers.values()) clearTimeout(t);
    this.store.flush();
  }

  // ── views ────────────────────────────────────────────────────────────

  toWire(c: StoredConversation): InboxConversation {
    const { threadId: _threadId, ...binding } = c.binding ?? {
      threadId: '',
    };
    const outgoing = c.outgoing
      ? {
          ...(({ draftId: _draftId, autoSend: _autoSend, ...rest }) => rest)(
            c.outgoing,
          ),
          mentions: this.source.mentionNames(c.outgoing.text),
        }
      : null;
    const nodeMode = this.nodeModeOf(c);
    const mode = this.modeOf(c);
    return {
      id: c.id,
      source: c.source,
      channelId: c.channelId,
      channelName: c.channelName,
      isDm: c.isDm,
      threadTs: c.threadTs,
      peerName: c.peerName,
      link: this.source.link(c.id),
      status: c.status,
      statusNote: c.statusNote,
      lastText: c.lastText,
      lastAt: c.lastAt,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      binding: c.binding ? (binding as InboxConversation['binding']) : null,
      outgoing,
      pendingCount: c.pending.length,
      mode: c.mode ?? null,
      nodeMode,
      effectiveMode: mode.mode,
      modeSource: mode.source,
    };
  }

  // ── modes ────────────────────────────────────────────────────────────

  private nodeKey(b: { canvasId: string; nodeId: string }): string {
    return `${b.canvasId}/${b.nodeId}`;
  }

  private nodeModeOf(c: StoredConversation): InboxMode | null {
    return c.binding
      ? (this.store.meta.nodeModes[this.nodeKey(c.binding)] ?? null)
      : null;
  }

  /** The mode in force for a conversation right now. */
  modeOf(c: StoredConversation): { mode: InboxMode; source: InboxModeSource } {
    return resolveMode(
      c.mode ?? null,
      this.nodeModeOf(c),
      globalMode(this.store.settings),
    );
  }

  setConversationMode(id: string, mode: InboxMode | null): InboxConversation {
    const c = this.require(id);
    c.mode = mode;
    c.updatedAt = Date.now();
    this.store.put(c);
    return this.toWire(c);
  }

  setNodeMode(id: string, mode: InboxMode | null): InboxConversation {
    const c = this.require(id);
    if (!c.binding)
      throw new InboxError('not_bound', '这个对话还没有交给节点', 409);
    const key = this.nodeKey(c.binding);
    const nodeModes = { ...this.store.meta.nodeModes };
    if (mode) nodeModes[key] = mode;
    else delete nodeModes[key];
    this.store.updateMeta({ nodeModes });
    // Every conversation of that node changed; touch them for the page.
    const now = Date.now();
    for (const o of this.store.conversations())
      if (o.binding && this.nodeKey(o.binding) === key) {
        o.updatedAt = now;
        this.store.put(o);
      }
    return this.toWire(c);
  }

  /** Tell the user when the timetable (not they) switched the global mode. */
  private checkTimetable(): void {
    const { seen, announce } = timetableSwitch(
      this.store.meta.modeSeen,
      this.store.settings,
    );
    const prev = this.store.meta.modeSeen;
    if (!prev || prev.manual !== seen.manual || prev.mode !== seen.mode)
      this.store.updateMeta({ modeSeen: seen });
    if (!announce || !this.store.settings.notify.autoSent) return;
    if (announce.mode === 'full') {
      const until = announce.until
        ? new Date(announce.until).toTimeString().slice(0, 5)
        : '';
      notifyDesktop(
        'Inbox · 已切到全托管',
        `定时全托管${until ? `到 ${until}` : ''}：节点起草的回复会直接发出。`,
      );
    } else
      notifyDesktop(
        'Inbox · 已切回半托管',
        '全托管时段结束，之后的回复都要你批。',
      );
  }

  list(): InboxConversation[] {
    return this.store
      .conversations()
      .sort((a, b) => b.lastAt - a.lastAt)
      .map((c) => this.toWire(c));
  }

  detail(id: string): InboxConversationDetail {
    const c = this.require(id);
    return { ...this.toWire(c), messages: c.messages };
  }

  needsMe(): number {
    return this.store.conversations().filter((c) => NEEDS_ME.includes(c.status))
      .length;
  }

  status(): InboxStatus {
    const s = this.source.status();
    const account = this.store.meta.account;
    return {
      desktop: hasDesktopHost(),
      slack: {
        state: s.state,
        detail: s.detail,
        since: s.since,
        account: account
          ? {
              teamName: account.teamName,
              userName: account.userName,
              workspaceUrl: account.workspaceUrl,
            }
          : null,
        lastCatchUp: s.lastCatchUp,
        signingIn: this.signingIn,
      },
      mode: globalMode(this.store.settings),
      inboxSpace: this.store.meta.inboxSpace,
      triageNode: this.store.meta.triageNode,
      needsMe: this.needsMe(),
    };
  }

  get settings(): InboxSettings {
    return this.store.settings;
  }

  async updateSettings(next: InboxSettings): Promise<InboxSettings> {
    const prev = this.store.settings;
    this.store.setSettings(next);
    if (prev.enabled !== next.enabled || prev.realtime !== next.realtime)
      await this.source.start();
    return next;
  }

  // ── Slack sign-in ────────────────────────────────────────────────────

  signIn(): void {
    if (!hasDesktopHost())
      throw new InboxError('desktop_only', '请在桌面版里登录 Slack', 409);
    // A second click focuses the window already open (desktop side).
    this.signingIn = true;
    void requestDesktopSlackLogin()
      .then(async (creds) => {
        if (!creds) {
          log.info('[inbox] Slack sign-in window closed without a session');
          return;
        }
        await slackCredentials.save(creds);
        log.info(
          { team: creds.teamName ?? creds.teamId },
          '[inbox] signed in to Slack',
        );
        if (!this.store.settings.enabled)
          this.store.setSettings({ ...this.store.settings, enabled: true });
        await this.source.start();
      })
      .catch((err) => log.warn({ err: String(err) }, '[inbox] sign-in failed'))
      .finally(() => {
        this.signingIn = false;
      });
  }

  async signOut(): Promise<void> {
    await this.source.signOut();
  }

  // ── incoming ─────────────────────────────────────────────────────────

  private onMessage(m: IncomingMessage): void {
    if (!this.store.markSeen(m.itemId)) return;
    const now = Date.now();
    let c = this.store.get(m.conversationKey);
    if (!c) {
      if (m.kind === 'reply') return;
      c = {
        id: m.conversationKey,
        source: 'slack',
        channelId: m.channel,
        channelName: m.channelName,
        isDm: m.isDm,
        threadTs: m.threadTs,
        peerId: m.userId,
        peerName: m.userName,
        status: 'triaging',
        statusNote: null,
        createdAt: now,
        updatedAt: now,
        lastAt: now,
        lastText: '',
        binding: null,
        outgoing: null,
        messages: [],
        pending: [],
        deliveredTs: null,
        handoffNote: null,
        followUntil: null,
        actedInTurn: false,
        mode: null,
        turnMode: null,
      };
    }
    c.messages.push({
      id: m.itemId,
      ts: m.ts,
      userId: m.userId,
      userName: m.userName,
      text: m.text,
      mine: false,
      at: Number(m.ts) * 1000,
      files: m.files,
    });
    c.messages.sort((a, b) => Number(a.ts) - Number(b.ts));
    c.pending.push(m.itemId);
    c.lastAt = Math.max(c.lastAt, Number(m.ts) * 1000);
    c.lastText = m.text;
    c.updatedAt = now;
    c.channelName ??= m.channelName;
    c.peerName ??= m.userName;
    c.followUntil = now + this.store.settings.followDays * 86_400_000;
    if (!c.binding) c.status = 'triaging';
    else if (ENDED.includes(c.status) || c.status === 'following')
      c.status = 'processing';
    c.statusNote = null;
    this.store.put(c);
    this.refreshFollow();
    this.scheduleDispatch(c.id);
  }

  private onMine(key: string, ts: string, text: string): void {
    const c = this.store.get(key);
    if (!c || this.sentTs.has(ts)) return;
    if (!this.store.markSeen(`slack:${c.channelId}:${ts}`)) return;
    const now = Date.now();
    c.messages.push({
      id: `slack:${c.channelId}:${ts}`,
      ts,
      userId: this.source.myUserId,
      userName: null,
      text,
      mine: true,
      at: Number(ts) * 1000,
      files: [],
    });
    c.lastAt = Math.max(c.lastAt, Number(ts) * 1000);
    c.lastText = text;
    c.updatedAt = now;
    c.followUntil = now + this.store.settings.followDays * 86_400_000;
    // I answered in Slack myself: the draft waiting for approval is moot.
    if (c.outgoing) {
      const draftId = c.outgoing.draftId;
      c.outgoing = null;
      if (draftId) void this.source.deleteDraft(draftId).catch(() => undefined);
    }
    if (NEEDS_ME.includes(c.status)) {
      c.status = 'following';
      c.statusNote = '你已经在 Slack 里回复了';
    }
    this.store.put(c);
  }

  private onSourceStatus(): void {
    const s = this.source.status();
    const key = `${s.state}`;
    if (key === this.lastSourceState) return;
    const prev = this.lastSourceState;
    this.lastSourceState = key;
    if (!this.store.settings.notify.connection || prev === null) return;
    if (s.state === 'auth_failed')
      notifyDesktop(
        'Inbox · Slack 登录失效',
        '点开 Inbox 重新登录，期间的消息会补回来。',
      );
    else if (s.state === 'polling' && s.detail)
      notifyDesktop('Inbox · 实时连接降级', s.detail);
    else if (s.state === 'unsupported_version' && s.detail)
      notifyDesktop('Inbox · 实时监听停止', s.detail);
  }

  private refreshFollow(): void {
    const now = Date.now();
    this.source.follow(
      this.store
        .conversations()
        .filter(
          (c) =>
            c.threadTs &&
            !ENDED.includes(c.status) &&
            (c.followUntil ?? 0) > now,
        )
        .map((c) => c.id),
    );
  }

  /** Stop following conversations that have been quiet too long. */
  private sweep(): void {
    const now = Date.now();
    for (const c of this.store.conversations()) {
      if (c.status === 'following' && (c.followUntil ?? 0) < now) {
        c.status = 'closed';
        c.statusNote = `${this.store.settings.followDays} 天没有新消息，停止跟进`;
        c.updatedAt = now;
        this.store.put(c);
      }
    }
    this.refreshFollow();
  }

  // ── dispatch ─────────────────────────────────────────────────────────

  private scheduleDispatch(id: string): void {
    const t = this.mergeTimers.get(id);
    if (t) clearTimeout(t);
    this.mergeTimers.set(
      id,
      setTimeout(() => {
        this.mergeTimers.delete(id);
        this.dispatch(id);
      }, MERGE_MS),
    );
  }

  private dispatch(id: string): void {
    const c = this.store.get(id);
    if (!c || !c.pending.length) return;
    if (!c.binding) {
      if (!this.triageQueue.includes(id)) this.triageQueue.push(id);
      void this.pumpTriage();
      return;
    }
    const key = `${c.binding.canvasId}/${c.binding.nodeId}`;
    const chain = (this.nodeChains.get(key) ?? Promise.resolve())
      .then(() => this.deliver(id))
      .catch((err) =>
        log.error({ err: String(err), id }, '[inbox] delivery failed'),
      );
    this.nodeChains.set(key, chain);
  }

  private async deliver(id: string): Promise<void> {
    const c = this.store.get(id);
    if (!c?.binding || !c.pending.length) return;
    const b = c.binding;
    const first = c.deliveredTs === null;
    // A turn keeps the mode it started with, whatever changes meanwhile.
    const turnMode = this.modeOf(c).mode;
    const text = nodeTurn({
      conversation: c,
      link: this.source.link(c.id),
      first,
      handlingNotes: this.store.settings.handlingNotes,
      mode: turnMode,
    });
    c.turnMode = turnMode;
    c.deliveredTs = c.messages.at(-1)?.ts ?? c.deliveredTs;
    c.pending = [];
    c.status = 'processing';
    c.statusNote = null;
    c.actedInTurn = false;
    this.store.put(c);
    let result: { ok: boolean; error: string | null };
    try {
      result = await inWorkspace(b.workspaceId, () =>
        runTurn(b.canvasId, b.threadId, text),
      );
    } catch (err) {
      result = { ok: false, error: String((err as Error).message ?? err) };
    }
    const after = this.store.get(id);
    if (!after) return;
    // Whatever happens next, this turn's draft is no longer sent on its own.
    const auto = after.outgoing?.autoSend ? after.outgoing : null;
    if (auto) auto.autoSend = false;
    after.turnMode = null;
    if (after.binding?.nodeId !== b.nodeId) {
      // Handed elsewhere meanwhile: a full-mode draft waits for me instead.
      this.store.put(after);
      return;
    }
    if (!result.ok) {
      this.setStatus(after, 'error', `节点这一轮出错：${result.error}`);
    } else if (auto && looksLikeSecret(auto.text)) {
      this.setStatus(
        after,
        'awaiting_approval',
        '草稿里像是有凭证，全托管没有发出，等你看过',
      );
    } else if (auto) {
      await this.sendOutgoing(after, auto.text, true).catch(() => undefined);
    } else if (after.status === 'processing') {
      // The node ended its turn without a decision: it is asking me.
      this.setStatus(
        after,
        after.outgoing ? 'awaiting_approval' : 'awaiting_answer',
        null,
      );
    }
    if (after.pending.length) this.scheduleDispatch(id);
  }

  private setStatus(
    c: StoredConversation,
    status: InboxConversationStatus,
    note: string | null,
  ): void {
    const changed = c.status !== status;
    c.status = status;
    c.statusNote = note;
    c.updatedAt = Date.now();
    this.store.put(c);
    if (changed) this.notifyFor(c);
  }

  private notifyFor(c: StoredConversation): void {
    const n = this.store.settings.notify;
    const who = c.peerName ?? 'Slack';
    if (c.status === 'awaiting_approval' && n.approval)
      notifyDesktop(
        `Inbox · ${who} 的回复等你批准`,
        c.outgoing?.text.slice(0, 200) ?? '',
      );
    else if (c.status === 'awaiting_answer' && n.question)
      notifyDesktop(
        `Inbox · ${c.binding?.nodeTitle ?? 'Agent'} 在问你`,
        `${who}：${c.lastText.slice(0, 160)}`,
      );
    else if (c.status === 'error' && n.error)
      notifyDesktop(`Inbox · ${who} 的对话出错`, c.statusNote ?? '');
  }

  // ── Inbox Space and triage ───────────────────────────────────────────

  /** Make sure the Inbox Space, its triage node, rules Note and status Frames exist. */
  private ensureSetup(): Promise<void> {
    this.setup ??= this.doEnsureSetup().finally(() => {
      this.setup = null;
    });
    return this.setup;
  }

  private async doEnsureSetup(): Promise<void> {
    let spaceRef = this.store.meta.inboxSpace;
    if (spaceRef) {
      const ok = await inWorkspace(spaceRef.workspaceId, () =>
        spaceExists(spaceRef!.canvasId),
      ).catch(() => false);
      if (!ok) spaceRef = null;
    }
    if (!spaceRef) {
      const ws = activeWorkspace();
      if (!ws) throw new InboxError('no_workspace', '没有打开的工作区', 409);
      const canvasId = await createInboxSpace(INBOX_SPACE_TITLE);
      spaceRef = { workspaceId: ws.workspaceId, canvasId };
      this.store.updateMeta({
        inboxSpace: spaceRef,
        triageNode: null,
        triageThreadId: null,
        rulesNode: null,
        stackFrame: null,
        frames: { needs: null, active: null, done: null },
        placed: {},
      });
    }
    const { workspaceId, canvasId } = spaceRef;
    await inWorkspace(workspaceId, async () => {
      const meta = this.store.meta;
      if (
        !meta.triageNode ||
        !(await readNode(canvasId, meta.triageNode.nodeId))
      ) {
        const node = await createAgentNode({
          canvasId,
          position: LAYOUT.triage,
          profileId: this.store.settings.profileId,
          title: TRIAGE_TITLE,
        });
        this.store.updateMeta({
          triageNode: { workspaceId, canvasId, nodeId: node.nodeId },
          triageThreadId: node.threadId,
        });
      }
      if (
        !meta.rulesNode ||
        !(await readNode(canvasId, meta.rulesNode.nodeId))
      ) {
        const [note] = await execute(canvasId, [
          {
            type: 'CREATE_NODES',
            nodes: [
              {
                nodeType: 'note',
                position: LAYOUT.rules,
                size: { width: 420, height: 260 },
                data: { content: DEFAULT_RULES },
              },
            ],
          },
        ]);
        if (note)
          this.store.updateMeta({
            rulesNode: { workspaceId, canvasId, nodeId: note.nodeId },
          });
      }
      const stack = await this.ensureFrame(
        canvasId,
        this.store.meta.stackFrame,
        STACK_TITLE,
        { position: LAYOUT.stack },
      );
      if (!stack) return;
      this.store.updateMeta({
        stackFrame: { workspaceId, canvasId, nodeId: stack },
      });
      for (const key of FRAME_KEYS) {
        const id = await this.ensureFrame(
          canvasId,
          this.store.meta.frames[key],
          FRAMES[key].title,
          { position: stackSlot(key), parentId: stack },
        );
        if (id)
          this.store.updateMeta({
            frames: {
              ...this.store.meta.frames,
              [key]: { workspaceId, canvasId, nodeId: id },
            },
          });
      }
    });
  }

  /** A column Frame of the Inbox Space: the one `ref` names, or a new one. */
  private async ensureFrame(
    canvasId: string,
    ref: InboxNodeRef | null,
    title: string,
    place: { position: { x: number; y: number }; parentId?: string },
  ): Promise<string | null> {
    const frame = ref ? await readNode(canvasId, ref.nodeId) : null;
    if (!frame) {
      const [created] = await execute(canvasId, [
        {
          type: 'CREATE_NODES',
          nodes: [
            {
              nodeType: 'frame',
              position: place.position,
              ...(place.parentId
                ? { parentId: place.parentId as CanvasNodeId }
                : {}),
              size: { width: 440, height: 200 },
              data: {
                label: title,
                labelSource: 'user',
                layoutMode: 'column',
                gridCount: 1,
                sizing: 'hug',
              },
            },
          ],
        },
      ]);
      return created?.nodeId ?? null;
    }
    if ((frame.data.labelSource ?? 'auto') === 'auto' && frame.label !== title)
      // Huabu titles unnamed frames from their contents; keep this one
      // named unless the user renamed it. Cosmetic: a name taken by another
      // node must not stop triage from creating nodes.
      await execute(canvasId, [
        {
          type: 'MERGE_NODE_DATA',
          patches: [
            {
              nodeId: ref!.nodeId as CanvasNodeId,
              patch: { label: title, labelSource: 'user' },
            },
          ],
        },
      ]).catch((err) =>
        log.warn({ err: String(err), title }, '[inbox] could not name a Frame'),
      );
    return ref!.nodeId;
  }

  /**
   * Put the Inbox Space back in order: the triage node, rules Note and Frames
   * in their places, every node the Inbox created in its Frame (also those
   * moved by hand) and an edge from the triage node to each unfinished one.
   */
  async tidy(): Promise<void> {
    await this.ensureSetup();
    const meta = this.store.meta;
    const space = meta.inboxSpace!;
    const stack = meta.stackFrame?.nodeId;
    await inWorkspace(space.workspaceId, async () => {
      const { parents } = await spaceGraph(space.canvasId);
      const here = (id: string | undefined): id is string =>
        !!id && parents.has(id);
      const commands: CanvasCommand[] = [];
      const loose = [meta.triageNode?.nodeId, meta.rulesNode?.nodeId, stack]
        .filter(here)
        .filter((id) => parents.get(id));
      if (loose.length)
        commands.push({
          type: 'SET_NODE_PARENT',
          nodeIds: loose as CanvasNodeId[],
          parentId: null,
        });
      const at = (id: string | undefined, position: Point) =>
        here(id) ? [{ nodeId: id as CanvasNodeId, position }] : [];
      commands.push({
        type: 'SET_NODE_GEOMETRY',
        items: [
          ...at(meta.triageNode?.nodeId, LAYOUT.triage),
          ...at(meta.rulesNode?.nodeId, LAYOUT.rules),
          ...at(stack, LAYOUT.stack),
        ],
      });
      if (here(stack)) {
        const frames = FRAME_KEYS.map((k) => ({
          key: k,
          id: meta.frames[k]?.nodeId,
        })).filter((f): f is { key: InboxFrame; id: string } => here(f.id));
        const outside = frames.filter((f) => parents.get(f.id) !== stack);
        if (outside.length)
          commands.push({
            type: 'SET_NODE_PARENT',
            nodeIds: outside.map((f) => f.id as CanvasNodeId),
            parentId: stack as CanvasNodeId,
          });
        commands.push({
          type: 'SET_NODE_GEOMETRY',
          items: frames.map((f) => ({
            nodeId: f.id as CanvasNodeId,
            position: stackSlot(f.key),
          })),
        });
      }
      await execute(space.canvasId, commands);
    });
    await this.arrange(true);
  }

  private scheduleArrange(): void {
    if (this.arrangeTimer) return;
    this.arrangeTimer = setTimeout(() => {
      this.arrangeTimer = null;
      void this.arrange();
    }, ARRANGE_MS);
  }

  /**
   * Put each node the Inbox created in the Frame its conversations call for
   * (needs you, being handled, or ended), with an edge from the triage node
   * while it is unfinished. A node is moved only when that Frame changes, so
   * one the user moved by hand stays until its status does; `all` puts every
   * node back.
   */
  arrange(all = false): Promise<void> {
    this.arranging = this.arranging
      .then(() => this.doArrange(all))
      .catch((err) =>
        log.warn({ err: String(err) }, '[inbox] could not arrange the Space'),
      );
    return this.arranging;
  }

  private async doArrange(all: boolean): Promise<void> {
    const { inboxSpace: space, frames, triageNode } = this.store.meta;
    if (!space) return;
    const statuses = new Map<string, InboxConversationStatus[]>();
    for (const c of this.store.conversations()) {
      const b = c.binding;
      if (!b?.created || b.canvasId !== space.canvasId) continue;
      statuses.set(b.nodeId, [...(statuses.get(b.nodeId) ?? []), c.status]);
    }
    const placed = { ...this.store.meta.placed };
    const due = [...statuses]
      .map(([nodeId, list]) => ({ nodeId, key: frameFor(list) }))
      .filter(({ nodeId, key }) => all || placed[nodeId] !== key);
    if (!due.length) return;
    await inWorkspace(space.workspaceId, async () => {
      const { parents, edges } = await spaceGraph(space.canvasId);
      const triage =
        triageNode?.canvasId === space.canvasId &&
        parents.has(triageNode.nodeId)
          ? triageNode.nodeId
          : null;
      const linked = new Set(
        edges.filter((e) => e.source === triage).map((e) => e.target),
      );
      const into = new Map<string, string[]>();
      const connect: string[] = [];
      const disconnect: string[] = [];
      for (const { nodeId, key } of due) {
        const frameId = frames[key]?.nodeId;
        if (!frameId || !parents.has(frameId)) continue;
        placed[nodeId] = key;
        if (!parents.has(nodeId)) continue;
        if (parents.get(nodeId) !== frameId)
          into.set(frameId, [...(into.get(frameId) ?? []), nodeId]);
        if (!triage) continue;
        if (key !== 'done' && !linked.has(nodeId)) connect.push(nodeId);
        if (key === 'done' && linked.has(nodeId)) disconnect.push(nodeId);
      }
      const commands: CanvasCommand[] = [];
      for (const [frameId, ids] of into)
        commands.push(
          {
            type: 'SET_NODE_PARENT',
            nodeIds: ids as CanvasNodeId[],
            parentId: frameId as CanvasNodeId,
          },
          {
            type: 'SET_NODE_GEOMETRY',
            items: ids.map((id) => ({
              nodeId: id as CanvasNodeId,
              position: { x: 0, y: TOP_OF_FRAME },
            })),
          },
        );
      if (connect.length)
        commands.push({
          type: 'CONNECT_NODES',
          edges: connect.map((id) => ({
            source: triage as CanvasNodeId,
            target: id as CanvasNodeId,
          })),
        });
      if (disconnect.length)
        commands.push({
          type: 'DISCONNECT_EDGES',
          edges: disconnect.map((id) => ({
            source: triage as CanvasNodeId,
            target: id as CanvasNodeId,
          })),
        });
      if (commands.length) await execute(space.canvasId, commands);
    });
    this.store.updateMeta({ placed });
  }

  private triageThreadId(): string | null {
    return this.store.meta.triageThreadId;
  }

  private async pumpTriage(): Promise<void> {
    if (this.triageRunning) return;
    const batch: StoredConversation[] = [];
    while (this.triageQueue.length && batch.length < TRIAGE_BATCH) {
      const c = this.store.get(this.triageQueue.shift()!);
      if (c && !c.binding && !ENDED.includes(c.status)) batch.push(c);
    }
    if (!batch.length) return;
    this.triageRunning = true;
    try {
      await this.ensureSetup();
      const triage = this.store.meta.triageNode!;
      const threadId = this.triageThreadId();
      if (!threadId) throw new Error('分诊节点没有会话');
      const candidates = await this.candidates();
      const rulesRef = this.store.meta.rulesNode;
      const rules = rulesRef
        ? ((
            await inWorkspace(rulesRef.workspaceId, () =>
              readNode(rulesRef.canvasId, rulesRef.nodeId),
            )
          )?.content ?? '')
        : '';
      const links: Record<string, string> = {};
      for (const c of batch) links[c.id] = this.source.link(c.id);
      const text = triageTurn({
        conversations: batch,
        candidates,
        rules,
        rulesNodeId: rulesRef?.nodeId ?? null,
        links,
        now: Date.now(),
      });
      for (const c of batch) {
        c.status = 'triaging';
        this.store.put(c);
      }
      const result = await inWorkspace(triage.workspaceId, () =>
        runTurn(triage.canvasId, threadId, text),
      );
      for (const b of batch) {
        const c = this.store.get(b.id);
        if (c && !c.binding && c.status === 'triaging')
          this.setStatus(
            c,
            'error',
            result.ok
              ? '分诊没有给出决定，请手动指定节点'
              : `分诊出错：${result.error}`,
          );
      }
    } catch (err) {
      for (const b of batch) {
        const c = this.store.get(b.id);
        if (c && !c.binding)
          this.setStatus(
            c,
            'error',
            `分诊失败：${String((err as Error).message ?? err)}`,
          );
      }
    } finally {
      this.triageRunning = false;
      if (this.triageQueue.length) void this.pumpTriage();
    }
  }

  async candidates(): Promise<InboxCandidate[]> {
    const now = Date.now();
    const triage = this.store.meta.triageNode;
    const bound = new Map<string, string[]>();
    for (const c of this.store.conversations())
      if (c.binding && !ENDED.includes(c.status)) {
        const k = `${c.binding.canvasId}/${c.binding.nodeId}`;
        bound.set(k, [...(bound.get(k) ?? []), `${c.peerName ?? '?'} 的对话`]);
      }
    const nodes = (await listAllAgentNodes()).filter(
      (n) =>
        n.threadId &&
        n.nodeId !== triage?.nodeId &&
        (n.lastActivityAt > now - CANDIDATE_DAYS * 86_400_000 ||
          bound.has(`${n.canvasId}/${n.nodeId}`)),
    );
    nodes.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return nodes.slice(0, MAX_CANDIDATES).map((n) => ({
      workspaceId: n.workspaceId,
      canvasId: n.canvasId,
      nodeId: n.nodeId,
      title: n.title,
      spaceTitle: n.spaceTitle,
      lastActiveAt: n.lastActivityAt,
      summary: n.content.replace(/\s+/g, ' ').slice(0, 200),
      conversations: bound.get(`${n.canvasId}/${n.nodeId}`) ?? [],
      references: [...new Set(n.content.match(REFERENCE) ?? [])].slice(0, 8),
    }));
  }

  private async findNode(
    ref: Partial<InboxNodeRef> & { canvasId: string; nodeId: string },
  ): Promise<AgentNodeInfo> {
    const all = await listAllAgentNodes();
    const hit = all.find(
      (n) =>
        n.canvasId === ref.canvasId &&
        n.nodeId === ref.nodeId &&
        (!ref.workspaceId || n.workspaceId === ref.workspaceId),
    );
    if (!hit?.threadId)
      throw new InboxError(
        'node_not_found',
        '找不到这个 Agent 节点（或它还没有会话）',
        404,
      );
    return hit;
  }

  private bind(c: StoredConversation, binding: StoredBinding): void {
    c.binding = binding;
    c.deliveredTs = null;
    c.handoffNote = null;
    const last = lastMessageId(c);
    if (!c.pending.length && last) c.pending = [last];
    c.status = 'processing';
    c.statusNote = null;
    c.updatedAt = Date.now();
    this.store.put(c);
    this.refreshFollow();
    this.scheduleDispatch(c.id);
  }

  async route(input: {
    conversation: string;
    to?: Partial<InboxNodeRef> & { canvasId: string; nodeId: string };
    newTitle?: string;
    reason: string;
  }): Promise<InboxConversation> {
    const c = this.require(input.conversation);
    if (input.to) {
      const n = await this.findNode(input.to);
      this.bind(c, {
        workspaceId: n.workspaceId,
        canvasId: n.canvasId,
        nodeId: n.nodeId,
        threadId: n.threadId!,
        nodeTitle: n.title,
        spaceTitle: n.spaceTitle,
        created: false,
        reason: input.reason,
        boundAt: Date.now(),
      });
    } else {
      const title =
        input.newTitle ??
        `Slack：${c.peerName ?? ''} ${c.lastText.slice(0, 24)}`.trim();
      await this.ensureSetup();
      const space = this.store.meta.inboxSpace!;
      const triage = this.store.meta.triageNode;
      const node = await inWorkspace(space.workspaceId, () =>
        createAgentNode({
          canvasId: space.canvasId,
          position: LAYOUT.stack,
          profileId: this.store.settings.profileId,
          title,
          ...(triage?.canvasId === space.canvasId
            ? { parentNodeId: triage.nodeId }
            : {}),
        }),
      );
      this.bind(c, {
        workspaceId: space.workspaceId,
        canvasId: space.canvasId,
        nodeId: node.nodeId,
        threadId: node.threadId,
        nodeTitle: title,
        spaceTitle: INBOX_SPACE_TITLE,
        created: true,
        reason: input.reason,
        boundAt: Date.now(),
      });
      // Into its Frame now, not after a beat outside it.
      await this.arrange();
    }
    return this.toWire(c);
  }

  async reassign(
    id: string,
    to: InboxNodeRef | 'new' | 'triage',
  ): Promise<InboxConversation> {
    const c = this.require(id);
    if (to === 'triage') {
      c.binding = null;
      c.deliveredTs = null;
      const last = lastMessageId(c);
      c.pending = last ? [last] : [];
      c.status = 'triaging';
      c.statusNote = null;
      this.store.put(c);
      this.scheduleDispatch(id);
      return this.toWire(c);
    }
    return this.route({
      conversation: id,
      ...(to === 'new' ? {} : { to }),
      reason: '你在 Inbox 里改交给的',
    });
  }

  // ── node commands ────────────────────────────────────────────────────

  /** The conversation, if the calling thread is its node (or the triage node). */
  authorize(
    id: string,
    threadId: string | undefined,
    triage = false,
  ): StoredConversation {
    const c = this.require(id);
    if (!threadId)
      throw new InboxError(
        'thread_required',
        '请求要带 X-Huabu-Host-Thread-Id: $HUABU_THREAD_ID',
        400,
      );
    if (triage) {
      if (threadId !== this.triageThreadId())
        throw new InboxError('not_triage', '只有分诊节点能分诊', 403);
      return c;
    }
    if (c.binding?.threadId !== threadId)
      throw new InboxError('not_yours', '这个对话没有交给你', 403);
    return c;
  }

  async draft(
    c: StoredConversation,
    text: string,
    hold = false,
  ): Promise<InboxConversation> {
    const now = Date.now();
    const old = c.outgoing;
    // Full mode sends when the turn ends; no Slack draft to clean up then.
    const autoSend = c.turnMode === 'full' && !hold;
    let draftId: string | null = null;
    try {
      if (old?.draftId) await this.source.deleteDraft(old.draftId);
      if (!autoSend) draftId = await this.source.createDraft(c.id, text);
    } catch (err) {
      log.warn({ err: String(err) }, '[inbox] Slack draft not placed');
    }
    c.outgoing = {
      id: old?.id ?? randomUUID(),
      text,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
      draftInSource: draftId !== null,
      sendError: null,
      draftId,
      autoSend,
    };
    c.actedInTurn = true;
    await this.source.lookUpMentions(text).catch(() => undefined);
    if (autoSend) {
      c.statusNote = '全托管：本轮结束后直接发出';
      c.updatedAt = now;
      this.store.put(c);
    } else this.setStatus(c, 'awaiting_approval', null);
    return this.toWire(c);
  }

  async end(
    c: StoredConversation,
    status: 'no_reply' | 'closed',
    reason: string,
  ): Promise<InboxConversation> {
    if (c.outgoing?.draftId)
      await this.source.deleteDraft(c.outgoing.draftId).catch(() => undefined);
    c.outgoing = null;
    c.actedInTurn = true;
    c.pending = [];
    if (status === 'closed') c.followUntil = null;
    this.setStatus(c, status, reason || null);
    this.refreshFollow();
    return this.toWire(c);
  }

  handoff(c: StoredConversation, reason: string): InboxConversation {
    c.handoffNote = `「${c.binding?.nodeTitle ?? ''}」：${reason}`;
    c.binding = null;
    c.deliveredTs = null;
    c.actedInTurn = true;
    const last = lastMessageId(c);
    c.pending = last ? [last] : [];
    c.status = 'triaging';
    c.statusNote = `退回分诊：${reason}`;
    this.store.put(c);
    this.scheduleDispatch(c.id);
    return this.toWire(c);
  }

  async readFor(c: StoredConversation): Promise<string> {
    const text = await this.source.readConversation(c.id);
    return transcript(c, text.messages, this.source.link(c.id));
  }

  // ── user actions ─────────────────────────────────────────────────────

  /** The user approved (and maybe edited) the outgoing message. */
  async send(id: string, text: string): Promise<InboxConversation> {
    const c = this.require(id);
    if (!c.outgoing) throw new InboxError('no_outgoing', '没有待发消息', 409);
    return this.sendOutgoing(c, text, false);
  }

  /** Post the outgoing message as me; `auto` when full mode sends it. */
  private async sendOutgoing(
    c: StoredConversation,
    text: string,
    auto: boolean,
  ): Promise<InboxConversation> {
    const outgoing = c.outgoing;
    if (!outgoing) throw new InboxError('no_outgoing', '没有待发消息', 409);
    const sign = this.store.settings.signReplies
      ? auto
        ? 'auto'
        : 'approved'
      : null;
    let ts: string;
    try {
      ts = await this.source.send(c.id, text, sign);
    } catch (err) {
      outgoing.sendError = String((err as Error).message ?? err);
      if (auto)
        // Not sent: it waits for me like any draft.
        this.setStatus(
          c,
          'awaiting_approval',
          `全托管自动发送失败：${outgoing.sendError}`,
        );
      else this.store.put(c);
      throw new InboxError(
        'send_failed',
        `发送失败：${outgoing.sendError}`,
        502,
      );
    }
    this.sentTs.add(ts);
    this.store.markSeen(`slack:${c.channelId}:${ts}`);
    if (outgoing.draftId)
      await this.source.deleteDraft(outgoing.draftId).catch(() => undefined);
    const now = Date.now();
    const sent: InboxMessage = {
      id: `slack:${c.channelId}:${ts}`,
      ts,
      userId: this.source.myUserId,
      userName: null,
      text,
      mine: true,
      ...(auto ? { auto: true } : {}),
      at: now,
      files: [],
    };
    // Slack's echo of this message can beat the send's own response.
    const echoed = c.messages.findIndex((m) => m.id === sent.id);
    if (echoed >= 0) c.messages[echoed] = sent;
    else c.messages.push(sent);
    c.outgoing = null;
    c.lastAt = now;
    c.lastText = text;
    c.followUntil = now + this.store.settings.followDays * 86_400_000;
    this.setStatus(c, 'following', auto ? '全托管已代你回复' : null);
    this.refreshFollow();
    if (auto && this.store.settings.notify.autoSent)
      notifyDesktop(
        `Inbox · 全托管已代你回复 ${c.peerName ?? ''}`.trim(),
        text.slice(0, 200),
      );
    return this.toWire(c);
  }

  async discard(id: string): Promise<InboxConversation> {
    const c = this.require(id);
    if (c.outgoing?.draftId)
      await this.source.deleteDraft(c.outgoing.draftId).catch(() => undefined);
    c.outgoing = null;
    this.setStatus(c, 'following', '草稿没有发出');
    return this.toWire(c);
  }

  async close(id: string): Promise<InboxConversation> {
    return this.end(this.require(id), 'closed', '');
  }

  private require(id: string): StoredConversation {
    const c = this.store.get(id);
    if (!c) throw new InboxError('not_found', '没有这个对话', 404);
    return c;
  }
}
