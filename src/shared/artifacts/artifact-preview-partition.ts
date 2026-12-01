/**
 * Non-persistent on purpose: a partition without `persist:` keeps its storage in memory for this run,
 * so artifact bytes never share cookies, cache or storage with the user's browsing profiles.
 */
export const ARTIFACT_PREVIEW_PARTITION = 'orca-artifact-preview'
