// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.
//
// Ported from slackcli `src/lib/listen.ts` (MIT, Copyright (c) 2025 Shaharia
// Lab), which itself ports `slk listen` (github.com/luoxiu/slk, MIT).

/**
 * Slack's own web-client event socket.
 *
 * The browser login (xoxc token + `d` cookie) can open the same WebSocket the
 * web client uses, so new messages arrive within a second instead of on the
 * next poll. This is the web client's internal socket, not a documented API:
 * it can change without notice.
 *
 * - dial wss-primary.slack.com with the token and team in the query and the
 *   cookie on the upgrade request; wait for `hello`;
 * - Slack pings about every 30s; a socket that delivers nothing for 60s, or no
 *   hello within 90s, is closed and dialled again;
 * - reconnect with backoff 1s → 30s, reset only after a connection stayed up a
 *   minute; a refused login ends the run instead of retrying forever;
 * - a machine waking from sleep drops the socket and dials again;
 * - every attempt ends in exactly one `disconnected` event, so the caller
 *   knows to catch up on what it may have missed.
 *
 * Nothing emitted ever carries a credential: the socket URL holds the token,
 * so every error text goes through redact().
 */

import { WebSocket } from 'undici';

export const SOCKET_BASE_URL = 'wss://wss-primary.slack.com';
const USER_AGENT = 'Mozilla/5.0 (compatible; Huabu-Inbox)';

/**
 * The Slack web build the socket claims to be (a build timestamp). The gateway
 * checks it: unknown and it answers `force_reload`.
 */
export const DEFAULT_AGENT_VERSION = '1785403654';

export interface SocketCredentials {
  token: string;
  cookie: string;
  teamId: string;
}

function startArgs(agentVersion: string): string {
  return (
    `?agent=client&org_wide_aware=true&agent_version=${encodeURIComponent(agentVersion)}&eac_cache_ts=true&cache_ts=0` +
    '&name_tagging=true&only_self_subteams=true&connect_only=true&ms_latest=true'
  );
}

export function buildSocketUrl(
  creds: Pick<SocketCredentials, 'token' | 'teamId'>,
  base: string = SOCKET_BASE_URL,
  agentVersion: string = DEFAULT_AGENT_VERSION,
): string {
  const query = new URLSearchParams({
    token: creds.token,
    sync_desync: '1',
    slack_client: 'desktop',
    start_args: startArgs(agentVersion),
    no_query_on_subscribe: '1',
    flannel: '3',
    lazy_channels: '1',
    gateway_server: `${creds.teamId}-1`,
    batch_presence_aware: '1',
  });
  return `${base}/?${query.toString()}`;
}

export function socketHeaders(
  creds: Pick<SocketCredentials, 'cookie'>,
): Record<string, string> {
  return {
    Cookie: `d=${encodeURIComponent(creds.cookie)}`,
    Origin: 'https://app.slack.com',
    'User-Agent': USER_AGENT,
  };
}

