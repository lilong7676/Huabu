// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * Inbox plugin: `/api/inbox/*` for the Inbox page and for Agent nodes
 * (reachback token + `X-Huabu-Host-Thread-Id`), and the background service
 * that listens to Slack. Registered by apps/server/src/app.ts.
 */

import {
  inboxAgentDraftRequestSchema,
  inboxAgentFileRequestSchema,
  inboxAgentReasonRequestSchema,
  inboxAgentRouteRequestSchema,
  inboxModeRequestSchema,
  inboxReassignRequestSchema,
  inboxSendRequestSchema,
  inboxSettingsSchema,
} from '@huabu/shared/inbox';

import { skillText } from './prompts.js';
import { InboxError, InboxService } from './service.js';
import { getLogger } from '../../utils/logger.js';
import { arrivedWithAgentCredential } from '../identity/request.js';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const log = getLogger('inbox');

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof InboxError)
    return reply.code(err.status).send({ code: err.code, error: err.message });
  log.error({ err: String(err) }, '[inbox] request failed');
  return reply.code(500).send({
    code: 'inbox_failed',
    error: String((err as Error)?.message ?? err),
  });
}

function invalid(reply: FastifyReply, message: string) {
  return reply.code(400).send({ code: 'validation_failed', error: message });
}

function threadOf(request: FastifyRequest): string | undefined {
  const h = request.headers['x-huabu-host-thread-id'];
  return typeof h === 'string' && h.trim() ? h.trim() : undefined;
}

type IdParams = { Params: { id: string } };

/** Routes an Agent node may call; every other route is the user's page. */
export function isAgentPath(path: string): boolean {
  return path === '/skill' || path.startsWith('/agent/');
}

