/**
 * Every key the cloud API puts in an artifact object. The server suite pins responses to this list and
 * the desktop wire test builds its fixtures from it, so a field rename breaks both instead of drifting.
 */
export const ARTIFACT_WIRE_KEYS = [
  'byteSize',
  'createdAt',
  'deletedAt',
  'expiresAt',
  'originalFileName',
  'renderedContentType',
  'slug',
  'sourceContentType',
  'title',
  'updatedAt',
  'version'
] as const
