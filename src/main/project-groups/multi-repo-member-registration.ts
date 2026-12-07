import { randomUUID } from 'node:crypto'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isMultiRepoProject } from '../../shared/project/multi-repo-project'
import type { Project, ProjectMember } from '../../shared/project/project-types'
import { DEFAULT_REPO_BADGE_COLOR } from '../../shared/repository/appearance/repo-badge-color'
import type { Repo } from '../../shared/repository/repo-types'
import { getRepoName } from '../git/repositories/repository-name'

type ReconcilableCatalogState = {
  repos: Repo[]
  projects?: Project[]
}

function findAnchorRepoForProject(project: Project, repos: readonly Repo[]): Repo | undefined {
  const anchorIds = new Set(project.sourceRepoIds ?? [])
  if (anchorIds.size > 0) {
    const matched = repos.find((repo) => anchorIds.has(repo.id))
    if (matched) {
      return matched
    }
  }
  const firstRepoId = project.members?.find((member) => member.repoId)?.repoId
  return firstRepoId ? repos.find((repo) => repo.id === firstRepoId) : undefined
}

/**
 * Ensures every local Git member of a Multi-Repo Project is linked to a registered `Repo` so
 * worktree discovery, sidebar nesting, and CLI selectors work natively without cluttering Projects.
 */
export function reconcileProjectMemberReposInState(
  state: ReconcilableCatalogState,
  project: Project,
  now = Date.now()
): { changed: boolean; addedRepos: Repo[] } {
  const members = project.members
  if (!members || members.length === 0) {
    return { changed: false, addedRepos: [] }
  }
  const anchorRepo = findAnchorRepoForProject(project, state.repos)
  if (!isMultiRepoProject(project, anchorRepo)) {
    return { changed: false, addedRepos: [] }
  }
  if (anchorRepo && getRepoExecutionHostId(anchorRepo) !== LOCAL_EXECUTION_HOST_ID) {
    return { changed: false, addedRepos: [] }
  }

  const repoById = new Map(state.repos.map((repo) => [repo.id, repo]))
  const localRepoByPath = new Map<string, Repo>()
  for (const repo of state.repos) {
    if (getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
      localRepoByPath.set(normalizeRuntimePathForComparison(repo.path), repo)
    }
  }

  let changed = false
  const addedRepos: Repo[] = []
  const nextMembers: ProjectMember[] = members.map((member) => {
    if (member.kind !== 'git') {
      return member
    }
    if (member.repoId && repoById.has(member.repoId)) {
      return member
    }
    const sourcePath = member.sourcePath?.trim()
    if (!sourcePath) {
      return member
    }
    if (member.sourceHostId && member.sourceHostId !== LOCAL_EXECUTION_HOST_ID) {
      return member
    }
    const normalizedPath = normalizeRuntimePathForComparison(sourcePath)
    const existing = localRepoByPath.get(normalizedPath)
    if (existing) {
      changed = true
      return { ...member, repoId: existing.id }
    }
    const memberRepo: Repo = {
      id: randomUUID(),
      path: sourcePath,
      displayName: member.displayName.trim() || getRepoName(sourcePath),
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      addedAt: now,
      kind: 'git',
      hiddenAt: now,
      externalWorktreeVisibilityLegacy: false,
      ...(anchorRepo?.externalWorktreeVisibility
        ? { externalWorktreeVisibility: anchorRepo.externalWorktreeVisibility }
        : {}),
      projectHostSetupMethod: 'imported-existing-folder',
      ...(member.gitRemoteIdentity ? { gitRemoteIdentity: member.gitRemoteIdentity } : {})
    }
    state.repos.push(memberRepo)
    repoById.set(memberRepo.id, memberRepo)
    localRepoByPath.set(normalizedPath, memberRepo)
    addedRepos.push(memberRepo)
    changed = true
    return { ...member, repoId: memberRepo.id }
  })

  if (changed) {
    project.members = nextMembers
    project.updatedAt = now
  }
  return { changed, addedRepos }
}

/** Reconciles all Multi-Repo Projects in persisted state on load. */
export function reconcileAllMultiRepoProjectMemberReposInState(
  state: ReconcilableCatalogState,
  now = Date.now()
): { changed: boolean; addedRepos: Repo[] } {
  const projects = state.projects ?? []
  if (projects.length === 0) {
    return { changed: false, addedRepos: [] }
  }
  let changed = false
  const addedRepos: Repo[] = []
  for (const project of projects) {
    const res = reconcileProjectMemberReposInState(state, project, now)
    if (res.changed) {
      changed = true
      addedRepos.push(...res.addedRepos)
    }
  }
  return { changed, addedRepos }
}

/** Propagates an anchor repo's external worktree visibility override to its hidden Git members. */
export function propagateExternalVisibilityToMultiRepoMembers(
  state: ReconcilableCatalogState,
  anchorRepo: Repo,
  bumpScanGeneration: (repoId: string) => void
): void {
  const anchorHostId = getRepoExecutionHostId(anchorRepo)
  const ownedProjects = (state.projects ?? []).filter((project) =>
    project.sourceRepoIds?.includes(anchorRepo.id)
  )
  for (const project of ownedProjects) {
    for (const member of project.members ?? []) {
      if (member.kind !== 'git' || !member.repoId || member.repoId === anchorRepo.id) {
        continue
      }
      const memberRepo = state.repos.find(
        (entry) => entry.id === member.repoId && getRepoExecutionHostId(entry) === anchorHostId
      )
      if (!memberRepo || typeof memberRepo.hiddenAt !== 'number') {
        continue
      }
      if (anchorRepo.externalWorktreeVisibility === undefined) {
        delete memberRepo.externalWorktreeVisibility
      } else {
        memberRepo.externalWorktreeVisibility = anchorRepo.externalWorktreeVisibility
      }
      memberRepo.externalWorktreeVisibilityLegacy = false
      bumpScanGeneration(memberRepo.id)
    }
  }
}
