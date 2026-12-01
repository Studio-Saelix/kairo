const RAW_ATTACHMENT_PATH = /\/(?:chat-)?attachments\/[A-Za-z0-9._~-]+\/raw/gi
const RAW_ATTACHMENT_PATH_TEST = /\/(?:chat-)?attachments\/[A-Za-z0-9._~-]+\/raw/i

/**
 * An unsigned attachment path is a bearer capability. Redact it in any text Kairo displays, even
 * when it appears inside a title, a description or a comment. REQ-126.
 */
export function redactMiotsuAttachmentUrls(text: string): string {
  return text.replace(RAW_ATTACHMENT_PATH, '/attachments/[redacted]/raw')
}

/** True when a URL points at an unsigned raw attachment path. */
export function isMiotsuAttachmentRawUrl(url: string): boolean {
  return RAW_ATTACHMENT_PATH_TEST.test(url)
}
