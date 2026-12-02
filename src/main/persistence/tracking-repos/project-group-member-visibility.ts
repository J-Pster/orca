import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import { getProjectGroupMemberDisplay } from '../../../shared/project/groups/project-group-member-display'
import { getFolderSourceRepos } from '../../../shared/folder-workspaces/folder-workspace-source-repos'
import { isRepoHidden } from '../../../shared/project/catalog/hidden-projects'
import { joinsGroupOnlyGroup } from '../../../shared/project/groups/project-group-member-repos'
import type { Repo } from '../../../shared/repository/repo-types'

/** A project that lands in a group-only group's folder is hidden like the group's other projects. */
export function hideIfJoiningGroupOnlyGroup(
  repo: Repo,
  otherRepos: readonly Repo[],
  groups: readonly ProjectGroup[],
  now = Date.now()
): void {
  if (!isRepoHidden(repo) && joinsGroupOnlyGroup(repo, otherRepos, groups)) {
    repo.hiddenAt = now
  }
}

function withoutHiddenAt(repo: Repo): Repo {
  const shown = { ...repo }
  delete shown.hiddenAt
  return shown
}

/**
 * Makes the group's projects match its member display: a group-only group hides every project in
 * its folder, a separate group shows them all again. Returns whether any project changed.
 */
export function applyProjectGroupMemberVisibility(
  state: Pick<PersistedState, 'repos' | 'projectGroups'>,
  group: ProjectGroup,
  now = Date.now()
): boolean {
  const members = new Set(getFolderSourceRepos(state.repos, state.projectGroups ?? [], group))
  const hide = getProjectGroupMemberDisplay(group) === 'group-only'
  let changed = false
  state.repos = state.repos.map((repo) => {
    if (!members.has(repo) || isRepoHidden(repo) === hide) {
      return repo
    }
    changed = true
    return hide ? { ...repo, hiddenAt: now } : withoutHiddenAt(repo)
  })
  return changed
}
