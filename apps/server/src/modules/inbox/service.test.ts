// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IncomingMessage, SourceSink } from './slack/source.js';

const h = vi.hoisted(() => ({
  sink: null as SourceSink | null,
  runTurn: vi.fn(),
  notify: vi.fn(),
  send: vi.fn(async () => '1700000100.000100'),
  createDraft: vi.fn(async () => 'Dr01'),
  deleteDraft: vi.fn(async () => undefined),
  created: [] as string[],
  createArgs: [] as Array<Record<string, unknown>>,
  parents: new Map<string, string | null>(),
  frames: new Map<string, Record<string, unknown>>(),
  edges: new Set<string>(),
  geometry: [] as Array<{ nodeId: string; position: { x: number; y: number } }>,
  failRename: false,
}));

vi.mock('./desktop.js', () => ({
  hasDesktopHost: () => true,
  notifyDesktop: h.notify,
  requestDesktopSlackLogin: vi.fn(),
  slackCredentials: { read: async () => null, clear: async () => undefined },
}));

vi.mock('./slack/source.js', () => ({
  SlackSource: class {
    myUserId = 'UME';
    constructor(_store: unknown, _creds: unknown, sink: SourceSink) {
      h.sink = sink;
    }
    start = async () => undefined;
    stop = () => undefined;
    follow = () => undefined;
    status = () => ({
      state: 'realtime',
      detail: null,
      since: 0,
      lastCatchUp: null,
    });
    link = (key: string) => `https://example.slack.com/archives/${key}`;
    createDraft = h.createDraft;
    deleteDraft = h.deleteDraft;
    lookUpMentions = async () => undefined;
    mentionNames = (text: string) =>
      text.includes('<@U1>') ? { U1: 'Jane Jian' } : {};
    send = h.send;
    readConversation = async () => ({ messages: [] });
  },
}));

vi.mock('./draft-script.js', () => ({
  installDraftScript: async () => undefined,
  draftCommand: (c: string) => `huabu-inbox-draft ${c}`,
}));

vi.mock('./huabu.js', () => ({
  activeWorkspace: () => ({ workspaceId: 'ws1', name: 'Work' }),
  inWorkspace: (_ws: string, fn: () => unknown) => fn(),
  createInboxSpace: async () => 'canvas-inbox',
  spaceExists: async () => true,
  readNode: async (_canvasId: string, nodeId: string) =>
    h.created.includes(nodeId)
      ? { type: 'note', label: '', content: 'RULE-TEXT', data: {} }
      : null,
  createAgentNode: async (args: { title: string; parentNodeId?: string }) => {
    h.createArgs.push(args);
    h.created.push(`node:${args.title}`);
    if (args.parentNodeId)
      h.edges.add(`${args.parentNodeId}>node:${args.title}`);
    return { nodeId: `node:${args.title}`, threadId: `thread:${args.title}` };
  },
  execute: async (
    _canvasId: string,
    commands: Array<{
      type: string;
      nodes?: Array<{
        nodeType: string;
        parentId?: string;
        data?: Record<string, unknown>;
      }>;
      nodeIds?: string[];
      parentId?: string | null;
      edges?: Array<{ source: string; target: string }>;
      items?: Array<{ nodeId: string; position: { x: number; y: number } }>;
    }>,
  ) => {
    const out: Array<{ nodeId: string }> = [];
    if (h.failRename && commands[0]?.type === 'MERGE_NODE_DATA')
      throw new Error('name conflicts');
    for (const cmd of commands) {
      if (cmd.type === 'SET_NODE_PARENT')
        for (const id of cmd.nodeIds ?? []) h.parents.set(id, cmd.parentId!);
      if (cmd.type === 'SET_NODE_GEOMETRY')
        h.geometry.push(...(cmd.items ?? []));
      for (const e of cmd.edges ?? [])
        h.edges[cmd.type === 'CONNECT_NODES' ? 'add' : 'delete'](
          `${e.source}>${e.target}`,
        );
      for (const n of cmd.nodes ?? []) {
        const id = `${n.nodeType}-${h.created.length + 1}`;
        h.created.push(id);
        if (n.parentId) h.parents.set(id, n.parentId);
        if (n.nodeType === 'frame') h.frames.set(id, n.data ?? {});
        out.push({ nodeId: id });
      }
    }
    return out;
  },
  spaceGraph: async () => ({
    parents: new Map(h.created.map((id) => [id, h.parents.get(id) ?? null])),
    edges: [...h.edges].map((e) => {
      const [source, target] = e.split('>');
      return { source, target };
    }),
  }),
  listAllAgentNodes: async () => [
    {
      workspaceId: 'ws1',
      canvasId: 'canvas-work',
      spaceTitle: '工作',
      nodeId: 'n-coupon',
      threadId: 't-coupon',
      title: '优惠券接口超时',
      content: '排查 ABC-12 的超时 https://example.com/x',
      lastActivityAt: Date.now(),
      status: 'idle',
    },
  ],
  runTurn: (...args: unknown[]) => h.runTurn(...args),
}));

