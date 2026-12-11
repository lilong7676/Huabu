// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * The Inbox page (`/inbox`): external conversations routed to Agent nodes,
 * with their status, the drafts waiting for approval, and the Inbox settings.
 * See docs/proposals/inbox.md §8.
 */

import { AlertTriangle, ArrowLeft, LayoutGrid, Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/Common/Button';
import { cn } from '@/components/Common/cn';
import { EmptyState } from '@/components/Common/EmptyState';
import { Loading } from '@/components/Common/Loading';
import { Spinner } from '@/components/Common/Spinner';
import { TabGroup } from '@/components/Common/TabGroup';
import { Tooltip } from '@/components/Common/Tooltip';

import { tidyInboxSpace } from './api';
import { ConversationDetail } from './ConversationDetail';
import { ConversationList } from './ConversationList';
import { InboxSettingsTab } from './InboxSettingsTab';
import { errorMessage, type InboxFilter } from './model';
import { SEGMENTED, SourceStateChip } from './parts';
import { formatAgo, formatClock, useInboxText } from './text';
import { useInboxData } from './useInboxData';
import { useSlackSignIn, type SlackSignIn } from './useSlackSignIn';

import type { InboxStatus } from '@huabu/shared/inbox';

type InboxTab = 'conversations' | 'settings';

/** Sign-in and degraded-connection notice above the tabs. */
function ConnectionBanner({
  status,
  signIn,
}: {
  status: InboxStatus;
  signIn: SlackSignIn;
}) {
  const text = useInboxText();
  const { state, detail } = status.slack;
  const needsSignIn = state === 'auth_failed' || state === 'signed_out';
  const degraded = state === 'polling' || state === 'unsupported_version';
  if (!needsSignIn && !(degraded && detail)) return null;

  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border px-4 py-3 text-[13px]',
        state === 'auth_failed'
          ? 'bg-danger-bg border-danger-light text-danger-fg'
          : 'bg-warning-bg border-warning-light text-warning-fg',
      )}
    >
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold">
          {needsSignIn
            ? state === 'auth_failed'
              ? text.bannerAuthFailed
              : text.bannerSignedOut
            : text.bannerDegraded(text.state[state])}
        </span>
        <span className="text-fg-muted">
          {needsSignIn ? text.bannerSignInHint : detail}
        </span>
      </div>
      {needsSignIn ? (
        signIn.waiting ? (
          <span className="text-fg-muted inline-flex items-center gap-1.5">
            <Spinner size="xs" />
            {text.signInWaiting}
          </span>
        ) : status.desktop ? (
          <Button
            variant="solid"
            size="field"
            disabled={signIn.starting}
            onClick={() => void signIn.start()}
          >
            {signIn.starting ? <Spinner size="xs" /> : null}
            {state === 'auth_failed' ? text.reSignIn : text.signIn}
          </Button>
        ) : (
          <span className="text-fg-muted">{text.desktopOnly}</span>
        )
      ) : null}
    </div>
  );
}

/** Full-auto notice above the tabs while the global mode in force is full. */
function FullAutoBanner({
  mode,
  onOpenSettings,
}: {
  mode: InboxStatus['mode'];
  /** Omit on the Settings tab itself. */
  onOpenSettings?: () => void;
}) {
  const text = useInboxText();
  if (mode.mode !== 'full') return null;
  return (
    <div
      role="status"
      className="bg-warning-bg border-warning-light text-warning-fg flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border px-4 py-3 text-[13px]"
    >
      <Zap aria-hidden className="size-4 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold">
          {mode.scheduled && mode.until !== null
            ? text.bannerFullUntil(formatClock(mode.until, text))
            : text.bannerFull}
        </span>
        <span className="text-fg-muted">{text.bannerFullHint}</span>
      </div>
      {onOpenSettings ? (
        <Button
          variant="outline"
          tone="warning"
          size="field"
          onClick={onOpenSettings}
        >
          {text.bannerFullSettings}
        </Button>
      ) : null}
    </div>
  );
}

