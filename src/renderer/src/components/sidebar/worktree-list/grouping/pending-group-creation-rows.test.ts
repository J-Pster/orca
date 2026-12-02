import { describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  PendingCreationRef,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import { buildRows } from './build-rows.test-fixture'

const repo: Repo = {
  id: 'r1',
  path: '/repos/group/r1',
  displayName: 'r1',
  badgeColor: '#6366f1',
  addedAt: 0,
  projectGroupId: 'g1'
}

const group: ProjectGroup = {
  id: 'g1',
  name: 'Group',
  parentPath: '/repos/group',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

function rowKeys(
  pending: PendingCreationRef,
  groupBy: WorktreeGroupBy = 'repo',
  collapsed: ReadonlySet<string> = new Set()
): string[] {
  const rows = buildRows(
    groupBy,
    [],
    new Map([[repo.id, repo]]),
    null,
    new Set(collapsed),
    undefined,
    undefined,
    'manual',
    {},
    undefined,
    false,
    undefined,
    [group],
    new Set(),
    new Map(),
    new Map(),
    [pending]
  )
  return rows.map((row) => ('key' in row ? row.key : row.type))
}

describe('pending multi-repo creation rows', () => {
  it('sit under their project group header without opening a section for the first project', () => {
    expect(rowKeys({ creationId: 'c1', repoId: 'r1', projectGroupId: 'g1' })).toEqual([
      'project-group:g1',
      'pending:c1'
    ])
  })

  it('fall back to the first project when the group renders no header', () => {
    const keys = rowKeys({ creationId: 'c1', repoId: 'r1', projectGroupId: 'gone' })
    expect(keys).toContain('pending:c1')
    expect(keys).toContain('repo:r1')
  })

  it('stay visible while their group is collapsed', () => {
    const pending = { creationId: 'c1', repoId: 'r1', projectGroupId: 'g1' }
    expect(rowKeys(pending, 'repo', new Set(['project-group:g1']))).toEqual([
      'project-group:g1',
      'pending:c1'
    ])
  })
})