const { InboxService } = await import('./service.js');

function incoming(over: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    conversationKey: 'slack:C1:1700000000.000100',
    itemId: `slack:C1:${over.ts ?? '1700000000.000100'}`,
    channel: 'C1',
    channelName: 'dev',
    isDm: false,
    threadTs: '1700000000.000100',
    ts: '1700000000.000100',
    userId: 'UMAYA',
    userName: 'Maya',
    text: '<@UME> 优惠券接口又超时了',
    files: [],
    kind: 'mention',
    ...over,
  };
}

describe('InboxService', () => {
  let dir: string;
  let inbox: InstanceType<typeof InboxService>;

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    dir = mkdtempSync(join(tmpdir(), 'inbox-test-'));
    process.env.HUABU_DATA_DIR = dir;
    h.created.length = 0;
    h.createArgs.length = 0;
    h.parents.clear();
    h.frames.clear();
    h.edges.clear();
    h.geometry.length = 0;
    h.failRename = false;
    h.runTurn.mockReset();
    h.notify.mockReset();
    h.send.mockClear();
    h.createDraft.mockClear();
    h.deleteDraft.mockClear();
    inbox = new InboxService();
    await inbox.start();
  });

  afterEach(() => {
    inbox.stop();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('triages a new conversation, hands it to an existing node and sends the approved draft', async () => {
    const id = 'slack:C1:1700000000.000100';
    h.runTurn.mockImplementation(
      async (_canvasId: string, threadId: string, text: string) => {
        if (threadId === 'thread:Inbox 分诊') {
          expect(text).toContain('优惠券接口又超时了');
          expect(text).toContain('「优惠券接口超时」');
          expect(text).toContain('ABC-12');
          expect(text).toContain('RULE-TEXT');
          inbox.authorize(id, threadId, true);
          await inbox.route({
            conversation: id,
            to: {
              workspaceId: 'ws1',
              canvasId: 'canvas-work',
              nodeId: 'n-coupon',
            },
            reason: '同一个超时问题',
          });
          return { ok: true, error: null };
        }
        expect(threadId).toBe('t-coupon');
        expect(text).toContain('交给你处理');
        await inbox.draft(
          inbox.authorize(id, threadId),
          '<@U1> 已经在查了，稍等',
        );
        return { ok: true, error: null };
      },
    );

    h.sink!.onMessage(incoming());
    expect(inbox.list()[0]?.status).toBe('triaging');
    await vi.advanceTimersByTimeAsync(1100); // merge window → triage
    await vi.advanceTimersByTimeAsync(1100); // bound → deliver

    const c = inbox.list()[0]!;
    expect(c.binding?.nodeTitle).toBe('优惠券接口超时');
    expect(c.binding?.reason).toBe('同一个超时问题');
    expect(c.status).toBe('awaiting_approval');
    expect(c.outgoing?.text).toBe('<@U1> 已经在查了，稍等');
    // The names the page shows the draft's mentions as.
    expect(c.outgoing?.mentions).toEqual({ U1: 'Jane Jian' });
    expect(c.outgoing?.draftInSource).toBe(true);
    expect(inbox.needsMe()).toBe(1);
    expect(h.notify).toHaveBeenCalledWith(
      expect.stringContaining('等你批准'),
      '<@U1> 已经在查了，稍等',
    );

    const sent = await inbox.send(id, '已经在查了，稍等一下');
    expect(h.send).toHaveBeenCalledWith(id, '已经在查了，稍等一下', 'approved');
    expect(h.deleteDraft).toHaveBeenCalledWith('Dr01');
    expect(sent.status).toBe('following');
    expect(sent.outgoing).toBeNull();
    // My own message comes back over the socket: not a second copy.
    h.sink!.onMine(id, '1700000100.000100', '已经在查了，稍等一下');
    expect(inbox.detail(id).messages.filter((m) => m.mine)).toHaveLength(1);
  });

  it('creates a node when triage says so and marks a turn without a decision as a question', async () => {
    const id = 'slack:C1:1700000000.000100';
    h.runTurn.mockImplementation(
      async (_canvasId: string, threadId: string) => {
        if (threadId === 'thread:Inbox 分诊') {
          await inbox.route({
            conversation: id,
            newTitle: 'Slack：Maya 新问题',
            reason: '没有相关节点',
          });
        }
        return { ok: true, error: null };
      },
    );
    h.sink!.onMessage(incoming());
    await vi.advanceTimersByTimeAsync(1100);
    await vi.advanceTimersByTimeAsync(1100);
    const c = inbox.list()[0]!;
    expect(c.binding?.created).toBe(true);
    expect(c.binding?.nodeTitle).toBe('Slack：Maya 新问题');
    expect(c.status).toBe('awaiting_answer');
    // Connected to the triage node, as a delegated session is.
    expect(h.createArgs.at(-1)).toMatchObject({
      title: 'Slack：Maya 新问题',
      parentNodeId: 'node:Inbox 分诊',
    });
  });

  it('still creates nodes when a Frame cannot get its name back', async () => {
    h.failRename = true;
    const id = 'slack:C1:1700000000.000100';
    h.runTurn.mockImplementation(async (_c: string, threadId: string) => {
      if (threadId === 'thread:Inbox 分诊')
        await inbox.route({ conversation: id, newTitle: '新的', reason: 'r' });
      return { ok: true, error: null };
    });
    h.sink!.onMessage(incoming());
    await vi.advanceTimersByTimeAsync(1100);
    expect(inbox.list()[0]?.binding?.nodeTitle).toBe('新的');
  });

  it('keeps each node it created in the Frame its conversations call for', async () => {
    const id = 'slack:C1:1700000000.000100';
    const node = 'node:Slack：Maya 新问题';
    let routed = false;
    h.runTurn.mockImplementation(
      async (_canvasId: string, threadId: string) => {
        if (threadId === 'thread:Inbox 分诊') {
          await inbox.route({
            conversation: id,
            newTitle: 'Slack：Maya 新问题',
            reason: '没有相关节点',
          });
          routed = true;
          // Straight into 进行中, before its first turn.
          expect(frameOf(node)).toBe('进行中');
        } else {
          await inbox.draft(inbox.authorize(id, threadId), '在看了');
        }
        return { ok: true, error: null };
      },
    );
    const frameOf = (nodeId: string) =>
      h.frames.get(h.parents.get(nodeId) ?? '')?.label;
    h.sink!.onMessage(incoming());
    await vi.advanceTimersByTimeAsync(1100);
    await vi.advanceTimersByTimeAsync(1100);
    expect(routed).toBe(true);
    expect([...h.frames.values()]).toEqual(
      ['对话', '待你处理', '进行中', '已结束'].map((label) =>
        expect.objectContaining({ label, layoutMode: 'column' }),
      ),
    );
    // The status Frames are stacked in the one column Frame.
    const [stack, ...status] = [...h.frames.keys()];
    expect(status.map((id) => h.parents.get(id))).toEqual([
      stack,
      stack,
      stack,
    ]);
    const linked = () => h.edges.has(`node:Inbox 分诊>${node}`);
    expect(linked()).toBe(true);
    expect(inbox.list()[0]?.status).toBe('awaiting_approval');
    await vi.advanceTimersByTimeAsync(600);
    expect(frameOf(node)).toBe('待你处理');

    // Moved out by hand: left there while its Frame stays the same.
    h.parents.set(node, null);
    await inbox.send(id, '在看了');
    await vi.advanceTimersByTimeAsync(600);
    expect(frameOf(node)).toBe('进行中');
    h.parents.set(node, null);
    h.sink!.onMine(id, '1700000100.000100', '在看了');
    await vi.advanceTimersByTimeAsync(600);
    expect(h.parents.get(node)).toBeNull();

    await inbox.close(id);
    await vi.advanceTimersByTimeAsync(600);
    expect(frameOf(node)).toBe('已结束');
    // Ended: no longer linked to the triage node.
    expect(linked()).toBe(false);

    // Tidy puts back what was moved by hand, and the layout.
    h.parents.set(node, null);
    h.geometry.length = 0;
    await inbox.tidy();
    expect(frameOf(node)).toBe('已结束');
    expect(linked()).toBe(false);
    expect(h.geometry).toEqual(
      expect.arrayContaining([
        { nodeId: 'node:Inbox 分诊', position: { x: 0, y: 0 } },
        { nodeId: stack, position: { x: 600, y: 0 } },
      ]),
    );
  });

  it('marks the conversation as an error when triage gives no decision', async () => {
    h.runTurn.mockResolvedValue({ ok: true, error: null });
    h.sink!.onMessage(incoming());
    await vi.advanceTimersByTimeAsync(1100);
    expect(inbox.list()[0]?.status).toBe('error');
  });

  it('merges a burst into one turn and only lets the bound node act', async () => {
    const id = 'slack:C1:1700000000.000100';
    h.runTurn.mockImplementation(async (_c: string, threadId: string) => {
      if (threadId === 'thread:Inbox 分诊')
        await inbox.route({ conversation: id, newTitle: 'n', reason: 'r' });
      return { ok: true, error: null };
    });
    h.sink!.onMessage(incoming());
    h.sink!.onMessage(incoming({ ts: '1700000001.000100', text: '还有一个' }));
    h.sink!.onMessage(incoming({ ts: '1700000001.000100', text: '还有一个' })); // duplicate
    await vi.advanceTimersByTimeAsync(1100);
    await vi.advanceTimersByTimeAsync(1100);
    expect(h.runTurn).toHaveBeenCalledTimes(2); // one triage turn, one node turn
    expect(inbox.detail(id).messages).toHaveLength(2);
    expect(() => inbox.authorize(id, 'thread:other')).toThrow(/没有交给你/);
    expect(() => inbox.authorize(id, 'thread:n', true)).toThrow(/分诊/);
  });

  it('drops the pending draft when I answer in Slack myself', async () => {
    const id = 'slack:C1:1700000000.000100';
    h.runTurn.mockImplementation(async (_c: string, threadId: string) => {
      if (threadId === 'thread:Inbox 分诊')
        await inbox.route({ conversation: id, newTitle: 'n', reason: 'r' });
      else await inbox.draft(inbox.authorize(id, threadId), '草稿');
      return { ok: true, error: null };
    });
    h.sink!.onMessage(incoming());
    await vi.advanceTimersByTimeAsync(1100);
    await vi.advanceTimersByTimeAsync(1100);
    expect(inbox.list()[0]?.status).toBe('awaiting_approval');
    h.sink!.onMine(id, '1700000050.000100', '我自己回了');
    const c = inbox.list()[0]!;
    expect(c.status).toBe('following');
    expect(c.outgoing).toBeNull();
    expect(h.deleteDraft).toHaveBeenCalledWith('Dr01');
  });

  describe('full mode', () => {
    const id = 'slack:C1:1700000000.000100';
    /** Route to a new node; the node turn runs `nodeTurn`. */
    function routeThen(
      nodeTurn: (threadId: string, text: string) => Promise<void>,
      ok = true,
    ) {
      h.runTurn.mockImplementation(
        async (_c: string, threadId: string, text: string) => {
          if (threadId === 'thread:Inbox 分诊')
            await inbox.route({ conversation: id, newTitle: 'n', reason: 'r' });
          else await nodeTurn(threadId, text);
          return ok ? { ok: true, error: null } : { ok: false, error: 'boom' };
        },
      );
    }
    async function arrive() {
      h.sink!.onMessage(incoming());
      await vi.advanceTimersByTimeAsync(1100);
      await vi.advanceTimersByTimeAsync(1100);
    }

    it('sends the draft of a full-mode turn when the turn ends, signed as auto', async () => {
      inbox.store.setSettings({ ...inbox.settings, mode: 'full' });
      // Slack's echo of the reply arrives before the send returns.
      h.send.mockImplementationOnce(async () => {
        h.sink!.onMine(id, '1700000100.000100', '好的，已修');
        return '1700000100.000100';
      });
      routeThen(async (threadId, text) => {
        expect(text).toContain('全托管');
        const c = await inbox.draft(
          inbox.authorize(id, threadId),
          '好的，已修',
        );
        expect(c.status).toBe('processing'); // not sent mid-turn
        expect(h.send).not.toHaveBeenCalled();
      });
      await arrive();
      expect(h.send).toHaveBeenCalledWith(id, '好的，已修', 'auto');
      expect(inbox.detail(id).messages.filter((m) => m.mine)).toHaveLength(1);
      expect(h.createDraft).not.toHaveBeenCalled();
      const d = inbox.detail(id);
      expect(d.status).toBe('following');
      expect(d.messages.at(-1)).toMatchObject({ mine: true, auto: true });
      expect(h.notify).toHaveBeenCalledWith(
        expect.stringContaining('全托管已代你回复'),
        '好的，已修',
      );
    });

    it('waits for approval when the node holds the draft or the turn fails', async () => {
      inbox.store.setSettings({ ...inbox.settings, mode: 'full' });
      routeThen(async (threadId) => {
        await inbox.draft(inbox.authorize(id, threadId), '要你确认', true);
      });
      await arrive();
      expect(h.send).not.toHaveBeenCalled();
      expect(inbox.list()[0]?.status).toBe('awaiting_approval');
    });

    it('holds a full-mode reply that looks like a credential', async () => {
      inbox.store.setSettings({ ...inbox.settings, mode: 'full' });
      routeThen(async (threadId) => {
        await inbox.draft(
          inbox.authorize(id, threadId),
          'token 在这：xoxc-1234567890-abcdef',
        );
      });
      await arrive();
      expect(h.send).not.toHaveBeenCalled();
      expect(inbox.list()[0]).toMatchObject({
        status: 'awaiting_approval',
        statusNote: expect.stringContaining('凭证'),
      });
    });

    it('does not send when the full-mode turn fails', async () => {
      inbox.store.setSettings({ ...inbox.settings, mode: 'full' });
      routeThen(async (threadId) => {
        await inbox.draft(inbox.authorize(id, threadId), '半截');
      }, false);
      await arrive();
      expect(h.send).not.toHaveBeenCalled();
      expect(inbox.list()[0]?.status).toBe('error');
    });

    it('keeps the mode a turn started with, and lets a conversation override its node', async () => {
      routeThen(async (threadId) => {
        // Switching to full mid-turn does not send this semi draft unseen.
        inbox.store.setSettings({ ...inbox.settings, mode: 'full' });
        await inbox.draft(inbox.authorize(id, threadId), '草稿');
      });
      await arrive();
      expect(h.send).not.toHaveBeenCalled();
      expect(inbox.list()[0]?.status).toBe('awaiting_approval');
      expect(inbox.list()[0]?.effectiveMode).toBe('full');

      const node = inbox.setNodeMode(id, 'semi');
      expect(node).toMatchObject({
        nodeMode: 'semi',
        effectiveMode: 'semi',
        modeSource: 'node',
      });
      const conv = inbox.setConversationMode(id, 'full');
      expect(conv).toMatchObject({
        mode: 'full',
        effectiveMode: 'full',
        modeSource: 'conversation',
      });
      expect(inbox.setConversationMode(id, null).modeSource).toBe('node');
    });
  });
});
