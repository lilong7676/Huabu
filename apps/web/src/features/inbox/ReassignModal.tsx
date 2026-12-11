// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { useEffect, useId, useState } from 'react';

import { Button } from '@/components/Common/Button';
import { cn } from '@/components/Common/cn';
import { Loading } from '@/components/Common/Loading';
import { Modal } from '@/components/Common/Modal';
import { toast } from '@/components/Common/Toast';

import { listInboxCandidates, reassignInboxConversation } from './api';
import { errorMessage } from './model';
import { formatAgo, useInboxText } from './text';

import type {
  InboxCandidate,
  InboxConversation,
  InboxReassignRequest,
} from '@huabu/shared/inbox';
import type { ReactNode } from 'react';

type Choice = 'new' | 'triage' | `node:${number}`;

function sameNode(
  candidate: InboxCandidate,
  binding: InboxConversation['binding'],
): boolean {
  return (
    !!binding &&
    candidate.canvasId === binding.canvasId &&
    candidate.nodeId === binding.nodeId
  );
}

function ChoiceRow({
  name,
  value,
  checked,
  disabled,
  onChange,
  title,
  detail,
  note,
}: {
  name: string;
  value: Choice;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: Choice) => void;
  title: ReactNode;
  detail?: ReactNode;
  note?: ReactNode;
}) {
  return (
    <label
      className={cn(
        'border-edge-default flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm',
        checked ? 'bg-info-bg border-info-light' : 'hover:bg-hover',
        disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={() => onChange(value)}
        className="accent-fg-default mt-1 shrink-0"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-fg-default flex items-center gap-2 font-medium">
          <span className="truncate">{title}</span>
          {note ? (
            <span className="text-fg-subtle shrink-0 text-xs font-normal">
              {note}
            </span>
          ) : null}
        </span>
        {detail ? (
          <span className="text-fg-subtle truncate text-xs">{detail}</span>
        ) : null}
      </span>
    </label>
  );
}

/** "改交给…": pick another node, a new node, or send it back to triage. */
export function ReassignModal({
  conversation,
  isOpen,
  onClose,
  onDone,
}: {
  conversation: InboxConversation;
  isOpen: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const text = useInboxText();
  const name = useId();
  const [candidates, setCandidates] = useState<InboxCandidate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    setCandidates(null);
    setLoadError(null);
    setChoice(null);
    listInboxCandidates(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setCandidates(list);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [isOpen]);

  const submit = async () => {
    if (!choice) return;
    let to: InboxReassignRequest['to'];
    if (choice === 'new' || choice === 'triage') to = choice;
    else {
      const candidate = candidates?.[Number(choice.slice('node:'.length))];
      if (!candidate) return;
      to = {
        workspaceId: candidate.workspaceId,
        canvasId: candidate.canvasId,
        nodeId: candidate.nodeId,
      };
    }
    setSaving(true);
    try {
      await reassignInboxConversation(conversation.id, to);
      toast(text.reassigned, { tone: 'success' });
      onDone();
      onClose();
    } catch (failure) {
      toast(errorMessage(failure), { tone: 'danger' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={text.reassignTitle}
      description={text.reassignDescription}
      className="w-[520px]"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {text.cancel}
          </Button>
          <Button
            variant="solid"
            disabled={!choice || saving}
            onClick={() => void submit()}
          >
            {text.confirmReassign}
          </Button>
        </>
      }
    >
      <div
        role="radiogroup"
        aria-label={text.reassignTitle}
        className="flex flex-col gap-1.5"
      >
        <ChoiceRow
          name={name}
          value="new"
          checked={choice === 'new'}
          onChange={setChoice}
          title={text.newNode}
          detail={text.newNodeHint}
        />
        <ChoiceRow
          name={name}
          value="triage"
          checked={choice === 'triage'}
          onChange={setChoice}
          title={text.backToTriage}
          detail={text.backToTriageHint}
        />
        <div className="border-edge-default my-1.5 border-t" />
        {loadError ? (
          <p className="text-danger-fg text-sm">{loadError}</p>
        ) : candidates === null ? (
          <Loading layout="inline" message={text.candidatesLoading} />
        ) : candidates.length === 0 ? (
          <p className="text-fg-subtle text-sm">{text.noCandidates}</p>
        ) : (
          <div className="flex max-h-80 flex-col gap-1.5 overflow-y-auto">
            {candidates.map((candidate, index) => {
              const current = sameNode(candidate, conversation.binding);
              return (
                <ChoiceRow
                  key={`${candidate.canvasId}:${candidate.nodeId}`}
                  name={name}
                  value={`node:${index}`}
                  checked={choice === `node:${index}`}
                  disabled={current}
                  onChange={setChoice}
                  title={candidate.title}
                  note={current ? text.current : undefined}
                  detail={[
                    candidate.spaceTitle,
                    text.lastActive(formatAgo(candidate.lastActiveAt, text)),
                    candidate.summary,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                />
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
