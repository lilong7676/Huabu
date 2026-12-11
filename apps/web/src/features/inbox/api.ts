// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * HTTP client for the Inbox endpoints (`/api/inbox/*`). The paths stay inside
 * the feature instead of `api/_routes.ts` so the Inbox remains a self-contained
 * plugin (docs/proposals/inbox.md §10).
 */

import { apiFetch } from '@/api/_client';

import type {
  InboxCandidate,
  InboxConversation,
  InboxConversationDetail,
  InboxListResponse,
  InboxMode,
  InboxModeRequest,
  InboxReassignRequest,
  InboxSendRequest,
  InboxSettings,
  InboxSourceState,
} from '@huabu/shared/inbox';

const enc = encodeURIComponent;

const paths = {
  list: '/inbox',
  summary: '/inbox/summary',
  conversation: (id: string) => `/inbox/conversations/${enc(id)}`,
  send: (id: string) => `/inbox/conversations/${enc(id)}/send`,
  discard: (id: string) => `/inbox/conversations/${enc(id)}/discard`,
  reassign: (id: string) => `/inbox/conversations/${enc(id)}/reassign`,
  close: (id: string) => `/inbox/conversations/${enc(id)}/close`,
  mode: (id: string) => `/inbox/conversations/${enc(id)}/mode`,
  nodeMode: (id: string) => `/inbox/conversations/${enc(id)}/node-mode`,
  candidates: '/inbox/candidates',
  settings: '/inbox/settings',
  slackSignIn: '/inbox/slack/sign-in',
  slackSignOut: '/inbox/slack/sign-out',
  slackCatchUp: '/inbox/slack/catch-up',
  tidy: '/inbox/tidy',
} as const;

/** Body of `GET /api/inbox/summary`, used by the entry badges. */
export interface InboxSummary {
  needsMe: number;
  state: InboxSourceState;
}

export function getInbox(signal?: AbortSignal): Promise<InboxListResponse> {
  return apiFetch<InboxListResponse>(paths.list, {
    signal,
    fallbackMessage: 'Failed to load the Inbox',
  });
}

export function getInboxSummary(signal?: AbortSignal): Promise<InboxSummary> {
  return apiFetch<InboxSummary>(paths.summary, {
    signal,
    fallbackMessage: 'Failed to load the Inbox summary',
  });
}

export function getInboxConversation(
  id: string,
  signal?: AbortSignal,
): Promise<InboxConversationDetail> {
  return apiFetch<InboxConversationDetail>(paths.conversation(id), {
    signal,
    fallbackMessage: 'Failed to load the conversation',
  });
}

/** Send the approved reply. Every outgoing message maps to one user click. */
export function sendInboxReply(
  id: string,
  text: string,
): Promise<InboxConversation> {
  const body: InboxSendRequest = { text };
  return apiFetch<InboxConversation>(paths.send(id), {
    method: 'POST',
    json: body,
    fallbackMessage: 'Failed to send the reply',
  });
}

/** Drop the pending draft without sending it. */
export function discardInboxDraft(id: string): Promise<InboxConversation> {
  return apiFetch<InboxConversation>(paths.discard(id), {
    method: 'POST',
    fallbackMessage: 'Failed to discard the draft',
  });
}

export function reassignInboxConversation(
  id: string,
  to: InboxReassignRequest['to'],
): Promise<InboxConversation> {
  const body: InboxReassignRequest = { to };
  return apiFetch<InboxConversation>(paths.reassign(id), {
    method: 'POST',
    json: body,
    fallbackMessage: 'Failed to reassign the conversation',
  });
}

export function closeInboxConversation(id: string): Promise<InboxConversation> {
  return apiFetch<InboxConversation>(paths.close(id), {
    method: 'POST',
    fallbackMessage: 'Failed to close the conversation',
  });
}

/** Set the mode of this conversation; null follows its node. */
export function setInboxConversationMode(
  id: string,
  mode: InboxMode | null,
): Promise<InboxConversation> {
  const body: InboxModeRequest = { mode };
  return apiFetch<InboxConversation>(paths.mode(id), {
    method: 'PUT',
    json: body,
    fallbackMessage: 'Failed to change the reply mode',
  });
}

/**
 * Set the mode of the node bound to this conversation, for all of its
 * conversations; null follows the global mode. An unbound conversation
 * answers 409 with code `not_bound`.
 */
export function setInboxNodeMode(
  id: string,
  mode: InboxMode | null,
): Promise<InboxConversation> {
  const body: InboxModeRequest = { mode };
  return apiFetch<InboxConversation>(paths.nodeMode(id), {
    method: 'PUT',
    json: body,
    fallbackMessage: 'Failed to change the reply mode of the node',
  });
}

export function listInboxCandidates(
  signal?: AbortSignal,
): Promise<InboxCandidate[]> {
  return apiFetch<InboxCandidate[]>(paths.candidates, {
    signal,
    fallbackMessage: 'Failed to list candidate nodes',
  });
}

export function getInboxSettings(signal?: AbortSignal): Promise<InboxSettings> {
  return apiFetch<InboxSettings>(paths.settings, {
    signal,
    fallbackMessage: 'Failed to load Inbox settings',
  });
}

export function putInboxSettings(
  settings: InboxSettings,
): Promise<InboxSettings> {
  return apiFetch<InboxSettings>(paths.settings, {
    method: 'PUT',
    json: settings,
    fallbackMessage: 'Failed to save Inbox settings',
  });
}

/**
 * Ask the desktop app to open the Slack sign-in window (202). A server without
 * a desktop host answers 409 with code `desktop_only`.
 */
export async function startSlackSignIn(): Promise<void> {
  await apiFetch<unknown>(paths.slackSignIn, {
    method: 'POST',
    fallbackMessage: 'Failed to start the Slack sign-in',
  });
}

export async function signOutSlack(): Promise<void> {
  await apiFetch<void>(paths.slackSignOut, {
    method: 'POST',
    fallbackMessage: 'Failed to sign out of Slack',
  });
}

/** Put the Inbox Space back in its layout. */
export async function tidyInboxSpace(): Promise<void> {
  await apiFetch<void>(paths.tidy, {
    method: 'POST',
    fallbackMessage: 'Failed to tidy the Inbox canvas',
  });
}

export async function catchUpSlack(): Promise<void> {
  await apiFetch<void>(paths.slackCatchUp, {
    method: 'POST',
    fallbackMessage: 'Failed to catch up Slack',
  });
}
