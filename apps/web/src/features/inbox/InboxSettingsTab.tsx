// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/Common/Button';
import { cn } from '@/components/Common/cn';
import { Input } from '@/components/Common/Input';
import { Loading } from '@/components/Common/Loading';
import { Select, type SelectOption } from '@/components/Common/Select';
import { Spinner } from '@/components/Common/Spinner';
import { TextArea } from '@/components/Common/TextArea';
import { textInputClassName } from '@/components/Common/TextInput';
import { toast } from '@/components/Common/Toast';
import { Toggle } from '@/components/Common/Toggle';
import { useAcpProfiles } from '@/hooks/useAcpProfiles';

import {
  catchUpSlack,
  getInboxSettings,
  putInboxSettings,
  signOutSlack,
} from './api';
import { errorMessage, sourceStateTone, TONE_TEXT } from './model';
import { Dot, SlackMark } from './parts';
import { formatAgo, formatClock, useInboxText } from './text';

import type { SlackSignIn } from './useSlackSignIn';
import type { InboxSettings, InboxStatus } from '@huabu/shared/inbox';
import type { ReactNode } from 'react';

const TEXT_SAVE_DELAY_MS = 600;
/** `Select` needs a string value; the empty string stands for "default". */
const DEFAULT_PROFILE = '';

function Card({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        'border-edge-default bg-surface flex min-w-0 flex-col rounded-[14px] border',
        className,
      )}
    >
      {children}
    </section>
  );
}

function CardTitle({ children }: { children: ReactNode }) {
  return <h2 className="text-fg-default text-sm font-bold">{children}</h2>;
}

function CheckRow({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  /** Omit for a fixed, always-on item. */
  onChange?: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        'text-fg-default flex items-center gap-2 text-sm',
        onChange ? 'cursor-pointer' : 'cursor-default',
      )}
    >
      <input
        type="checkbox"
        className="accent-fg-default size-4 shrink-0"
        checked={checked}
        readOnly={!onChange}
        disabled={!onChange}
        onChange={(event) => onChange?.(event.target.checked)}
      />
      {children}
    </label>
  );
}

/**
 * Settings tab of the Inbox page (docs/proposals/inbox.md §8). Every change is
 * saved right away with `PUT /api/inbox/settings`; text fields wait for a short
 * pause in typing. Saves run one after another and always send the latest
 * settings, so a slow request cannot overwrite a newer change.
 */
