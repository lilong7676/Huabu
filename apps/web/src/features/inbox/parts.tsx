// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { cn } from '@/components/Common/cn';
import { Spinner } from '@/components/Common/Spinner';
import { Tooltip } from '@/components/Common/Tooltip';

import {
  sourceStateTone,
  statusAppearance,
  TONE_DOT,
  TONE_TEXT,
} from './model';
import { useInboxText } from './text';

import type { Tone } from '@/components/Common/Button';
import type {
  InboxConversationStatus,
  InboxSourceState,
} from '@huabu/shared/inbox';

/** Unread-style count badge for the Inbox entry points. */
export function CountPill({
  count,
  className,
}: {
  count: number;
  className?: string;
}) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden
      className={cn(
        'bg-info-fg text-fg-inverse inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-4 font-semibold tabular-nums',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** The channel mark: a dark rounded square with "#". */
export function SlackMark({ size = 34 }: { size?: 18 | 32 | 34 }) {
  return (
    <span
      aria-hidden
      className={cn(
        'bg-inverse text-fg-inverse inline-flex shrink-0 items-center justify-center font-bold',
        size === 18 ? 'size-[18px] rounded-[5px] text-xs' : 'rounded-lg',
        size === 32 && 'size-8',
        size === 34 && 'size-[34px]',
      )}
    >
      #
    </span>
  );
}

export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'size-[7px] shrink-0 rounded-full',
        TONE_DOT[tone],
        className,
      )}
    />
  );
}

const PILL_TONE: Record<Tone, string> = {
  neutral: 'bg-hover text-fg-muted',
  info: 'bg-info-bg text-info-fg',
  success: 'bg-success-bg text-success-fg',
  warning: 'bg-surface text-warning-fg border border-warning-light',
  danger: 'bg-danger-bg text-danger-fg',
};

/** Conversation status pill; an error shows its note in a tooltip. */
export function StatusPill({
  status,
  note,
}: {
  status: InboxConversationStatus;
  note?: string | null;
}) {
  const text = useInboxText();
  const { tone, busy } = statusAppearance(status);
  const showDot = tone !== 'neutral';
  const pill = (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap',
        PILL_TONE[tone],
      )}
    >
      {busy ? <Spinner size="xs" /> : showDot ? <Dot tone={tone} /> : null}
      {text.status[status]}
    </span>
  );
  return status === 'error' && note ? (
    <Tooltip content={note}>{pill}</Tooltip>
  ) : (
    pill
  );
}

/** "# Slack ● 实时已连接" chip in the page header. */
export function SourceStateChip({ state }: { state: InboxSourceState }) {
  const text = useInboxText();
  const tone = sourceStateTone(state);
  return (
    <span className="border-edge-default text-fg-default inline-flex h-7 items-center gap-2 rounded-full border px-2.5 text-[13px]">
      <SlackMark size={18} />
      {text.slack}
      {state === 'connecting' ? <Spinner size="xs" /> : <Dot tone={tone} />}
      <span className={tone === 'danger' ? TONE_TEXT.danger : undefined}>
        {text.state[state]}
      </span>
    </span>
  );
}
