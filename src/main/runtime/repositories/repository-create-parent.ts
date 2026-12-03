import { stat } from 'node:fs/promises'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'

/**
 * The Git working tree that already holds `parentPath`, or null. Creating a project there would
 * nest a second repository inside the first one, which is never what the Create step means: a user
 * who picks an existing repository as the location wants that repository added, not a child.
 */
export async function findRepositoryHoldingParent(parentPath: string): Promise<string | null> {
  const parent = await stat(parentPath).catch(() => null)
  if (!parent?.isDirectory()) {
    // A missing parent is created fresh, so nothing can hold it yet.
    return null
  }
  try {
    // Host Git on purpose, like the init that would follow.
    const { stdout } = await gitExecFileAsync(['rev-parse', '--show-toplevel'], {
      cwd: parentPath,
      hostGit: true
    })
    return stdout.trim() || null
  } catch {
    // rev-parse exits non-zero outside a working tree: the ordinary case.
    return null
  }
}
