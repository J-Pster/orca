import { describe, expect, it, vi } from 'vitest'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import {
  propagateExternalVisibilityToMultiRepoMembers,
  reconcileProjectMemberReposInState
} from './multi-repo-member-registration'

function makeProject(members: Project['members']): Project {
  return {
    id: 'proj-1',
    displayName: 'bidchex-repos',
    badgeColor: '#666',
    sourceRepoIds: ['repo-anchor'],
    members,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('multi-repo member repo registration and visibility propagation', () => {
  it('auto-registers missing local Git members as hidden repos and links existing repos without hiding them', () => {
    const anchor: Repo = {
      id: 'repo-anchor',
      path: '/repos/bidchex-repos',
      displayName: 'bidchex-repos',
      badgeColor: '#666',
      addedAt: 1,
      kind: 'folder',
      externalWorktreeVisibility: 'show'
    }
    const existingStandalone: Repo = {
      id: 'repo-web',
      path: '/repos/bidchex-repos/bidchex-web',
      displayName: 'bidchex-web',
      badgeColor: '#666',
      addedAt: 1,
      kind: 'git'
    }
    const project = makeProject([
      {
        id: 'member_anchor',
        displayName: 'bidchex-repos',
        kind: 'folder',
        repoId: anchor.id,
        sourcePath: anchor.path
      },
      {
        id: 'member_backend',
        displayName: 'bidchex-backend',
        kind: 'git',
        sourcePath: '/repos/bidchex-repos/bidchex-backend',
        sourceHostId: 'local'
      },
      {
        id: 'member_web',
        displayName: 'bidchex-web',
        kind: 'git',
        sourcePath: '/repos/bidchex-repos/bidchex-web',
        sourceHostId: 'local'
      },
      {
        id: 'member_remote',
        displayName: 'remote-repo',
        kind: 'git',
        sourcePath: '/srv/remote-repo',
        sourceHostId: 'runtime:remote-1'
      }
    ])
    const state = { repos: [anchor, existingStandalone], projects: [project] }

    const res = reconcileProjectMemberReposInState(state, project, 500)
    expect(res.changed).toBe(true)
    expect(res.addedRepos).toHaveLength(1)

    const addedBackend = res.addedRepos[0]
    expect(addedBackend.path).toBe('/repos/bidchex-repos/bidchex-backend')
    expect(addedBackend.kind).toBe('git')
    expect(addedBackend.hiddenAt).toBe(500)
    expect(addedBackend.externalWorktreeVisibility).toBe('show')

    expect(project.members?.find((m) => m.id === 'member_backend')?.repoId).toBe(addedBackend.id)
    expect(project.members?.find((m) => m.id === 'member_web')?.repoId).toBe(existingStandalone.id)
    expect(existingStandalone.hiddenAt).toBeUndefined()
    expect(project.members?.find((m) => m.id === 'member_remote')?.repoId).toBeUndefined()

    // Propagate visibility changes only to hidden auto-registered members, not standalone repos.
    anchor.externalWorktreeVisibility = 'hide'
    const bumped = vi.fn()
    propagateExternalVisibilityToMultiRepoMembers(state, anchor, bumped)
    expect(addedBackend.externalWorktreeVisibility).toBe('hide')
    expect(existingStandalone.externalWorktreeVisibility).toBeUndefined()
    expect(bumped).toHaveBeenCalledWith(addedBackend.id)
    expect(bumped).not.toHaveBeenCalledWith(existingStandalone.id)
  })
})
