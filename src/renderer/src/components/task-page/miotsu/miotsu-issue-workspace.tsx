import { useCallback, useEffect, useRef, useState } from 'react'
import * as VisuallyHidden from 'radix-ui/visually-hidden'
import type {
  MiotsuConnectionStatus,
  MiotsuCredentialError
} from '../../../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuComment,
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import { resolveMiotsuActionAvailability } from '../../../../../shared/miotsu/miotsu-action-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import {
  createMiotsuComment,
  getMiotsuIssue,
  linkMiotsuPullRequest,
  listMiotsuIssueComments,
  newMiotsuIdempotencyKey,
  transitionMiotsuIssue,
  unlinkMiotsuPullRequest,
  type MiotsuSelection
} from '@/runtime/miotsu/runtime-miotsu-issue-client'
import { miotsuActionBlockedLabel } from './miotsu-action-labels'
import { MiotsuIssueWorkspaceContent } from './miotsu-issue-workspace-content'
import type { MiotsuTransitionConflict } from './miotsu-issue-transition-control'

export function MiotsuIssueWorkspace({
  connection,
  issue,
  open,
  project,
  selection,
  target,
  onClose,
  onIssueUpdated
}: {
  connection: MiotsuConnectionStatus
  issue: MiotsuIssue
  open: boolean
  project: MiotsuProjectCatalog | null
  selection: MiotsuSelection
  target: RuntimeClientTarget
  onClose: () => void
  onIssueUpdated: (issue: MiotsuIssue) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [displayed, setDisplayed] = useState<MiotsuIssue>(issue)
  const [comments, setComments] = useState<readonly MiotsuComment[]>([])
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [commentsError, setCommentsError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<MiotsuCredentialError | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [commentDraft, setCommentDraft] = useState('')
  const [commentSubmitting, setCommentSubmitting] = useState(false)
  const [commentError, setCommentError] = useState<string | null>(null)
  const [transitionPending, setTransitionPending] = useState(false)
  const [transitionError, setTransitionError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<MiotsuTransitionConflict | null>(null)
  const [prUrl, setPrUrl] = useState('')
  const [prPending, setPrPending] = useState(false)
  const [prError, setPrError] = useState<string | null>(null)
  const requestRef = useRef(0)
  const commentKeyRef = useRef<{ key: string; body: string } | null>(null)

  const commentsGate = resolveMiotsuActionAvailability(connection, 'readComments')
  const commentGate = resolveMiotsuActionAvailability(connection, 'comment')
  const transitionGate = resolveMiotsuActionAvailability(connection, 'transition')
  const linkGate = resolveMiotsuActionAvailability(connection, 'linkPullRequest')

  const loadComments = useCallback(
    async (issueId: string): Promise<boolean> => {
      if (!commentsGate.available) {
        setComments([])
        return true
      }
      setCommentsLoading(true)
      setCommentsError(null)
      const result = await listMiotsuIssueComments(target, selection, issueId)
      setCommentsLoading(false)
      if (!result.ok) {
        setCommentsError(result.error.message)
        return false
      }
      setComments(result.page.items)
      return true
    },
    [commentsGate.available, selection, target]
  )

  useEffect(() => {
    const request = ++requestRef.current
    setComments([])
    setCommentError(null)
    setTransitionError(null)
    setConflict(null)
    setPrError(null)
    setError(null)
    setLoading(true)
    void getMiotsuIssue(target, selection, issue.id).then((result) => {
      if (request !== requestRef.current) {
        return
      }
      setLoading(false)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setDisplayed(result.issue)
      void loadComments(result.issue.id)
    })
  }, [issue.id, loadComments, refreshNonce, selection, target])

  const applyIssue = useCallback(
    (next: MiotsuIssue) => {
      setDisplayed(next)
      onIssueUpdated(next)
    },
    [onIssueUpdated]
  )

  const submitComment = async (): Promise<void> => {
    const body = commentDraft.trim()
    if (body.length === 0 || commentSubmitting) {
      return
    }
    const retained =
      commentKeyRef.current?.body === body ? commentKeyRef.current.key : newMiotsuIdempotencyKey()
    commentKeyRef.current = { key: retained, body }
    setCommentSubmitting(true)
    setCommentError(null)
    const result = await createMiotsuComment(target, selection, {
      issue: displayed.id,
      body,
      idempotencyKey: retained
    })
    setCommentSubmitting(false)
    if (!result.ok) {
      setCommentError(result.error.message)
      return
    }
    commentKeyRef.current = null
    setCommentDraft('')
    const refreshed = await loadComments(displayed.id)
    if (!refreshed) {
      setComments((current) =>
        current.some((comment) => comment.id === result.comment.id)
          ? current
          : [...current, result.comment]
      )
    }
  }

  const runTransition = async (toStateId: string, version?: number): Promise<void> => {
    if (transitionPending) {
      return
    }
    setTransitionPending(true)
    setTransitionError(null)
    const result = await transitionMiotsuIssue(target, selection, {
      issue: displayed.id,
      toStateId,
      ...(version === undefined ? {} : { version })
    })
    setTransitionPending(false)
    if (result.ok) {
      setConflict(null)
      applyIssue(result.issue)
      void loadComments(result.issue.id)
      return
    }
    if (result.error.code === 'precondition_failed') {
      const current = await getMiotsuIssue(target, selection, displayed.id)
      if (current.ok) {
        applyIssue(current.issue)
        setConflict({ toStateId, version: current.issue.version, stateId: current.issue.stateId })
      } else {
        setTransitionError(result.error.message)
      }
      return
    }
    setTransitionError(result.error.message)
  }

  const submitPullRequestLink = async (): Promise<void> => {
    const url = prUrl.trim()
    if (url.length === 0 || prPending) {
      return
    }
    setPrPending(true)
    setPrError(null)
    const result = await linkMiotsuPullRequest(target, selection, { issue: displayed.id, url })
    setPrPending(false)
    if (!result.ok) {
      setPrError(result.error.message)
      return
    }
    setPrUrl('')
    const current = await getMiotsuIssue(target, selection, displayed.id)
    if (current.ok) {
      applyIssue(current.issue)
    }
  }

  const removePullRequestLink = async (linkId: string): Promise<void> => {
    setPrPending(true)
    setPrError(null)
    const result = await unlinkMiotsuPullRequest(target, selection, {
      issue: displayed.id,
      linkId
    })
    setPrPending(false)
    if (!result.ok) {
      setPrError(result.error.message)
      return
    }
    const current = await getMiotsuIssue(target, selection, displayed.id)
    if (current.ok) {
      applyIssue(current.issue)
    }
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-[min(92vw,780px)] sm:max-w-[780px]"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <VisuallyHidden.Root asChild>
          <SheetTitle>{displayed.title}</SheetTitle>
        </VisuallyHidden.Root>
        <VisuallyHidden.Root asChild>
          <SheetDescription>
            {t(
              'taskPage.miotsu.detailDescription',
              'Preview and act on the selected Miotsu issue.'
            )}
          </SheetDescription>
        </VisuallyHidden.Root>
        <MiotsuIssueWorkspaceContent
          commentAllowed={commentGate.available}
          commentBlockedReason={
            commentGate.available
              ? null
              : miotsuActionBlockedLabel(commentGate.reason, commentGate.capability, t)
          }
          commentDraft={commentDraft}
          commentError={commentError}
          commentSubmitting={commentSubmitting}
          comments={comments}
          commentsAllowed={commentsGate.available}
          commentsBlockedReason={
            commentsGate.available
              ? null
              : miotsuActionBlockedLabel(commentsGate.reason, commentsGate.capability, t)
          }
          commentsError={commentsError}
          commentsLoading={commentsLoading}
          conflict={conflict}
          displayed={displayed}
          error={error?.message ?? null}
          linkAllowed={linkGate.available}
          linkBlockedReason={
            linkGate.available
              ? null
              : miotsuActionBlockedLabel(linkGate.reason, linkGate.capability, t)
          }
          loading={loading}
          onChangeState={(stateId) => void runTransition(stateId)}
          onDismissConflict={() => setConflict(null)}
          onLinkPullRequest={() => void submitPullRequestLink()}
          onRefresh={() => setRefreshNonce((value) => value + 1)}
          onRetryConflict={() =>
            conflict && void runTransition(conflict.toStateId, conflict.version)
          }
          onRetryComments={() => void loadComments(displayed.id)}
          onSubmitComment={() => void submitComment()}
          onUnlinkPullRequest={(linkId) => void removePullRequestLink(linkId)}
          prError={prError}
          prPending={prPending}
          prUrl={prUrl}
          project={project}
          setCommentDraft={setCommentDraft}
          setPrUrl={setPrUrl}
          transitionAllowed={transitionGate.available}
          transitionBlockedReason={
            transitionGate.available
              ? null
              : miotsuActionBlockedLabel(transitionGate.reason, transitionGate.capability, t)
          }
          transitionError={transitionError}
          transitionPending={transitionPending}
          onClose={onClose}
        />
      </SheetContent>
    </Sheet>
  )
}
