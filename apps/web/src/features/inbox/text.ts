// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

/**
 * Feature-local copy for the Inbox. The Inbox lives as a plugin-like feature
 * (docs/proposals/inbox.md §10), so its strings stay here instead of the shared
 * `common.json` locale files. Chinese is the primary language; every other UI
 * language falls back to English.
 */

import { useTranslation } from 'react-i18next';

import type {
  InboxConversationStatus,
  InboxSourceState,
} from '@huabu/shared/inbox';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Chinese copy puts a space before a leading number ("上次 2 分钟前"). */
const zhGap = (text: string) => (/^\d/.test(text) ? ` ${text}` : text);

const zh = {
  locale: 'zh-CN',
  title: 'Inbox',
  backHome: 'Home',
  intro:
    '外部渠道里找你的消息先由分诊 Agent 交给合适的节点，节点里的 Agent 只起草，发不发由你决定。',
  tabsLabel: 'Inbox',
  tabConversations: '对话',
  tabSettings: '设置',
  filterLabel: '筛选',
  filterAll: '全部',
  groups: { needsMe: '需要我', active: '进行中', done: '已结束' },
  expand: (count: number) => `展开（${count}）`,
  collapse: '收起',
  empty: '还没有对话。Slack 里有人私信你或 @你 时，会出现在这里。',
  emptyFilter: '这一组里没有对话。',
  loadFailed: (message: string) => `读不到 Inbox：${message}`,
  retry: '重试',
  slack: 'Slack',
  dm: '私信',
  thread: 'thread',
  unknownPeer: '未知用户',
  state: {
    realtime: '实时已连接',
    polling: '仅轮询',
    connecting: '连接中',
    auth_failed: '登录失效',
    signed_out: '未登录',
    unsupported_version: '实时不可用',
    disabled: '已关闭',
  } satisfies Record<InboxSourceState, string>,
  status: {
    awaiting_approval: '等我批准',
    awaiting_answer: '等我回答',
    error: '出错',
    triaging: '分诊中',
    processing: '处理中',
    following: '跟进中',
    no_reply: '无需回复',
    closed: '已结束',
  } satisfies Record<InboxConversationStatus, string>,
  triaging: '分诊 Agent 正在选节点…',
  createdNode: (title: string) => `新建：${title}`,
  inSpace: (space: string) => `（${space}）`,
  boundSpace: (space: string, created: boolean) =>
    created ? `（新建，${space}）` : `（${space}）`,
  ago: (elapsed: number) => {
    if (elapsed < MINUTE) return '刚刚';
    if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} 分钟前`;
    if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} 小时前`;
    if (elapsed < 2 * DAY) return '昨天';
    return `${Math.floor(elapsed / DAY)} 天前`;
  },
  lastCatchUp: (ago: string) => `${ago}补漏过一次`,
  catchUpFailed: (error: string) => `上次补漏失败：${error}`,
  bannerAuthFailed: 'Slack 登录失效',
  bannerSignedOut: 'Slack 未登录',
  bannerSignInHint: '登录后会自动补回期间漏掉的消息。',
  bannerDegraded: (state: string) => `Slack ${state}`,
  signIn: '登录 Slack',
  reSignIn: '重新登录',
  signOut: '退出登录',
  signedOut: '已退出 Slack',
  signInWaiting: '请在弹出的窗口里登录 Slack…',
  desktopOnly: '请在桌面版登录 Slack',
  // Detail panel
  closePanel: '关闭详情',
  openInSlack: '在 Slack 打开',
  openNode: '打开节点 →',
  assignedTo: '交给了',
  notAssigned: '还没交给节点',
  triageReason: (reason: string) => `分诊理由：${reason}`,
  reassign: '改交给…',
  messages: '最近的消息',
  messagesLoading: '正在读取消息…',
  noMessages: '没有可显示的消息。',
  me: '我',
  outgoing: '待发消息',
  outgoingTarget: (where: string) => `发到 ${where}`,
  outgoingDm: '发到私信',
  draftLabel: '草稿',
  send: '发送',
  discard: '先不发',
  draftInSource:
    '草稿也已放进 Slack 的输入框。你在 Slack 里改完自己发，这张卡片会自动关掉。',
  sendError: (message: string) => `发送失败：${message}`,
  sent: '已发送',
  discarded: '草稿已作废',
  closeConversation: '结束对话',
  conversationClosed: '对话已结束',
  // Reassign dialog
  reassignTitle: '改交给…',
  reassignDescription: '之后这个对话的消息都会送到新的节点。',
  candidatesLoading: '正在读取候选节点…',
  noCandidates: '最近 30 天没有活跃过的 Agent 节点。',
  current: '当前',
  lastActive: (ago: string) => `${ago}活跃`,
  newNode: '新建节点',
  newNodeHint: '在 Inbox Space 里建一个新节点来处理',
  backToTriage: '退回分诊',
  backToTriageHint: '让分诊 Agent 重新选',
  cancel: '取消',
  confirmReassign: '交给它',
  reassigned: '已改交',
  // Settings
  settingsLoading: '正在读取设置…',
  signedInAs: (user: string | null, team: string) =>
    user ? `已登录 · ${user}（${team}）` : `已登录 · ${team}`,
  notSignedIn: '未登录',
  enabled: '启用',
  connection: '连接',
  realtime: '实时',
  realtimeLine: {
    realtime: '已连接',
    connecting: '连接中…',
    polling: '未连上，只用补漏',
    unsupported_version: '实时不可用，只用补漏',
    auth_failed: '登录失效',
    signed_out: '未登录',
    disabled: '已关闭',
  } satisfies Record<InboxSourceState, string>,
  since: (clock: string) => `，${clock} 起`,
  today: '今天',
  catchUp: '补漏',
  catchUpLine: (ago: string | null, added: number | null) =>
    ago === null
      ? '每 5 分钟一次，还没补过'
      : `每 5 分钟一次，上次${zhGap(ago)}，补到 ${added ?? 0} 条`,
  catchUpNow: '立即补漏',
  catchUpStarted: '已开始补漏',
  realtimeToggle: '实时监听（Slack 网页版内部接口；失败时自动只用补漏）',
  whichMessages: '收哪些消息',
  dmToMe: '发给我的私信',
  mentionsMe: '点名 @我 的消息',
  followReplies: '跟进中对话里回我的话（对方不带 @ 也算）',
  whichMessagesNote:
    '不收 @here、@channel、用户组、群私信闲聊和机器人。已读未读都收。',
  triageAndHandling: '分诊与处理',
  profile: 'Agent 配置（分诊节点和新建节点都用它）',
  profileDefault: '默认',
  profileUnavailable: (id: string) => `${id}（不可用）`,
  candidatesNote:
    '分诊候选：所有 Space 里最近 30 天活跃过的 Agent 节点，最多 50 个。',
  handlingNotes: '处理说明（交给节点时附在那一轮里）',
  handlingNotesPlaceholder:
    '例如：按工作区里的判断规则决定要不要回；要回就先起草，等我批准。拿不准的在节点里问我。',
  triageRules:
    '分诊规则在 Inbox Space 的「分诊规则」Note 里，也可以直接在分诊节点里告诉它。',
  openInboxSpace: '打开 Inbox Space →',
  followDaysBefore: '对方',
  followDaysAfter: '天没动静，就停止跟进',
  followDaysLabel: '跟进天数',
  notifications: '通知',
  notifyApproval: '有待发消息等我批准',
  notifyQuestion: 'Agent 问我问题',
  notifyError: '出错',
  notifyConnection: '登录失效、实时降级',
  cautionTitle: '开启前请注意',
  caution:
    '用的是 Slack 网页版的内部接口，不是官方 API：可能随时失效，也可能不符合你所在 workspace 的规定。仅供个人学习研究，使用前请先确认。',
  cautionSidekick:
    '如果还在用 Sidekick，请先退出它，否则同一条消息会被处理两次。',
  saveFailed: (message: string) => `设置没保存：${message}`,
  // Entry points
  entryLabel: (count: number) =>
    count > 0 ? `Inbox，${count} 个对话需要我处理` : 'Inbox',
};