/** Strip tokens, the session cookie and any URL query from a text. */
export function redact(text: string): string {
  return text
    .replace(/\?[^\s"']+/g, '?[REDACTED]')
    .replace(/xox[a-z](?:\.xox[a-z])?-[A-Za-z0-9%._~+/=-]+/g, 'xox?-[REDACTED]')
    .replace(/\bd=[^;\s"\\]+/g, 'd=[REDACTED]');
}

export type SocketEvent =
  | { type: 'hello' }
  | {
      type: 'message';
      channel: string;
      ts: string;
      threadTs?: string;
      user?: string;
      botId?: string;
      subtype?: string;
      text: string;
      changed: boolean;
    }
  | { type: 'disconnected'; error: string };

const SPOKEN_SUBTYPES = new Set([
  '',
  'bot_message',
  'thread_broadcast',
  'file_share',
  'me_message',
]);

type Frame = Record<string, unknown>;

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function messageEvent(
  m: Frame,
  channel: string,
  changed: boolean,
): SocketEvent | null {
  const ts = str(m.ts);
  if (!ts || !channel) return null;
  const event: SocketEvent = {
    type: 'message',
    channel,
    ts,
    text: str(m.text) ?? '',
    changed,
  };
  const threadTs = str(m.thread_ts);
  if (threadTs) event.threadTs = threadTs;
  const user = str(m.user);
  if (user) event.user = user;
  const botId = str(m.bot_id);
  if (botId) event.botId = botId;
  const subtype = str(m.subtype);
  if (subtype) event.subtype = subtype;
  return event;
}

/** One socket frame → at most one message event; everything else is null. */
export function parseFrame(raw: string): SocketEvent | null {
  let f: Frame;
  try {
    f = JSON.parse(raw) as Frame;
  } catch {
    return null;
  }
  if (!f || typeof f !== 'object' || f.type !== 'message') return null;
  const channel = str(f.channel) ?? '';
  const subtype = str(f.subtype) ?? '';
  if (
    subtype === 'message_changed' &&
    f.message &&
    typeof f.message === 'object'
  ) {
    return messageEvent(f.message as Frame, channel, true);
  }
  return SPOKEN_SUBTYPES.has(subtype) ? messageEvent(f, channel, false) : null;
}

/** The part of a WebSocket the loop uses; tests stand in a scripted one. */
export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface SocketTimings {
  backoffMin: number;
  backoffMax: number;
  stableAfter: number;
  idleTimeout: number;
  helloTimeout: number;
  pingEvery: number;
  wakeCheck: number;
  wakeThreshold: number;
}

export const DEFAULT_TIMINGS: SocketTimings = {
  backoffMin: 1_000,
  backoffMax: 30_000,
  stableAfter: 60_000,
  idleTimeout: 60_000,
  helloTimeout: 90_000,
  pingEvery: 30_000,
  wakeCheck: 10_000,
  wakeThreshold: 5_000,
};

export type AuthCheck = 'ok' | 'refused' | 'unreachable';

/** Why the loop ended. */
export type SocketEnd = 'stopped' | 'refused' | 'force_reload';

export interface SocketDeps {
  connect?: (url: string, headers: Record<string, string>) => SocketLike;
  /** auth.test, run when an attempt never got a hello. */
  checkAuth: () => Promise<AuthCheck>;
  emit: (event: SocketEvent) => void;
  timings?: Partial<SocketTimings>;
  now?: () => number;
  baseUrl?: string;
  agentVersion?: string;
}

export function defaultConnect(
  url: string,
  headers: Record<string, string>,
): SocketLike {
  return new WebSocket(url, { headers }) as unknown as SocketLike;
}

interface Attempt {
  gotHello: boolean;
  error: string;
  upFor: number;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}

/**
 * Run until `signal` aborts ('stopped'), Slack refuses the login ('refused')
 * or Slack no longer accepts the presented web build ('force_reload').
 */
export async function runSocket(
  creds: SocketCredentials,
  deps: SocketDeps,
  signal: AbortSignal,
): Promise<SocketEnd> {
  const t = { ...DEFAULT_TIMINGS, ...deps.timings };
  const now = deps.now ?? Date.now;
  const connect = deps.connect ?? defaultConnect;
  const url = buildSocketUrl(
    creds,
    deps.baseUrl,
    deps.agentVersion || DEFAULT_AGENT_VERSION,
  );
  const headers = socketHeaders(creds);
  let backoff = t.backoffMin;
  let forceReload = false;

  const attempt = () =>
    new Promise<Attempt>((resolve) => {
      const started = now();
      let lastFrame = started;
      let lastTick = started;
      let gotHello = false;
      let error = '';
      let finished = false;
      let pingId = 0;
      let ws: SocketLike | null = null;

      const finish = (reason: string) => {
        if (finished) return;
        finished = true;
        clearInterval(watchdog);
        clearInterval(pinger);
        signal.removeEventListener('abort', onAbort);
        try {
          ws?.close(1000, 'closing');
        } catch {
          // already closed
        }
        resolve({
          gotHello,
          error: redact(error || reason),
          upFor: now() - started,
        });
      };
      const onAbort = () => finish('stopped');
      signal.addEventListener('abort', onAbort);

      const watchdog = setInterval(
        () => {
          const n = now();
          if (n - lastTick > t.wakeCheck + t.wakeThreshold)
            return finish('machine woke from sleep');
          lastTick = n;
          if (!gotHello && n - started > t.helloTimeout)
            return finish(
              `no hello within ${Math.round(t.helloTimeout / 1000)}s`,
            );
          if (n - lastFrame > t.idleTimeout)
            return finish(`no frames for ${Math.round(t.idleTimeout / 1000)}s`);
        },
        Math.max(
          10,
          Math.min(5_000, t.wakeCheck, t.idleTimeout / 4, t.helloTimeout / 4),
        ),
      );
      const pinger = setInterval(() => {
        if (gotHello) ws?.send(JSON.stringify({ id: ++pingId, type: 'ping' }));
      }, t.pingEvery);

      try {
        ws = connect(url, headers);
      } catch (e) {
        finish(`connect failed: ${String((e as Error).message ?? e)}`);
        return;
      }
      ws.onmessage = (ev) => {
        lastFrame = now();
        const raw = typeof ev.data === 'string' ? ev.data : String(ev.data);
        if (!gotHello) {
          let f: Frame | null = null;
          try {
            f = JSON.parse(raw) as Frame;
          } catch {
            // not JSON: parseFrame below ignores it
          }
          if (f?.type === 'hello') {
            gotHello = true;
            deps.emit({ type: 'hello' });
            return;
          }
          if (f?.type === 'error') {
            const err = (f.error ?? {}) as Frame;
            const msg = String(err.msg ?? 'unknown');
            if (msg === 'force_reload') forceReload = true;
            finish(`slack error before hello: ${msg}`);
            return;
          }
        }
        const event = parseFrame(raw);
        if (event) deps.emit(event);
      };
      ws.onerror = () => {
        error ||= 'socket error';
      };
      ws.onclose = (ev) =>
        finish(
          ev?.reason
            ? `closed: ${ev.reason}`
            : `closed (code ${ev?.code ?? '?'})`,
        );
    });

  while (!signal.aborted) {
    const a = await attempt();
    deps.emit({ type: 'disconnected', error: a.error });
    if (signal.aborted) break;
    if (forceReload) return 'force_reload';
    if (!a.gotHello && (await deps.checkAuth()) === 'refused') return 'refused';
    if (a.upFor >= t.stableAfter) backoff = t.backoffMin;
    await sleep(backoff, signal);
    backoff = Math.min(backoff * 2, t.backoffMax);
  }
  return 'stopped';
}
