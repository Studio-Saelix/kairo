export type RecordedRequest = {
  method: string
  url: string
  headers: Record<string, string>
  body: unknown
}

export type StoredResponse = { status: number; body: unknown }
