import { marked } from 'marked'
import sanitizeHtml from 'sanitize-html'

// One vetted pipeline: marked renders Markdown, sanitize-html removes active content from both
// formats. Neither fetches anything; the server never resolves a remote URL while rendering.
// Images stay allowed (viewer-side loads only) so ordinary HTML artifacts keep working.
const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img'],
  allowedAttributes: {
    ...sanitizeHtml.defaults.allowedAttributes,
    img: ['src', 'alt', 'width', 'height'],
    a: ['href', 'name']
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https', 'data'] },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  // A stray `<script>` is dropped with its text instead of surfacing as visible copy.
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript']
}

export function sanitizeArtifactHtml(html: string): string {
  return sanitizeHtml(html, SANITIZE_OPTIONS)
}

export function renderArtifactPage(contentType: string, content: string): string {
  const html =
    contentType === 'text/markdown'
      ? marked.parse(content, { async: false, gfm: true })
      : content
  return sanitizeArtifactHtml(html)
}
