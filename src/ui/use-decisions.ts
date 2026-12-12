import { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';

/** Calls one resolver when the surface opens. */
export function useDecisions<T>(resolver: 'getPageDecisions' | 'getIssueDecisions') {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    invoke<T>(resolver).then(
      (reply) => setData(reply as T),
      (error) => {
        console.error(`${resolver} failed`, error);
        setFailed(true);
      },
    );
  }, [resolver]);
  return { data, failed };
}
