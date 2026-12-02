import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import type { GitHubRepositoryIdentity } from '../../../../../shared/github/repositories/repository-identity'
import { getGroupOnlyMemberRepos } from '../../../../../shared/project/groups/project-group-member-repos'
import { getFolderSourceRepos } from '../../../../../shared/folder-workspaces/folder-workspace-source-repos'
import { getProjectGroupSettingsSectionId } from '../repository/repository-settings-targets'

export type ProjectNavAppearance = {
  badgeColor?: string
  isRemote?: boolean
  repoIcon?: RepoIcon | null
  upstream?: GitHubRepositoryIdentity | null
  /** Pages this entry stands for in the list, such as a one-project group's own projects. */
  coveredSectionIds?: ReadonlySet<string>
}

function repoSectionId(repo: Repo): string {
  return `repo-${repo.id}`
}

/**
 * The Projects list in Settings: each project with its mark, each group with its own mark, and the
 * projects of a one-project group folded into that group's entry, as in the sidebar.
 */
export function buildProjectNavSections<S extends { id: string }>(
  sections: readonly S[],
  repos: readonly Repo[],
  projectGroups: readonly ProjectGroup[]
): (S & ProjectNavAppearance)[] {
  const reposById = new Map(repos.map((repo) => [repo.id, repo]))
  const groupsBySectionId = new Map(
    projectGroups.flatMap((group) => {
      const id = getProjectGroupSettingsSectionId(group)
      return id ? [[id, group] as const] : []
    })
  )
  const folded = new Set([...getGroupOnlyMemberRepos(repos, projectGroups)].map(repoSectionId))
  return sections.flatMap((section) => {
    if (folded.has(section.id)) {
      return []
    }
    const group = groupsBySectionId.get(section.id)
    if (group) {
      const covered = getFolderSourceRepos(repos, projectGroups, group)
        .map(repoSectionId)
        .filter((id) => folded.has(id))
      return [
        {
          ...section,
          badgeColor: group.color ?? undefined,
          isRemote: Boolean(group.connectionId),
          repoIcon: group.icon,
          ...(covered.length > 0 ? { coveredSectionIds: new Set(covered) } : {})
        }
      ]
    }
    const repo = reposById.get(section.id.replace('repo-', ''))
    return [
      {
        ...section,
        badgeColor: repo?.badgeColor,
        isRemote: Boolean(repo?.connectionId),
        repoIcon: repo?.repoIcon,
        upstream: repo?.upstream
      }
    ]
  })
}

/** An entry is current while its page, or a page it stands for, is open. */
export function isProjectNavSectionActive(
  section: { id: string } & ProjectNavAppearance,
  activeSectionId: string
): boolean {
  return section.id === activeSectionId || section.coveredSectionIds?.has(activeSectionId) === true
}
