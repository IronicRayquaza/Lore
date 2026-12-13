import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';

/** Calls one resolver when the surface opens, and again on retry. */
export function useDecisions<T>(resolver: 'getPageDecisions' | 'getIssueDecisions') {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  useEffect(() => {
    invoke<T>(resolver).then(
      (reply) => setData(reply as T),
      (error) => {
        console.error(`${resolver} failed`, error);
        setFailed(true);
      },
    );
  }, [resolver, attempt]);
  return { data, failed, retry };
}
