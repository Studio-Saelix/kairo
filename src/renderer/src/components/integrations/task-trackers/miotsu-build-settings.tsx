import { useEffect, useState } from 'react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

/** The visible off switch and the per-project allowlist for automatic builds. */
export function MiotsuBuildSettings(): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const repos = useAppStoreKey('repos')
  const updateSettings = appStoreActions.updateSettings
  const [overrideRef, setOverrideRef] = useState('')
  const [overrideRepoId, setOverrideRepoId] = useState('')
  const [originByRepo, setOriginByRepo] = useState<Record<string, string | null>>({})
  useEffect(() => {
    let cancelled = false
    void window.api?.miotsu
      ?.buildProjects()
      .then((projects) => {
        if (!cancelled) {
          setOriginByRepo(
            Object.fromEntries(projects.map((project) => [project.repoId, project.origin]))
          )
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  if (settings === null) {
    return null
  }
  const enabled = settings.miotsuReceiveBuilds !== false
  const repoIds = settings.miotsuBuildRepoIds ?? []
  const allowed = new Set(repoIds)
  const mappings = settings.miotsuBuildRepositoryMappings ?? []
  const localRepos = repos.filter(isLocalGitRepo)

  const toggleRepo = (repoId: string, checked: boolean): void => {
    const next = checked
      ? [...repoIds.filter((id) => id !== repoId), repoId]
      : repoIds.filter((id) => id !== repoId)
    void updateSettings({ miotsuBuildRepoIds: next })
  }

  const addMapping = (): void => {
    const repositoryRef = overrideRef.trim()
    if (repositoryRef.length === 0 || overrideRepoId.length === 0) {
      return
    }
    const next = mappings.filter(
      (entry) => entry.repositoryRef.toLowerCase() !== repositoryRef.toLowerCase()
    )
    void updateSettings({
      miotsuBuildRepositoryMappings: [...next, { repositoryRef, repoId: overrideRepoId }]
    })
    setOverrideRef('')
  }

  const removeMapping = (repositoryRef: string): void => {
    void updateSettings({
      miotsuBuildRepositoryMappings: mappings.filter(
        (entry) => entry.repositoryRef !== repositoryRef
      )
    })
  }

  return (
    <div className="space-y-3 rounded-md border border-border/60 px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-foreground">
            {t('settings.integrations.miotsu.builds.title', 'Receive builds from Miotsu')}
          </p>
          <p className="text-[11px] leading-snug text-muted-foreground">
            {t(
              'settings.integrations.miotsu.builds.switchDescription',
              'An issue sent from Miotsu starts here without another confirmation. Opening this connection with a token that may claim is the consent. Turning this off stops new claims and new builds; Runs already started continue until they finish or Miotsu cancels them.'
            )}
          </p>
        </div>
        <Switch
          checked={enabled}
          aria-label={t('settings.integrations.miotsu.builds.toggle', 'Receive builds from Miotsu')}
          onCheckedChange={(checked) => void updateSettings({ miotsuReceiveBuilds: checked })}
        />
      </div>

      {enabled ? (
        <div className="space-y-2">
          <p className="text-[11px] font-medium text-foreground">
            {t(
              'settings.integrations.miotsu.builds.repositories',
              'Projects that may receive builds'
            )}
          </p>
          {localRepos.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {t(
                'settings.integrations.miotsu.builds.noRepositories',
                'Add a project in Kairo first. A build cannot start until one project is enabled here.'
              )}
            </p>
          ) : (
            <ul className="scrollbar-sleek max-h-44 space-y-1 overflow-auto pr-1">
              {localRepos.map((repo) => (
                <li key={repo.id} className="flex items-center gap-2 text-xs">
                  <Checkbox
                    id={`miotsu-build-repo-${repo.id}`}
                    checked={allowed.has(repo.id)}
                    onCheckedChange={(checked) => toggleRepo(repo.id, checked === true)}
                  />
                  <label
                    htmlFor={`miotsu-build-repo-${repo.id}`}
                    className="min-w-0 flex-1 truncate text-foreground"
                  >
                    {repo.displayName}
                    <span className="ml-2 truncate font-mono text-2xs text-muted-foreground">
                      {originByRepo[repo.id] ??
                        t(
                          'settings.integrations.miotsu.builds.originMissing',
                          'origin not detected'
                        )}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}

          <p className="text-[11px] text-muted-foreground">
            {t(
              'settings.integrations.miotsu.builds.originIdentity',
              'Kairo matches the repository Miotsu names against each enabled project’s origin, host included. An override is another name for an enabled project and cannot add one. A project with no forge origin is blocked before any worktree is created.'
            )}
          </p>
          {mappings.length > 0 ? (
            <ul className="space-y-1">
              {mappings.map((mapping) => (
                <li
                  key={mapping.repositoryRef}
                  className="flex items-center gap-2 text-[11px] text-muted-foreground"
                >
                  <span className="min-w-0 flex-1 truncate font-mono">{mapping.repositoryRef}</span>
                  <span className="truncate">{repoName(repos, mapping.repoId)}</span>
                  <Button
                    variant="link-muted"
                    size="xs-compact"
                    onClick={() => removeMapping(mapping.repositoryRef)}
                  >
                    {t('settings.integrations.miotsu.builds.remove', 'Remove')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              value={overrideRef}
              onChange={(event) => setOverrideRef(event.target.value)}
              placeholder={t(
                'settings.integrations.miotsu.builds.overridePlaceholder',
                'owner/name'
              )}
              aria-label={t(
                'settings.integrations.miotsu.builds.overrideRef',
                'Repository reference'
              )}
              variant="code"
              className="h-7 w-40"
            />
            <Select value={overrideRepoId} onValueChange={setOverrideRepoId}>
              <SelectTrigger
                size="xs"
                aria-label={t('settings.integrations.miotsu.builds.overrideRepo', 'Project')}
              >
                <SelectValue
                  placeholder={t(
                    'settings.integrations.miotsu.builds.pickRepo',
                    'Choose a project'
                  )}
                />
              </SelectTrigger>
              <SelectContent>
                {localRepos.map((repo) => (
                  <SelectItem key={repo.id} value={repo.id}>
                    {repo.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="xs"
              disabled={overrideRef.trim().length === 0 || overrideRepoId.length === 0}
              onClick={addMapping}
            >
              {t('settings.integrations.miotsu.builds.addOverride', 'Add override')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function isLocalGitRepo(repo: Repo): boolean {
  return (
    repo.kind !== 'folder' &&
    (repo.executionHostId === undefined ||
      repo.executionHostId === null ||
      repo.executionHostId === 'local') &&
    (repo.connectionId === undefined || repo.connectionId === null)
  )
}

function repoName(repos: readonly Repo[], repoId: string): string {
  return repos.find((repo) => repo.id === repoId)?.displayName ?? repoId
}
