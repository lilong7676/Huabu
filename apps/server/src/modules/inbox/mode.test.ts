// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { describe, expect, it } from 'vitest';

import {
  globalMode,
  looksLikeSecret,
  resolveMode,
  timetableSwitch,
} from './mode.js';

const lunch = {
  mode: 'semi' as const,
  autoFull: { windows: [{ start: 720, end: 810 }], weekends: false },
};
// 2026-12-10 is a Thursday, 2026-12-12 a Saturday (local time).
const at = (day: number, h: number, m: number) => new Date(2026, 11, day, h, m);

describe('globalMode', () => {
  it('is full inside a weekday window and says until when', () => {
    const m = globalMode(lunch, at(10, 12, 30));
    expect(m.mode).toBe('full');
    expect(m.scheduled).toBe(true);
    expect(new Date(m.until!).getHours()).toBe(13);
    expect(new Date(m.until!).getMinutes()).toBe(30);
    expect(globalMode(lunch, at(10, 13, 30)).mode).toBe('semi');
    expect(globalMode(lunch, at(10, 11, 59)).mode).toBe('semi');
  });

  it('skips weekends unless asked, and a hand-set full ignores the timetable', () => {
    expect(globalMode(lunch, at(12, 12, 30)).mode).toBe('semi');
    expect(
      globalMode(
        { ...lunch, autoFull: { ...lunch.autoFull, weekends: true } },
        at(12, 12, 30),
      ).mode,
    ).toBe('full');
    expect(globalMode({ ...lunch, mode: 'full' }, at(10, 9, 0))).toEqual({
      mode: 'full',
      scheduled: false,
      until: null,
    });
  });
});

describe('resolveMode', () => {
  const semi = { mode: 'semi' as const, scheduled: false, until: null };
  const scheduled = { mode: 'full' as const, scheduled: true, until: 1 };
  it('takes the conversation, then the node, then the global mode', () => {
    expect(resolveMode('semi', 'full', scheduled)).toEqual({
      mode: 'semi',
      source: 'conversation',
    });
    expect(resolveMode(null, 'full', semi)).toEqual({
      mode: 'full',
      source: 'node',
    });
    expect(resolveMode(null, null, scheduled)).toEqual({
      mode: 'full',
      source: 'schedule',
    });
    expect(resolveMode(null, null, semi).source).toBe('global');
  });
});

describe('timetableSwitch', () => {
  it('announces only switches the timetable made', () => {
    const first = timetableSwitch(null, lunch, at(10, 12, 0));
    expect(first.announce).toBeNull();
    const back = timetableSwitch(first.seen, lunch, at(10, 13, 31));
    expect(back.announce?.mode).toBe('semi');
    const byHand = timetableSwitch(
      back.seen,
      { ...lunch, mode: 'full' },
      at(10, 14, 0),
    );
    expect(byHand.announce).toBeNull();
  });
});

describe('looksLikeSecret', () => {
  it('catches credential shapes and lets ordinary replies through', () => {
    expect(looksLikeSecret('cookie: xoxd-abcdef1234567890')).toBe(true);
    expect(looksLikeSecret('-----BEGIN OPENSSH PRIVATE KEY-----')).toBe(true);
    expect(looksLikeSecret('key AKIAABCDEFGHIJKLMNOP')).toBe(true);
    expect(looksLikeSecret('sk-ant-api03-abcdefghijklmnopqrstuv')).toBe(true);
    expect(looksLikeSecret('PR #1039 已合并，v0.3.8 已上线')).toBe(false);
    expect(looksLikeSecret('see https://example.com/xox-guide')).toBe(false);
  });
});
