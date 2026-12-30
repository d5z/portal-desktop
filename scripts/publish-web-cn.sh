set -eu
cd /srv/meetbeing-cn-preview
umask 022
exec 9>.being-web.lock
flock -n 9
live=public/being-web
echo "$1  $live/index.html" | sha256sum --check --status
mkdir -p web-releases
if [ "$#" -eq 2 ]; then
  dest=web-releases/$2
else
  dest=$(mktemp -d web-releases/web.XXXXXXXX)
  tar --no-same-owner -xzf - -C "$dest"
  chmod -R a+rX "$dest"
fi
for file in index.html conversation.html web-config.json manifest.webmanifest favicon.ico; do
  test -s "$dest/$file"
done
# Exchange both directories atomically, retaining the old site outside the web root.
python3 - "$live" "$dest" <<'PY'
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
if libc.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2):
    raise OSError(ctypes.get_errno(), "Cannot exchange being-web releases")
PY
basename "$dest"
