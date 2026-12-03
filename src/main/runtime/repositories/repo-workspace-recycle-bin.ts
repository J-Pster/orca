let trashPath: ((path: string) => Promise<void>) | null = null

/** Desktop only: Electron's recycle bin. A headless host never provides one and deletes instead. */
export function provideRepoWorkspaceRecycleBin(trash: (path: string) => Promise<void>): void {
  trashPath = trash
}

/** Moves a folder to the recycle bin; false when this host has none. */
export async function trashRepoWorkspaceFolder(path: string): Promise<boolean> {
  if (!trashPath) {
    return false
  }
  await trashPath(path)
  return true
}
