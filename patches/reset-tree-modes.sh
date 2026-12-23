#!/bin/sh
# patches/reset-tree-modes.sh DIR: make every file in DIR readable, every directory readable and searchable by
# any UID, and nothing writable by group or others (symlinks aside), then prove it.
#
# The image runs pi-web as an arbitrary keep-id UID that owns nothing under /opt, so a tree it loads code from
# must be a+rX and go-w whatever modes a release archive or npm left. The released archive plus a root npm ci
# under umask 022 already give those modes, so a check of the result alone would pass even without the reset.
# This script therefore plants sentinels in the modes it has to repair (a 0600 file, a 0700 directory, a 0666
# file) before the reset and runs the check over them: removing or weakening the chmod fails the build here.
# Containerfile: the shared Runtime bundle RUN calls it; tests/bundle-modes.test.mjs runs it and its mutants.
set -eu
dir=${1:?usage: reset-tree-modes.sh DIR}
if [ ! -d "$dir" ] || [ -L "$dir" ]; then echo "reset-tree-modes: $dir is not a directory" >&2; exit 2; fi
probe=$(mktemp -d "$dir/.mode-probe.XXXXXX")
trap 'rm -rf -- "$probe"' EXIT
: >"$probe/private-file"
chmod 0600 "$probe/private-file"
mkdir "$probe/private-dir"
chmod 0700 "$probe/private-dir"
: >"$probe/private-dir/file"
chmod 0600 "$probe/private-dir/file"
: >"$probe/shared-file"
chmod 0666 "$probe/shared-file"
chmod 0700 "$probe"

chmod -R a+rX,go-w "$dir"

bad=$(find "$dir" ! -type l \( -perm /go=w -o ! -perm -a=r -o \( -type d ! -perm -a=x \) \) -print -quit)
report=''
if [ -n "$bad" ]; then report=$(stat -c '%A %n' "$bad"); fi
rm -rf -- "$probe"
if [ -n "$report" ]; then echo "reset-tree-modes: mode not reset: $report" >&2; exit 1; fi
echo "reset-tree-modes: $dir is a+rX and go-w (sentinels included)"
