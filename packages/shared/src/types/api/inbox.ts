// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * Inbox wire types: external conversations (Slack first) routed to Agent
 * nodes. See docs/proposals/inbox.md.
 */

import { z } from 'zod';

export const inboxConversationStatusSchema = z.enum([
  'triaging',
  'processing',
  'awaiting_approval',
  'awaiting_answer',
  'error',
  'following',
  'no_reply',
  'closed',
]);
export type InboxConversationStatus = z.infer<
  typeof inboxConversationStatusSchema
>;

/**
 * Who approves a reply. `semi`: every reply waits for the user. `full`: a
 * reply the node submits goes out when its turn ends, unless the node holds
 * it for approval.
 */
export const inboxModeSchema = z.enum(['semi', 'full']);
export type InboxMode = z.infer<typeof inboxModeSchema>;

/** Where a conversation's mode in force comes from, most specific first. */
export const inboxModeSourceSchema = z.enum([
  'conversation',
  'node',
  'global',
  'schedule',
]);
export type InboxModeSource = z.infer<typeof inboxModeSourceSchema>;

export const inboxNodeRefSchema = z.object({
  workspaceId: z.string().min(1).max(200),
  canvasId: z.string().min(1).max(200),
  nodeId: z.string().min(1).max(200),
});
export type InboxNodeRef = z.infer<typeof inboxNodeRefSchema>;

export const inboxBindingSchema = inboxNodeRefSchema.extend({
  nodeTitle: z.string(),
  spaceTitle: z.string(),
  /** The node was created by the Inbox for this conversation. */
  created: z.boolean(),
  reason: z.string(),
  boundAt: z.number(),
});
export type InboxBinding = z.infer<typeof inboxBindingSchema>;

