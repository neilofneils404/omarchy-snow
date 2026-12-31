#!/usr/bin/env bash
# Execute actual Service.qml inside the external, network-free Omarchy
# compatibility kit with stubbed curl and synthetic location files only.
set -euo pipefail
if [[ $# != 3 ]]; then echo "Usage: $0 /path/to/isolated_wayland.py /path/to/omarchy /new/evidence-directory" >&2; exit 2; fi
helper=$(realpath "$1")
omarchy=$(realpath "$2")
evidence=$(realpath -m "$3")
fixture=$(cd "$(dirname "$0")" && pwd)
source=$(cd "$fixture/../.." && pwd)
mkdir -p "$evidence"
for kind in existing missing; do
  home=$(mktemp -d)
  trap 'rm -rf "$home"' EXIT
  mkdir -p "$home/.local/bin" "$home/.local/state/omarchy/settings"
  cp "$fixture/curl" "$home/.local/bin/curl"
  : > "$home/curl-requests.log"
  printf '%s\n' '{"mode":"auto","refreshEnabled":false,"drifts":"off","opacity":0.5}' > "$home/.local/state/omarchy/settings/neil-snow.json"
  if [[ $kind == existing ]]; then
    printf '%s\n' '{"name":"Initial","latitude":10,"longitude":20,"country":"US"}' > "$home/.local/state/omarchy/settings/weather.json"
  fi
  python "$helper" "$source" "$fixture/shell.qml" --home-from "$home" --omarchy "$omarchy" --out "$evidence/$kind" --expect "PRIVACY FIXTURE PASS" --outputs 1
  rm -rf "$home"
  trap - EXIT
done