export default function InboxPage() {
  const text = useInboxText();
  const navigate = useNavigate();
  const { data, error, refresh } = useInboxData();
  const refreshNow = useCallback(() => void refresh(), [refresh]);
  const [tab, setTab] = useState<InboxTab>('conversations');
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const signIn = useSlackSignIn(data?.status.slack, refreshNow);
  const status = data?.status ?? null;
  const selected =
    data?.conversations.find(
      (conversation) => conversation.id === selectedId,
    ) ?? null;

  // A conversation that disappeared from the list closes its detail.
  useEffect(() => {
    if (data && selectedId && !selected) setSelectedId(null);
  }, [data, selected, selectedId]);

  const lastCatchUp = status?.slack.lastCatchUp ?? null;

  const [tidying, setTidying] = useState(false);
  const [tidyError, setTidyError] = useState<string | null>(null);
  const tidy = useCallback(async () => {
    setTidying(true);
    setTidyError(null);
    try {
      await tidyInboxSpace();
    } catch (err) {
      setTidyError(errorMessage(err));
    } finally {
      setTidying(false);
    }
  }, []);

  return (
    <div className="bg-surface flex h-full min-h-0">
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-6 py-6 sm:px-9">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 self-start"
            onClick={() => navigate('/spaces')}
          >
            <ArrowLeft aria-hidden />
            {text.backHome}
          </Button>

          <div className="flex flex-wrap items-center gap-3.5">
            <h1 className="text-fg-default text-[26px] font-bold tracking-tight">
              {text.title}
            </h1>
            {status ? <SourceStateChip state={status.slack.state} /> : null}
            {lastCatchUp ? (
              lastCatchUp.error ? (
                <Tooltip content={lastCatchUp.error}>
                  <span className="text-danger-fg text-[13px]">
                    {text.catchUpFailed(lastCatchUp.error)}
                  </span>
                </Tooltip>
              ) : (
                <span className="text-fg-subtle text-[13px]">
                  {text.lastCatchUp(formatAgo(lastCatchUp.at, text))}
                </span>
              )
            ) : null}
            {error && data ? (
              <Tooltip content={error.message}>
                <AlertTriangle
                  aria-label={error.message}
                  className="text-warning-fg size-4"
                />
              </Tooltip>
            ) : null}
            <div className="flex-1" />
            {tidyError ? (
              <span role="alert" className="text-danger-fg text-[13px]">
                {text.tidyFailed(tidyError)}
              </span>
            ) : null}
            <Tooltip content={text.tidyHint}>
              <Button
                variant="outline"
                size="sm"
                disabled={tidying}
                onClick={() => void tidy()}
              >
                {tidying ? <Spinner /> : <LayoutGrid aria-hidden />}
                {text.tidy}
              </Button>
            </Tooltip>
            {tab === 'conversations' ? (
              <TabGroup
                size="sm"
                aria-label={text.filterLabel}
                className={SEGMENTED}
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: text.filterAll },
                  { value: 'needsMe', label: text.groups.needsMe },
                  { value: 'active', label: text.groups.active },
                  { value: 'done', label: text.groups.done },
                ]}
              />
            ) : null}
          </div>

          {status ? <ConnectionBanner status={status} signIn={signIn} /> : null}
          {status ? (
            <FullAutoBanner
              mode={status.mode}
              onOpenSettings={
                tab === 'settings' ? undefined : () => setTab('settings')
              }
            />
          ) : null}

          <TabGroup
            aria-label={text.tabsLabel}
            className={cn(SEGMENTED, 'self-start')}
            size="sm"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'conversations', label: text.tabConversations },
              { value: 'settings', label: text.tabSettings },
            ]}
          />

          {!data ? (
            error ? (
              <EmptyState
                message={text.loadFailed(errorMessage(error))}
                action={
                  <Button variant="outline" onClick={refreshNow}>
                    {text.retry}
                  </Button>
                }
              />
            ) : (
              <Loading className="py-16" />
            )
          ) : tab === 'conversations' ? (
            <ConversationList
              conversations={data.conversations}
              filter={filter}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          ) : (
            <InboxSettingsTab
              status={data.status}
              signIn={signIn}
              onStatusChange={refreshNow}
            />
          )}
        </div>
      </main>

      {tab === 'conversations' && selected && status ? (
        <aside
          aria-label={selected.peerName ?? text.unknownPeer}
          className="border-edge-default bg-sidebar w-[420px] shrink-0 overflow-y-auto border-l"
        >
          <ConversationDetail
            key={selected.id}
            conversation={selected}
            globalMode={status.mode}
            onClose={() => setSelectedId(null)}
            onChanged={refreshNow}
          />
        </aside>
      ) : null}
    </div>
  );
}
