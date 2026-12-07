import path from 'node:path'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '../../../../shared/repository/repo-types'

export type ResolvedWorktreeMember = {
  memberId: string
  displayName: string
  kind: 'git' | 'folder'
  sourcePath: string
  repoId?: string
  defaultRemote?: string
  defaultBaseBranch?: string
  segment: string
}

export type ProjectMultiMemberWorktreePlan = {
  projectId: string
  anchor: ResolvedWorktreeMember
  companions: ResolvedWorktreeMember[]
  excludedTopLevelNames?: string[]
}

function sanitizeSegment(name: string, fallback: string): string {
  const cleaned = name
    .trim()
    .replaceAll(/[\\/]+/g, '-')
    .replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '')
  return !cleaned || cleaned === '.git' ? fallback : cleaned
}

function assignUniqueSegments(
  members: Omit<ResolvedWorktreeMember, 'segment'>[]
): ResolvedWorktreeMember[] {
  const used = new Set<string>()
  return members.map((member, index) => {
    const base = sanitizeSegment(member.displayName, `member-${index + 1}`)
    let candidate = base
    let suffix = 2
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}-${suffix}`
      suffix += 1
    }
    used.add(candidate.toLowerCase())
    return { ...member, segment: candidate }
  })
}

/** Returns a multi-member plan for Git-rooted projects with 2+ members, or plain-folder projects with 1+ Git member. */
export function resolveProjectPrimaryMembersForWorktree(
  store: {
    getProjects?: Store['getProjects']
    getProjectHostSetups?: Store['getProjectHostSetups']
    getRepos?: Store['getRepos']
    getRepo: Store['getRepo']
  },
  repo: Repo,
  selectedMemberIds?: readonly string[]
): ProjectMultiMemberWorktreePlan | null {
  const anchorHostId = getRepoExecutionHostId(repo)
  const setup = store
    .getProjectHostSetups?.()
    .find((entry) => entry.repoId === repo.id && (!entry.hostId || entry.hostId === anchorHostId))
  if (!setup) {
    return null
  }
  const project = store.getProjects?.().find((entry) => entry.id === setup.projectId)
  const folderAnchor = isFolderRepo(repo)
  if (!project?.members || (!folderAnchor && project.members.length <= 1)) {
    return null
  }
  if (folderAnchor && !project.members.some((member) => member.kind === 'git')) {
    return null
  }

  const resolved: Omit<ResolvedWorktreeMember, 'segment'>[] = []
  let anchorIndex = -1

  const normalizedRepoPath = normalizeRuntimePathForComparison(repo.path)
  for (const member of project.members) {
    const linkedRepo = member.repoId
      ? (store
          .getRepos?.()
          .find(
            (candidate) =>
              candidate.id === member.repoId && getRepoExecutionHostId(candidate) === anchorHostId
          ) ?? store.getRepo(member.repoId))
      : undefined
    if (member.repoId && !linkedRepo) {
      throw new Error(
        `Project member "${member.displayName}" (${member.repoId}) is not registered on this host`
      )
    }
    if (linkedRepo && getRepoExecutionHostId(linkedRepo) !== anchorHostId) {
      throw new Error(
        `Project member "${member.displayName}" belongs to a different host than "${repo.displayName}"`
      )
    }
    if (!linkedRepo && member.sourcePath && member.sourceHostId !== anchorHostId) {
      throw new Error(
        `Project member "${member.displayName}" is a disk path not bound to this host`
      )
    }
    const sourcePath = linkedRepo ? linkedRepo.path : member.sourcePath
    if (!sourcePath) {
      throw new Error(`Project member "${member.displayName}" could not be resolved on this host`)
    }
    const isAnchor =
      member.repoId === repo.id ||
      normalizeRuntimePathForComparison(sourcePath) === normalizedRepoPath
    if (isAnchor && anchorIndex === -1) {
      anchorIndex = resolved.length
    }
    const memberDefaultBase = member.defaultBaseBranch ?? linkedRepo?.worktreeBaseRef
    resolved.push({
      memberId: member.id,
      displayName: member.displayName,
      kind: member.kind,
      sourcePath,
      ...(member.repoId ? { repoId: member.repoId } : {}),
      ...(member.defaultRemote ? { defaultRemote: member.defaultRemote } : {}),
      ...(memberDefaultBase ? { defaultBaseBranch: memberDefaultBase } : {})
    })
  }

  if (anchorIndex === -1) {
    anchorIndex = 0
    resolved.unshift({
      memberId: repo.id,
      displayName: repo.displayName,
      kind: folderAnchor ? 'folder' : 'git',
      sourcePath: repo.path,
      repoId: repo.id
    })
  }

  const withSegments = assignUniqueSegments(resolved)
  const anchor = withSegments[anchorIndex]
  const picked = selectedMemberIds !== undefined ? new Set(selectedMemberIds) : null
  const allCompanions = withSegments.filter((_, idx) => idx !== anchorIndex)
  if (
    allCompanions.length === 0 ||
    (folderAnchor && !allCompanions.some((c) => c.kind === 'git'))
  ) {
    return null
  }
  const companions: ResolvedWorktreeMember[] = []
  const excludedTopLevelNames: string[] = []
  for (const entry of allCompanions) {
    const keep =
      !picked ||
      entry.kind !== 'git' ||
      picked.has(entry.memberId) ||
      (entry.repoId !== undefined && picked.has(entry.repoId))
    if (keep) {
      companions.push(entry)
    } else if (folderAnchor) {
      const rel = path.relative(path.resolve(anchor.sourcePath), path.resolve(entry.sourcePath))
      const top =
        rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep)[0] : ''
      if (top) {
        excludedTopLevelNames.push(top)
      }
    }
  }
  if (!folderAnchor && companions.length === 0) {
    return null
  }
  return {
    projectId: project.id,
    anchor,
    companions,
    ...(excludedTopLevelNames.length > 0 ? { excludedTopLevelNames } : {})
  }
}
