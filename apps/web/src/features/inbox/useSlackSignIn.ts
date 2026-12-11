// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { useCallback, useState } from 'react';

import { ApiError } from '@/api/_client';
import { toast } from '@/components/Common/Toast';

import { startSlackSignIn } from './api';
import { errorMessage } from './model';
import { useInboxText } from './text';

import type { InboxStatus } from '@huabu/shared/inbox';

export interface SlackSignIn {
  /** Ask the desktop app to open the Slack sign-in window. */
  start: () => Promise<void>;
  /** The request is in flight. */
  starting: boolean;
  /** The sign-in window is open. */
  waiting: boolean;
}

type SlackConnection = Pick<InboxStatus['slack'], 'signingIn'>;

/**
 * Slack sign-in shared by the page banner and the Settings tab. The Server
 * reports whether the desktop sign-in window is open; the page's status poll
 * picks that up, so closing the window ends the waiting note too.
 */
export function useSlackSignIn(
  slack: SlackConnection | undefined,
  onStarted: () => void,
): SlackSignIn {
  const text = useInboxText();
  const [starting, setStarting] = useState(false);

  const start = useCallback(async () => {
    setStarting(true);
    try {
      await startSlackSignIn();
      onStarted();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409)
        toast(text.desktopOnly, { tone: 'warning' });
      else toast(errorMessage(failure), { tone: 'danger' });
    } finally {
      setStarting(false);
    }
  }, [onStarted, text]);

  return { start, starting, waiting: slack?.signingIn ?? false };
}
