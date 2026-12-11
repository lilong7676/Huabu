// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * The Inbox's only door into Huabu itself: Workspaces, Spaces, nodes and
 * Agent turns, through the services the RFS routes use. Everything runs
 * server-side with no request, as the Task run launcher does.
 */

import {
  createId,
  type CanvasCommand,
  type CanvasNodeId,
  type Point,
} from '@huabu/shared';

import { getLogger } from '../../utils/logger.js';
import { getAgentDefaults } from '../agent/agent-defaults.js';
import { agentNodeService } from '../agent/agent-node.service.js';
import { agentThreadService } from '../agent/agent-thread.service.js';
import { conversationTitleService } from '../agent/conversation-title.service.js';
import { executeOnServer } from '../canvas/canvas-executor.js';
import {
  createSpace,
  getStructuredStore,
  getWorkspaceRepository,
  isWorldCanvasId,
  openWorkspace,
  space,
} from '../storage/index.js';
import { runInWorkspace } from '../workspace/context.js';
import { getWorkspaceHandle } from '../workspace.js';

import type { ChatEnvelope } from '../agent/conversation/envelope.js';
import type { CanvasNode } from '@huabu/shared/canvas-engine';

const log = getLogger('inbox');

export interface WorkspaceRef {
  workspaceId: string;
  name: string;
}

export interface AgentNodeInfo {
  workspaceId: string;
  canvasId: string;
  spaceTitle: string;
  nodeId: string;
  threadId: string | null;
  title: string;
  content: string;
  lastActivityAt: number;
  status: 'idle' | 'running' | 'done' | 'error';
}

export function activeWorkspace(): WorkspaceRef | null {
  const h = getWorkspaceHandle();
  return h ? { workspaceId: h.workspaceId, name: h.name } : null;
}

/** Run `fn` inside a Workspace (the active one runs as is). */
export async function inWorkspace<T>(
  workspaceId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const active = getWorkspaceHandle();
  if (active?.workspaceId === workspaceId) return fn();
  const handle = await getWorkspaceRepository().get(workspaceId);
  if (!handle) throw new Error(`Workspace ${workspaceId} is not available`);
  const scope = await openWorkspace(handle);
  return runInWorkspace(scope, fn);
}

export async function listWorkspaces(): Promise<WorkspaceRef[]> {
  const all = await getWorkspaceRepository().list();
  return all.map((h) => ({ workspaceId: h.workspaceId, name: h.name }));
}

export async function spaceTitle(canvasId: string): Promise<string | null> {
  const all = await getStructuredStore().spaces().list();
  return all.find((s) => s.canvasId === canvasId)?.title ?? null;
}

export async function spaceExists(canvasId: string): Promise<boolean> {
  return (await space(canvasId).read()) !== null;
}

export async function createInboxSpace(title: string): Promise<string> {
  const canvasId = createId('canvas');
  const result = await createSpace(canvasId, title);
  if (!result.ok) throw new Error(`Could not create Space "${title}"`);
  return canvasId;
}

function labelOf(node: CanvasNode): string {
  const data = node.data as { label?: unknown };
  return typeof data.label === 'string' ? data.label : '';
}

export async function readNode(
  canvasId: string,
  nodeId: string,
): Promise<{
  type: string;
  label: string;
  content: string;
  data: Record<string, unknown>;
} | null> {
  const canvas = await space(canvasId).read();
  const node = (canvas?.state.nodes as CanvasNode[] | undefined)?.find(
    (n) => n.id === nodeId,
  );
  if (!node) return null;
  const data = node.data as unknown as Record<string, unknown>;
  return {
    type: node.type ?? '',
    label: labelOf(node),
    content: typeof data.content === 'string' ? data.content : '',
    data,
  };
}

/** An Agent node's title lives on its conversation, not on the node. */
async function nodeTitle(
  canvasId: string,
  threadId: string | undefined,
  node: CanvasNode,
): Promise<string> {
  if (threadId) {
    try {
      const { title } = await conversationTitleService.get(canvasId, threadId);
      if (title) return title;
    } catch (err) {
      log.warn({ err: String(err) }, '[inbox] could not read a node title');
    }
  }
  return labelOf(node);
}

/** Agent (question) nodes of one Space, in the current Workspace scope. */
export async function listAgentNodes(
  workspaceId: string,
  canvasId: string,
  title: string,
): Promise<AgentNodeInfo[]> {
  const canvas = await space(canvasId).read();
  if (!canvas) return [];
  const out: AgentNodeInfo[] = [];
  for (const node of canvas.state.nodes as CanvasNode[]) {
    if (node.type !== 'question') continue;
    const data = node.data as unknown as {
      threadId?: string;
      content?: string;
      lastActivityAt?: number;
      status?: AgentNodeInfo['status'];
    };
    out.push({
      workspaceId,
      canvasId,
      spaceTitle: title,
      nodeId: node.id,
      threadId: data.threadId ?? null,
      title: await nodeTitle(canvasId, data.threadId, node),
      content: data.content ?? '',
      lastActivityAt: data.lastActivityAt ?? 0,
      status: data.status ?? 'idle',
    });
  }
  return out;
}

