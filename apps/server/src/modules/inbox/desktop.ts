// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * The Inbox's side of the Electron utility-process channel (see
 * apps/desktop/src/inbox/server-bridge.ts), and the Slack credentials it
 * keeps in the SecretStore.
 */

import { randomUUID } from 'node:crypto';

import { getSecret, setSecret } from '../../security/secret-store.js';

import type { SlackCredentials } from './slack/api.js';
import type { CredentialPort } from './slack/source.js';

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const parentPort = (
  process as NodeJS.Process & { parentPort?: ParentPort | null }
).parentPort;

/** One secret holds the whole web-client session. */
const SLACK_SECRET_ID = 'integration:inbox-slack:session';

const pending = new Map<string, (result: SlackCredentials | null) => void>();

if (parentPort) {
  parentPort.on('message', (event) => {
    const m = event.data as Record<string, unknown> | null;
    if (
      !m ||
      m.type !== 'inbox:slack-login-result' ||
      typeof m.requestId !== 'string'
    )
      return;
    const resolve = pending.get(m.requestId);
    if (!resolve) return;
    pending.delete(m.requestId);
    resolve(parseCredentials(m.result));
  });
}

function parseCredentials(raw: unknown): SlackCredentials | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.token !== 'string' ||
    !r.token.startsWith('xoxc-') ||
    typeof r.cookie !== 'string' ||
    !r.cookie.startsWith('xoxd-') ||
    typeof r.workspaceUrl !== 'string' ||
    typeof r.teamId !== 'string'
  )
    return null;
  return {
    token: r.token,
    cookie: r.cookie,
    workspaceUrl: r.workspaceUrl,
    teamId: r.teamId,
    ...(typeof r.teamName === 'string' ? { teamName: r.teamName } : {}),
  };
}

/** The desktop app runs this server as its child: it can open windows. */
export function hasDesktopHost(): boolean {
  return Boolean(parentPort);
}

/** Ask the desktop app to open the Slack sign-in window. */
export function requestDesktopSlackLogin(): Promise<SlackCredentials | null> {
  if (!parentPort) return Promise.reject(new Error('desktop_only'));
  const requestId = randomUUID();
  return new Promise((resolve) => {
    pending.set(requestId, resolve);
    parentPort.postMessage({ type: 'inbox:slack-login', requestId });
  });
}

export function notifyDesktop(title: string, body: string): void {
  parentPort?.postMessage({ type: 'inbox:notify', title, body });
}

export const slackCredentials: CredentialPort & {
  save(creds: SlackCredentials): Promise<void>;
} = {
  async read() {
    const raw = getSecret(SLACK_SECRET_ID);
    if (!raw) return null;
    try {
      return parseCredentials(JSON.parse(raw));
    } catch {
      return null;
    }
  },
  async save(creds) {
    await setSecret(SLACK_SECRET_ID, JSON.stringify(creds));
  },
  async clear() {
    await setSecret(SLACK_SECRET_ID, null);
  },
};
