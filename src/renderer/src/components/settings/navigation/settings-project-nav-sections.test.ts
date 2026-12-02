import { describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getProjectGroupSettingsSectionId } from '../repository/repository-settings-targets'
import { buildProjectNavSections, isProjectNavSectionActive } from './settings-project-nav-sections'

const group: ProjectGroup = {
  id: 'g1',
  name: 'Group',
  parentPath: '/work/group',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: '#22c55e',
  icon: { type: 'emoji', emoji: '🚀' },
  createdAt: 0,
  updatedAt: 0
}

const repo = (id: string, path: string): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: '#6366f1',
  addedAt: 0,
  projectGroupId: path.startsWith('/work/group/') ? 'g1' : null
})

const repos = [repo('api', '/work/group/api'), repo('site', '/work/site')]
const groupSectionId = getProjectGroupSettingsSectionId(group) ?? ''
const sections = [{ id: groupSectionId }, { id: 'repo-api' }, { id: 'repo-site' }]

describe('buildProjectNavSections', () => {
  it('gives the group its own mark and lists its projects while they are separate', () => {
    const built = buildProjectNavSections(sections, repos, [group])
    expect(built.map((section) => section.id)).toEqual([groupSectionId, 'repo-api', 'repo-site'])
    expect(built[0]).toMatchObject({ repoIcon: group.icon, badgeColor: group.color })
  })

  it('folds the projects of a one-project group into the group entry', () => {
    const built = buildProjectNavSections(sections, repos, [
      { ...group, memberDisplay: 'group-only' }
    ])
    expect(built.map((section) => section.id)).toEqual([groupSectionId, 'repo-site'])
    expect(isProjectNavSectionActive(built[0], 'repo-api')).toBe(true)
    expect(isProjectNavSectionActive(built[1], 'repo-api')).toBe(false)
  })
})
