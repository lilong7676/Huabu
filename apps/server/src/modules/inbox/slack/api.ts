// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.
//
// The browser-session transport follows slackcli `src/lib/slack-client.ts`
// (MIT, Copyright (c) 2025 Shaharia Lab).

/**
 * Slack Web API over the web client's own session: the `xoxc-` token goes in
 * the form body and the `d` cookie on the request, exactly as app.slack.com
 * does. Error texts never carry a credential.
 */

import { redact } from './socket.js';

export interface SlackCredentials {
  /** `xoxc-…` web-client token. */
  token: string;
  /** Decoded `d` cookie value (`xoxd-…`). */
  cookie: string;
  /** Workspace origin, e.g. https://acme.slack.com */
  workspaceUrl: string;
  teamId: string;
  teamName?: string;
}

const USER_AGENT = 'Mozilla/5.0 (compatible; Huabu-Inbox)';
const AUTH_ERRORS =
  /^(invalid_auth|not_authed|token_revoked|token_expired|account_inactive|user_removed)$/;

export class SlackApiError extends Error {
  constructor(
    readonly method: string,
    readonly code: string,
  ) {
    super(`Slack ${method} failed: ${code}`);
  }
  get isAuth(): boolean {
    return AUTH_ERRORS.test(this.code);
  }
}

/** Accept only https://<team>.slack.com (or enterprise) origins. */
export function slackOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (host !== 'slack.com' && !host.endsWith('.slack.com')) return null;
    return u.origin;
  } catch {
    return null;
  }
}

function isSlackHost(url: URL): boolean {
  const h = url.hostname.toLowerCase();
  return h === 'slack.com' || h.endsWith('.slack.com');
}

export interface SlackMessageRecord {
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  text?: string;
  reply_count?: number;
  files?: Array<{
    id: string;
    name?: string;
    title?: string;
    mimetype?: string;
    size?: number;
    url_private_download?: string;
    url_private?: string;
  }>;
}

export interface SearchMatch {
  ts?: string;
  user?: string;
  text?: string;
  permalink?: string;
  channel?: { id?: string; name?: string };
}

export class SlackWebClient {
  private readonly origin: string;

  constructor(
    private readonly creds: SlackCredentials,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    const origin = slackOrigin(creds.workspaceUrl);
    if (!origin)
      throw new Error('Slack workspace URL is not a slack.com origin');
    this.origin = origin;
  }

  get workspaceOrigin(): string {
    return this.origin;
  }

