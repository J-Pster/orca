import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { getUserHiddenRepos } from '../../../../../shared/project/groups/project-group-member-repos'

const HiddenProjectsSectionSurface = lazy(() => import('./HiddenProjectsSectionSurface'))

/** Collapsed list of hidden projects under the workspace list, each with a Show action. */
const HiddenProjectsSection = React.memo(function HiddenProjectsSection() {
  // A group-only group's projects are hidden by the group, so they never list here.
  const hasHiddenRepos = useAppStore(
    (state) => getUserHiddenRepos(state.repos, state.projectGroups).length > 0
  )
  if (!hasHiddenRepos) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <HiddenProjectsSectionSurface />
    </Suspense>
  )
})

export default HiddenProjectsSection