export function InboxSettingsTab({
  status,
  signIn,
  onStatusChange,
}: {
  status: InboxStatus;
  signIn: SlackSignIn;
  onStatusChange: () => void;
}) {
  const text = useInboxText();
  const navigate = useNavigate();
  const { profiles } = useAcpProfiles();
  const notesId = useId();
  const [settings, setSettings] = useState<InboxSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [followDaysDraft, setFollowDaysDraft] = useState<string | null>(null);
  const [slackBusy, setSlackBusy] = useState<'sign-out' | 'catch-up' | null>(
    null,
  );
  const latest = useRef<InboxSettings | null>(null);
  const revision = useRef(0);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const pendingTimer = useRef<number | undefined>(undefined);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoadError(null);
    getInboxSettings(controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        latest.current = loaded;
        setSettings(loaded);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(failure));
      });
    return controller;
  }, []);

  useEffect(() => {
    const controller = load();
    return () => controller.abort();
  }, [load]);

  const save = useCallback(() => {
    pendingTimer.current = undefined;
    const scheduledAt = revision.current;
    saveChain.current = saveChain.current.then(async () => {
      const body = latest.current;
      if (!body) return;
      try {
        const saved = await putInboxSettings(body);
        // Keep local edits made while this request was in flight.
        if (revision.current === scheduledAt) {
          latest.current = saved;
          setSettings(saved);
        }
        onStatusChange();
      } catch (failure) {
        toast(text.saveFailed(errorMessage(failure)), { tone: 'danger' });
      }
    });
  }, [onStatusChange, text]);

  // Flush a pending text save when the tab closes. Read through a ref so a
  // new `save` identity (the parent re-renders on every poll) does not run
  // this cleanup early and cut the typing pause short.
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);
  useEffect(
    () => () => {
      if (pendingTimer.current === undefined) return;
      window.clearTimeout(pendingTimer.current);
      saveRef.current();
    },
    [],
  );

  const update = (patch: Partial<InboxSettings>, delayed = false) => {
    const current = latest.current;
    if (!current) return;
    const next = { ...current, ...patch };
    latest.current = next;
    revision.current += 1;
    setSettings(next);
    window.clearTimeout(pendingTimer.current);
    if (delayed)
      pendingTimer.current = window.setTimeout(save, TEXT_SAVE_DELAY_MS);
    else save();
  };

  const updateNotify = (key: keyof InboxSettings['notify'], value: boolean) => {
    const current = latest.current;
    if (current) update({ notify: { ...current.notify, [key]: value } });
  };

  const runSlack = async (action: 'sign-out' | 'catch-up') => {
    setSlackBusy(action);
    try {
      if (action === 'sign-out') {
        await signOutSlack();
        toast(text.signedOut, { tone: 'neutral' });
      } else {
        await catchUpSlack();
        toast(text.catchUpStarted, { tone: 'success' });
      }
      onStatusChange();
    } catch (failure) {
      toast(errorMessage(failure), { tone: 'danger' });
    } finally {
      setSlackBusy(null);
    }
  };

  if (loadError)
    return (
      <div className="flex flex-col items-start gap-3 py-10">
        <p className="text-danger-fg text-sm">{loadError}</p>
        <Button variant="outline" onClick={() => load()}>
          {text.retry}
        </Button>
      </div>
    );
  if (!settings) return <Loading message={text.settingsLoading} />;

  const { slack, inboxSpace } = status;
  const stateTone = sourceStateTone(slack.state);
  const profileOptions: SelectOption[] = [
    { value: DEFAULT_PROFILE, label: text.profileDefault },
    ...profiles.map((profile) => ({
      value: profile.id,
      label: profile.alias,
      description: profile.workingDirPath,
    })),
  ];
  if (
    settings.profileId &&
    !profileOptions.some((option) => option.value === settings.profileId)
  )
    profileOptions.push({
      value: settings.profileId,
      label: text.profileUnavailable(settings.profileId),
      disabled: true,
    });
  const followDaysValue = followDaysDraft ?? String(settings.followDays);
  const followDaysParsed = Number(followDaysValue);
  const followDaysValid =
    Number.isInteger(followDaysParsed) &&
    followDaysParsed >= 1 &&
    followDaysParsed <= 30;

  const signInControl = !status.desktop ? (
    <span className="text-fg-subtle text-[13px]">{text.desktopOnly}</span>
  ) : (
    <Button
      variant="outline"
      size="field"
      disabled={signIn.starting}
      onClick={() => void signIn.start()}
    >
      {signIn.starting ? <Spinner size="xs" /> : null}
      {slack.account ? text.reSignIn : text.signIn}
    </Button>
  );

  return (
    <div className="grid max-w-[1100px] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(240px,300px)]">
      <div className="flex min-w-0 flex-col gap-5">
        <Card label={text.slack}>
          <div className="border-edge-default flex items-center gap-3 border-b px-5 py-4">
            <SlackMark size={32} />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-fg-default text-base font-bold">
                {text.slack}
              </span>
              <span className="text-fg-subtle truncate text-[13px]">
                {slack.account
                  ? text.signedInAs(
                      slack.account.userName,
                      slack.account.teamName,
                    )
                  : text.notSignedIn}
              </span>
            </div>
            <span className="text-fg-default flex items-center gap-2 text-[13px]">
              {text.enabled}
              <Toggle
                checked={settings.enabled}
                label={text.enabled}
                onChange={(enabled) => update({ enabled })}
              />
            </span>
          </div>

          <div className="border-edge-default flex flex-col gap-2.5 border-b px-5 py-4">
            <CardTitle>{text.connection}</CardTitle>
            <div className="grid grid-cols-[72px_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-[13px]">
              <span className="text-fg-subtle">{text.realtime}</span>
              <span className="text-fg-default">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 font-semibold',
                    TONE_TEXT[stateTone],
                  )}
                >
                  {slack.state === 'connecting' ? (
                    <Spinner size="xs" />
                  ) : (
                    <Dot tone={stateTone} />
                  )}
                  {text.realtimeLine[slack.state]}
                </span>
                {slack.state === 'realtime' && slack.since
                  ? text.since(
                      formatClock(slack.since, text, { sayToday: true }),
                    )
                  : null}
                {slack.detail && slack.state !== 'realtime' ? (
                  <span className="text-fg-subtle"> · {slack.detail}</span>
                ) : null}
              </span>
              <span className="text-fg-subtle">{text.catchUp}</span>
              <span className="text-fg-default flex flex-wrap items-center gap-x-2">
                {text.catchUpLine(
                  slack.lastCatchUp
                    ? formatAgo(slack.lastCatchUp.at, text)
                    : null,
                  slack.lastCatchUp?.added ?? null,
                )}
                {slack.lastCatchUp?.error ? (
                  <span className="text-danger-fg">
                    {text.catchUpFailed(slack.lastCatchUp.error)}
                  </span>
                ) : null}
                {slack.account ? (
                  <Button
                    variant="ghost"
                    tone="info"
                    size="sm"
                    className="px-1.5 py-0.5"
                    disabled={slackBusy !== null}
                    onClick={() => void runSlack('catch-up')}
                  >
                    {text.catchUpNow}
                  </Button>
                ) : null}
              </span>
            </div>
            <CheckRow
              checked={settings.realtime}
              onChange={(realtime) => update({ realtime })}
            >
              {text.realtimeToggle}
            </CheckRow>
            <div className="flex flex-wrap items-center gap-2">
              {signInControl}
              {slack.account ? (
                <Button
                  variant="outline"
                  tone="danger"
                  size="field"
                  disabled={slackBusy !== null}
                  onClick={() => void runSlack('sign-out')}
                >
                  {text.signOut}
                </Button>
              ) : null}
              {signIn.waiting ? (
                <span className="text-fg-muted inline-flex items-center gap-1.5 text-[13px]">
                  <Spinner size="xs" />
                  {text.signInWaiting}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-2 px-5 py-4">
            <CardTitle>{text.whichMessages}</CardTitle>
            <CheckRow checked>{text.dmToMe}</CheckRow>
            <CheckRow checked>{text.mentionsMe}</CheckRow>
            <CheckRow
              checked={settings.followReplies}
              onChange={(followReplies) => update({ followReplies })}
            >
              {text.followReplies}
            </CheckRow>
            <p className="text-fg-subtle text-xs">{text.whichMessagesNote}</p>
          </div>
        </Card>

        <Card label={text.triageAndHandling} className="gap-3 px-5 py-4">
          <CardTitle>{text.triageAndHandling}</CardTitle>
          <div className="flex flex-col gap-1 text-[13px]">
            <span className="text-fg-muted">{text.profile}</span>
            <Select
              appearance="field"
              className="w-full max-w-md"
              ariaLabel={text.profile}
              options={profileOptions}
              value={settings.profileId ?? DEFAULT_PROFILE}
              onChange={(value) =>
                update({ profileId: value === DEFAULT_PROFILE ? null : value })
              }
            />
          </div>
          <p className="text-fg-muted text-[13px]">{text.candidatesNote}</p>
          <div className="flex flex-col gap-1 text-[13px]">
            <label htmlFor={notesId} className="text-fg-muted">
              {text.handlingNotes}
            </label>
            <TextArea
              id={notesId}
              size="md"
              rows={3}
              maxLength={4000}
              className="w-full resize-y"
              placeholder={text.handlingNotesPlaceholder}
              value={settings.handlingNotes}
              onChange={(event) =>
                update({ handlingNotes: event.target.value }, true)
              }
            />
          </div>
          <div className="text-fg-muted flex flex-wrap items-center gap-x-1 text-[13px]">
            <span>{text.triageRules}</span>
            {inboxSpace ? (
              <Button
                variant="ghost"
                tone="info"
                className="h-auto px-0 py-0 text-[13px] font-normal enabled:hover:bg-transparent enabled:hover:underline"
                onClick={() =>
                  navigate(`/canvas/${encodeURIComponent(inboxSpace.canvasId)}`)
                }
              >
                {text.openInboxSpace}
              </Button>
            ) : null}
          </div>
          <div className="text-fg-muted flex flex-wrap items-center gap-2 text-[13px]">
            <span>{text.followDaysBefore}</span>
            <Input
              type="number"
              min={1}
              max={30}
              step={1}
              aria-label={text.followDaysLabel}
              aria-invalid={!followDaysValid}
              className={textInputClassName({
                size: 'field',
                className: 'w-16',
              })}
              value={followDaysValue}
              onChange={(event) => {
                const raw = event.target.value;
                setFollowDaysDraft(raw);
                const days = Number(raw);
                if (Number.isInteger(days) && days >= 1 && days <= 30)
                  update({ followDays: days }, true);
              }}
              onBlur={() => setFollowDaysDraft(null)}
            />
            <span>{text.followDaysAfter}</span>
          </div>
        </Card>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <Card label={text.notifications} className="gap-2 px-[18px] py-4">
          <CardTitle>{text.notifications}</CardTitle>
          <CheckRow
            checked={settings.notify.approval}
            onChange={(value) => updateNotify('approval', value)}
          >
            {text.notifyApproval}
          </CheckRow>
          <CheckRow
            checked={settings.notify.question}
            onChange={(value) => updateNotify('question', value)}
          >
            {text.notifyQuestion}
          </CheckRow>
          <CheckRow
            checked={settings.notify.error}
            onChange={(value) => updateNotify('error', value)}
          >
            {text.notifyError}
          </CheckRow>
          <CheckRow
            checked={settings.notify.connection}
            onChange={(value) => updateNotify('connection', value)}
          >
            {text.notifyConnection}
          </CheckRow>
        </Card>

        <section
          aria-label={text.cautionTitle}
          className="bg-warning-bg border-warning-light text-warning-fg flex flex-col gap-2 rounded-[14px] border px-[18px] py-4 text-[13px]"
        >
          <h2 className="text-sm font-bold">{text.cautionTitle}</h2>
          <p>{text.caution}</p>
          <p>{text.cautionSidekick}</p>
        </section>
      </div>
    </div>
  );
}
