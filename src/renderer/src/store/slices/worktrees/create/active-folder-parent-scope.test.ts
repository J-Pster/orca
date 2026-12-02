import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isProjectOfActiveFolder } from './active-folder-parent-scope'

const group: ProjectGroup = {
  id: 'g1',
  name: 'Group',
  parentPath: '/work/group',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

const folder: FolderWorkspace = {
  id: 'f1',
  projectGroupId: 'g1',
  name: 'Group workspace',
  folderPath: '/work/group-ws',
  repoWorkspace: { branch: 'ws/one' },
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}

const repo = (id: string, path: string, projectGroupId?: string): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: '#6366f1',
  addedAt: 0,
  ...(projectGroupId ? { projectGroupId } : {})
})

describe('isProjectOfActiveFolder', () => {
  const api = repo('api', '/work/group/api', 'g1')
  const scanned = repo('web', '/work/group/web')
  const other = repo('site', '/work/site')
  const repos = [api, scanned, other]

  it('keeps the projects of the folder group, by group or by folder', () => {
    expect(isProjectOfActiveFolder(folder, 'api', repos, [group])).toBe(true)
    expect(isProjectOfActiveFolder(folder, 'web', repos, [group])).toBe(true)
  })

  it('leaves out a project from outside the group', () => {
    expect(isProjectOfActiveFolder(folder, 'site', repos, [group])).toBe(false)
    expect(isProjectOfActiveFolder(folder, 'gone', repos, [group])).toBe(false)
  })
})