export type InboxText = typeof zh;

const en: InboxText = {
  locale: 'en',
  title: 'Inbox',
  backHome: 'Home',
  intro:
    'Messages for you are first routed by the triage Agent to a suitable node. The Agent there only drafts; you decide what gets sent.',
  tabsLabel: 'Inbox',
  tabConversations: 'Conversations',
  tabSettings: 'Settings',
  filterLabel: 'Filter',
  filterAll: 'All',
  groups: { needsMe: 'Needs me', active: 'In progress', done: 'Done' },
  expand: (count: number) => `Show (${count})`,
  collapse: 'Hide',
  empty:
    'No conversations yet. Slack DMs and @mentions for you will show up here.',
  emptyFilter: 'No conversations in this group.',
  loadFailed: (message: string) => `Could not load the Inbox: ${message}`,
  retry: 'Retry',
  slack: 'Slack',
  dm: 'DM',
  thread: 'thread',
  unknownPeer: 'Unknown',
  state: {
    realtime: 'Live',
    polling: 'Polling only',
    connecting: 'Connecting',
    auth_failed: 'Signed out (expired)',
    signed_out: 'Not signed in',
    unsupported_version: 'Live unavailable',
    disabled: 'Off',
  },
  status: {
    awaiting_approval: 'Needs approval',
    awaiting_answer: 'Needs answer',
    error: 'Error',
    triaging: 'Triaging',
    processing: 'Working',
    following: 'Following',
    no_reply: 'No reply needed',
    closed: 'Closed',
  },
  triaging: 'Triage Agent is picking a node…',
  createdNode: (title: string) => `New: ${title}`,
  inSpace: (space: string) => ` (${space})`,
  boundSpace: (space: string, created: boolean) =>
    created ? ` (new, ${space})` : ` (${space})`,
  ago: (elapsed: number) => {
    if (elapsed < MINUTE) return 'just now';
    if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
    if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
    if (elapsed < 2 * DAY) return 'yesterday';
    return `${Math.floor(elapsed / DAY)} d ago`;
  },
  lastCatchUp: (ago: string) => `Caught up ${ago}`,
  catchUpFailed: (error: string) => `Last catch-up failed: ${error}`,
  bannerAuthFailed: 'Slack sign-in expired',
  bannerSignedOut: 'Not signed in to Slack',
  bannerSignInHint: 'Messages missed meanwhile are caught up after sign-in.',
  bannerDegraded: (state: string) => `Slack: ${state}`,
  signIn: 'Sign in to Slack',
  reSignIn: 'Sign in again',
  signOut: 'Sign out',
  signedOut: 'Signed out of Slack',
  signInWaiting: 'Sign in to Slack in the window that opened…',
  desktopOnly: 'Sign in to Slack from the desktop app',
  closePanel: 'Close details',
  openInSlack: 'Open in Slack',
  openNode: 'Open node →',
  assignedTo: 'Handled by',
  notAssigned: 'Not assigned to a node yet',
  triageReason: (reason: string) => `Triage reason: ${reason}`,
  reassign: 'Reassign…',
  messages: 'Recent messages',
  messagesLoading: 'Loading messages…',
  noMessages: 'No messages to show.',
  me: 'Me',
  outgoing: 'Draft reply',
  outgoingTarget: (where: string) => `To ${where}`,
  outgoingDm: 'To the DM',
  draftLabel: 'Draft',
  send: 'Send',
  discard: 'Not now',
  draftInSource:
    'The draft is also in the Slack composer. Edit and send it in Slack yourself and this card closes on its own.',
  sendError: (message: string) => `Could not send: ${message}`,
  sent: 'Sent',
  discarded: 'Draft discarded',
  closeConversation: 'Close conversation',
  conversationClosed: 'Conversation closed',
  reassignTitle: 'Reassign…',
  reassignDescription:
    'Later messages of this conversation go to the new node.',
  candidatesLoading: 'Loading candidate nodes…',
  noCandidates: 'No Agent node was active in the last 30 days.',
  current: 'Current',
  lastActive: (ago: string) => `active ${ago}`,
  newNode: 'New node',
  newNodeHint: 'Create a node in the Inbox Space for it',
  backToTriage: 'Back to triage',
  backToTriageHint: 'Let the triage Agent pick again',
  cancel: 'Cancel',
  confirmReassign: 'Reassign',
  reassigned: 'Reassigned',
  settingsLoading: 'Loading settings…',
  signedInAs: (user: string | null, team: string) =>
    user ? `Signed in · ${user} (${team})` : `Signed in · ${team}`,
  notSignedIn: 'Not signed in',
  enabled: 'Enabled',
  connection: 'Connection',
  realtime: 'Live',
  realtimeLine: {
    realtime: 'Connected',
    connecting: 'Connecting…',
    polling: 'Not connected, catch-up only',
    unsupported_version: 'Unavailable, catch-up only',
    auth_failed: 'Sign-in expired',
    signed_out: 'Not signed in',
    disabled: 'Off',
  },
  since: (clock: string) => ` since ${clock}`,
  today: 'today',
  catchUp: 'Catch-up',
  catchUpLine: (ago: string | null, added: number | null) =>
    ago === null
      ? 'Every 5 minutes, not run yet'
      : `Every 5 minutes, last ${ago}, ${added ?? 0} added`,
  catchUpNow: 'Catch up now',
  catchUpStarted: 'Catch-up started',
  realtimeToggle:
    'Live updates (Slack web internal API; falls back to catch-up on failure)',
  whichMessages: 'Which messages',
  dmToMe: 'DMs to me',
  mentionsMe: 'Messages that @mention me',
  followReplies:
    'Replies to me in followed conversations (even without an @mention)',
  whichMessagesNote:
    'Not included: @here, @channel, user groups, group-DM chatter and bots. Read and unread both count.',
  triageAndHandling: 'Triage and handling',
  profileDefault: 'Default',
  profile: 'Agent profile (for the triage node and new nodes)',
  profileUnavailable: (id: string) => `${id} (unavailable)`,
  candidatesNote:
    'Triage candidates: Agent nodes in any Space active in the last 30 days, up to 50.',
  handlingNotes: 'Handling notes (attached to the turn sent to the node)',
  handlingNotesPlaceholder:
    'For example: decide whether to reply by the rules in the working directory; draft first and wait for my approval. Ask me in the node when unsure.',
  triageRules:
    'Triage rules live in the "Triage rules" Note of the Inbox Space. You can also tell the triage node directly.',
  openInboxSpace: 'Open the Inbox Space →',
  followDaysBefore: 'Stop following after',
  followDaysAfter: 'days without a reply',
  followDaysLabel: 'Follow days',
  notifications: 'Notifications',
  notifyApproval: 'A draft waits for my approval',
  notifyQuestion: 'An Agent asks me a question',
  notifyError: 'Errors',
  notifyConnection: 'Sign-in expired, live updates degraded',
  cautionTitle: 'Before turning it on',
  caution:
    'This uses Slack web internal APIs, not the official API: it may break at any time and may not comply with your workspace policies. For personal study only; check before using it.',
  cautionSidekick:
    'If Sidekick is still running, quit it first, or the same message is handled twice.',
  saveFailed: (message: string) => `Settings not saved: ${message}`,
  entryLabel: (count: number) =>
    count > 0 ? `Inbox, ${count} conversations need you` : 'Inbox',
};

/** Pick the Inbox copy for the current UI language. */
export function useInboxText(): InboxText {
  const { i18n } = useTranslation();
  return (i18n.resolvedLanguage ?? i18n.language ?? '')
    .toLowerCase()
    .startsWith('zh')
    ? zh
    : en;
}

/**
 * `HH:mm` today (optionally prefixed with "今天"), otherwise a short date and
 * time, in the copy's locale.
 */
export function formatClock(
  at: number,
  text: InboxText,
  options: { sayToday?: boolean } = {},
): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(text.locale, {
    hour: '2-digit',
    minute: '2-digit',
  });
  if (date.toDateString() === new Date().toDateString())
    return options.sayToday ? `${text.today} ${time}` : time;
  return `${date.toLocaleDateString(text.locale, {
    month: 'numeric',
    day: 'numeric',
  })} ${time}`;
}

/** Relative age of a timestamp, e.g. "3 分钟前". */
export function formatAgo(at: number, text: InboxText): string {
  return text.ago(Math.max(0, Date.now() - at));
}
