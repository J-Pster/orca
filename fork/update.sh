#!/usr/bin/env bash
# Fork-only: pull upstream Orca into pster-main, rebuild the Linux .deb, install it locally,
# tag HEAD, push pster-main + tag, and publish a GitHub Release on origin (J-Pster/orca).
# Flags: --skip-pull, --no-install, --no-release, --with-appimage, -h|--help
set -euo pipefail

SKIP_PULL=0
NO_INSTALL=0
FORCE_INSTALL=0
NO_RELEASE=0
WITH_APPIMAGE=0

usage() {
  cat <<'EOF'
Usage: fork/update.sh [options]

Options:
  --skip-pull      Skip fetching/merging upstream/main (rebuild current checkout)
  --no-install     Build (and optionally release) without running sudo dpkg -i
  --force-install  Install even if Orca is currently running (skip close prompt)
  --no-release     Skip git tag, push, and GitHub Release creation
  --with-appimage  Also build and attach the Linux AppImage alongside the .deb
  -h, --help       Show this help
EOF
}

for arg in "$@"; do
  case "$arg" in
    --skip-pull) SKIP_PULL=1 ;;
    --no-install) NO_INSTALL=1 ;;
    --force-install) FORCE_INSTALL=1 ;;
    --no-release) NO_RELEASE=1 ;;
    --with-appimage) WITH_APPIMAGE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$REPO"

# Ensure Node 24 / pnpm are on PATH (handles non-interactive shells using nvm).
NVM_ROOT="${NVM_DIR:-$HOME/.nvm}"
if [[ -d "$NVM_ROOT/versions/node" ]]; then
  NODE24_DIR="$(ls -d "$NVM_ROOT"/versions/node/v24.* 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NODE24_DIR" ]]; then
    export PATH="$NODE24_DIR/bin:$PATH"
  fi
fi
export PATH="$HOME/.local/bin:$PATH"

command -v node >/dev/null || { echo "node not found on PATH" >&2; exit 1; }
command -v pnpm >/dev/null || { echo "pnpm not found on PATH" >&2; exit 1; }

CURRENT_BRANCH="$(git branch --show-current)"
if [[ "$SKIP_PULL" -eq 0 || "$NO_RELEASE" -eq 0 ]]; then
  if [[ "$CURRENT_BRANCH" != "pster-main" ]]; then
    echo "Check out pster-main first (currently on '$CURRENT_BRANCH')." >&2
    exit 1
  fi
  if [[ -n "$(git status --porcelain)" ]]; then
    echo "The checkout has uncommitted changes. Commit or stash them first." >&2
    exit 1
  fi
fi

if [[ "$NO_RELEASE" -eq 0 ]]; then
  command -v gh >/dev/null || { echo "gh CLI not found (install gh or pass --no-release)" >&2; exit 1; }
  gh auth status >/dev/null 2>&1 || { echo "gh CLI is not authenticated (run 'gh auth login' or pass --no-release)" >&2; exit 1; }
fi

if [[ "$SKIP_PULL" -eq 0 ]]; then
  if [[ "$(git rev-parse --is-shallow-repository)" == "true" ]]; then
    git fetch --unshallow upstream
  fi
  git fetch upstream main --tags
  git branch -f main upstream/main
  git merge --no-edit upstream/main
fi

pnpm install --frozen-lockfile
pnpm -C mobile install --frozen-lockfile

# Version: next patch after the newest upstream release tag, marked as a fork build (sorts above it).
LATEST_TAG="$(
  git ls-remote --tags --refs upstream 'v*' \
    | awk '{print $2}' \
    | sed 's#^refs/tags/##' \
    | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' \
    | sort -V \
    | tail -n 1
)"
if [[ -z "$LATEST_TAG" ]]; then
  echo "No upstream release tag found" >&2
  exit 1
fi
BASE_VER="${LATEST_TAG#v}"
IFS='.' read -r MAJOR MINOR PATCH <<<"$BASE_VER"
export ORCA_LOCAL_BUILD_VERSION="${MAJOR}.${MINOR}.$((PATCH + 1))-fork.$(date +%Y%m%d%H%M)"
echo "Building Orca ${ORCA_LOCAL_BUILD_VERSION}..."

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64) BUILD_ARCH="x64"; DEB_ARCH="amd64" ;;
  aarch64|arm64) BUILD_ARCH="arm64"; DEB_ARCH="arm64" ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

TARGETS=("deb")
if [[ "$WITH_APPIMAGE" -eq 1 ]]; then
  TARGETS+=("AppImage")
fi

pnpm run build:desktop
pnpm run ensure:electron-runtime
pnpm exec electron-builder \
  --config config/electron-builder.config.cjs \
  --linux "${TARGETS[@]}" \
  "--${BUILD_ARCH}"

DEB_FILE="$REPO/dist/orca-ide_${ORCA_LOCAL_BUILD_VERSION}_${DEB_ARCH}.deb"
if [[ ! -f "$DEB_FILE" ]]; then
  echo "Expected .deb not found at $DEB_FILE" >&2
  exit 1
fi

if [[ "$NO_INSTALL" -eq 0 ]]; then
  if [[ "$FORCE_INSTALL" -eq 0 ]] && pgrep -x orca-ide >/dev/null 2>&1; then
    if [[ -t 0 ]]; then
      while pgrep -x orca-ide >/dev/null 2>&1; do
        read -r -p "Close Orca (all windows) before installing to avoid stale app.asar chunks, then press Enter..."
      done
    else
      echo "WARNING: Orca is currently running; restart Orca immediately after dpkg finishes to avoid stale app.asar chunks." >&2
    fi
  fi
  echo "Installing $(basename "$DEB_FILE")..."
  sudo dpkg -i "$DEB_FILE"
fi

if [[ "$NO_RELEASE" -eq 0 ]]; then
  TAG="v${ORCA_LOCAL_BUILD_VERSION}"
  git tag -a "$TAG" -m "Orca ${ORCA_LOCAL_BUILD_VERSION}"
  git push origin pster-main
  if [[ "$SKIP_PULL" -eq 0 ]]; then
    git push origin main || true
  fi
  git push origin "$TAG"

  ASSETS=("$DEB_FILE")
  if [[ -f "$REPO/dist/latest-linux.yml" ]]; then
    ASSETS+=("$REPO/dist/latest-linux.yml")
  fi
  if [[ "$WITH_APPIMAGE" -eq 1 ]]; then
    APPIMAGE_FILE="$(ls -t "$REPO"/dist/*"${ORCA_LOCAL_BUILD_VERSION}"*.AppImage 2>/dev/null | head -n 1 || true)"
    if [[ -n "$APPIMAGE_FILE" ]]; then
      ASSETS+=("$APPIMAGE_FILE")
    fi
  fi

  ORIGIN_REPO="$(git remote get-url origin | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##')"
  echo "Publishing GitHub Release ${TAG} to ${ORIGIN_REPO}..."
  gh release create "$TAG" "${ASSETS[@]}" \
    --repo "$ORIGIN_REPO" \
    --title "Orca ${ORCA_LOCAL_BUILD_VERSION}" \
    --generate-notes
  echo "Published ${TAG} to https://github.com/${ORIGIN_REPO}/releases/tag/${TAG}"
else
  echo "Built Orca ${ORCA_LOCAL_BUILD_VERSION} (--no-release: skipped tag/push/GitHub Release)."
fi
