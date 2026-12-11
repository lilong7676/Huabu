// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Inbox } from 'lucide-react';
import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Button } from '@/components/Common/Button';

import { CountPill } from './parts';
import { useInboxText } from './text';
import { useInboxSummary } from './useInboxData';

/** Router state the desktop app sets when an Inbox notification is clicked. */
function wantsInbox(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as { openInbox?: unknown }).openInbox === true
  );
}

/**
 * Home's entry to the Inbox, with the "needs me" count. The desktop app opens
 * Home with `{ openInbox: true }` as router state (from a notification or the
 * tab strip's Inbox button); Home forwards that to `/inbox`.
 */
export function InboxEntryButton() {
  const text = useInboxText();
  const navigate = useNavigate();
  const location = useLocation();
  const { data } = useInboxSummary();
  const count = data?.needsMe ?? 0;

  useEffect(() => {
    if (wantsInbox(location.state)) navigate('/inbox', { replace: true });
  }, [location.key, location.state, navigate]);

  return (
    <Button
      variant="outline"
      tone="neutral"
      className="h-9 shrink-0"
      aria-label={text.entryLabel(count)}
      onClick={() => navigate('/inbox')}
    >
      <Inbox aria-hidden />
      {text.title}
      <CountPill count={count} />
    </Button>
  );
}
