#!/bin/sh
set -eu

if [ "$(uname -s)" != '@SYSTEM@' ]; then
  echo 'Download the batreader installer for your operating system.' >&2
  exit 1
fi
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo 'batreader needs an x64 or ARM64 computer.' >&2; exit 1 ;;
esac

echo 'Installing batreader for your account...'
umask 077
parent="${HOME:?}/.local/lib"
mkdir -p "$parent"
work=$(mktemp -d "$parent/.batreader.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' INT HUP TERM
tail -n +@PAYLOAD@ "$0" | tar -xzf - -C "$work" app "node-$arch"
mv "$work/node-$arch" "$work/app/node"
"$work/app/node" "$work/app/setup.mjs" install
exit 0