/** Agent nodes across every Workspace and Space. */
export async function listAllAgentNodes(): Promise<AgentNodeInfo[]> {
  const out: AgentNodeInfo[] = [];
  for (const ws of await listWorkspaces()) {
    try {
      await inWorkspace(ws.workspaceId, async () => {
        const spaces = await getStructuredStore().spaces().list();
        for (const s of spaces) {
          if (isWorldCanvasId(s.canvasId)) continue;
          out.push(
            ...(await listAgentNodes(
              ws.workspaceId,
              s.canvasId,
              s.title ?? '',
            )),
          );
        }
      });
    } catch (err) {
      log.warn(
        { err: String(err), workspaceId: ws.workspaceId },
        '[inbox] could not list a Workspace',
      );
    }
  }
  return out;
}

export async function execute(
  canvasId: string,
  commands: CanvasCommand[],
): Promise<Array<{ nodeId: string }>> {
  const result = await executeOnServer({
    canvasId,
    commands,
    originator: { source: 'system' },
  });
  // A command that finds nothing to change is not a failure.
  const failed = result.results.find((r) => !r.applied && r.reason !== 'no-op');
  if (failed)
    throw new Error(`Canvas command rejected: ${failed.reason ?? 'unknown'}`);
  return result.results.flatMap((r) =>
    (r.nodes ?? []).map((n) => ({ nodeId: n.nodeId as string })),
  );
}

export interface SpaceGraph {
  /** Every node of the Space, with the Frame it sits in. */
  parents: Map<string, string | null>;
  edges: Array<{ source: string; target: string }>;
}

export async function spaceGraph(canvasId: string): Promise<SpaceGraph> {
  const canvas = await space(canvasId).read();
  const parents = new Map<string, string | null>();
  for (const n of (canvas?.state.nodes ?? []) as CanvasNode[])
    parents.set(n.id, n.parentId ?? null);
  const edges = ((canvas?.state.edges ?? []) as CanvasEdgeLike[]).map((e) => ({
    source: e.source,
    target: e.target,
  }));
  return { parents, edges };
}

interface CanvasEdgeLike {
  source: string;
  target: string;
}

/**
 * Create an Agent node. With `parentNodeId` (an Agent node of the same Space)
 * Huabu connects the two, as it does for a session one node delegates.
 */
export async function createAgentNode(input: {
  canvasId: string;
  position: Point;
  profileId: string | null;
  title: string;
  parentNodeId?: string;
}): Promise<{ nodeId: string; threadId: string }> {
  const profileId =
    input.profileId ?? (await getAgentDefaults()).profileId ?? undefined;
  const created = await agentNodeService.create({
    canvasId: input.canvasId,
    position: input.position,
    ...(profileId ? { profileId } : {}),
    ...(input.parentNodeId
      ? {
          anchor: {
            kind: 'delegated' as const,
            parentAgentNodeId: input.parentNodeId as CanvasNodeId,
          },
        }
      : {}),
  });
  try {
    await conversationTitleService.setUserTitle(
      input.canvasId,
      created.threadId,
      input.title,
    );
  } catch (err) {
    log.warn({ err: String(err) }, '[inbox] could not title a node');
  }
  return { nodeId: created.nodeId, threadId: created.threadId };
}

export function isThreadActive(canvasId: string, threadId: string): boolean {
  return agentThreadService.isActive(threadId, canvasId);
}

function envelope(text: string): ChatEnvelope {
  return {
    user: { text, attachments: [] },
    skills: { invokedIds: [], resolved: [] },
    focus: {
      selection: {
        refs: [],
        selectedIds: [],
        imageAttachments: [],
        snapshotAttachments: [],
      },
    },
  };
}

export interface TurnResult {
  ok: boolean;
  error: string | null;
}

/**
 * Submit one turn as the person and resolve when it ends. Waits while the
 * thread is busy with another turn (the user's own, or an earlier one).
 */
export async function runTurn(
  canvasId: string,
  threadId: string,
  text: string,
  onStarted?: () => void,
): Promise<TurnResult> {
  for (let i = 0; agentThreadService.isActive(threadId, canvasId); i++) {
    if (i > 2400) return { ok: false, error: 'node stayed busy for 2 hours' };
    await new Promise((r) => setTimeout(r, 3000));
  }
  const invocation = await agentThreadService.invoke({
    threadId,
    canvasId,
    content: text,
    mode: 'operate',
    envelope: envelope(text),
    logger: log,
  });
  onStarted?.();
  let error: string | null = null;
  try {
    for await (const ev of invocation.events) {
      const e = ev as { type?: string; message?: unknown; error?: unknown };
      if (e.type === 'error')
        error = String(e.message ?? e.error ?? 'turn failed');
    }
  } catch (err) {
    error = String((err as Error)?.message ?? err);
  }
  return { ok: error === null, error };
}
