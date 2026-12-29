import { useMemo } from 'react'
import { FolderPlus, GitBranchPlus } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { NewWorkspaceComposerModal } from '@/app-shell/workspace-creation/new-workspace-composer-modal-preload'
import { useTranslate } from '@/i18n/use-translate'
import { LandingSetupIssues } from './LandingSetupIssues'
import { openProjectWindowCreateComposer } from '@/lib/workspace/creation/project-window-create-target'
import { isProjectWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  LANDING_ACTION_BUTTON_CLASS,
  LandingBrand,
  LandingShortcutList,
  type LandingShortcutItem
} from './landing-layout'
import { appStoreActions } from '@/store/actions'

export default function Landing(): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const openModal = appStoreActions.openModal

  const createActionLabel =
    repos.length > 0 && repos.every((repo) => isGitRepoKind(repo))
      ? t('auto.components.NewWorkspaceComposerModal.createWorktree', 'Create worktree')
      : t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')
  const moveUpLabel = t('auto.components.Landing.moveUpWorkspace', 'Move up workspace')
  const moveDownLabel = t('auto.components.Landing.moveDownWorkspace', 'Move down workspace')
  const hasProjects = repos.length > 0


  const createWorktreeShortcut = useShortcutKeyDetails('workspace.create')
  const previousWorktreeShortcut = useShortcutKeyDetails('worktree.navigateUp')
  const nextWorktreeShortcut = useShortcutKeyDetails('worktree.navigateDown')
  const shortcuts = useMemo<LandingShortcutItem[]>(() => {
    return [
      { id: 'create', shortcut: createWorktreeShortcut, action: createActionLabel },
      { id: 'up', shortcut: previousWorktreeShortcut, action: moveUpLabel },
      { id: 'down', shortcut: nextWorktreeShortcut, action: moveDownLabel }
    ]
  }, [
    createActionLabel,
    moveUpLabel,
    moveDownLabel,
    createWorktreeShortcut,
    nextWorktreeShortcut,
    previousWorktreeShortcut
  ])

  const projectScoped = isProjectWindow()
  const handleCreateWorkspace = (): void => {
    if (projectScoped && openProjectWindowCreateComposer('unknown')) {
      return
    }
    openModal('new-workspace-composer', { startsWorkspace: true, telemetrySource: 'unknown' })
  }

  return (
    <div className="absolute inset-0 @container grid grid-cols-1 grid-rows-[1fr_auto_1fr] justify-items-center scrollbar-sleek overflow-auto bg-background wrap-anywhere">
      <div className="row-start-2 w-full min-w-0 max-w-lg px-6 @max-xs:px-2">
        <div className="flex flex-col items-center gap-4 py-8 @max-xs:gap-3 @max-xs:py-4">
          <LandingBrand />

          <LandingSetupIssues />

          <p className="text-sm text-muted-foreground text-center">
            {hasProjects
              ? t(
                  'auto.components.Landing.9c00bd4adf',
                  'Select a workspace from the sidebar to begin.'
                )
              : t('auto.components.Landing.cd21242762', 'Add a project to get started.')}
          </p>

          <div className="flex max-w-full flex-wrap items-center justify-center gap-2.5 @max-xs:w-full @max-xs:flex-col">
            {!projectScoped && (
              <button className={LANDING_ACTION_BUTTON_CLASS} onClick={() => openModal('add-repo')}>
                <FolderPlus className="size-3.5" />
                {t('auto.components.Landing.f9eaa9e12d', 'Add project')}
              </button>
            )}

            <button
              className={LANDING_ACTION_BUTTON_CLASS}
              onClick={handleCreateWorkspace}
              onPointerEnter={NewWorkspaceComposerModal.preload}
              onFocus={NewWorkspaceComposerModal.preload}
            >
              <GitBranchPlus className="size-3.5" />
              {createActionLabel}
            </button>
          </div>

          <LandingShortcutList shortcuts={shortcuts} />
        </div>
      </div>

    </div>
  )
}
