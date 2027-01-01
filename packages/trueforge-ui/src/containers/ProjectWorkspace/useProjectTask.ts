import { useCallback, useRef, useState } from 'react';
import { useTrackAnalytics } from '../../analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '../../analytics/events.js';

export function useProjectTask() {
  const track = useTrackAnalytics();
  const sequence = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const runTask = useCallback(
    async <T>(action: string, task: () => Promise<T>, apply: (result: T) => void) => {
      const current = ++sequence.current;
      setBusy(true);
      setError('');
      // When recording activity, exclude local paths, queries, commands and project content.
      if (action !== 'load') track(AnalyticsEvents.Project.ACTION, { action });
      try {
        const result = await task();
        if (current === sequence.current) apply(result);
      } catch (cause) {
        if (current === sequence.current) setError(cause instanceof Error ? cause.message : 'Project request failed.');
      } finally {
        if (current === sequence.current) setBusy(false);
      }
    },
    [track],
  );
  return { busy, error, runTask };
}
