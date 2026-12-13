import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';

export type Remote<T> =
  | { status: 'loading' }
  | { status: 'failed'; retry: () => void }
  | { status: 'ready'; data: T; refresh: () => void };

/**
 * Calls a resolver, and again whenever its input changes. Late replies are
 * dropped. refresh() keeps the current data on screen until the new data arrives.
 */
export function useRemote<T>(resolver: string, payload: Record<string, string> = {}): Remote<T> {
  const key = JSON.stringify(payload);
  const [attempt, setAttempt] = useState(0);
  const call = `${resolver} ${key}`;
  const request = `${call} ${attempt}`;
  const [reply, setReply] = useState<{ call: string; request: string; data?: T; failed?: boolean } | null>(null);
  const again = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let stale = false;
    invoke<T>(resolver, JSON.parse(key)).then(
      (data) => {
        if (!stale) setReply({ call, request, data: data as T });
      },
      (error: unknown) => {
        console.error(`${resolver} failed`, error);
        if (!stale) setReply({ call, request, failed: true });
      },
    );
    return () => {
      stale = true;
    };
  }, [resolver, key, call, request]);

  if (reply?.call !== call) return { status: 'loading' };
  if (reply.failed) return reply.request === request ? { status: 'failed', retry: again } : { status: 'loading' };
  return { status: 'ready', data: reply.data as T, refresh: again };
}
