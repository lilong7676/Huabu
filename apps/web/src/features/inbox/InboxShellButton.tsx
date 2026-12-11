// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Inbox } from 'lucide-react';

import { Button } from '@/components/Common/Button';
import { getElectronBridge } from '@/hooks/useElectron';

import { CountPill } from './parts';
import { useInboxText } from './text';
import { useInboxSummary } from './useInboxData';

import type { DesktopTabResult } from '@huabu/shared/desktop-tabs';
import type { CSSProperties } from 'react';

/**
 * Inbox button in the desktop tab strip. The strip lives outside the router, so
 * it asks the desktop app to activate Home with `{ openInbox: true }` as router
 * state; Home's `InboxEntryButton` then moves to `/inbox`.
 */
export function InboxShellButton({
  run,
  disabled,
}: {
  /** The strip's action runner, which reports a failed result in the strip. */
  run: (action: Promise<DesktopTabResult>) => void;
  disabled?: boolean;
}) {
  const text = useInboxText();
  const { data } = useInboxSummary();
  const count = data?.needsMe ?? 0;

  return (
    <Button
      variant="ghost"
      size="md"
      iconOnly
      className="relative shrink-0"
      style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
      aria-label={text.entryLabel(count)}
      disabled={disabled}
      onClick={() => {
        const tabs = getElectronBridge()?.tabs;
        if (!tabs) return;
        run(
          tabs.open({
            canvasId: null,
            homePath: '/spaces',
            state: { openInbox: true },
          }),
        );
      }}
    >
      <Inbox aria-hidden />
      <CountPill
        count={count}
        className="pointer-events-none absolute -top-0.5 -right-1"
      />
    </Button>
  );
}
