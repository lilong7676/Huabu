// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AGENT_CREDENTIAL,
  registerTestAgentCredential,
} from '../../test-support/agent-credential.js';

import type { FastifyInstance } from 'fastify';

const calls = vi.hoisted(() => ({ mode: vi.fn(), send: vi.fn() }));

vi.mock('./service.js', () => ({
  InboxError: class extends Error {},
  InboxService: class {
    start = async () => undefined;
    stop = () => undefined;
    setConversationMode = (id: string, mode: unknown) => {
      calls.mode(id, mode);
      return { id, mode };
    };
    send = async (id: string) => {
      calls.send(id);
      return { id };
    };
    authorize = () => ({ id: 'c' });
    draft = async () => ({ id: 'c' });
  },
}));

const { default: inboxRoutes } = await import('./index.js');

describe('Inbox routes', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    calls.mode.mockReset();
    calls.send.mockReset();
    app = Fastify();
    registerTestAgentCredential(app);
    await app.register(inboxRoutes, { prefix: '/api/inbox' });
    await app.ready();
  });
  afterEach(() => app.close());

  it('lets an agent credential use only the agent routes', async () => {
    const asAgent = { ...AGENT_CREDENTIAL, 'x-huabu-host-thread-id': 't1' };
    const full = await app.inject({
      method: 'PUT',
      url: '/api/inbox/conversations/c/mode',
      headers: asAgent,
      payload: { mode: 'full' },
    });
    expect(full.statusCode).toBe(403);
    const send = await app.inject({
      method: 'POST',
      url: '/api/inbox/conversations/c/send',
      headers: asAgent,
      payload: { text: 'hi' },
    });
    expect(send.statusCode).toBe(403);
    expect(calls.mode).not.toHaveBeenCalled();
    expect(calls.send).not.toHaveBeenCalled();

    const skill = await app.inject({
      method: 'GET',
      url: '/api/inbox/skill',
      headers: asAgent,
    });
    expect(skill.statusCode).toBe(200);
    const draft = await app.inject({
      method: 'POST',
      url: '/api/inbox/agent/draft',
      headers: asAgent,
      payload: { conversation: 'c', text: 'hi' },
    });
    expect(draft.statusCode).not.toBe(403);
  });

  it('lets the page switch modes', async () => {
    const r = await app.inject({
      method: 'PUT',
      url: '/api/inbox/conversations/c/mode',
      payload: { mode: 'full' },
    });
    expect(r.statusCode).toBe(200);
    expect(calls.mode).toHaveBeenCalledWith('c', 'full');
  });
});
