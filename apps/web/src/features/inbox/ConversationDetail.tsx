// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Paperclip, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { ApiError } from '@/api/_client';
import { Button } from '@/components/Common/Button';
import { cn } from '@/components/Common/cn';
import { Loading } from '@/components/Common/Loading';
import { Spinner } from '@/components/Common/Spinner';
import { TextArea } from '@/components/Common/TextArea';
import { toast } from '@/components/Common/Toast';

import {
  closeInboxConversation,
  discardInboxDraft,
  getInboxConversation,
  sendInboxReply,
  setInboxConversationMode,
  setInboxNodeMode,
} from './api';
import {
  conversationPlace,
  errorMessage,
  mentionsToNames,
  namesToMentions,
  nodePath,
  safeExternalUrl,
} from './model';
import { Dot, ModePicker, StatusPill } from './parts';
import { ReassignModal } from './ReassignModal';
import { formatClock, useInboxText } from './text';

import type {
  InboxConversation,
  InboxMessage,
  InboxMode,
  InboxOutgoing,
  InboxStatus,
} from '@huabu/shared/inbox';

const LINK_BUTTON =
  'h-auto px-0 py-0 text-[13px] font-normal enabled:hover:bg-transparent enabled:hover:underline';

function MessageBubble({ message }: { message: InboxMessage }) {
  const text = useInboxText();
  return (
    <div
      className={cn(
        'flex flex-col gap-0.5 rounded-[10px] border px-3 py-2.5',
        message.mine
          ? 'bg-info-bg border-info-light ml-8'
          : 'bg-surface border-edge-default mr-8',
      )}
    >
      <div className="text-fg-subtle text-xs">
        {message.mine ? text.me : (message.userName ?? text.unknownPeer)} ·{' '}
        {formatClock(message.at, text)}
        {message.mine && message.auto ? (
          <span className="text-warning-fg"> · {text.sentByFullAuto}</span>
        ) : null}
      </div>
      <div className="text-fg-default text-sm break-words whitespace-pre-wrap">
        {message.text}
      </div>
      {message.files.length > 0 ? (
        <ul className="mt-1 flex flex-wrap gap-1.5">
          {message.files.map((file) => (
            <li
              key={file.id}
              className="bg-hover text-fg-muted inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-xs"
            >
              <Paperclip aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{file.name}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The draft waiting for approval. While the person has not typed, the card
 * follows the Agent's latest version of the draft; once they edit, their text
 * stays. Keyed by the draft id, so a new draft starts fresh.
 */
function OutgoingCard({
  conversation,
  outgoing,
  onChanged,
}: {
  conversation: InboxConversation;
  outgoing: InboxOutgoing;
  onChanged: () => void;
}) {
  const text = useInboxText();
  const textareaId = useId();
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState<'send' | 'discard' | null>(null);
  const value = edited ?? mentionsToNames(outgoing.text, outgoing.mentions);

  const run = async (action: 'send' | 'discard') => {
    setBusy(action);
    try {
      if (action === 'send') {
        await sendInboxReply(
          conversation.id,
          namesToMentions(value.trim(), outgoing.mentions),
        );
        toast(text.sent, { tone: 'success' });
      } else {
        await discardInboxDraft(conversation.id);
        toast(text.discarded, { tone: 'neutral' });
      }
      onChanged();
    } catch (failure) {
      toast(errorMessage(failure), { tone: 'danger' });
      onChanged();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-label={text.outgoing}
      className="bg-surface border-warning-light flex flex-col gap-2.5 rounded-xl border p-3.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-warning-fg inline-flex items-center gap-1.5 text-xs font-semibold">
          <Dot tone="warning" />
          {text.outgoing}
        </span>
        <span className="text-fg-subtle text-xs">
          {conversation.isDm
            ? text.outgoingDm
            : text.outgoingTarget(conversationPlace(conversation, text))}
        </span>
      </div>
      <label htmlFor={textareaId} className="sr-only">
        {text.draftLabel}
      </label>
      <TextArea
        id={textareaId}
        size="md"
        rows={5}
        className="w-full resize-y"
        value={value}
        disabled={busy !== null}
        onChange={(event) => setEdited(event.target.value)}
      />
      {outgoing.sendError ? (
        <p className="text-danger-fg text-xs">
          {text.sendError(outgoing.sendError)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="solid"
          disabled={busy !== null || !value.trim()}
          onClick={() => void run('send')}
        >
          {busy === 'send' ? <Spinner size="xs" /> : null}
          {text.send}
        </Button>
        <Button
          variant="outline"
          disabled={busy !== null}
          onClick={() => void run('discard')}
        >
          {text.discard}
        </Button>
      </div>
      {outgoing.draftInSource ? (
        <p className="text-fg-subtle text-xs">{text.draftInSource}</p>
      ) : null}
      {conversation.effectiveMode === 'full' ? (
        <p className="text-warning-fg text-xs">{text.draftBeforeFull}</p>
      ) : null}
    </section>
  );
}

type ModeTarget = 'conversation' | 'node';

/**
 * "回复方式": the mode of this conversation, the mode of its node (for all the
 * node's conversations), and which setting is in force now.
 */
function ReplyModeBlock({
  conversation,
  globalMode,
  onSaved,
  onChanged,
}: {
  conversation: InboxConversation;
  globalMode: InboxStatus['mode'];
  onSaved: (next: InboxConversation) => void;
  onChanged: () => void;
}) {
  const text = useInboxText();
  const [busy, setBusy] = useState<{
    target: ModeTarget;
    mode: InboxMode | null;
  } | null>(null);
  const { binding } = conversation;

  const change = async (target: ModeTarget, mode: InboxMode | null) => {
    if (busy) return;
    setBusy({ target, mode });
    try {
      onSaved(
        target === 'conversation'
          ? await setInboxConversationMode(conversation.id, mode)
          : await setInboxNodeMode(conversation.id, mode),
      );
    } catch (failure) {
      toast(
        failure instanceof ApiError && failure.code === 'not_bound'
          ? text.notBound
          : errorMessage(failure),
        { tone: 'danger' },
      );
      onChanged();
    } finally {
      setBusy(null);
    }
  };

  const until =
    globalMode.scheduled && globalMode.until !== null
      ? formatClock(globalMode.until, text)
      : null;
  // Show the choice being saved right away.
  const shown = (target: ModeTarget, value: InboxMode | null) =>
    busy?.target === target ? busy.mode : value;

  return (
    <section
      aria-label={text.replies}
      aria-busy={busy !== null}
      className="bg-surface border-edge-default flex flex-col gap-2.5 rounded-[10px] border px-3 py-2.5"
    >
      <span className="text-fg-subtle text-xs">{text.replies}</span>
      <div className="flex flex-col gap-1">
        <span className="text-fg-muted text-[13px]">
          {text.modeThisConversation}
        </span>
        <ModePicker
          label={text.modeThisConversation}
          value={shown('conversation', conversation.mode)}
          inheritLabel={binding ? text.modeFollowNode : text.modeFollowGlobal}
          onChange={(mode) => void change('conversation', mode)}
        />
      </div>
      {binding ? (
        <div className="flex flex-col gap-1">
          <span className="text-fg-muted text-[13px] break-words">
            {text.modeNodeAll(binding.nodeTitle)}
          </span>
          <ModePicker
            label={text.modeNodeAll(binding.nodeTitle)}
            value={shown('node', conversation.nodeMode)}
            inheritLabel={text.modeFollowGlobal}
            onChange={(mode) => void change('node', mode)}
          />
        </div>
      ) : null}
      <p
        className={cn(
          'inline-flex items-center gap-1.5 text-[13px]',
          conversation.effectiveMode === 'full'
            ? 'text-warning-fg'
            : 'text-fg-muted',
        )}
      >
        {busy ? <Spinner size="xs" /> : null}
        {text.modeInForce(
          text.modeName[conversation.effectiveMode],
          text.modeSource(conversation.modeSource, until),
        )}
      </p>
    </section>
  );
}

/**
 * Right-hand detail of one conversation: where it was routed, the recent
 * messages, and the draft waiting for approval. `conversation` comes from the
 * page's 3-second poll; the messages are re-read whenever it changes.
 */
export function ConversationDetail({
  conversation: polled,
  globalMode,
  onClose,
  onChanged,
}: {
  conversation: InboxConversation;
  globalMode: InboxStatus['mode'];
  onClose: () => void;
  onChanged: () => void;
}) {
  const text = useInboxText();
  const navigate = useNavigate();
  const [messages, setMessages] = useState<InboxMessage[] | null>(null);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [reassigning, setReassigning] = useState(false);
  const [closing, setClosing] = useState(false);
  // The conversation a mode change returned, shown until the next poll
  // replaces the one it was saved against.
  const [saved, setSaved] = useState<{
    base: InboxConversation;
    next: InboxConversation;
  } | null>(null);
  const conversation = saved?.base === polled ? saved.next : polled;
  const { binding, outgoing } = conversation;
  // Read when a save returns, so a poll that landed meanwhile is the base.
  const latestPolled = useRef(polled);
  useEffect(() => {
    latestPolled.current = polled;
  }, [polled]);
  const slackUrl = safeExternalUrl(conversation.link);

  useEffect(() => {
    const controller = new AbortController();
    getInboxConversation(conversation.id, controller.signal)
      .then((detail) => {
        if (controller.signal.aborted) return;
        setMessages(detail.messages);
        setMessagesError(null);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setMessagesError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [conversation.id, conversation.updatedAt]);

  const modeSaved = (next: InboxConversation) => {
    setSaved({ base: latestPolled.current, next });
    onChanged();
  };

  const close = async () => {
    setClosing(true);
    try {
      await closeInboxConversation(conversation.id);
      toast(text.conversationClosed, { tone: 'neutral' });
      onChanged();
    } catch (failure) {
      toast(errorMessage(failure), { tone: 'danger' });
    } finally {
      setClosing(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 p-6">
      {/* Stays in view while the messages and the draft scroll under it. */}
      <div className="bg-sidebar border-edge-default sticky top-0 z-10 -mx-6 -mt-6 flex items-start gap-2 border-b px-6 pt-6 pb-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="text-fg-default text-[17px] font-bold">
              {conversation.peerName ?? text.unknownPeer}
            </h2>
            <span className="text-fg-subtle text-[13px]">
              {conversationPlace(conversation, text)}
            </span>
            <StatusPill
              status={conversation.status}
              note={conversation.statusNote}
            />
          </div>
          <div className="flex flex-wrap gap-3.5">
            {slackUrl ? (
              <a
                href={slackUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-info-fg text-[13px] hover:underline"
              >
                {text.openInSlack}
              </a>
            ) : null}
            {binding ? (
              <Button
                variant="ghost"
                tone="info"
                className={LINK_BUTTON}
                onClick={() => navigate(nodePath(binding))}
              >
                {text.openNode}
              </Button>
            ) : null}
          </div>
        </div>
        <Button
          variant="ghost"
          size="md"
          iconOnly
          aria-label={text.closePanel}
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>

      {conversation.status === 'error' && conversation.statusNote ? (
        <p className="bg-danger-bg text-danger-fg rounded-lg px-3 py-2 text-[13px]">
          {conversation.statusNote}
        </p>
      ) : null}

      <div className="bg-surface border-edge-default flex flex-wrap items-center gap-2.5 rounded-[10px] border px-3 py-2.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-fg-subtle text-xs">{text.assignedTo}</span>
          {binding ? (
            <>
              <span className="text-[13px]">
                <Button
                  variant="ghost"
                  tone="info"
                  className={cn(LINK_BUTTON, 'inline-flex')}
                  onClick={() => navigate(nodePath(binding))}
                >
                  {binding.nodeTitle}
                </Button>
                <span className="text-fg-muted">
                  {text.boundSpace(binding.spaceTitle, binding.created)}
                </span>
              </span>
              {binding.reason ? (
                <span className="text-fg-subtle text-xs">
                  {text.triageReason(binding.reason)}
                </span>
              ) : null}
            </>
          ) : conversation.status === 'triaging' ? (
            <span className="text-fg-muted inline-flex items-center gap-1.5 text-[13px]">
              <Spinner size="xs" />
              {text.triaging}
            </span>
          ) : (
            <span className="text-fg-muted text-[13px]">
              {text.notAssigned}
            </span>
          )}
        </div>
        <Button
          variant="outline"
          size="field"
          onClick={() => setReassigning(true)}
        >
          {text.reassign}
        </Button>
      </div>

      <ReplyModeBlock
        conversation={conversation}
        globalMode={globalMode}
        onSaved={modeSaved}
        onChanged={onChanged}
      />

      <section aria-label={text.messages} className="flex flex-col gap-2">
        {messagesError && !messages ? (
          <p className="text-danger-fg text-[13px]">{messagesError}</p>
        ) : messages === null ? (
          <Loading layout="inline" message={text.messagesLoading} />
        ) : messages.length === 0 ? (
          <p className="text-fg-subtle text-[13px]">{text.noMessages}</p>
        ) : (
          messages.map((message) => (
            <MessageBubble key={message.id} message={message} />
          ))
        )}
      </section>

      {outgoing ? (
        <OutgoingCard
          // A new draft from the node replaces what was being edited.
          key={`${outgoing.id}:${outgoing.updatedAt}`}
          conversation={conversation}
          outgoing={outgoing}
          onChanged={onChanged}
        />
      ) : null}

      {conversation.status !== 'closed' ? (
        <Button
          variant="ghost"
          className="self-start"
          disabled={closing}
          onClick={() => void close()}
        >
          {text.closeConversation}
        </Button>
      ) : null}

      <ReassignModal
        conversation={conversation}
        isOpen={reassigning}
        onClose={() => setReassigning(false)}
        onDone={onChanged}
      />
    </div>
  );
}
