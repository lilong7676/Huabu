// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { describe, expect, it } from 'vitest';

import {
  conversationKeyOf,
  isReplyToMe,
  mentionIds,
  pickKind,
  slackToPlain,
  threadTsFromPermalink,
  type RawMessage,
} from './pick.js';
import { parseFrame, redact } from './socket.js';

const ME = 'UME';
const noBots = () => false;

describe('pickKind', () => {
  it('keeps DMs and personal mentions only', () => {
    expect(
      pickKind(
        { channel: 'D1', ts: '1.1', user: 'UA', text: 'hi' },
        ME,
        noBots,
      ),
    ).toBe('dm');
    expect(
      pickKind(
        { channel: 'C1', ts: '1.1', user: 'UA', text: `ping <@${ME}>` },
        ME,
        noBots,
      ),
    ).toBe('mention');
    expect(
      pickKind(
        { channel: 'C1', ts: '1.1', user: 'UA', text: '<!here> deploy' },
        ME,
        noBots,
      ),
    ).toBeNull();
    expect(
      pickKind(
        { channel: 'G1', ts: '1.1', user: 'UA', text: 'group chatter' },
        ME,
        noBots,
      ),
    ).toBeNull();
  });

  it('drops my own messages and bots, by account rather than bot_id', () => {
    expect(
      pickKind({ channel: 'D1', ts: '1.1', user: ME }, ME, noBots),
    ).toBeNull();
    expect(
      pickKind(
        { channel: 'D1', ts: '1.1', user: 'UB', botId: 'B1' },
        ME,
        () => true,
      ),
    ).toBeNull();
    // A person posting through an assistant app carries a bot_id but is a person.
    expect(
      pickKind(
        { channel: 'D1', ts: '1.1', user: 'UA', botId: 'B1' },
        ME,
        () => false,
      ),
    ).toBe('dm');
    expect(
      pickKind({ channel: 'D1', ts: '1.1', user: 'USLACK' }, ME, noBots),
    ).toBeNull();
  });
});

describe('conversationKeyOf', () => {
  it('keys threads by root, DMs by channel, channel mentions by themselves', () => {
    expect(
      conversationKeyOf({ channel: 'C1', ts: '2.0', threadTs: '1.0' }).key,
    ).toBe('slack:C1:1.0');
    expect(conversationKeyOf({ channel: 'D1', ts: '2.0' })).toEqual({
      key: 'slack:D1',
      channel: 'D1',
      threadTs: null,
    });
    expect(conversationKeyOf({ channel: 'C1', ts: '2.0' }).key).toBe(
      'slack:C1:2.0',
    );
  });
});

describe('isReplyToMe', () => {
  const thread = (
    ...ms: Array<Partial<RawMessage> & { ts: string }>
  ): RawMessage[] => ms.map((m) => ({ channel: 'C1', threadTs: '1.0', ...m }));

  it('counts anyone once I opened the thread', () => {
    const t = thread({ ts: '1.0', user: ME }, { ts: '2.0', user: 'UA' });
    expect(isReplyToMe(t, '2.0', ME)).toBe(true);
  });

  it('counts the author I answered and the people I @-mentioned', () => {
    const t = thread(
      { ts: '1.0', user: 'UA', text: 'question' },
      { ts: '2.0', user: ME, text: 'cc <@UC>' },
      { ts: '3.0', user: 'UA' },
      { ts: '4.0', user: 'UC' },
      { ts: '5.0', user: 'UD' },
    );
    expect(isReplyToMe(t, '3.0', ME)).toBe(true);
    expect(isReplyToMe(t, '4.0', ME)).toBe(true);
    expect(isReplyToMe(t, '5.0', ME)).toBe(false);
  });

  it('always counts an @-mention of me', () => {
    const t = thread(
      { ts: '1.0', user: 'UA' },
      { ts: '2.0', user: 'UD', text: `<@${ME}> ?` },
    );
    expect(isReplyToMe(t, '2.0', ME)).toBe(true);
  });
});

describe('socket frames', () => {
  it('parses spoken messages and edits, ignores system notices', () => {
    expect(
      parseFrame(
        JSON.stringify({
          type: 'message',
          channel: 'D1',
          ts: '1.0',
          user: 'UA',
          text: 'hi',
        }),
      ),
    ).toMatchObject({
      type: 'message',
      channel: 'D1',
      ts: '1.0',
      changed: false,
    });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'message',
          subtype: 'message_changed',
          channel: 'C1',
          message: { ts: '1.0', user: 'UA', text: 'edited' },
        }),
      ),
    ).toMatchObject({ changed: true, text: 'edited' });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'message',
          subtype: 'channel_join',
          channel: 'C1',
          ts: '1.0',
        }),
      ),
    ).toBeNull();
    expect(parseFrame('not json')).toBeNull();
  });

  it('redacts tokens, cookies and queries', () => {
    const text = redact('wss://x/?token=xoxc-123 failed d=xoxd-abc; xoxc-999');
    expect(text).not.toContain('xoxc-123');
    expect(text).not.toContain('xoxd-abc');
    expect(text).not.toContain('xoxc-999');
  });
});

describe('threadTsFromPermalink', () => {
  it('reads the thread root from a reply link', () => {
    expect(
      threadTsFromPermalink(
        'https://acme.slack.com/archives/C1/p1700000002000200?thread_ts=1700000001.000100&cid=C1',
      ),
    ).toBe('1700000001.000100');
    expect(
      threadTsFromPermalink(
        'https://acme.slack.com/archives/C1/p1700000002000200',
      ),
    ).toBeNull();
  });
});

describe('slackToPlain', () => {
  const names: Record<string, string> = { U1: 'Maya', U2: 'Leo' };
  const nameOf = (id: string) => names[id] ?? null;

  it('turns mentions, channels, broadcasts and links into plain text', () => {
    expect(
      slackToPlain(
        '<@U1> <@U9|old> 看下 <#C1|dev> <!here> <https://github.com/a/b/pull/1|github.com/a/b/pull/1> 和 <https://x.dev/doc|设计稿> &lt;tag&gt; &amp;',
        nameOf,
      ),
    ).toBe(
      '@Maya @old 看下 #dev @here https://github.com/a/b/pull/1 和 设计稿 (https://x.dev/doc) <tag> &',
    );
  });

  it('keeps unknown ids and plain angle-free text', () => {
    expect(slackToPlain('<@U7> hi <mailto:a@b.c|a@b.c>', nameOf)).toBe(
      '@U7 hi a@b.c',
    );
    expect(mentionIds('<@U1> and <@W2|x>')).toEqual(['U1', 'W2']);
  });
});
