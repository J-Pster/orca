# Fork operations

This folder exists only in the J-Pster fork. Upstream code changes meant for a PR live in normal commits;
everything here (and `src/main/updater/lifecycle/fork-update-policy.ts`, which turns the app updater off)
is fork-only.

- `fork\dev.cmd`: run this checkout in dev mode on its own profile (`%APPDATA%\orca-dev`).
- `pwsh -File fork\update.ps1`: merge `upstream/main`, install dependencies, build the Windows installer,
  back up `%APPDATA%\orca` to `%APPDATA%\orca-backups\<timestamp>`, and install over the current Orca.
  `-SkipPull` rebuilds without pulling; `-NoInstall` stops after the build.

Prerequisites: nvm with Node 24, pnpm 12.18.0 and Bun 1.4.4 installed into that Node, Rust (cargo),
Python 3 and Visual Studio C++ build tools.
