import type { TaskPageGroups } from '../task-page-groups'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MiotsuCredentialError } from '../../../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import {
  getMiotsuProject,
  listMiotsuIssuePage,
  listMiotsuProjectPage,
  searchMiotsuIssuePage
} from '@/runtime/miotsu/runtime-miotsu-issue-client'
import { miotsuConnectionKey, miotsuSelectionOf } from './miotsu-connection-selection'
import { useMiotsuObjectives } from './use-miotsu-objectives'

const MIOTSU_PAGE_LIMIT = 50

export function miotsuProjectRef(project: MiotsuProjectCatalog): string | null {
  return project.ref ?? project.key ?? project.id
}

export function mergeMiotsuIssues(
  current: readonly MiotsuIssue[],
  incoming: readonly MiotsuIssue[]
): MiotsuIssue[] {
  const seen = new Set(current.map((issue) => issue.id))
  return [...current, ...incoming.filter((issue) => !seen.has(issue.id))]
}

/**
 * The task page's Miotsu state. It owns the project picker and cursor pages; the provider service
 * absorbs Miotsu's pagination, so this pane only ever follows `nextCursor`.
 */
export function useTaskPageMiotsuState(
  groups: Pick<TaskPageGroups, 'sourceState' | 'resumeState' | 'miotsuScope' | 'providerStatus'>
) {
  const { taskSource } = groups.sourceState
  const { taskResumeApplied } = groups.resumeState
  const {
    miotsuConnection,
    miotsuTarget,
    miotsuStatusCurrent,
    miotsuTaskConnections,
    miotsuConnected,
    selectMiotsuConnection
  } = groups.miotsuScope
  const { verifyMiotsuConnection } = groups.providerStatus
  const selection = useMemo(() => miotsuSelectionOf(miotsuConnection), [miotsuConnection])
  const connectionKey = miotsuConnection ? miotsuConnectionKey(miotsuConnection) : null
  const statusReady = miotsuStatusCurrent

  const [projects, setProjects] = useState<MiotsuProjectCatalog[]>([])
  const [projectsLoading, setProjectsLoading] = useState(false)
  const [projectsError, setProjectsError] = useState<MiotsuCredentialError | null>(null)
  const [selectedProjectRef, setSelectedProjectRef] = useState<string | null>(null)
  const [projectCatalog, setProjectCatalog] = useState<MiotsuProjectCatalog | null>(null)
  const [issues, setIssues] = useState<MiotsuIssue[]>([])
  const [issuesLoading, setIssuesLoading] = useState(false)
  const [issuesLoadingMore, setIssuesLoadingMore] = useState(false)
  const [issuesError, setIssuesError] = useState<MiotsuCredentialError | null>(null)
  const [issuesNextCursor, setIssuesNextCursor] = useState<string | null>(null)
  const [issuesTruncated, setIssuesTruncated] = useState(false)
  const [stateFilter, setStateFilter] = useState<string | null>(null)
  const [includeArchived, setIncludeArchived] = useState(false)
  const [searchInput, setSearchInput] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [selectedIssue, setSelectedIssue] = useState<MiotsuIssue | null>(null)
  const [createIssueOpen, setCreateIssueOpen] = useState(false)
  const nextCursorRef = useRef<string | null>(null)
  const requestRef = useRef(0)
  // A connection switch must drop the previous instance's rows before the new fetch resolves.
  // Adjusting in render (the documented prop-change pattern) avoids showing stale data for a frame.
  const [scopedConnectionKey, setScopedConnectionKey] = useState(connectionKey)
  if (scopedConnectionKey !== connectionKey) {
    setScopedConnectionKey(connectionKey)
    setProjects([])
    setSelectedProjectRef(null)
    setProjectCatalog(null)
    setIssues([])
    setSelectedIssue(null)
    setIssuesError(null)
    setProjectsError(null)
    setStateFilter(null)
    setSearchInput('')
    setAppliedSearch('')
  }

  useEffect(() => {
    if (taskSource !== 'miotsu' || !taskResumeApplied || !statusReady) {
      return
    }
    if (!miotsuTarget || !selection) {
      return
    }
    let cancelled = false
    setProjectsLoading(true)
    setProjectsError(null)
    void listMiotsuProjectPage(miotsuTarget, selection).then((result) => {
      if (cancelled) {
        return
      }
      setProjectsLoading(false)
      if (!result.ok) {
        setProjectsError(result.error)
        return
      }
      setProjects([...result.page.items])
      setSelectedProjectRef((current) => current ?? firstProjectRef(result.page.items))
    })
    return () => {
      cancelled = true
    }
  }, [
    connectionKey,
    miotsuTarget,
    refreshNonce,
    selection,
    statusReady,
    taskResumeApplied,
    taskSource
  ])

  const {
    objectives,
    loading: objectivesLoading,
    error: objectivesError
  } = useMiotsuObjectives({
    enabled: taskSource === 'miotsu' && taskResumeApplied && statusReady,
    target: miotsuTarget,
    selection: selection ?? null,
    refreshNonce
  })

  useEffect(() => {
    if (taskSource !== 'miotsu' || !miotsuTarget || !selection || !selectedProjectRef) {
      return
    }
    let cancelled = false
    void getMiotsuProject(miotsuTarget, selection, selectedProjectRef).then((result) => {
      if (cancelled) {
        return
      }
      setProjectCatalog(result.ok ? result.project : null)
    })
    return () => {
      cancelled = true
    }
  }, [connectionKey, miotsuTarget, selectedProjectRef, selection, taskSource])

  const fetchIssues = useCallback(
    async (mode: 'reset' | 'more') => {
      if (!miotsuTarget || !selection || !selectedProjectRef) {
        return
      }
      const request = ++requestRef.current
      if (mode === 'reset') {
        setIssuesLoading(true)
        setIssuesError(null)
        setIssues([])
        nextCursorRef.current = null
        setIssuesNextCursor(null)
        setIssuesTruncated(false)
      } else {
        setIssuesLoadingMore(true)
      }
      const query = appliedSearch.trim()
      const result = query
        ? await searchMiotsuIssuePage(miotsuTarget, selection, {
            project: selectedProjectRef,
            query,
            stateId: stateFilter,
            includeArchived,
            limit: MIOTSU_PAGE_LIMIT
          })
        : await listMiotsuIssuePage(miotsuTarget, selection, {
            project: selectedProjectRef,
            stateId: stateFilter,
            includeArchived,
            limit: MIOTSU_PAGE_LIMIT,
            cursor: mode === 'more' ? nextCursorRef.current : null
          })
      if (request !== requestRef.current) {
        return
      }
      setIssuesLoading(false)
      setIssuesLoadingMore(false)
      if (!result.ok) {
        setIssuesError(result.error)
        return
      }
      setIssuesError(null)
      setIssues((current) =>
        mode === 'more' ? mergeMiotsuIssues(current, result.page.items) : [...result.page.items]
      )
      nextCursorRef.current = result.page.nextCursor
      setIssuesNextCursor(result.page.nextCursor)
      setIssuesTruncated(result.page.truncated)
    },
    [appliedSearch, includeArchived, miotsuTarget, selectedProjectRef, selection, stateFilter]
  )

  useEffect(() => {
    if (taskSource !== 'miotsu' || !taskResumeApplied || !statusReady || !selectedProjectRef) {
      return
    }
    void fetchIssues('reset')
  }, [fetchIssues, refreshNonce, selectedProjectRef, statusReady, taskResumeApplied, taskSource])

  const selectProject = useCallback((ref: string) => {
    setSelectedProjectRef(ref)
    setStateFilter(null)
    setSearchInput('')
    setAppliedSearch('')
    setIssues([])
    setSelectedIssue(null)
  }, [])

  const applySearch = useCallback(() => {
    setAppliedSearch(searchInput.trim())
  }, [searchInput])

  const clearSearch = useCallback(() => {
    setSearchInput('')
    setAppliedSearch('')
  }, [])

  const refresh = useCallback(() => {
    setRefreshNonce((value) => value + 1)
  }, [])

  const loadMore = useCallback(() => {
    if (issuesNextCursor !== null && !issuesLoadingMore) {
      void fetchIssues('more')
    }
  }, [fetchIssues, issuesLoadingMore, issuesNextCursor])

  const issueUpdated = useCallback((issue: MiotsuIssue) => {
    setSelectedIssue((current) => (current?.id === issue.id ? issue : current))
    setIssues((current) => current.map((existing) => (existing.id === issue.id ? issue : existing)))
  }, [])

  const issueCreated = useCallback((issue: MiotsuIssue) => {
    setCreateIssueOpen(false)
    setIssues((current) =>
      current.some((existing) => existing.id === issue.id) ? current : [issue, ...current]
    )
    setSelectedIssue(issue)
  }, [])

  const verify = useCallback(async () => {
    if (!miotsuTarget) {
      return null
    }
    const result = await verifyMiotsuConnection(miotsuTarget, selection === null ? {} : selection)
    if (result.ok) {
      setRefreshNonce((value) => value + 1)
    }
    return result
  }, [miotsuTarget, selection, verifyMiotsuConnection])

  return {
    miotsuStatusReady: statusReady,
    miotsuConnection,
    miotsuTarget,
    miotsuSelection: selection,
    miotsuTaskConnections,
    miotsuConnected,
    selectMiotsuConnection,
    miotsuProjects: projects,
    miotsuProjectsLoading: projectsLoading,
    miotsuProjectsError: projectsError,
    miotsuSelectedProjectRef: selectedProjectRef,
    miotsuProjectCatalog: projectCatalog,
    miotsuIssues: issues,
    miotsuIssuesLoading: issuesLoading,
    miotsuIssuesLoadingMore: issuesLoadingMore,
    miotsuIssuesError: issuesError,
    miotsuObjectives: objectives,
    miotsuObjectivesLoading: objectivesLoading,
    miotsuObjectivesError: objectivesError,
    // Search results are one page; the provider's Load more cursor belongs to the unfiltered list.
    miotsuIssuesNextCursor: appliedSearch.trim() === '' ? issuesNextCursor : null,
    miotsuIssuesTruncated: issuesTruncated,
    miotsuStateFilter: stateFilter,
    miotsuIncludeArchived: includeArchived,
    miotsuSearchInput: searchInput,
    miotsuSelectedIssue: selectedIssue,
    miotsuCreateIssueOpen: createIssueOpen,
    setMiotsuStateFilter: setStateFilter,
    setMiotsuIncludeArchived: setIncludeArchived,
    setMiotsuSearchInput: setSearchInput,
    setMiotsuCreateIssueOpen: setCreateIssueOpen,
    setMiotsuSelectedIssue: setSelectedIssue,
    selectMiotsuProject: selectProject,
    applyMiotsuSearch: applySearch,
    clearMiotsuSearch: clearSearch,
    refreshMiotsuIssues: refresh,
    loadMoreMiotsuIssues: loadMore,
    handleMiotsuIssueUpdated: issueUpdated,
    handleMiotsuIssueCreated: issueCreated,
    verifyMiotsuAccess: verify
  }
}

function firstProjectRef(projects: readonly MiotsuProjectCatalog[]): string | null {
  for (const project of projects) {
    const ref = miotsuProjectRef(project)
    if (ref !== null) {
      return ref
    }
  }
  return null
}

export type TaskPageMiotsuStateModel = ReturnType<typeof useTaskPageMiotsuState>
