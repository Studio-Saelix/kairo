import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../../../preload/api/plugins/plugin-host-api'
import {
  isSameGitRepository,
  OFFICIAL_MARKETPLACE_GIT_SOURCE,
  type PluginMarketplaceGitSource
} from '../../../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginInstallLinkCatalog } from '../../../../../shared/plugins/catalog/plugin-install-link'
import { usePluginPreviewRequestStore } from '@/store/plugins/navigation/plugin-preview-request'

export type { PluginCatalogToAdd } from '@/store/plugins/navigation/plugin-preview-request'

/** The source an install link names. The official catalog is not fetched until the user adds it. */
export function installLinkCatalogSource(
  catalog: PluginInstallLinkCatalog
): PluginMarketplaceGitSource {
  return catalog.kind === 'official' ? OFFICIAL_MARKETPLACE_GIT_SOURCE : catalog.source
}

/** Whether the link's catalog is one the user already has. */
export function isKnownInstallLinkCatalog(
  catalog: PluginInstallLinkCatalog,
  sources: readonly PluginMarketplaceHostSourceState[]
): boolean {
  const source = installLinkCatalogSource(catalog)
  return sources.some((known) => isSameGitRepository(known.source.url, source.url))
}

function installLinkSources(
  catalog: PluginInstallLinkCatalog,
  sources: readonly PluginMarketplaceHostSourceState[]
): PluginMarketplaceHostSourceState[] {
  const source = installLinkCatalogSource(catalog)
  return sources.filter((known) => isSameGitRepository(known.source.url, source.url))
}

/**
 * Serves an install link once the catalog has loaded: opens the plugin's page, or first asks
 * before adding a catalog the user doesn't have. A plugin the cached catalog doesn't list gets one
 * refresh of the link's catalog. Never installs.
 */
export function usePluginInstallLink({
  plugins,
  sources,
  listings,
  loading,
  loadMarketplaceData,
  open
}: {
  plugins: readonly { pluginKey: string }[]
  sources: readonly PluginMarketplaceHostSourceState[]
  listings: readonly PluginMarketplaceHostListing[]
  loading: boolean
  loadMarketplaceData: () => Promise<void>
  open?: (pluginKey: string) => void
}) {
  const link = usePluginPreviewRequestStore((state) => state.link)
  const catalogToAdd = usePluginPreviewRequestStore((state) => state.catalogToAdd)
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null)
  const openRef = useRef(open)
  useLayoutEffect(() => {
    openRef.current = open
  })
  useEffect(() => {
    if (!link || loading) {
      return
    }
    const { pluginKey } = link
    const linkSources = installLinkSources(link.catalog, sources)
    if (linkSources.length > 0) {
      usePluginPreviewRequestStore.setState({ link: null, catalogToAdd: null })
      openRef.current?.(pluginKey)
      const found = [...plugins, ...listings].some((entry) => entry.pluginKey === pluginKey)
      if (!found && linkSources.length > 0) {
        const refreshLinkSources = async (): Promise<void> => {
          setRefreshingKey(pluginKey)
          await Promise.allSettled(
            linkSources.map(({ id }) => window.api.plugins.refreshMarketplaces({ sourceId: id }))
          )
          await loadMarketplaceData()
          setRefreshingKey((current) => (current === pluginKey ? null : current))
        }
        void refreshLinkSources()
      }
    } else {
      usePluginPreviewRequestStore.setState({
        link: null,
        catalogToAdd: { pluginKey, source: installLinkCatalogSource(link.catalog) }
      })
    }
  }, [link, loading, plugins, sources, listings, loadMarketplaceData])

  const confirmCatalog = async (): Promise<void> => {
    if (!catalogToAdd) {
      return
    }
    await window.api.plugins.addMarketplace(catalogToAdd.source)
    await loadMarketplaceData()
    usePluginPreviewRequestStore.setState({ catalogToAdd: null })
    openRef.current?.(catalogToAdd.pluginKey)
  }
  const cancelCatalog = (): void => usePluginPreviewRequestStore.setState({ catalogToAdd: null })
  return { refreshingKey, catalogToAdd, confirmCatalog, cancelCatalog }
}
