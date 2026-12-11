// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { useMemo, useState } from 'react';

import { Button } from '@/components/Common/Button';
import { cn } from '@/components/Common/cn';
import { EmptyState } from '@/components/Common/EmptyState';

import {
  conversationPlace,
  groupConversations,
  INBOX_GROUPS,
  statusAppearance,
  type InboxFilter,
  type InboxGroup,
} from './model';
import { FullAutoPill, SlackMark, StatusPill } from './parts';
import { formatAgo, useInboxText } from './text';

import type { InboxConversation } from '@huabu/shared/inbox';

/** Row tint for the selected conversation, by its status tone. */
const SELECTED_ROW = {
  warning: 'bg-warning-bg border-warning-light enabled:hover:bg-warning-bg',
  danger: 'bg-danger-bg border-danger-light enabled:hover:bg-danger-bg',
  info: 'bg-info-bg border-info-light enabled:hover:bg-info-bg',
  neutral: 'bg-hover border-edge-default',
  success: 'bg-success-bg border-success-light enabled:hover:bg-success-bg',
} as const;

function RouteLine({ conversation }: { conversation: InboxConversation }) {
  const text = useInboxText();
  const { binding } = conversation;
  if (!binding) {
    return conversation.status === 'triaging' ? (
      <span className="text-fg-subtle truncate text-xs">→ {text.triaging}</span>
    ) : null;
  }
  return (
    <span className="text-fg-subtle truncate text-xs">
      →{' '}
      <span className="text-info-fg">
        {binding.created
          ? text.createdNode(binding.nodeTitle)
          : binding.nodeTitle}
      </span>
      {binding.created ? null : text.inSpace(binding.spaceTitle)}
      {binding.reason ? ` · ${binding.reason}` : null}
    </span>
  );
}

function ConversationRow({
  conversation,
  selected,
  onSelect,
}: {
  conversation: InboxConversation;
  selected: boolean;
  onSelect: () => void;
}) {
  const text = useInboxText();
  const { tone } = statusAppearance(conversation.status);
  return (
    <Button
      variant="ghost"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        'text-fg-default grid w-full grid-cols-[34px_minmax(0,1fr)_auto_64px] justify-normal gap-3.5 rounded-[10px] border border-solid border-transparent px-3.5 py-3 text-left font-normal',
        selected && SELECTED_ROW[tone],
      )}
    >
      <SlackMark />
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-semibold">
          {conversation.peerName ?? text.unknownPeer}{' '}
          <span className="text-fg-subtle font-normal">
            · {conversationPlace(conversation, text)}
          </span>
        </span>
        <span className="text-fg-muted truncate">{conversation.lastText}</span>
        <RouteLine conversation={conversation} />
      </span>
      <span className="flex items-center justify-end gap-1.5">
        {conversation.effectiveMode === 'full' ? <FullAutoPill /> : null}
        <StatusPill
          status={conversation.status}
          note={conversation.statusNote}
        />
      </span>
      <span className="text-fg-subtle text-right text-xs">
        {formatAgo(conversation.lastAt, text)}
      </span>
    </Button>
  );
}

export function ConversationList({
  conversations,
  filter,
  selectedId,
  onSelect,
}: {
  conversations: readonly InboxConversation[];
  filter: InboxFilter;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const text = useInboxText();
  const [showDone, setShowDone] = useState(false);
  const groups = useMemo(
    () => groupConversations(conversations),
    [conversations],
  );
  const visible: InboxGroup[] = filter === 'all' ? [...INBOX_GROUPS] : [filter];

  if (conversations.length === 0)
    return <EmptyState message={text.empty} className="py-16" />;
  if (visible.every((group) => groups[group].length === 0))
    return <EmptyState message={text.emptyFilter} className="py-16" />;

  return (
    <div className="flex flex-col gap-6">
      {visible.map((group) => {
        const items = groups[group];
        if (items.length === 0) return null;
        // Finished conversations stay folded in the overview; picking the
        // "done" filter is itself the request to see them.
        const folded = group === 'done' && filter === 'all' && !showDone;
        return (
          <section
            key={group}
            aria-label={text.groups[group]}
            className="flex flex-col gap-1.5"
          >
            <h2 className="text-fg-muted mb-1 text-[13px] font-semibold">
              {text.groups[group]} · {items.length}
            </h2>
            {folded ? (
              <Button
                variant="outline"
                size="field"
                className="self-start"
                onClick={() => setShowDone(true)}
              >
                {text.expand(items.length)}
              </Button>
            ) : (
              <>
                {items.map((conversation) => (
                  <ConversationRow
                    key={conversation.id}
                    conversation={conversation}
                    selected={conversation.id === selectedId}
                    onSelect={() => onSelect(conversation.id)}
                  />
                ))}
                {group === 'done' && filter === 'all' ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="self-start"
                    onClick={() => setShowDone(false)}
                  >
                    {text.collapse}
                  </Button>
                ) : null}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
