// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { useCallback, useEffect, useRef, useState } from 'react';

import { getInbox, getInboxSummary } from './api';

import type { InboxSummary } from './api';
import type { InboxListResponse } from '@huabu/shared/inbox';

export interface PolledResource<T> {
  /** Last successful response, kept while later polls fail. */
  data: T | null;
  /** Error of the latest attempt, cleared by the next success. */
  error: Error | null;
  /** Fetch now. Supersedes a poll that is still in flight. */
  refresh: () => Promise<void>;
}

/**
 * Poll `load` every `intervalMs` while the document is visible. Polling pauses
 * while the page is hidden and resumes (with an immediate fetch) when it shows
 * again; window focus also fetches at once. A scheduled tick is skipped while a
 * request is still pending, so a slow server is never stacked with requests.
 * `load` must be stable (a module-level function).
 */
export function usePolledResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  intervalMs: number,
): PolledResource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const pending = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const next = await load(controller.signal);
      if (controller.signal.aborted) return;
      setData(next);
      setError(null);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure instanceof Error ? failure : new Error(String(failure)));
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [load]);

  useEffect(() => {
    let timer: number | undefined;
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (document.visibilityState === 'hidden') return;
      timer = window.setInterval(() => {
        if (!pending.current) void refresh();
      }, intervalMs);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stop();
        return;
      }
      void refresh();
      start();
    };
    const onFocus = () => void refresh();

    void refresh();
    start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
      pending.current?.abort();
      pending.current = null;
    };
  }, [refresh, intervalMs]);

  return { data, error, refresh };
}

/** The Inbox page's list and connection status, refreshed every 3 seconds. */
export function useInboxData(): PolledResource<InboxListResponse> {
  return usePolledResource(getInbox, 3_000);
}

/** The "needs me" count for the entry badges, refreshed every 15 seconds. */
export function useInboxSummary(): PolledResource<InboxSummary> {
  return usePolledResource(getInboxSummary, 15_000);
}
