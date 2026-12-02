import { app } from 'electron'

/**
 * Fork-only policy: this build is compiled and installed from a personal fork, so it must never
 * download the upstream release over itself. Updates come from rebuilding the fork instead.
 */
const FORK_BUILD_DISABLES_APP_UPDATES = true

/** Whether this process may check for, download or install app updates. */
export function canUseAppUpdater(): boolean {
  return app.isPackaged && !FORK_BUILD_DISABLES_APP_UPDATES
}
