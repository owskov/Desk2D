#!/usr/bin/env bash
# Installs Ubuntu packages on a GitHub-hosted runner without hanging on a slow mirror.
# Used by ci.yml and release.yml, so both jobs keep the same limits.
#
# A mirror download stalled the CI Linux job for 40 minutes (24/12). apt drops a silent
# connection by itself, but not one that keeps trickling. Each update and download
# therefore gets a time limit and up to three attempts. The packages are then installed
# from the local cache only, so an interrupted attempt never leaves dpkg half done.
#
# Usage: bash .github/scripts/apt-install.sh <package>...
# APT_INSTALL_TIMEOUT sets the limit per apt call in seconds (default 300).
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: apt-install.sh <package>..." >&2
  exit 2
fi
limit="${APT_INSTALL_TIMEOUT:-300}"

for attempt in 1 2 3; do
  if sudo timeout "$limit" apt-get -o Acquire::Retries=3 update &&
    sudo timeout "$limit" apt-get -o Acquire::Retries=3 install -y --download-only "$@"; then
    break
  fi
  if [ "$attempt" = 3 ]; then
    echo "::error::apt could not download the packages in 3 attempts of at most ${limit} s each"
    exit 1
  fi
  echo "::warning::apt download attempt $attempt failed or took over ${limit} s; retrying"
done
sudo apt-get install -y --no-download "$@"
