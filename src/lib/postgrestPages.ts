/**
 * Reads every row from a PostgREST table.
 * `supabase/config.toml` sets `max_rows = 1000`. A single response stops there and
 * looks successful, so callers must keep asking. The page size stays at that cap:
 * a shorter catalog is one request, and a full page is the only time another
 * request is required.
 *
 * Pages use a keyset on the ordered columns, not an offset. A row inserted or
 * deleted while later pages are read cannot shift the rows that were already
 * in place. The last column has to be unique.
 */
export const POSTGREST_PAGE_SIZE = 1000;

export type PageSort = { column: string; ascending: boolean };

type PageResult = {
  data: unknown;
  error: { code?: string; message?: string } | null;
};

type PageQuery = {
  order(column: string, options?: { ascending?: boolean }): PageQuery;
  or(filters: string): PageQuery;
  limit(count: number): PromiseLike<PageResult>;
};

/** PostgREST reserved characters stay literal inside double quotes. A quote in the value is doubled. */
export function quotePostgrestValue(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/** Rows strictly after this position in `columns` order. */
export function keysetFilter(columns: readonly PageSort[], values: readonly string[]): string {
  const parts: string[] = [];
  for (let index = 0; index < columns.length; index += 1) {
    const column = columns[index]!;
    const operator = column.ascending ? 'gt' : 'lt';
    const predicate = `${column.column}.${operator}.${quotePostgrestValue(values[index]!)}`;
    if (index === 0) {
      parts.push(predicate);
      continue;
    }
    const equals = columns
      .slice(0, index)
      .map((previous, previousIndex) => `${previous.column}.eq.${quotePostgrestValue(values[previousIndex]!)}`);
    parts.push(`and(${[...equals, predicate].join(',')})`);
  }
  return parts.join(',');
}

export async function readAllPages<T>(
  query: () => PageQuery,
  columns: readonly PageSort[],
  rowKey: (row: T) => string,
  cursorOf: (row: T) => string[],
): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let cursor: string[] | null = null;

  for (;;) {
    let page = query();
    for (const column of columns) page = page.order(column.column, { ascending: column.ascending });
    if (cursor) page = page.or(keysetFilter(columns, cursor));

    const { data, error } = await page.limit(POSTGREST_PAGE_SIZE);
    // An empty follow-up range is the end of the table, not a failed read.
    if (error?.code === 'PGRST103' && rows.length > 0) return rows;
    if (error) throw error;
    if (data == null) return rows;
    if (!Array.isArray(data)) throw new Error('Catalog page was incomplete. Retry.');

    const batch = data as T[];
    for (const row of batch) {
      const key = rowKey(row);
      const values = cursorOf(row);
      if (!key || values.length !== columns.length || values.some((value) => typeof value !== 'string' || value === '')) {
        throw new Error('Catalog page was incomplete. Retry.');
      }
      if (seen.has(key)) throw new Error('Catalog page was incomplete. Retry.');
      seen.add(key);
    }
    rows.push(...batch);
    if (batch.length < POSTGREST_PAGE_SIZE) return rows;
    cursor = cursorOf(batch[batch.length - 1]!);
  }
}
