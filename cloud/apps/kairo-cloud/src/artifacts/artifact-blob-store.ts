import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Queryable } from '../db/pool.js'
import { isUuid } from './artifact-ids.js'
import { ARTIFACT_LIMITS } from './artifact-limits.js'
import { isArtifactSlug } from './artifact-slug.js'

// <root>/<account-uuid>/<slug>/v<N>/{source,page.html}. Every path segment is validated before it
// reaches the filesystem, so a crafted slug or cursor cannot escape the volume.
export type ArtifactLocation = Readonly<{
  accountId: string
  slug: string
  version: number
}>

export type SweepCounts = Readonly<{ versions: number; artifacts: number; files: number }>

export type ArtifactBlobStore = {
  write(location: ArtifactLocation, files: { source: string; page: string }): Promise<void>
  readPage(location: ArtifactLocation): Promise<string | null>
  removeVersion(location: ArtifactLocation): Promise<void>
  removeArtifact(location: Omit<ArtifactLocation, 'version'>): Promise<void>
  sweep(keep: ReadonlyMap<string, ReadonlySet<number>>, cutoffMs: number): Promise<SweepCounts>
}

export function artifactStorageKey(accountId: string, slug: string): string {
  return `${accountId}/${slug}`
}

function accountDirectory(root: string, accountId: string): string {
  if (!isUuid(accountId)) {
    throw new Error('artifact account id is not a uuid')
  }
  return join(root, accountId)
}

function artifactDirectory(root: string, accountId: string, slug: string): string {
  if (!isArtifactSlug(slug)) {
    throw new Error('artifact slug is not a 26-character base32 slug')
  }
  return join(accountDirectory(root, accountId), slug)
}

function versionDirectory(root: string, location: ArtifactLocation): string {
  if (!Number.isSafeInteger(location.version) || location.version < 1) {
    throw new Error('artifact version must be a positive integer')
  }
  return join(artifactDirectory(root, location.accountId, location.slug), `v${location.version}`)
}

async function writeDurable(path: string, content: string): Promise<void> {
  const handle = await open(path, 'w')
  try {
    await handle.writeFile(content, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
}

// Metadata fsync is what makes the rename survive a power cut on the filesystems we deploy on.
async function syncDirectory(path: string): Promise<void> {
  try {
    const handle = await open(path, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    // Some platforms refuse to open a directory; the rename is still atomic there.
  }
}

async function isOlderThan(path: string, cutoffMs: number): Promise<boolean> {
  try {
    return (await stat(path)).mtimeMs < cutoffMs
  } catch {
    return false
  }
}

export function createArtifactBlobStore(root: string): ArtifactBlobStore {
  return {
    async write(location, files) {
      const directory = versionDirectory(root, location)
      await mkdir(directory, { recursive: true })
      const suffix = randomBytes(6).toString('hex')
      // Both files are written and synced before either rename, so a reader never sees half a pair.
      const sourceTemp = join(directory, `.source.${suffix}.tmp`)
      const pageTemp = join(directory, `.page.${suffix}.tmp`)
      await writeDurable(sourceTemp, files.source)
      await writeDurable(pageTemp, files.page)
      await rename(sourceTemp, join(directory, 'source'))
      await rename(pageTemp, join(directory, 'page.html'))
      await syncDirectory(directory)
    },

    async readPage(location) {
      try {
        return await readFile(join(versionDirectory(root, location), 'page.html'), 'utf8')
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') {
          return null
        }
        throw error
      }
    },

    async removeVersion(location) {
      await rm(versionDirectory(root, location), { recursive: true, force: true })
    },

    async removeArtifact({ accountId, slug }) {
      await rm(artifactDirectory(root, accountId, slug), { recursive: true, force: true })
    },

    async sweep(keep, cutoffMs) {
      const counts = { versions: 0, artifacts: 0, files: 0 }
      let accounts: string[]
      try {
        accounts = (await readdir(root, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory() && isUuid(entry.name))
          .map((entry) => entry.name)
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') {
          return counts
        }
        throw error
      }
      for (const accountId of accounts) {
        const accountDir = join(root, accountId)
        let slugs: string[]
        try {
          slugs = (await readdir(accountDir, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory() && isArtifactSlug(entry.name))
            .map((entry) => entry.name)
        } catch {
          continue
        }
        for (const slug of slugs) {
          const slugDir = join(accountDir, slug)
          const keepVersions = keep.get(artifactStorageKey(accountId, slug))
          if (keepVersions === undefined) {
            if (!(await isOlderThan(slugDir, cutoffMs))) {
              continue
            }
            await rm(slugDir, { recursive: true, force: true })
            counts.artifacts += 1
            continue
          }
          let entries: { name: string; isDirectory: () => boolean }[]
          try {
            entries = await readdir(slugDir, { withFileTypes: true })
          } catch {
            continue
          }
          for (const entry of entries) {
            const path = join(slugDir, entry.name)
            const version = entry.isDirectory() ? /^v([0-9]{1,9})$/.exec(entry.name) : null
            if (version === null) {
              if (!(await isOlderThan(path, cutoffMs))) {
                continue
              }
              await rm(path, { recursive: true, force: true })
              counts.files += 1
              continue
            }
            if (keepVersions.has(Number(version[1]))) {
              continue
            }
            if (!(await isOlderThan(path, cutoffMs))) {
              continue
            }
            await rm(path, { recursive: true, force: true })
            counts.versions += 1
          }
          // A deleted artifact's directory has nothing to keep once its versions are gone.
          if (keepVersions.size === 0 && (await isOlderThan(slugDir, cutoffMs))) {
            const remaining = await readdir(slugDir).catch(() => null)
            if (remaining !== null && remaining.length === 0) {
              await rm(slugDir, { recursive: true, force: true })
              counts.artifacts += 1
            }
          }
        }
      }
      return counts
    }
  }
}

// Rows decide what survives: the current version of a live, unexpired artifact. Rows are never
// deleted here (the slug stays reserved), only their blobs.
export async function sweepArtifactBlobs(
  db: Queryable,
  store: ArtifactBlobStore,
  now: number = Date.now()
): Promise<SweepCounts> {
  const cutoffMs = now - ARTIFACT_LIMITS.sweepGraceMs
  const result = await db.query(
    'SELECT account_id, slug, current_version, expires_at FROM artifacts WHERE deleted_at IS NULL'
  )
  const keep = new Map<string, ReadonlySet<number>>()
  for (const row of result.rows) {
    const expiresAt = new Date(String(row.expires_at)).getTime()
    if (!Number.isFinite(expiresAt) || expiresAt <= cutoffMs) {
      continue
    }
    keep.set(
      artifactStorageKey(String(row.account_id), String(row.slug)),
      new Set([Number(row.current_version)])
    )
  }
  return store.sweep(keep, cutoffMs)
}
