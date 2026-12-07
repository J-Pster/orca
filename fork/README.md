# Fork operations

This folder exists only in the J-Pster fork. Everything here (and `src/main/updater/lifecycle/fork-update-policy.ts`,
which turns the app updater off) is fork-only and lives only on `pster-main`.

## Branches

| Branch        | Holds                                                                                                | Rule                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `main`        | An exact mirror of `upstream/main` (stablyai/orca).                                                  | Never commit here. It is the base of every PR branch.                   |
| `feat/<name>` | One feature meant for an upstream PR, made from `main`.                                              | Only that feature's commits. Open the PR from it to `stablyai/orca`.    |
| `pster-main`  | What the daily build runs: `upstream/main` + fork-only commits + a `--no-ff` merge of each `feat/*`. | Fork-only changes are committed here directly. Never open a PR from it. |

New feature:

1. `git fetch upstream`, then `git switch -c feat/<name> upstream/main`.
2. Commit the feature there, push it (`git push -u origin feat/<name>`), open the PR to `stablyai/orca`.
3. `git switch pster-main`, `git merge --no-ff feat/<name>`, push `pster-main`, rebuild.

Later commits to the feature (review fixes) go on `feat/<name>` and are merged into `pster-main` again.
To bring a feature up to date with upstream, merge `upstream/main` into `feat/<name>` (or rebase it and force-push
that branch only). Once upstream merges the PR, `fork\update.ps1` brings it in again through `upstream/main`, and the
`feat/<name>` branch can be deleted.

## Scripts

- `fork/update.sh` (Linux, on `pster-main`): fetch upstream, merge `upstream/main` into `pster-main`,
  install dependencies, compute `ORCA_LOCAL_BUILD_VERSION` from the latest upstream tag, build the `.deb`
  (and optional `--with-appimage`), install via `sudo dpkg -i`, create git tag `v<version>`, push
  `pster-main` + tag to `origin`, and publish a GitHub Release with `gh release create`.
  Flags: `--skip-pull`, `--no-install`, `--no-release`, `--with-appimage`.
- `fork\dev.cmd`: run this checkout in dev mode on its own profile (`%APPDATA%\orca-dev`).
- `pwsh -File fork\update.ps1` (Windows, on `pster-main`): fetch upstream, move local `main` to
  `upstream/main`, merge `upstream/main` into `pster-main`, install dependencies, build the Windows
  installer, back up `%APPDATA%\orca`, install over the current Orca, tag `v<version>`, push to
  `origin`, and publish a GitHub Release via `gh release create`. Flags: `-SkipPull`, `-NoInstall`,
  `-NoRelease`.

Prerequisites: nvm with Node 24, pnpm 12.18.0 and Bun 1.4.4 installed into that Node, Rust (cargo),
Python 3 and Visual Studio C++ build tools.