export default async function inboxRoutes(app: FastifyInstance) {
  const inbox = new InboxService();

  // An agent's credential (the machine token included) never acts as the
  // user: it cannot send, approve, switch to full mode or change settings.
  app.addHook('preHandler', async (request, reply) => {
    const route = request.routeOptions.url ?? request.url.split('?')[0]!;
    if (
      arrivedWithAgentCredential(request) &&
      !isAgentPath(route.slice(app.prefix.length))
    )
      return reply.code(403).send({
        code: 'agent_forbidden',
        error: '这个操作只能由用户在 Inbox 页面里做',
      });
  });

  app.addHook('onReady', async () => {
    const start = async (attempt: number): Promise<void> => {
      try {
        await inbox.start();
      } catch (err) {
        log.warn({ err: String(err), attempt }, '[inbox] start failed');
        if (attempt < 5)
          setTimeout(() => void start(attempt + 1), 2000 * attempt);
      }
    };
    void start(1);
  });
  app.addHook('onClose', async () => inbox.stop());

  // ── Inbox page ───────────────────────────────────────────────────────

  app.get('/', async () => ({
    status: inbox.status(),
    conversations: inbox.list(),
  }));

  app.get('/summary', async () => ({
    needsMe: inbox.needsMe(),
    state: inbox.status().slack.state,
  }));

  app.get<IdParams>('/conversations/:id', async (request, reply) => {
    try {
      return inbox.detail(request.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<IdParams>('/conversations/:id/send', async (request, reply) => {
    const body = inboxSendRequestSchema.safeParse(request.body);
    if (!body.success) return invalid(reply, '消息不能为空');
    try {
      return await inbox.send(request.params.id, body.data.text);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<IdParams>('/conversations/:id/discard', async (request, reply) => {
    try {
      return await inbox.discard(request.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<IdParams>('/conversations/:id/reassign', async (request, reply) => {
    const body = inboxReassignRequestSchema.safeParse(request.body);
    if (!body.success) return invalid(reply, '要指定交给谁');
    try {
      return await inbox.reassign(request.params.id, body.data.to);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<IdParams>('/conversations/:id/close', async (request, reply) => {
    try {
      return await inbox.close(request.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<IdParams>('/conversations/:id/mode', async (request, reply) => {
    const body = inboxModeRequestSchema.safeParse(request.body);
    if (!body.success) return invalid(reply, 'mode 只能是 semi、full 或 null');
    try {
      return inbox.setConversationMode(request.params.id, body.data.mode);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<IdParams>('/conversations/:id/node-mode', async (request, reply) => {
    const body = inboxModeRequestSchema.safeParse(request.body);
    if (!body.success) return invalid(reply, 'mode 只能是 semi、full 或 null');
    try {
      return inbox.setNodeMode(request.params.id, body.data.mode);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/candidates', async (_request, reply) => {
    try {
      return await inbox.candidates();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/settings', async () => inbox.settings);

  app.put('/settings', async (request, reply) => {
    const body = inboxSettingsSchema.safeParse(request.body);
    if (!body.success) return invalid(reply, '设置不合法');
    try {
      return await inbox.updateSettings(body.data);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/slack/sign-in', async (_request, reply) => {
    try {
      inbox.signIn();
      return reply.code(202).send({ started: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/slack/sign-out', async (_request, reply) => {
    await inbox.signOut();
    return reply.code(204).send();
  });

  app.post('/tidy', async (_request, reply) => {
    try {
      await inbox.tidy();
      return reply.code(204).send();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/slack/catch-up', async (_request, reply) => {
    await inbox.source.catchUp();
    return reply.code(204).send();
  });

  // ── Agent nodes ──────────────────────────────────────────────────────

  app.get('/skill', async (_request, reply) =>
    reply.type('text/markdown; charset=utf-8').send(skillText()),
  );

  app.get('/agent/candidates', async (request, reply) => {
    if (!threadOf(request))
      return invalid(reply, '缺少 X-Huabu-Host-Thread-Id');
    try {
      return await inbox.candidates();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/agent/route', async (request, reply) => {
    const body = inboxAgentRouteRequestSchema.safeParse(request.body);
    if (!body.success)
      return invalid(
        reply,
        'JSON 要有 conversation、reason，以及 to 或 newTitle',
      );
    if (!body.data.to && !body.data.newTitle)
      return invalid(
        reply,
        '要么给 to（交给已有节点），要么给 newTitle（新建）',
      );
    try {
      inbox.authorize(body.data.conversation, threadOf(request), true);
      return await inbox.route({
        conversation: body.data.conversation,
        ...(body.data.to ? { to: body.data.to } : {}),
        ...(body.data.newTitle ? { newTitle: body.data.newTitle } : {}),
        reason: body.data.reason,
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Querystring: { conversation?: string } }>(
    '/agent/read',
    async (request, reply) => {
      const id = request.query.conversation;
      if (!id) return invalid(reply, '缺少 conversation');
      try {
        const triage = (() => {
          try {
            inbox.authorize(id, threadOf(request), true);
            return true;
          } catch {
            return false;
          }
        })();
        const c = triage
          ? inbox.store.get(id)!
          : inbox.authorize(id, threadOf(request));
        return reply
          .type('text/markdown; charset=utf-8')
          .send(await inbox.readFor(c));
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.get<{ Querystring: { conversation?: string; fileId?: string } }>(
    '/agent/file',
    async (request, reply) => {
      const q = inboxAgentFileRequestSchema.safeParse(request.query);
      if (!q.success) return invalid(reply, '缺少 conversation 或 fileId');
      try {
        const c = inbox.authorize(q.data.conversation, threadOf(request));
        const file = await inbox.source.downloadFile(c.id, q.data.fileId);
        return reply
          .type(file.mimetype ?? 'application/octet-stream')
          .header(
            'Content-Disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          )
          .send(file.bytes);
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.post<{ Querystring: { conversation?: string; hold?: string } }>(
    '/agent/draft',
    async (request, reply) => {
      const raw =
        typeof request.body === 'string'
          ? {
              conversation: request.query.conversation,
              text: request.body,
              ...(request.query.hold === '1' || request.query.hold === 'true'
                ? { hold: true }
                : {}),
            }
          : request.body;
      const body = inboxAgentDraftRequestSchema.safeParse(raw);
      if (!body.success)
        return invalid(reply, '要有 conversation 和非空的正文');
      try {
        const c = inbox.authorize(body.data.conversation, threadOf(request));
        return await inbox.draft(c, body.data.text, body.data.hold ?? false);
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  const reasonCommand = (
    path: string,
    run: (
      c: ReturnType<InboxService['authorize']>,
      reason: string,
    ) => Promise<unknown> | unknown,
  ) =>
    app.post(path, async (request, reply) => {
      const body = inboxAgentReasonRequestSchema.safeParse(request.body);
      if (!body.success)
        return invalid(reply, 'JSON 要有 conversation 和 reason');
      try {
        const c = inbox.authorize(body.data.conversation, threadOf(request));
        return await run(c, body.data.reason);
      } catch (err) {
        return fail(reply, err);
      }
    });

  reasonCommand('/agent/done', (c, reason) => inbox.end(c, 'no_reply', reason));
  reasonCommand('/agent/close', (c, reason) => inbox.end(c, 'closed', reason));
  reasonCommand('/agent/handoff', (c, reason) => inbox.handoff(c, reason));
}
