import { describe, expect, it } from 'vitest'
import { isMiotsuAttachmentRawUrl, redactMiotsuAttachmentUrls } from './miotsu-text-redaction'

describe('Miotsu attachment URL redaction', () => {
  it('redacts both unsigned raw attachment path shapes', () => {
    const text =
      'see /attachments/7d444840-9dc0-11d1-b245-5ffdce74fad2/raw and /chat-attachments/8e555951-aed1-22e2-c356-6004f85bfbe3/raw now'
    const redacted = redactMiotsuAttachmentUrls(text)
    expect(redacted).not.toContain('/attachments/7d444840')
    expect(redacted).not.toContain('/chat-attachments/8e555951')
    expect(redacted.match(/\[redacted\]/g)).toHaveLength(2)
  })

  it('leaves ordinary text and signed URLs alone', () => {
    const text = 'https://miotsu.example.test/acme/issue/MKT-42 has no attachment path'
    expect(redactMiotsuAttachmentUrls(text)).toBe(text)
  })

  it('detects an attachment path inside a URL', () => {
    expect(
      isMiotsuAttachmentRawUrl(
        'https://miotsu.example.test/attachments/7d444840-9dc0-11d1-b245-5ffdce74fad2/raw'
      )
    ).toBe(true)
    expect(isMiotsuAttachmentRawUrl('https://miotsu.example.test/acme/issue/MKT-42')).toBe(false)
  })
})
