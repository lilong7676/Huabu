// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.
//
// The timetable rules follow Sidekick (`src/settings.ts` effectiveMode and
// timetableSwitch).

/**
 * Which mode is in force: a conversation's own setting, else its node's,
 * else the global one (set by hand, or a timetable window while it is semi).
 */

import type {
  InboxMode,
  InboxModeSource,
  InboxSettings,
} from '@huabu/shared/inbox';

export interface GlobalMode {
  mode: InboxMode;
  scheduled: boolean;
  /** When the timetable window in force ends (ms epoch). */
  until: number | null;
}

export function globalMode(
  s: Pick<InboxSettings, 'mode' | 'autoFull'>,
  now = new Date(),
): GlobalMode {
  if (s.mode === 'full') return { mode: 'full', scheduled: false, until: null };
  const a = s.autoFull;
  const weekend = now.getDay() === 0 || now.getDay() === 6;
  if (a && (a.weekends || !weekend)) {
    const minute = now.getHours() * 60 + now.getMinutes();
    const w = a.windows.find((x) => minute >= x.start && minute < x.end);
    if (w) {
      const until = new Date(now);
      until.setHours(0, w.end, 0, 0);
      return { mode: 'full', scheduled: true, until: until.getTime() };
    }
  }
  return { mode: 'semi', scheduled: false, until: null };
}

export function resolveMode(
  conversation: InboxMode | null,
  node: InboxMode | null,
  global: GlobalMode,
): { mode: InboxMode; source: InboxModeSource } {
  if (conversation) return { mode: conversation, source: 'conversation' };
  if (node) return { mode: node, source: 'node' };
  return {
    mode: global.mode,
    source: global.scheduled ? 'schedule' : 'global',
  };
}

export interface ModeSeen {
  manual: InboxMode;
  mode: InboxMode;
}

/**
 * Did the timetable switch the global mode since `prev`? Only then is it
 * worth a notification: a switch the user made by hand they already know.
 */
export function timetableSwitch(
  prev: ModeSeen | null,
  s: Pick<InboxSettings, 'mode' | 'autoFull'>,
  now = new Date(),
): { seen: ModeSeen; announce: GlobalMode | null } {
  const m = globalMode(s, now);
  const seen = { manual: s.mode, mode: m.mode };
  const byTimetable =
    prev !== null && s.mode === prev.manual && m.mode !== prev.mode;
  return { seen, announce: byTimetable ? m : null };
}

/** Credential shapes a full-mode reply must never carry out unseen. */
const SECRET_PATTERNS = [
  /xox[abposcdr]-[A-Za-z0-9-]{10,}/, // Slack tokens and cookies
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenAI / Anthropic style API keys
  /\bAIza[0-9A-Za-z_-]{35}\b/, // Google API key
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // JWT
];

/** Full mode holds a reply that looks like it carries a credential. */
export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((p) => p.test(text));
}
