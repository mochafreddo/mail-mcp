#!/bin/bash
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin LC_ALL=C
[[ $# == 3 && $1 == /* && -f $1 && ! -L $1 && $2 =~ ^[A-Z0-9]{10}$ && $3 =~ ^[a-f0-9]{64}$ ]]
digest=$(shasum -a 256 < "$1")
[[ ${digest%% *} == "$3" ]]
signature=$(pkgutil --check-signature "$1")
grep -Eq "^[[:space:]]*1\. Developer ID Installer: .* \($2\)$" <<< "$signature"
spctl --assess --type install "$1"
printf '%s\n' PACKAGE_VERIFIED
