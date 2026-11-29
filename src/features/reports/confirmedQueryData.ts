/**
 * Data from a report query only after that query has succeeded.
 * Undefined means the figure is not known yet: still loading, disabled, or failed.
 * A background refetch keeps the last success until that refetch itself fails.
 */
export function confirmedQueryData<T>(query: {
  data?: T;
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
}): T | undefined {
  if (query.isLoading || query.isError || query.error != null) return undefined;
  return query.data;
}
