// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Plus, X } from 'lucide-react';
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
import { Dot, ModePicker, SlackMark } from './parts';
import { formatAgo, formatClock, useInboxText } from './text';

import type { SlackSignIn } from './useSlackSignIn';
import type { InboxSettings, InboxStatus } from '@huabu/shared/inbox';
import type { ReactNode } from 'react';

const TEXT_SAVE_DELAY_MS = 600;
/** `Select` needs a string value; the empty string stands for "default". */
const DEFAULT_PROFILE = '';

type AutoFull = NonNullable<InboxSettings['autoFull']>;
type TimeWindow = AutoFull['windows'][number];

/** Turning the timetable on starts with the lunch break, 12:00–13:30. */
const DEFAULT_AUTO_FULL: AutoFull = {
  windows: [{ start: 720, end: 810 }],
  weekends: false,
};
const MAX_WINDOWS = 6;
const DAY_MINUTES = 24 * 60;

/** Minutes from midnight as `HH:MM`; the end of the day shows as 00:00. */
function toClock(minutes: number): string {
  const inDay = minutes % DAY_MINUTES;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(inDay / 60))}:${pad(inDay % 60)}`;
}

/** An `<input type="time">` value as minutes from midnight. */
function fromClock(value: string): number | null {
  const match = /^(\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

interface WindowDraft {
  key: number;
  start: string;
  end: string;
}

type WindowCheck =
  | { window: TimeWindow; problem: null }
  | { window: null; problem: 'incomplete' | 'order' };

/** 24:00 cannot be typed, so an end of 00:00 means the end of the day. */
function checkWindow(draft: WindowDraft): WindowCheck {
  const start = fromClock(draft.start);
  const end = fromClock(draft.end);
  if (start === null || end === null)
    return { window: null, problem: 'incomplete' };
  const until = end === 0 ? DAY_MINUTES : end;
  return start < until
    ? { window: { start, end: until }, problem: null }
    : { window: null, problem: 'order' };
}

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
 * Time windows of the scheduled full mode. Edits stay local while a window is
 * incomplete or ends before it starts; only a valid set of windows is saved.
 */
function ScheduleEditor({
  autoFull,
  onWindows,
  onWeekends,
}: {
  autoFull: AutoFull;
  onWindows: (windows: TimeWindow[], delayed: boolean) => void;
  onWeekends: (weekends: boolean) => void;
}) {
  const text = useInboxText();
  const nextKey = useRef(autoFull.windows.length);
  const [drafts, setDrafts] = useState<WindowDraft[]>(() =>
    autoFull.windows.map((window, key) => ({
      key,
      start: toClock(window.start),
      end: toClock(window.end),
    })),
  );

  const edit = (next: WindowDraft[], delayed: boolean) => {
    setDrafts(next);
    const windows = next.map((draft) => checkWindow(draft).window);
    if (windows.every((window): window is TimeWindow => window !== null))
      onWindows(windows, delayed);
  };

  const add = () => {
    const last = drafts.at(-1);
    const lastEnd = last ? checkWindow(last).window?.end : undefined;
    const start = Math.min(lastEnd ?? DEFAULT_AUTO_FULL.windows[0].start, 1380);
    nextKey.current += 1;
    edit(
      [
        ...drafts,
        {
          key: nextKey.current,
          start: toClock(start),
          end: toClock(start + 60),
        },
      ],
      false,
    );
  };

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {drafts.map((draft, index) => {
          const { problem } = checkWindow(draft);
          const setTime = (field: 'start' | 'end', value: string) =>
            edit(
              drafts.map((item) =>
                item.key === draft.key ? { ...item, [field]: value } : item,
              ),
              true,
            );
          return (
            <li key={draft.key} className="flex flex-col gap-1">
              <div className="text-fg-muted flex flex-wrap items-center gap-2 text-[13px]">
                <Input
                  type="time"
                  aria-label={text.autoFullStart(index + 1)}
                  aria-invalid={problem !== null}
                  className={textInputClassName({
                    size: 'field',
                    className: 'w-28',
                  })}
                  value={draft.start}
                  onChange={(event) => setTime('start', event.target.value)}
                />
                <span>{text.autoFullTo}</span>
                <Input
                  type="time"
                  aria-label={text.autoFullEnd(index + 1)}
                  aria-invalid={problem !== null}
                  className={textInputClassName({
                    size: 'field',
                    className: 'w-28',
                  })}
                  value={draft.end}
                  onChange={(event) => setTime('end', event.target.value)}
                />
                <Button
                  variant="ghost"
                  size="field"
                  iconOnly
                  aria-label={text.autoFullRemove(index + 1)}
                  disabled={drafts.length <= 1}
                  onClick={() =>
                    edit(
                      drafts.filter((item) => item.key !== draft.key),
                      false,
                    )
                  }
                >
                  <X aria-hidden />
                </Button>
              </div>
              {problem ? (
                <p role="alert" className="text-danger-fg text-xs">
                  {problem === 'order'
                    ? text.autoFullOrder
                    : text.autoFullIncomplete}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {drafts.length < MAX_WINDOWS ? (
        <Button
          variant="ghost"
          tone="info"
          size="sm"
          className="self-start"
          onClick={add}
        >
          <Plus aria-hidden />
          {text.autoFullAdd}
        </Button>
      ) : null}
      <CheckRow checked={autoFull.weekends} onChange={onWeekends}>
        {text.autoFullWeekends}
      </CheckRow>
    </div>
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

  const updateAutoFull = (patch: Partial<AutoFull>, delayed = false) => {
    const current = latest.current?.autoFull;
    if (current) update({ autoFull: { ...current, ...patch } }, delayed);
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

        <Card label={text.replies}>
          <div className="border-edge-default flex flex-col gap-2 border-b px-5 py-4">
            <CardTitle>{text.replies}</CardTitle>
            <ModePicker
              label={text.globalMode}
              value={settings.mode}
              semiLabel={text.modeSemiDefault}
              onChange={(mode) => {
                if (mode) update({ mode });
              }}
            />
            <div className="text-fg-muted flex flex-col gap-0.5 text-[13px]">
              <p>{text.modeSemiLine}</p>
              <p>{text.modeFullLine}</p>
            </div>
            {settings.mode === 'full' ? (
              <p
                role="note"
                className="bg-warning-bg border-warning-light text-warning-fg rounded-lg border px-3 py-2 text-[13px]"
              >
                {text.fullWarning}
              </p>
            ) : null}
            <p className="text-fg-subtle text-xs">{text.modeOverrideNote}</p>
          </div>

          <div className="border-edge-default flex flex-col gap-2 border-b px-5 py-4">
            <CheckRow
              checked={settings.autoFull !== null}
              onChange={(enabled) =>
                update({ autoFull: enabled ? DEFAULT_AUTO_FULL : null })
              }
            >
              <span className="font-bold">{text.autoFull}</span>
            </CheckRow>
            <p className="text-fg-muted text-[13px]">{text.autoFullLine}</p>
            {settings.autoFull ? (
              <ScheduleEditor
                autoFull={settings.autoFull}
                onWindows={(windows, delayed) =>
                  updateAutoFull({ windows }, delayed)
                }
                onWeekends={(weekends) => updateAutoFull({ weekends })}
              />
            ) : null}
          </div>

          <div className="flex flex-col gap-2 px-5 py-4">
            <CheckRow
              checked={settings.signReplies}
              onChange={(signReplies) => update({ signReplies })}
            >
              <span>
                <span className="font-bold">{text.signReplies}</span>
                <span className="text-fg-muted">
                  {' '}
                  · {text.signRepliesToggle}
                </span>
              </span>
            </CheckRow>
            <dl className="bg-hover text-fg-muted grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-xs">
              <dt>{text.signApproved}</dt>
              <dd className="text-fg-default">{text.signApprovedExample}</dd>
              <dt>{text.signAuto}</dt>
              <dd className="text-fg-default">{text.signAutoExample}</dd>
            </dl>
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
          <CheckRow
            checked={settings.notify.autoSent}
            onChange={(value) => updateNotify('autoSent', value)}
          >
            {text.notifyAutoSent}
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
