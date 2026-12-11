// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * Inbox ↔ server child messages, beside the secret bridge on the same
 * utility-process channel:
 *
 * - `inbox:slack-login` {requestId} → opens the Slack sign-in window and
 *   answers `inbox:slack-login-result` {requestId, result | null}. The
 *   server stores the result in the SecretStore; no renderer sees it.
 * - `inbox:notify` {title, body} → a system notification; clicking it
 *   opens the Inbox page on Home.
 */

import {
  Notification,
  type BrowserWindow,
  type UtilityProcess,
} from 'electron';

import { openSlackLogin } from './slack-login.js';

export interface InboxBridgeDeps {
  getMainWindow: () => BrowserWindow | null;
  /** Bring the app forward on Home with the Inbox page open. */
  openInbox: () => void;
}

/** Notifications are garbage-collected (and lose their click) unless held. */
const live = new Set<Notification>();

export function attachInboxServerBridge(
  child: UtilityProcess,
  deps: InboxBridgeDeps,
): void {
  child.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const m = message as Record<string, unknown>;
    if (m.type === 'inbox:slack-login' && typeof m.requestId === 'string') {
      const requestId = m.requestId;
      openSlackLogin(deps.getMainWindow()).then(
        (result) =>
          child.postMessage({
            type: 'inbox:slack-login-result',
            requestId,
            result,
          }),
        () =>
          child.postMessage({
            type: 'inbox:slack-login-result',
            requestId,
            result: null,
          }),
      );
      return;
    }
    if (m.type === 'inbox:notify' && Notification.isSupported()) {
      const title =
        typeof m.title === 'string' ? m.title.slice(0, 200) : 'Inbox';
      const body = typeof m.body === 'string' ? m.body.slice(0, 500) : '';
      const notice = new Notification({ title, body, silent: false });
      live.add(notice);
      const drop = () => live.delete(notice);
      notice.on('click', () => {
        drop();
        deps.openInbox();
      });
      notice.on('close', drop);
      notice.show();
    }
  });
}
