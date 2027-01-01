import { useCallback, useEffect, useRef } from 'react';
import { logUsage } from './usage.ts';

const SETTLE_MS = 1500;
const MIN_QUERY_LENGTH = 2;

/**
 * Records a search without hits once the text has stood still. `searchedQuery` is the query
 * `results` answer. The returned function records a pending miss at once, for a text the user
 * commits before it has settled.
 */
export function useSearchMiss(
  query: string,
  searchedQuery: string,
  results: readonly unknown[] | undefined,
): () => void {
  const pending = useRef<string | null>(null);
  const recorded = useRef<string | null>(null);

  const record = useCallback(() => {
    const miss = pending.current;
    pending.current = null;
    if (miss !== null && miss !== recorded.current) {
      recorded.current = miss;
      logUsage('search_miss', miss);
    }
  }, []);

  const isMiss =
    query === searchedQuery && query.trim().length >= MIN_QUERY_LENGTH && results?.length === 0;

  useEffect(() => {
    if (!isMiss) {
      return;
    }
    pending.current = query.trim();
    const timeout = setTimeout(record, SETTLE_MS);
    return () => {
      clearTimeout(timeout);
      pending.current = null;
    };
  }, [isMiss, query, record]);

  return record;
}
