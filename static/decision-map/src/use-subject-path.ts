import { useCallback, useEffect, useRef, useState } from 'react';
import { view } from '@forge/bridge';

type PageHistory = Awaited<ReturnType<typeof view.createHistory>>;

function idIn(path: string): string | null {
  try {
    return decodeURIComponent(path.replace(/^\/+|\/+$/g, '')) || null;
  } catch {
    return null; // A mistyped address; show the first subject.
  }
}

/** The chosen subject, kept in the page's address so it can be shared and Back works. */
export function useSubjectPath() {
  const [id, setId] = useState<string | null>(null);
  const history = useRef<PageHistory | null>(null);

  useEffect(() => {
    let stop = () => {};
    let gone = false;
    view.createHistory().then(
      (found) => {
        if (gone) return;
        history.current = found;
        setId((chosen) => chosen ?? idIn(found.location.pathname));
        stop = found.listen((location) => setId(idIn(location.pathname)));
      },
      (error: unknown) => console.error('history failed', error),
    );
    return () => {
      gone = true;
      stop();
    };
  }, []);

  const choose = useCallback((next: string) => {
    setId(next);
    history.current?.push(`/${encodeURIComponent(next)}`);
  }, []);
  return [id, choose] as const;
}
