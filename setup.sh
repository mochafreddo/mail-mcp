#!/bin/sh
set -eu
unset NODE_OPTIONS NODE_PATH

stop() {
  printf '{"stage":"stopped","code":"%s"}\n' "$1"
  exit 1
}

source=$(cd "$(dirname "$0")" && pwd)
app="$HOME/.mail-mcp/app"
if [ "${1:-}" = remove ] && [ -x "$app/node" ]; then
  exec "$app/node" --use-system-ca --disable-sigusr1 "$app/src/bootstrap.js" "$@"
fi

[ "$(uname -s)" = Darwin ] || stop PLATFORM_UNSUPPORTED
case $(uname -m) in
  arm64) platform=darwin-arm64 ;;
  x86_64) platform=darwin-x64 ;;
  *) stop PLATFORM_UNSUPPORTED ;;
esac
read -r expected archive <<LINE
$(grep -- "-$platform\.tar\.gz\$" "$source/node.sha256")
LINE
version=${archive#node-}
version=${version%-"$platform".tar.gz}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
curl -fsSL --proto '=https' "https://nodejs.org/dist/$version/$archive" -o "$work/$archive" || stop RUNTIME_UNAVAILABLE
actual=$(shasum -a 256 "$work/$archive")
[ "${actual%% *}" = "$expected" ] || stop RUNTIME_REJECTED
mkdir "$work/node"
tar -xf "$work/$archive" -C "$work/node" --strip-components 1 || stop RUNTIME_REJECTED
"$work/node/bin/node" --use-system-ca --disable-sigusr1 "$source/src/bootstrap.js" "$@"
