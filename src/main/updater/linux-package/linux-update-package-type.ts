import { existsSync, readFileSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import {
  hasTrustedPackageManagerFor,
  trustedPackageManagerAvailable
} from './linux-package-install-command'
import { CLI_COMMAND_NAME } from '../../../shared/app-lifecycle/identity/product-identity'
import type { LinuxRootPackageType } from '../../../shared/updater/update-status-types'

export type LinuxPackageType = LinuxRootPackageType | 'non-root' | 'unusable'

let cachedPackageType: LinuxPackageType | undefined
let packageTypeLoad: Promise<LinuxPackageType> | null = null
let cachedExternallyManaged: boolean | undefined
let externallyManagedLoad: Promise<boolean> | null = null

function warnMarkerUnusable(detail: string): void {
  console.warn(`[updater] linux package-type marker unusable: ${detail}`)
}

function isAbsolutePathString(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && !value.includes('\0') && path.isAbsolute(value)
  )
}

function isInsideDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return (
    relative.length > 0 &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

export function isLegacyAppImageRuntimeIdentity(identity: {
  appImagePath: unknown
  appDirPath: unknown
  execPath: unknown
  resourcesPath: unknown
}): boolean {
  if (
    !isAbsolutePathString(identity.appImagePath) ||
    !isAbsolutePathString(identity.appDirPath) ||
    !isAbsolutePathString(identity.execPath) ||
    !isAbsolutePathString(identity.resourcesPath)
  ) {
    return false
  }
  return (
    isInsideDirectory(identity.appDirPath, identity.execPath) &&
    isInsideDirectory(identity.appDirPath, identity.resourcesPath)
  )
}

function hasLegacyAppImageRuntimeIdentity(resourcesPath: unknown): boolean {
  return isLegacyAppImageRuntimeIdentity({
    appImagePath: process.env.APPIMAGE,
    appDirPath: process.env.APPDIR,
    execPath: process.execPath,
    resourcesPath
  })
}

function interpretPackageTypeMarker(raw: string): LinuxPackageType {
  const value = raw.trim()
  if (value === 'deb' || value === 'rpm') {
    return value
  }
  if (value === 'AppImage') {
    return 'non-root'
  }
  warnMarkerUnusable('marker is not AppImage, deb, or rpm')
  return 'unusable'
}

function interpretPackageTypeReadFailure(error: unknown, resourcesPath: string): LinuxPackageType {
  if (
    (error as NodeJS.ErrnoException)?.code === 'ENOENT' &&
    hasLegacyAppImageRuntimeIdentity(resourcesPath)
  ) {
    return 'non-root'
  }
  warnMarkerUnusable(
    (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'marker missing' : 'marker unreadable'
  )
  return 'unusable'
}

function resolveMarkerPath(): { ok: true; path: string } | { ok: false; type: LinuxPackageType } {
  if (process.platform !== 'linux' || !app.isPackaged) {
    return { ok: false, type: 'non-root' }
  }
  const resourcesPath = process.resourcesPath
  if (typeof resourcesPath !== 'string' || resourcesPath.length === 0) {
    warnMarkerUnusable('resourcesPath unavailable')
    return { ok: false, type: 'unusable' }
  }
  return { ok: true, path: path.join(resourcesPath, 'package-type') }
}

function readPackageTypeMarker(): LinuxPackageType {
  const marker = resolveMarkerPath()
  if (!marker.ok) {
    return marker.type
  }
  try {
    return interpretPackageTypeMarker(readFileSync(marker.path, 'utf8'))
  } catch (error) {
    return interpretPackageTypeReadFailure(error, process.resourcesPath)
  }
}

async function loadPackageTypeMarkerAsync(): Promise<LinuxPackageType> {
  const marker = resolveMarkerPath()
  if (!marker.ok) {
    return marker.type
  }
  try {
    return interpretPackageTypeMarker(await readFile(marker.path, 'utf8'))
  } catch (error) {
    return interpretPackageTypeReadFailure(error, process.resourcesPath)
  }
}

/** Packaged Linux builds require a valid marker, except legacy AppImages with a missing marker. */
export function getLinuxPackageType(): LinuxPackageType {
  if (cachedPackageType === undefined) {
    cachedPackageType = readPackageTypeMarker()
  }
  return cachedPackageType
}

/** Async form for event-loop handlers; shares the cached verdict with the sync getter. */
export async function resolveLinuxPackageTypeAsync(): Promise<LinuxPackageType> {
  if (cachedPackageType !== undefined) {
    return cachedPackageType
  }
  packageTypeLoad ??= (async () => {
    cachedPackageType ??= await loadPackageTypeMarkerAsync()
    return cachedPackageType
  })()
  return packageTypeLoad
}

export function getLinuxRootPackageType(): LinuxRootPackageType | null {
  const packageType = getLinuxPackageType()
  return packageType === 'deb' || packageType === 'rpm' ? packageType : null
}

export async function resolveLinuxRootPackageTypeAsync(): Promise<LinuxRootPackageType | null> {
  const packageType = await resolveLinuxPackageTypeAsync()
  return packageType === 'deb' || packageType === 'rpm' ? packageType : null
}

// electron-builder's deb.packageName. dpkg writes this list for every package it installs.
const DPKG_FILE_LIST = `/var/lib/dpkg/info/${CLI_COMMAND_NAME}.list`

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

/** Repackagers can inherit deb/rpm markers; require the same manager discovery used for installation. */
export function isExternallyManagedLinuxInstall(): boolean {
  if (cachedExternallyManaged === undefined) {
    const packageType = getLinuxRootPackageType()
    cachedExternallyManaged =
      packageType !== null &&
      (!hasTrustedPackageManagerFor(packageType) ||
        // Why: Arch ships dpkg, and a pacman package built from our .deb keeps the deb marker.
        // `dpkg -i` there unpacks over pacman's files before its dependency check fails.
        (packageType === 'deb' && !existsSync(DPKG_FILE_LIST)))
  }
  return cachedExternallyManaged
}

/** Async form for event-loop handlers; shares the cached verdict with the sync getter. */
export async function detectExternallyManagedLinuxInstall(): Promise<boolean> {
  if (cachedExternallyManaged !== undefined) {
    return cachedExternallyManaged
  }
  externallyManagedLoad ??= (async () => {
    const packageType = await resolveLinuxRootPackageTypeAsync()
    if (packageType === null) {
      cachedExternallyManaged ??= false
      return cachedExternallyManaged
    }
    const dpkgInstalled = packageType === 'deb' ? await exists(DPKG_FILE_LIST) : true
    cachedExternallyManaged ??=
      !(await trustedPackageManagerAvailable(packageType)) ||
      (packageType === 'deb' && !dpkgInstalled)
    return cachedExternallyManaged
  })()
  return externallyManagedLoad
}
