import { describe, expect, it } from 'vitest'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  applyProjectGroupMemberVisibility,
  hideIfJoiningGroupOnlyGroup
} from './project-group-member-visibility'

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

const repo = (id: string, path: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: '#6366f1',
  addedAt: 0,
  kind: 'git',
  ...extra
})

function stateWith(
  repos: Repo[],
  projectGroup: ProjectGroup
): Pick<PersistedState, 'repos' | 'projectGroups'> {
  return { repos, projectGroups: [projectGroup] }
}

describe('applyProjectGroupMemberVisibility', () => {
  it('hides every project in a group-only group and leaves other projects alone', () => {
    const state = stateWith(
      [
        repo('api', '/work/group/api', { projectGroupId: 'g1' }),
        repo('web', '/work/group/web'),
        repo('other', '/work/other')
      ],
      { ...group, memberDisplay: 'group-only' }
    )
    expect(applyProjectGroupMemberVisibility(state, state.projectGroups?.[0] ?? group, 42)).toBe(
      true
    )
    expect(state.repos.map((entry) => entry.hiddenAt)).toEqual([42, 42, undefined])
  })

  it('shows the projects again when the group goes back to separate projects', () => {
    const state = stateWith(
      [repo('api', '/work/group/api', { projectGroupId: 'g1', hiddenAt: 1 })],
      group
    )
    expect(applyProjectGroupMemberVisibility(state, group)).toBe(true)
    expect('hiddenAt' in state.repos[0]).toBe(false)
  })

  it('reports no change when the projects already match', () => {
    const repos = [repo('api', '/work/group/api', { projectGroupId: 'g1' })]
    const state = stateWith(repos, group)
    expect(applyProjectGroupMemberVisibility(state, group)).toBe(false)
    expect(state.repos[0]).toBe(repos[0])
  })
})

describe('hideIfJoiningGroupOnlyGroup', () => {
  const groupOnly: ProjectGroup = { ...group, memberDisplay: 'group-only' }

  it('hides a project moved into a group-only group', () => {
    const moved = repo('web', '/work/group/web', { projectGroupId: 'g1' })
    hideIfJoiningGroupOnlyGroup(moved, [], [groupOnly], 7)
    expect(moved.hiddenAt).toBe(7)
  })

  it('keeps an earlier hide time and ignores separate groups', () => {
    const hidden = repo('api', '/work/group/api', { projectGroupId: 'g1', hiddenAt: 1 })
    const shown = repo('web', '/work/group/web', { projectGroupId: 'g1' })
    hideIfJoiningGroupOnlyGroup(hidden, [], [groupOnly], 7)
    hideIfJoiningGroupOnlyGroup(shown, [], [group], 7)
    expect(hidden.hiddenAt).toBe(1)
    expect('hiddenAt' in shown).toBe(false)
  })
})
