import { LoaderCircle, Plus, Search, X } from 'lucide-react'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { resolveMiotsuActionAvailability } from '../../../../../shared/miotsu/miotsu-action-availability'
import { TaskPageListBands } from '../ListBands'
import { RailPagePrimaryButton, RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { miotsuActionBlockedLabel } from './miotsu-action-labels'
import { miotsuConnectionKey } from './miotsu-connection-selection'

export function TaskPageMiotsuFilters({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element {
  const t = useTranslate()
  const {
    miotsuConnection,
    miotsuTaskConnections,
    miotsuProjectCatalog,
    miotsuProjects,
    miotsuProjectsLoading,
    miotsuSelectedProjectRef,
    miotsuStateFilter,
    miotsuIncludeArchived,
    miotsuSearchInput,
    miotsuIssuesLoading,
    miotsuIssuesLoadingMore,
    miotsuIssuesError,
    setMiotsuStateFilter,
    setMiotsuIncludeArchived,
    setMiotsuSearchInput,
    setMiotsuCreateIssueOpen,
    selectMiotsuProject,
    selectMiotsuConnection,
    applyMiotsuSearch,
    clearMiotsuSearch,
    refreshMiotsuIssues
  } = model
  const createGate = miotsuConnection
    ? resolveMiotsuActionAvailability(miotsuConnection, 'createIssue')
    : null
  const searchGate = miotsuConnection
    ? resolveMiotsuActionAvailability(miotsuConnection, 'searchIssues')
    : null
  const createBlocked = createGate && !createGate.available
  const searchAvailable = searchGate?.available === true
  const states = miotsuProjectCatalog?.states ?? []
  return (
    <TaskPageListBands
      model={model}
      scope={
        <div className="flex min-w-0 items-center gap-1.5">
          {miotsuTaskConnections.length > 1 && miotsuConnection ? (
            <Select
              value={miotsuConnectionKey(miotsuConnection)}
              onValueChange={selectMiotsuConnection}
            >
              <SelectTrigger size="xs" className="max-w-48 min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {miotsuTaskConnections.map((connection) => (
                  <SelectItem
                    key={miotsuConnectionKey(connection)}
                    value={miotsuConnectionKey(connection)}
                  >
                    {t('taskPage.miotsu.connectionOption', '{{account}} — {{origin}}', {
                      account: connection.account,
                      origin: new URL(connection.apiOrigin).host
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Select
            value={miotsuSelectedProjectRef ?? undefined}
            onValueChange={selectMiotsuProject}
            disabled={miotsuProjectsLoading || miotsuProjects.length === 0}
          >
            <SelectTrigger size="xs" className="max-w-52 min-w-0">
              <SelectValue
                placeholder={t('taskPage.miotsu.selectProject', 'Select a Miotsu project')}
              />
            </SelectTrigger>
            <SelectContent>
              {miotsuProjects.map((project) => {
                const ref = project.ref ?? project.key ?? project.id
                return ref ? (
                  <SelectItem key={ref} value={ref}>
                    {project.name ?? project.key ?? ref}
                  </SelectItem>
                ) : null
              })}
            </SelectContent>
          </Select>
          {states.length > 0 ? (
            <Select
              value={miotsuStateFilter ?? 'all'}
              onValueChange={(value) => setMiotsuStateFilter(value === 'all' ? null : value)}
            >
              <SelectTrigger size="xs" className="max-w-40 min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('taskPage.miotsu.allStates', 'All states')}</SelectItem>
                {states.map((state) => (
                  <SelectItem key={state.id} value={state.id}>
                    {state.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Button
            type="button"
            variant={miotsuIncludeArchived ? 'secondary' : 'ghost'}
            size="xs"
            aria-pressed={miotsuIncludeArchived}
            onClick={() => setMiotsuIncludeArchived(!miotsuIncludeArchived)}
          >
            {t('taskPage.miotsu.includeArchived', 'Archived')}
          </Button>
        </div>
      }
      actions={
        <>
          <RailPageRefreshButton
            label={t('taskPage.miotsu.refreshList', 'Refresh Miotsu issues')}
            busy={miotsuIssuesLoading || miotsuIssuesLoadingMore}
            onRefresh={refreshMiotsuIssues}
            disabled={miotsuSelectedProjectRef === null || miotsuIssuesError !== null}
          />
          <RailPagePrimaryButton
            label={t('common.new', 'New')}
            aria-label={t('taskPage.miotsu.newIssue', 'New Miotsu issue')}
            disabled={createBlocked || miotsuSelectedProjectRef === null}
            title={
              createBlocked && createGate
                ? miotsuActionBlockedLabel(createGate.reason, createGate.capability, t)
                : undefined
            }
            icon={
              miotsuProjectsLoading ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Plus className="size-3.5" />
              )
            }
            onClick={() => setMiotsuCreateIssueOpen(true)}
          />
        </>
      }
      controls={
        searchAvailable ? (
          <div className="flex items-center gap-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={miotsuSearchInput}
                onChange={(event) => setMiotsuSearchInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    applyMiotsuSearch()
                  }
                }}
                placeholder={t('taskPage.miotsu.search', 'Search issues')}
                aria-label={t('taskPage.miotsu.search', 'Search issues')}
                density="compact"
                inset="leadingIcon"
                adornment="trailing"
                className="w-56"
              />
              {miotsuSearchInput.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="absolute right-0.5 top-1/2 -translate-y-1/2"
                  onClick={clearMiotsuSearch}
                  aria-label={t('taskPage.miotsu.clearSearch', 'Clear search')}
                >
                  <X className="size-3" />
                </Button>
              ) : null}
            </div>
            <Button type="button" variant="outline" size="xs" onClick={applyMiotsuSearch}>
              {t('taskPage.miotsu.applySearch', 'Search')}
            </Button>
          </div>
        ) : null
      }
      notices={
        miotsuIssuesError && miotsuIssuesError.code !== 'reauth_required' ? (
          <span className="text-xs text-destructive">{miotsuIssuesError.message}</span>
        ) : null
      }
    />
  )
}
