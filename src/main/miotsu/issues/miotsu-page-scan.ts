import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuIssueReadResult, MiotsuPage } from '../../../shared/miotsu/miotsu-issue-types'
import { readMiotsuPage } from './miotsu-issue-model'
import {
  invalidRequest,
  invalidResponse,
  itemId,
  positiveCap,
  repeatedCursor,
  requestMiotsuJson,
  validCursor,
  type MiotsuReaderAccess,
  type MiotsuRequestCounter
} from './miotsu-issue-reference'

const DEFAULT_MAX_PAGES = 20
const DEFAULT_MAX_ITEMS = 2_000

export type ScanOptions<T> = Readonly<{
  query: URLSearchParams
  cursor?: string
  limit: number
  maxPages?: number
  maxItems?: number
  counter?: MiotsuRequestCounter
  parse: (value: unknown) => T | null
  /** Dedupe key; defaults to the item's durable `id`. Projects fall back to their route ref. */
  itemKey?: (value: T) => string
}>

/**
 * Walks cursor pages, deduplicating by durable id and stopping on a repeated cursor. A scan also
 * stops at the caller's page and item caps and reports `truncated`. REQ-127.
 */
export async function scanPages<T>(
  access: MiotsuReaderAccess,
  path: string,
  options: ScanOptions<T>
): Promise<MiotsuIssueReadResult<MiotsuPage<T>>> {
  const maxPages = positiveCap(options.maxPages, DEFAULT_MAX_PAGES)
  const maxItems = positiveCap(options.maxItems, DEFAULT_MAX_ITEMS)
  if (maxPages === null || maxItems === null) {
    return invalidRequest('The pagination caps must be positive integers.')
  }
  if (options.cursor !== undefined && !validCursor(options.cursor, access)) {
    return invalidRequest('The cursor is not an opaque cursor Kairo received from Miotsu.')
  }
  const items: T[] = []
  const seenIds = new Set<string>()
  const seenCursors = new Set<string>()
  let duplicates = 0
  let invalid = 0
  let cursor = options.cursor
  let pages = 0
  while (pages < maxPages) {
    if (cursor !== undefined) {
      if (seenCursors.has(cursor)) {
        return repeatedCursor()
      }
      seenCursors.add(cursor)
    }
    const pageQuery = new URLSearchParams(options.query)
    if (cursor !== undefined) {
      pageQuery.set('cursor', cursor)
    }
    const requestPath = pageQuery.size === 0 ? path : `${path}?${pageQuery.toString()}`
    const response = await requestMiotsuJson(access, requestPath, options.counter)
    if (!response.ok) {
      return response
    }
    pages += 1
    const envelope = readMiotsuPage(
      response.json,
      access.connection.manifest.limits.cursorMaxLength
    )
    if (envelope === null) {
      return invalidResponse('The Miotsu API did not return a page envelope Kairo can render.')
    }
    if (envelope.nextCursor !== null && envelope.nextCursor === cursor) {
      return repeatedCursor()
    }
    for (const raw of envelope.items) {
      const parsed = options.parse(raw)
      if (parsed === null) {
        invalid += 1
        continue
      }
      const id = options.itemKey ? options.itemKey(parsed) : itemId(parsed)
      if (id === '' || seenIds.has(id)) {
        duplicates += 1
        continue
      }
      seenIds.add(id)
      if (items.length >= maxItems) {
        return page(items, envelope.nextCursor, pages, duplicates, invalid, true)
      }
      items.push(parsed)
    }
    if (envelope.nextCursor === null) {
      return page(items, null, pages, duplicates, invalid, false)
    }
    cursor = envelope.nextCursor
  }
  return page(items, cursor ?? null, pages, duplicates, invalid, true)
}

function page<T>(
  items: T[],
  nextCursor: string | null,
  pagesFetched: number,
  duplicatesSkipped: number,
  invalidItemsSkipped: number,
  truncated: boolean
): { ok: true; value: MiotsuPage<T> } | { ok: false; error: MiotsuCredentialError } {
  return {
    ok: true,
    value: {
      items,
      nextCursor,
      pagesFetched,
      duplicatesSkipped,
      invalidItemsSkipped,
      truncated
    }
  }
}