export const inboxMessageSchema = z.object({
  id: z.string(),
  ts: z.string(),
  userId: z.string().nullable(),
  userName: z.string().nullable(),
  text: z.string(),
  mine: z.boolean(),
  /** Sent by the Inbox in full mode, without the user's review. */
  auto: z.boolean().optional(),
  at: z.number(),
  files: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type InboxMessage = z.infer<typeof inboxMessageSchema>;

export const inboxOutgoingSchema = z.object({
  id: z.string(),
  text: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** The same draft sits in Slack's own composer. */
  draftInSource: z.boolean(),
  sendError: z.string().nullable(),
  /** Names of the people the draft's `<@U…>` mentions point at, by user id. */
  mentions: z.record(z.string(), z.string()),
});
export type InboxOutgoing = z.infer<typeof inboxOutgoingSchema>;

export const inboxConversationSchema = z.object({
  id: z.string(),
  source: z.literal('slack'),
  channelId: z.string(),
  channelName: z.string().nullable(),
  isDm: z.boolean(),
  threadTs: z.string().nullable(),
  /** The other person who started it (or wrote to me first). */
  peerName: z.string().nullable(),
  link: z.string(),
  status: inboxConversationStatusSchema,
  statusNote: z.string().nullable(),
  lastText: z.string(),
  lastAt: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
  binding: inboxBindingSchema.nullable(),
  outgoing: inboxOutgoingSchema.nullable(),
  pendingCount: z.number(),
  /** Set on this conversation; null follows its node, then the global mode. */
  mode: inboxModeSchema.nullable(),
  /** Set on the bound node, for all its conversations; null follows global. */
  nodeMode: inboxModeSchema.nullable(),
  /** The mode in force now, and which setting decided it. */
  effectiveMode: inboxModeSchema,
  modeSource: inboxModeSourceSchema,
});
export type InboxConversation = z.infer<typeof inboxConversationSchema>;

export const inboxConversationDetailSchema = inboxConversationSchema.extend({
  messages: z.array(inboxMessageSchema),
});
export type InboxConversationDetail = z.infer<
  typeof inboxConversationDetailSchema
>;

export const inboxSourceStateSchema = z.enum([
  'signed_out',
  'connecting',
  'realtime',
  'polling',
  'auth_failed',
  'unsupported_version',
  'disabled',
]);
export type InboxSourceState = z.infer<typeof inboxSourceStateSchema>;

export const inboxStatusSchema = z.object({
  desktop: z.boolean(),
  slack: z.object({
    state: inboxSourceStateSchema,
    detail: z.string().nullable(),
    /** The desktop sign-in window is open. */
    signingIn: z.boolean(),
    since: z.number().nullable(),
    account: z
      .object({
        teamName: z.string(),
        userName: z.string().nullable(),
        workspaceUrl: z.string(),
      })
      .nullable(),
    lastCatchUp: z
      .object({
        at: z.number(),
        added: z.number(),
        error: z.string().nullable(),
      })
      .nullable(),
  }),
  /** The global mode in force now; `until` ends a scheduled full window. */
  mode: z.object({
    mode: inboxModeSchema,
    scheduled: z.boolean(),
    until: z.number().nullable(),
  }),
  inboxSpace: inboxNodeRefSchema.omit({ nodeId: true }).nullable(),
  triageNode: inboxNodeRefSchema.nullable(),
  needsMe: z.number(),
});
export type InboxStatus = z.infer<typeof inboxStatusSchema>;

export const inboxSettingsSchema = z
  .object({
    enabled: z.boolean(),
    realtime: z.boolean(),
    followReplies: z.boolean(),
    /** Agent profile for the triage node and for new conversation nodes. */
    profileId: z.string().max(255).nullable(),
    handlingNotes: z.string().max(4000),
    followDays: z.number().int().min(1).max(30),
    /** Global mode set by hand; `full` stays full whatever the schedule says. */
    mode: inboxModeSchema,
    /**
     * Full mode on a timetable while `mode` is `semi`, e.g. the lunch break.
     * Minutes from local midnight, [start, end); weekdays only unless
     * `weekends`. null: no timetable.
     */
    autoFull: z
      .object({
        windows: z
          .array(
            z
              .object({
                start: z.number().int().min(0).max(1439),
                end: z.number().int().min(1).max(1440),
              })
              .refine((w) => w.start < w.end, {
                message: 'A time window must start before it ends',
              }),
          )
          .min(1)
          .max(6),
        weekends: z.boolean(),
      })
      .nullable(),
    /** Put a signature line above replies the Inbox sends. */
    signReplies: z.boolean(),
    notify: z.object({
      approval: z.boolean(),
      question: z.boolean(),
      error: z.boolean(),
      connection: z.boolean(),
      /** A reply went out in full mode; a timetable switched the mode. */
      autoSent: z.boolean(),
    }),
  })
  .strict();
export type InboxSettings = z.infer<typeof inboxSettingsSchema>;

export const inboxListResponseSchema = z.object({
  status: inboxStatusSchema,
  conversations: z.array(inboxConversationSchema),
});
export type InboxListResponse = z.infer<typeof inboxListResponseSchema>;

export const inboxSendRequestSchema = z
  .object({ text: z.string().trim().min(1).max(40000) })
  .strict();
export type InboxSendRequest = z.infer<typeof inboxSendRequestSchema>;

export const inboxReassignRequestSchema = z
  .object({
    to: z.union([inboxNodeRefSchema, z.literal('new'), z.literal('triage')]),
  })
  .strict();
export type InboxReassignRequest = z.infer<typeof inboxReassignRequestSchema>;

/** `PUT /conversations/:id/mode` and `/conversations/:id/node-mode`. */
export const inboxModeRequestSchema = z
  .object({ mode: inboxModeSchema.nullable() })
  .strict();
export type InboxModeRequest = z.infer<typeof inboxModeRequestSchema>;

export const inboxCandidateSchema = inboxNodeRefSchema.extend({
  title: z.string(),
  spaceTitle: z.string(),
  lastActiveAt: z.number(),
  summary: z.string(),
  conversations: z.array(z.string()),
  references: z.array(z.string()),
});
export type InboxCandidate = z.infer<typeof inboxCandidateSchema>;

/** Commands an Agent node runs against the Inbox (HUABU_RFS_TOKEN auth). */
export const inboxAgentRouteRequestSchema = z
  .object({
    conversation: z.string().min(1).max(300),
    to: inboxNodeRefSchema.partial({ workspaceId: true }).optional(),
    newTitle: z.string().trim().min(1).max(120).optional(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type InboxAgentRouteRequest = z.infer<
  typeof inboxAgentRouteRequestSchema
>;

export const inboxAgentDraftRequestSchema = z
  .object({
    conversation: z.string().min(1).max(300),
    text: z.string().trim().min(1).max(40000),
    /** In full mode, wait for the user's approval anyway. */
    hold: z.boolean().optional(),
  })
  .strict();

export const inboxAgentReasonRequestSchema = z
  .object({
    conversation: z.string().min(1).max(300),
    reason: z.string().trim().max(500).default(''),
  })
  .strict();

export const inboxAgentFileRequestSchema = z
  .object({
    conversation: z.string().min(1).max(300),
    fileId: z.string().min(1).max(100),
  })
  .strict();