  /** POST one Web API method; retries a 429 up to three times. */
  async call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, string | number | boolean | undefined> = {},
  ): Promise<T> {
    const body = new URLSearchParams({ token: this.creds.token });
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) body.set(k, String(v));
    }
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.origin}/api/${method}`, {
          method: 'POST',
          headers: {
            Cookie: `d=${encodeURIComponent(this.creds.cookie)}`,
            Origin: 'https://app.slack.com',
            'User-Agent': USER_AGENT,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body,
          redirect: 'manual',
        });
      } catch (err) {
        throw new SlackApiError(
          method,
          `network: ${redact(String((err as Error)?.message ?? err))}`,
        );
      }
      if (res.status === 429 && attempt <= 3) {
        const wait = Number(res.headers.get('retry-after') ?? '1');
        await res.body?.cancel();
        await new Promise((r) => setTimeout(r, Math.min(30, wait) * 1000));
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new SlackApiError(method, `http_${res.status}`);
      }
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) throw new SlackApiError(method, data.error ?? 'unknown');
      return data as T;
    }
  }

  authTest() {
    return this.call<{
      user_id: string;
      team_id: string;
      team: string;
      url: string;
    }>('auth.test');
  }

  async userInfo(
    user: string,
  ): Promise<{ id: string; name: string | null; bot: boolean }> {
    const r = await this.call<{
      user?: {
        id: string;
        name?: string;
        real_name?: string;
        is_bot?: boolean;
        profile?: { display_name?: string; real_name?: string };
      };
    }>('users.info', { user });
    const u = r.user;
    return {
      id: user,
      name:
        u?.profile?.display_name ||
        u?.real_name ||
        u?.profile?.real_name ||
        u?.name ||
        null,
      bot: Boolean(u?.is_bot),
    };
  }

  async conversationInfo(channel: string): Promise<{
    id: string;
    name: string | null;
    isIm: boolean;
    isMpim: boolean;
    user?: string;
  }> {
    const r = await this.call<{
      channel?: {
        id: string;
        name?: string;
        is_im?: boolean;
        is_mpim?: boolean;
        user?: string;
      };
    }>('conversations.info', { channel });
    const c = r.channel;
    return {
      id: channel,
      name: c?.name ?? null,
      isIm: Boolean(c?.is_im),
      isMpim: Boolean(c?.is_mpim),
      ...(c?.user ? { user: c.user } : {}),
    };
  }

  async searchMessages(
    query: string,
    page: number,
    count = 100,
  ): Promise<{ matches: SearchMatch[]; pages: number }> {
    const r = await this.call<{
      messages?: { matches?: SearchMatch[]; paging?: { pages?: number } };
    }>('search.messages', {
      query,
      sort: 'timestamp',
      sort_dir: 'desc',
      count,
      page,
    });
    return {
      matches: r.messages?.matches ?? [],
      pages: r.messages?.paging?.pages ?? 1,
    };
  }

  async replies(
    channel: string,
    ts: string,
    options: { oldest?: string; limit?: number } = {},
  ): Promise<SlackMessageRecord[]> {
    const r = await this.call<{ messages?: SlackMessageRecord[] }>(
      'conversations.replies',
      { channel, ts, oldest: options.oldest, limit: options.limit ?? 200 },
    );
    return r.messages ?? [];
  }

  async history(
    channel: string,
    options: { oldest?: string; latest?: string; limit?: number } = {},
  ): Promise<SlackMessageRecord[]> {
    const r = await this.call<{ messages?: SlackMessageRecord[] }>(
      'conversations.history',
      {
        channel,
        oldest: options.oldest,
        latest: options.latest,
        limit: options.limit ?? 50,
        inclusive: true,
      },
    );
    return r.messages ?? [];
  }

  async postMessage(
    channel: string,
    text: string,
    threadTs?: string,
    blocks?: unknown[],
  ): Promise<{ ts: string }> {
    const r = await this.call<{ ts: string }>('chat.postMessage', {
      channel,
      text,
      thread_ts: threadTs,
      ...(blocks ? { blocks: JSON.stringify(blocks) } : {}),
    });
    return { ts: r.ts };
  }

  /** An unsent draft in Slack's own composer (internal drafts API). */
  async createDraft(
    channel: string,
    text: string,
    threadTs?: string,
  ): Promise<string> {
    const destination: Record<string, unknown> = { channel_id: channel };
    if (threadTs) {
      destination.thread_ts = threadTs;
      destination.broadcast = false;
    }
    const blocks = [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text }],
          },
        ],
      },
    ];
    const r = await this.call<{ draft?: { id?: string } }>('drafts.create', {
      client_msg_id: crypto.randomUUID(),
      blocks: JSON.stringify(blocks),
      destinations: JSON.stringify([destination]),
      file_ids: '[]',
      is_from_composer: 'false',
    });
    const id = r.draft?.id;
    if (!id) throw new SlackApiError('drafts.create', 'no_draft_id');
    return id;
  }

  /** Delete a draft; one already sent or deleted in Slack is fine. */
  async deleteDraft(draftId: string): Promise<void> {
    try {
      await this.call('drafts.delete', {
        draft_id: draftId,
        client_last_updated_ts: (Date.now() / 1000).toFixed(7),
      });
    } catch (err) {
      if (
        err instanceof SlackApiError &&
        /not_found|draft_delete_invalid|already|invalid_draft/.test(err.code)
      )
        return;
      throw err;
    }
  }

  /**
   * Download a private file. Credentials go only to Slack hosts, never to a
   * redirected download host.
   */
  async fetchFile(url: string, maxBytes = 25 * 1024 * 1024): Promise<Buffer> {
    let current = new URL(url);
    if (current.protocol !== 'https:' || !isSlackHost(current))
      throw new Error('Not a Slack file URL');
    for (let hop = 0; hop <= 5; hop++) {
      const res = await this.fetchImpl(current, {
        headers: isSlackHost(current)
          ? {
              Cookie: `d=${encodeURIComponent(this.creds.cookie)}`,
              Origin: 'https://app.slack.com',
              'User-Agent': USER_AGENT,
            }
          : {},
        redirect: 'manual',
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        await res.body?.cancel();
        if (!location) throw new Error('Download redirect had no destination');
        const next = new URL(location, current);
        if (next.protocol !== 'https:')
          throw new Error('Download redirect is not secure');
        current = next;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`Download failed: HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) throw new Error('File is too large');
      return buf;
    }
    throw new Error('Download failed: too many redirects');
  }
}
