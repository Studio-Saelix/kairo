import { useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import type {
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  createMiotsuIssue,
  newMiotsuIdempotencyKey,
  type MiotsuSelection
} from '@/runtime/miotsu/runtime-miotsu-issue-client'

export function MiotsuIssueCreateDialog({
  open,
  project,
  projectCatalog,
  selection,
  target,
  onCreated,
  onOpenChange
}: {
  open: boolean
  project: string
  projectCatalog: MiotsuProjectCatalog | null
  selection: MiotsuSelection
  target: RuntimeClientTarget
  onCreated: (issue: MiotsuIssue) => void
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [stateId, setStateId] = useState<string>('')
  const [priority, setPriority] = useState('')
  const [assigneeUserId, setAssigneeUserId] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const keyRef = useRef<{ key: string; title: string } | null>(null)

  const submit = async (): Promise<void> => {
    if (title.trim().length === 0 || submitting) {
      return
    }
    // One key for this draft: a retry after a dropped response cannot create a second issue.
    const trimmedTitle = title.trim()
    // One key per logical draft: editing the title starts a new create; a retry reuses the key.
    const key =
      keyRef.current?.title === trimmedTitle ? keyRef.current.key : newMiotsuIdempotencyKey()
    keyRef.current = { key, title: trimmedTitle }
    setSubmitting(true)
    setError(null)
    const result = await createMiotsuIssue(target, selection, {
      project,
      title: trimmedTitle,
      ...(description.trim().length > 0 ? { description } : {}),
      ...(stateId.length > 0 ? { stateId } : {}),
      ...(priority.trim().length > 0 ? { priority: priority.trim() } : {}),
      ...(assigneeUserId.trim().length > 0 ? { assigneeUserId: assigneeUserId.trim() } : {}),
      idempotencyKey: key
    })
    setSubmitting(false)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    keyRef.current = null
    setTitle('')
    setDescription('')
    setStateId('')
    setPriority('')
    setAssigneeUserId('')
    onCreated(result.issue)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) {
          onOpenChange(next)
        }
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('taskPage.miotsu.newIssue', 'New Miotsu issue')}</DialogTitle>
          <DialogDescription>
            {t(
              'taskPage.miotsu.newIssueDescription',
              'Create an issue in the selected Miotsu project. Retrying a failed create reuses the same idempotency key.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2.5">
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t('taskPage.miotsu.newIssueTitle', 'Title')}
            aria-label={t('taskPage.miotsu.newIssueTitle', 'Title')}
            autoFocus
          />
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={4}
            className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-[13px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
            placeholder={t('taskPage.miotsu.newIssueBody', 'Description')}
            aria-label={t('taskPage.miotsu.newIssueBody', 'Description')}
          />
          <div className="grid grid-cols-2 gap-2">
            <Select
              value={stateId === '' ? undefined : stateId}
              onValueChange={(value) => setStateId(value === 'default' ? '' : value)}
            >
              <SelectTrigger
                size="sm"
                className="w-full"
                aria-label={t('taskPage.miotsu.state', 'State')}
              >
                <SelectValue placeholder={t('taskPage.miotsu.defaultState', 'Default state')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">
                  {t('taskPage.miotsu.defaultState', 'Default state')}
                </SelectItem>
                {(projectCatalog?.states ?? []).map((state) => (
                  <SelectItem key={state.id} value={state.id}>
                    {state.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              value={priority}
              onChange={(event) => setPriority(event.target.value)}
              placeholder={t('taskPage.miotsu.priority', 'Priority')}
              aria-label={t('taskPage.miotsu.priority', 'Priority')}
              density="compact"
            />
            <Input
              value={assigneeUserId}
              onChange={(event) => setAssigneeUserId(event.target.value)}
              placeholder={t('taskPage.miotsu.assignee', 'Assignee')}
              aria-label={t('taskPage.miotsu.assignee', 'Assignee')}
              className="col-span-2"
            />
          </div>
          {error ? <p className="text-2xs text-destructive">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            size="sm"
            onClick={() => void submit()}
            disabled={submitting || title.trim() === ''}
          >
            {submitting ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('taskPage.miotsu.create', 'Create issue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
