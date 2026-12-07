import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { buildMiotsuTokenSettingsUrl } from '../../../../../shared/miotsu/miotsu-browser-url'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { useAppStore } from '@/store'
import { useMiotsuPushStatus } from '@/hooks/use-miotsu-push-status'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { MIOTSU_INTEGRATION_SECTION_ID } from '@/components/integrations/task-trackers/task-provider-integration-section-ids'
import { MiotsuIssueCreateDialog } from './miotsu-issue-create-dialog'
import { MiotsuIssueList } from './miotsu-issue-list'
import { MiotsuIssueWorkspace } from './miotsu-issue-workspace'
import { MiotsuObjectiveList } from './miotsu-objective-list'
import { resolveMiotsuPageState } from './miotsu-page-state'
import { MiotsuUnavailable } from './miotsu-unavailable'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

export function TaskPageMiotsuContent({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element {
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const [actionError, setActionError] = useState<string | null>(null)
  const {
    miotsuStatusReady,
    miotsuConnection,
    miotsuTarget,
    miotsuSelection,
    miotsuProjectCatalog,
    miotsuProjectsError,
    miotsuIssues,
    miotsuIssuesLoading,
    miotsuIssuesLoadingMore,
    miotsuIssuesError,
    miotsuIssuesNextCursor,
    miotsuIssuesTruncated,
    miotsuObjectives,
    miotsuObjectivesLoading,
    miotsuObjectivesError,
    miotsuSelectedIssue,
    miotsuCreateIssueOpen,
    miotsuSelectedProjectRef,
    setMiotsuCreateIssueOpen,
    setMiotsuSelectedIssue,
    refreshMiotsuIssues,
    loadMoreMiotsuIssues,
    handleMiotsuIssueUpdated,
    handleMiotsuIssueCreated,
    verifyMiotsuAccess
  } = model
  const pushStatus = useMiotsuPushStatus(miotsuTarget ?? LOCAL_TARGET, miotsuTarget !== null)
  const pageState = resolveMiotsuPageState({
    statusReady: miotsuStatusReady,
    connection: miotsuConnection,
    listError: miotsuIssuesError ?? miotsuProjectsError
  })

  const openSettings = (): void => {
    openSettingsPage()
    openSettingsTarget({
      pane: 'integrations',
      repoId: null,
      sectionId: MIOTSU_INTEGRATION_SECTION_ID
    })
  }

  const manageTokens = (): void => {
    if (!miotsuConnection) {
      return
    }
    const url = buildMiotsuTokenSettingsUrl({
      webBaseUrl: miotsuConnection.webBaseUrl,
      webOrigin: miotsuConnection.webOrigin
    })
    if (url) {
      openAppHttpLink(url, { destination: 'system' })
    }
  }

  const verify = async (): Promise<void> => {
    setActionError(null)
    const result = await verifyMiotsuAccess()
    if (result && !result.ok) {
      setActionError(result.error.message)
    }
  }

  if (pageState.kind === 'checking') {
    return (
      <div className="mt-4 flex items-center justify-center py-14">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (pageState.kind !== 'ready') {
    const error = pageState.kind === 'list-error' ? pageState.error : miotsuIssuesError
    return (
      <MiotsuUnavailable
        tokenState={pageState.kind === 'token-unusable' ? pageState.token : null}
        error={error}
        actionError={actionError}
        canVerify={
          (pageState.kind === 'token-unusable' || pageState.kind === 'list-error') &&
          miotsuConnection?.credentialPresent === true
        }
        canManageTokens={pageState.kind === 'token-unusable'}
        onVerify={() => void verify()}
        onManageTokens={manageTokens}
        onOpenSettings={openSettings}
        onRefresh={refreshMiotsuIssues}
      />
    )
  }

  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden bg-background">
      <RailPageScroll className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
        <MiotsuObjectiveList
          objectives={miotsuObjectives}
          received={pushStatus?.received ?? []}
          builds={pushStatus?.builds ?? []}
          delivery={
            pushStatus === null
              ? null
              : { deliveryId: pushStatus.deliveryId, displayName: pushStatus.displayName }
          }
          loading={miotsuObjectivesLoading}
          error={
            miotsuObjectivesError && miotsuObjectivesError.code !== 'reauth_required'
              ? miotsuObjectivesError.message
              : null
          }
          onRetry={refreshMiotsuIssues}
        />
        <MiotsuIssueList
          error={
            miotsuIssuesError && miotsuIssuesError.code !== 'reauth_required'
              ? miotsuIssuesError.message
              : miotsuProjectsError
                ? miotsuProjectsError.message
                : null
          }
          loading={miotsuIssuesLoading}
          loadingMore={miotsuIssuesLoadingMore}
          nextCursor={miotsuIssuesNextCursor}
          truncated={miotsuIssuesTruncated}
          issues={miotsuIssues}
          project={miotsuProjectCatalog}
          selectedIssue={miotsuSelectedIssue}
          onLoadMore={loadMoreMiotsuIssues}
          onOpen={setMiotsuSelectedIssue}
          onRetry={refreshMiotsuIssues}
        />
      </RailPageScroll>
      {miotsuConnection && miotsuTarget && miotsuSelection && miotsuSelectedIssue ? (
        <MiotsuIssueWorkspace
          key={miotsuSelectedIssue.id}
          connection={miotsuConnection}
          issue={miotsuSelectedIssue}
          open
          project={miotsuProjectCatalog}
          selection={miotsuSelection}
          target={miotsuTarget}
          onClose={() => setMiotsuSelectedIssue(null)}
          onIssueUpdated={handleMiotsuIssueUpdated}
        />
      ) : null}
      {miotsuConnection &&
      miotsuTarget &&
      miotsuSelection &&
      miotsuSelectedProjectRef &&
      miotsuCreateIssueOpen ? (
        <MiotsuIssueCreateDialog
          open
          project={miotsuSelectedProjectRef}
          projectCatalog={miotsuProjectCatalog}
          selection={miotsuSelection}
          target={miotsuTarget}
          onCreated={handleMiotsuIssueCreated}
          onOpenChange={setMiotsuCreateIssueOpen}
        />
      ) : null}
    </div>
  )
}
