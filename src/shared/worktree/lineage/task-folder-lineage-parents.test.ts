import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../types'
import { getWorktreeHostIdentity } from '../host-qualified-identity'
import { indexHiddenProjects, hiddenProjectRowFacts } from '../../project/catalog/hidden-projects'
import { resolveWorkspaceLineageParents } from './workspace-lineage-graph'
import { resolveTaskFolderLineageParents } from './task-folder-lineage-parents'
import { selectVisibleSidebarWorktrees } from '../../sidebar-list/selection/visible-worktrees'
import { planSidebarRows } from '../../sidebar-list/sidebar-row-plan'
import { NO_WORKSPACE_ROW_FILTERS } from '../../workspace-view/workspace-row-filters'

function makeWorktree(
  overrides: Partial<Worktree> & Pick<Worktree, 'id' | 'repoId' | 'path'>
): Worktree {
  return {
    head: 'abc123',
    branch: 'refs/heads/feature',
    isBare: false,
    isMainWorktree: false,
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    ...overrides
  }
}

describe('task-folder lineage parents and sidebar visibility', () => {
  it('parents same-host non-main worktrees strictly inside a TaskFolder root across POSIX and Windows paths', () => {
    const taskFolder = makeWorktree({
      id: 'anchor::/repos/root#inst-1',
      repoId: 'anchor',
      path: '/workspaces/root/BID-1485',
      taskFolderRoot: '/workspaces/root/BID-1485',
      hostId: 'local'
    })
    const winTaskFolder = makeWorktree({
      id: 'anchor-win::C:\\Repos\\root#inst-1',
      repoId: 'anchor-win',
      path: 'C:\\Workspaces\\root\\BID-1485',
      taskFolderRoot: 'C:\\Workspaces\\root\\BID-1485',
      hostId: 'runtime:win'
    })
    const childPosix = makeWorktree({
      id: 'backend::/workspaces/root/BID-1485/bidchex-backend',
      repoId: 'backend',
      path: '/workspaces/root/BID-1485/bidchex-backend',
      hostId: 'local'
    })
    const childWindows = makeWorktree({
      id: 'backend-win::c:/workspaces/root/BID-1485/bidchex-backend',
      repoId: 'backend-win',
      path: 'c:/workspaces/root/BID-1485/bidchex-backend',
      hostId: 'runtime:win'
    })
    const siblingPrefixTrap = makeWorktree({
      id: 'other::/workspaces/root/BID-14850/bidchex-backend',
      repoId: 'backend',
      path: '/workspaces/root/BID-14850/bidchex-backend',
      hostId: 'local'
    })
    const differentHost = makeWorktree({
      id: 'remote::/workspaces/root/BID-1485/bidchex-backend',
      repoId: 'backend',
      path: '/workspaces/root/BID-1485/bidchex-backend',
      hostId: 'runtime:other'
    })
    const mainCheckout = makeWorktree({
      id: 'main::/workspaces/root/BID-1485/main-repo',
      repoId: 'backend',
      path: '/workspaces/root/BID-1485/main-repo',
      isMainWorktree: true,
      hostId: 'local'
    })

    const rows = new Map(
      [
        taskFolder,
        winTaskFolder,
        childPosix,
        childWindows,
        siblingPrefixTrap,
        differentHost,
        mainCheckout
      ].map((row) => [getWorktreeHostIdentity(row), row])
    )
    const parents = resolveTaskFolderLineageParents(rows)

    expect(parents.get(getWorktreeHostIdentity(childPosix))).toBe(taskFolder)
    expect(parents.get(getWorktreeHostIdentity(childWindows))).toBe(winTaskFolder)
    expect(parents.has(getWorktreeHostIdentity(siblingPrefixTrap))).toBe(false)
    expect(parents.has(getWorktreeHostIdentity(differentHost))).toBe(false)
    expect(parents.has(getWorktreeHostIdentity(mainCheckout))).toBe(false)
  })

  it('keeps hidden member repo worktrees visible and nested under an awake TaskFolder while hiding outside checkouts', () => {
    const anchorRepo: Repo = {
      id: 'anchor',
      path: '/repos/bidchex-repos',
      displayName: 'bidchex-repos',
      badgeColor: '#666',
      addedAt: 1,
      kind: 'folder'
    }
    const memberRepo: Repo = {
      id: 'backend',
      path: '/repos/bidchex-repos/bidchex-backend',
      displayName: 'bidchex-backend',
      badgeColor: '#666',
      addedAt: 1,
      kind: 'git',
      hiddenAt: 10
    }
    const taskFolder = makeWorktree({
      id: 'anchor::/repos/bidchex-repos#inst-1',
      repoId: 'anchor',
      path: '/workspaces/bidchex-repos/BID-1485',
      taskFolderRoot: '/workspaces/bidchex-repos/BID-1485',
      displayName: 'BID-1485 Backup Tool',
      hostId: 'local'
    })
    const nestedChild = makeWorktree({
      id: 'backend::/workspaces/bidchex-repos/BID-1485/bidchex-backend',
      repoId: 'backend',
      path: '/workspaces/bidchex-repos/BID-1485/bidchex-backend',
      displayName: 'bidchex-backend',
      hostId: 'local'
    })
    const outsideMain = makeWorktree({
      id: 'backend::/repos/bidchex-repos/bidchex-backend',
      repoId: 'backend',
      path: '/repos/bidchex-repos/bidchex-backend',
      isMainWorktree: true,
      displayName: 'bidchex-backend',
      hostId: 'local'
    })

    const allWorktrees = [taskFolder, nestedChild, outsideMain]
    const rowsByIdentity = new Map(allWorktrees.map((w) => [getWorktreeHostIdentity(w), w]))
    const resolvedParents = resolveWorkspaceLineageParents({}, rowsByIdentity)
    const parentIdentities = new Map(
      [...resolvedParents].map(([id, parent]) => [id, getWorktreeHostIdentity(parent)])
    )
    const hiddenProjects = indexHiddenProjects([anchorRepo, memberRepo], 'local')

    const visible = selectVisibleSidebarWorktrees({
      rows: allWorktrees,
      ancestorByIdentity: rowsByIdentity,
      rankOf: () => 0,
      filters: { ...NO_WORKSPACE_ROW_FILTERS, hideSleepingWorkspaces: true },
      facts: {
        isArchived: (w) => w.isArchived,
        ...hiddenProjectRowFacts(hiddenProjects),
        isFolderWorkspace: () => false,
        repoId: (w) => w.repoId,
        hostId: (w) => w.hostId ?? 'local',
        isOtherClient: () => false,
        isDefaultBranch: () => false,
        isAutomationCreated: () => false,
        isCliCreated: () => false,
        isDetachedHead: () => false,
        isMainWorktree: (w) => w.isMainWorktree,
        // TaskFolder is awake, while its nested git checkout has no terminal of its own.
        isSleeping: (w) => w.id !== taskFolder.id
      },
      worktreeLineageById: {},
      lineageParentIdentities: parentIdentities,
      filterRepoIds: []
    })

    expect(visible.map((w) => w.id)).toEqual([taskFolder.id, nestedChild.id])

    const repoMap = new Map([
      [anchorRepo.id, anchorRepo],
      [memberRepo.id, memberRepo]
    ])
    const worktreeMap = new Map(allWorktrees.map((w) => [w.id, w]))
    const plan = planSidebarRows({
      groupBy: 'repo',
      sortBy: 'recent',
      worktrees: visible,
      repoMap,
      repos: [anchorRepo, memberRepo],
      prGroupOf: () => 'in-progress',
      workspaceStatuses: [],
      projectOrderBy: 'manual',
      lineageById: {},
      lineageParentIdentities: parentIdentities,
      worktreeMap,
      nestLineage: true,
      projectGroups: [],
      placeholderRepoIds: new Set(),
      importedWorktreesByRepo: new Map(),
      newExternalWorktreesInboxByRepo: new Map(),
      pendingCreations: [],
      folderWorkspaces: [],
      defaultHostId: 'local',
      pinnedDisplayPolicy: 'duplicate-in-groups',
      filterRepoIds: [],
      hiddenProjects
    })

    const rendered = plan.render(new Set())
    const itemRows = rendered.filter((row) => row.type === 'item')
    expect(itemRows.map((row) => ({ id: row.worktree.id, depth: row.depth }))).toEqual([
      { id: taskFolder.id, depth: 0 },
      { id: nestedChild.id, depth: 1 }
    ])
    const headerRepoIds = rendered.flatMap((row) =>
      row.type === 'header' && row.repo ? [row.repo.id] : []
    )
    expect(headerRepoIds).toEqual(['anchor'])
  })
})
