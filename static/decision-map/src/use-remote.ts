import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';

export type Remote<T> =
  | { status: 'loading' }
  | { status: 'failed'; retry: () => void }
  | { status: 'ready'; data: T };

/** Calls a resolver, and again whenever its input changes. Late replies are dropped. */
export function useRemote<T>(resolver: string, payload: Record<string, string> = {}): Remote<T> {
  const key = JSON.stringify(payload);
  const [attempt, setAttempt] = useState(0);
  const request = `${resolver} ${key} ${attempt}`;
  const [reply, setReply] = useState<{ request: string; data?: T; failed?: boolean } | null>(null);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let stale = false;
    invoke<T>(resolver, JSON.parse(key)).then(
      (data) => {
        if (!stale) setReply({ request, data: data as T });
      },
      (error: unknown) => {
        console.error(`${resolver} failed`, error);
        if (!stale) setReply({ request, failed: true });
      },
    );
    return () => {
      stale = true;
    };
  }, [resolver, key, request]);

  if (reply?.request !== request) return { status: 'loading' };
  if (reply.failed) return { status: 'failed', retry };
  return { status: 'ready', data: reply.data as T };
}
