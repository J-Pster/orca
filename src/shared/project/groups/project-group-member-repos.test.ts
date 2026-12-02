import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import type { ProjectGroup } from './project-group-types'
import { getUserHiddenRepos, joinsGroupOnlyGroup } from './project-group-member-repos'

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

const repo = (id: string, path: string, hiddenAt?: number): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: '#6366f1',
  addedAt: 0,
  kind: 'git',
  ...(hiddenAt === undefined ? {} : { hiddenAt })
})

describe('group-only member projects', () => {
  const member = repo('api', '/work/group/api', 1)
  const own = repo('notes', '/work/notes', 2)

  it('keeps the projects of a group-only group out of Hidden projects', () => {
    expect(getUserHiddenRepos([member, own], [{ ...group, memberDisplay: 'group-only' }])).toEqual([
      own
    ])
  })

  it('lists them again while the group shows separate projects', () => {
    expect(getUserHiddenRepos([member, own], [group])).toEqual([member, own])
  })

  it('hides a project that joins a group-only group', () => {
    const joining = repo('web', '/work/group/web')
    const groupOnly: ProjectGroup = { ...group, memberDisplay: 'group-only' }
    expect(joinsGroupOnlyGroup(joining, [member], [groupOnly])).toBe(true)
    expect(joinsGroupOnlyGroup(joining, [member], [group])).toBe(false)
  })
})
