'use client';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

export function CopyBlock({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 2000);
    } catch {
      // No clipboard access: the text can still be selected by hand.
    }
  };
  return (
    <div className="mt-5 flex items-start gap-4 rounded-[12px] bg-ink p-5 text-white md:p-6">
      <code className="min-w-0 grow whitespace-pre-line py-1 font-mono text-[0.92rem] leading-relaxed [overflow-wrap:anywhere]">{text}</code>
      <button
        type="button"
        onClick={copy}
        aria-label={done ? 'Copied' : label}
        className="shrink-0 rounded-[7px] bg-lilac p-2.5 text-ink transition-colors hover:bg-white"
      >
        {done ? <Check className="size-5" /> : <Copy className="size-5" />}
      </button>
      <span className="sr-only" role="status">
        {done ? 'Copied' : ''}
      </span>
    </div>
  );
}
