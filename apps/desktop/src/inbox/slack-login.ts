// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.
//
// What to read follows slackcli `src/lib/browser-auth.ts` (MIT, Copyright (c)
// 2025 Shaharia Lab): the `xoxc-` token from `localConfig_v2` in localStorage
// and the `d` session cookie.

/**
 * Inbox: sign in to Slack in a separate window.
 *
 * The window loads the Slack web client in its own persistent session
 * partition (never the app's or the user's browser), waits until the web
 * client has a signed-in workspace, reads the session pair the web client
 * itself uses (`xoxc-` token + `d` cookie) and closes. The credentials go
 * straight to the caller in the main process; they never reach a renderer.
 */

import { BrowserWindow, session } from 'electron';

export const SLACK_LOGIN_PARTITION = 'persist:huabu-inbox-slack';
const START_URL = 'https://app.slack.com/client';
const POLL_MS = 1500;
const TIMEOUT_MS = 15 * 60_000;

export interface SlackLoginResult {
  token: string;
  cookie: string;
  workspaceUrl: string;
  teamId: string;
  teamName?: string;
}

function isSlackHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'slack.com' || h.endsWith('.slack.com');
}

function slackOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && isSlackHost(u.hostname) ? u.origin : null;
  } catch {
    return null;
  }
}

interface LocalTeam {
  token?: unknown;
  url?: unknown;
  domain?: unknown;
  id?: unknown;
  name?: unknown;
}

/** Every signed-in workspace in a `localConfig_v2` payload. */
export function workspacesFromLocalConfig(
  raw: string | null,
): Array<Omit<SlackLoginResult, 'cookie'>> {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const teams = (parsed as { teams?: unknown } | null)?.teams;
  if (!teams || typeof teams !== 'object') return [];
  const out: Array<Omit<SlackLoginResult, 'cookie'>> = [];
  for (const entry of Object.values(teams as Record<string, LocalTeam>)) {
    const token = entry?.token;
    if (typeof token !== 'string' || !token.startsWith('xoxc-')) continue;
    const url =
      typeof entry.url === 'string' && entry.url
        ? slackOrigin(entry.url)
        : typeof entry.domain === 'string' && entry.domain
          ? `https://${encodeURIComponent(entry.domain)}.slack.com`
          : null;
    if (!url || typeof entry.id !== 'string') continue;
    out.push({
      token,
      workspaceUrl: url,
      teamId: entry.id,
      ...(typeof entry.name === 'string' ? { teamName: entry.name } : {}),
    });
  }
  return out;
}

async function sessionCookie(): Promise<string | null> {
  const cookies = await session
    .fromPartition(SLACK_LOGIN_PARTITION)
    .cookies.get({ name: 'd' });
  const hit = cookies.find(
    (c) => c.value && isSlackHost((c.domain ?? '').replace(/^\./, '')),
  );
  if (!hit) return null;
  try {
    const decoded = decodeURIComponent(hit.value);
    return decoded.startsWith('xoxd-') ? decoded : null;
  } catch {
    return null;
  }
}

let open: Promise<SlackLoginResult | null> | null = null;

/**
 * Open the sign-in window, or focus the one already open. Resolves with the
 * session once signed in, or null when the user closes the window.
 */
export function openSlackLogin(
  parent?: BrowserWindow | null,
): Promise<SlackLoginResult | null> {
  if (open) {
    BrowserWindow.getAllWindows()
      .find((w) => w.getTitle().startsWith('Slack'))
      ?.focus();
    return open;
  }
  open = new Promise<SlackLoginResult | null>((resolve) => {
    // Slack and identity providers (Google) refuse browsers that announce an
    // embedded runtime; present the plain Chrome user agent underneath.
    const partition = session.fromPartition(SLACK_LOGIN_PARTITION);
    partition.setUserAgent(
      partition.getUserAgent().replace(/\s(?:Electron|huabu|Huabu)\/\S+/g, ''),
    );
    // A sign-in window needs no camera, notifications or downloads.
    partition.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false),
    );
    partition.setPermissionCheckHandler(() => false);
    partition.removeAllListeners('will-download');
    partition.on('will-download', (event) => event.preventDefault());
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      title: 'Slack 登录 · Huabu Inbox',
      ...(parent ? { parent } : {}),
      webPreferences: {
        partition: SLACK_LOGIN_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    let done = false;
    const finish = (result: SlackLoginResult | null) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(timeout);
      open = null;
      if (!win.isDestroyed()) win.close();
      resolve(result);
    };
    // Identity providers (Google, Okta) sign in through a popup that closes
    // itself when done: let it open as a child in the same session, so its
    // window.close() ends the popup and not this window.
    win.webContents.setWindowOpenHandler(({ url }) =>
      url.startsWith('https://')
        ? {
            action: 'allow',
            overrideBrowserWindowOptions: {
              parent: win,
              width: 520,
              height: 680,
              webPreferences: {
                partition: SLACK_LOGIN_PARTITION,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
              },
            },
          }
        : { action: 'deny' },
    );
    win.on('closed', () => finish(null));
    const timer = setInterval(() => {
      void (async () => {
        if (done || win.isDestroyed()) return;
        const origin = slackOrigin(win.webContents.getURL());
        if (!origin) return;
        let raw: string | null = null;
        try {
          raw = (await win.webContents.executeJavaScript(
            "localStorage.getItem('localConfig_v2')",
            true,
          )) as string | null;
        } catch {
          return;
        }
        const teams = workspacesFromLocalConfig(raw);
        if (!teams.length) return;
        const cookie = await sessionCookie();
        if (!cookie) return;
        // The workspace the window shows, else the first signed-in one.
        const shown = /\/client\/(T[A-Z0-9]+)/.exec(
          win.webContents.getURL(),
        )?.[1];
        const team = teams.find((t) => t.teamId === shown) ?? teams[0]!;
        finish({ ...team, cookie });
      })();
    }, POLL_MS);
    const timeout = setTimeout(() => finish(null), TIMEOUT_MS);
    void win.loadURL(START_URL);
  });
  return open;
}
