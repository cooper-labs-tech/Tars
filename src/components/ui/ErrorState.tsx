'use client';

import { useState, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import { Button } from './Button';

/**
 * A page that could not load what it needs.
 *
 * Five pages had this shape and only one of them, Schedules, offered a way out.
 * Settings, Projects, Usage and Extensions each printed a heading and a raw
 * error string, so the only recovery was to navigate away and come back, and a
 * gateway that was briefly down looked like a broken app. The retry is the whole
 * point: the operation that failed is nearly always worth trying again, and the
 * page already holds the function that does it.
 *
 * Never the machine's own words, as title or detail: "ECONNREFUSED
 * 127.0.0.1:9119" tells an engineer everything and a user nothing, and a path
 * or "[object Object]" tells nobody anything. They go to the console, and the
 * screen gets Tars's sentence, through `src/lib/error-sentence.ts` (the
 * Audit's M1 on #795, the rule of the whole app since). `detail` is a second
 * sentence, small, under the first.
 *
 * A retry that answers later (`onRetry` returns a promise) says so on its
 * button, Retrying… and disabled, until it answers, whatever it answers: a
 * Retry that changed nothing used to look as if it had not been pressed, and
 * a second press asked again (the Audit's N2 on #795).
 */
export function ErrorState({
  title,
  detail,
  onRetry,
  retryLabel = 'Retry',
  action,
  className = '',
}: {
  /** One sentence, in plain words, saying what failed. */
  title: string;
  /** The underlying reason, if there is one worth showing. */
  detail?: string | null;
  /** Runs the same load the page would run on mount: the button waits for it when it returns a promise. */
  onRetry?: () => void | Promise<unknown>;
  retryLabel?: string;
  /** Anything else worth offering, such as a link to the settings that fix it. */
  action?: ReactNode;
  className?: string;
}) {
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    if (!onRetry || retrying) return;
    setRetrying(true);
    try {
      await onRetry();
    } catch (err) {
      // The page says what the read brought; this is only the button's end.
      console.error('Retry failed:', err);
    } finally {
      setRetrying(false);
    }
  };
  return (
    <div
      role="alert"
      className={`flex flex-col items-center justify-center gap-3 px-6 py-10 text-center ${className}`}
    >
      <AlertCircle className="h-6 w-6 text-warning" />
      <p className="max-w-md text-sm text-foreground">{title}</p>
      {detail && (
        <p className="max-w-md break-all font-mono text-[11px] text-muted-foreground">{detail}</p>
      )}
      {(action || onRetry) && (
        <div className="flex items-center gap-2">
          {action}
          {onRetry && (
            <Button size="md" onClick={() => void retry()} disabled={retrying}>
              {retrying ? 'Retrying…' : retryLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
