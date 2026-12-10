#!/bin/sh
# Build a small Alpine Linux rootfs for proot-based terminals, with MochiBerry as its
# JavaScript runtime (no Node.js). Works for Android/Termux (proot-distro), WSL, Raspberry Pi
# OS, and any Linux host. The Android app uses build-rootfs.mjs instead (no Docker needed).
#
# Usage:
#   ./build-rootfs.sh [arch] [mochiberry-prefix]
#     arch               aarch64 (default) | x86_64
#     mochiberry-prefix  a MochiBerry build for that arch and musl (the folder holding usr/, from
#                        ide/mochiberry/build.sh + install-node-layer.sh, or the CI artifact
#                        mochiberry-linux-<arch>-musl.tar.gz unpacked). It installs
#                        /usr/bin/{mbjs,mbjsc,cmochi,node} and /usr/lib/mochiberry; `node` is
#                        MochiBerry's Node layer.
#
# Requirements: Docker (or podman). Output: dist/alpine-minirootfs-<arch>.tar.gz
set -eu

ARCH="${1:-aarch64}"
MB_PREFIX="${2:-}"
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${REPO_DIR}/dist"
mkdir -p "$OUT_DIR"

case "$ARCH" in
  aarch64|arm64) PLATFORM=linux/arm64; ARCH=aarch64 ;;
  x86_64|amd64)  PLATFORM=linux/amd64; ARCH=x86_64 ;;
  *) echo "unsupported arch: $ARCH (use aarch64 or x86_64)" >&2; exit 1 ;;
esac
case "$MB_PREFIX" in --with-node)
  echo "--with-node is gone: this rootfs has no Node.js; pass a MochiBerry prefix, whose \`node\` is MochiBerry" >&2; exit 1 ;;
esac

# Docker build context: only the MochiBerry prefix (or nothing)
CTX="$OUT_DIR/context"
rm -rf "$CTX" && mkdir -p "$CTX/mochiberry"
MB_COPY=""
if [ -n "$MB_PREFIX" ]; then
  [ -x "$MB_PREFIX/usr/bin/mbjs" ] || { echo "$MB_PREFIX/usr/bin/mbjs not found" >&2; exit 1; }
  [ -f "$MB_PREFIX/usr/lib/mochiberry/node/_run.js" ] || echo "warning: no Node layer in $MB_PREFIX (run ide/mochiberry/install-node-layer.sh); node -> mbjs alias" >&2
  (cd "$MB_PREFIX" && tar cf - usr) | (cd "$CTX/mochiberry" && tar xf -)
  # Alpine has its own musl and /usr/lib64 handling
  rm -rf "$CTX/mochiberry/usr/lib64"
  MB_COPY="COPY mochiberry/usr /out/usr"
fi

DOCKERFILE="$(mktemp)"
cat > "$DOCKERFILE" <<EOF
FROM --platform=${PLATFORM} alpine:3.21
RUN mkdir -p /out && \\
    apk --root /out --initdb add --no-cache \\
      busybox busybox-extras alpine-baselayout musl ca-certificates tzdata-utils && \\
    rm -rf /out/usr/share/man /out/usr/share/doc /var/cache/apk/* && \\
    echo "LANG=C.UTF-8" > /out/etc/environment
${MB_COPY}
RUN if [ -x /out/usr/bin/mbjs ]; then \\
      [ -e /out/usr/bin/node ] || ln -s mbjs /out/usr/bin/node; \\
      printf '%s\n' '# MochiBerry is the system JavaScript runtime of this rootfs' \\
        'export MBJS_BIN=/usr/bin/mbjs MBJS_INCLUDE=/usr/include/mochiberry' > /out/etc/profile.d/mochiberry.sh; \\
      printf 'arch=${ARCH}\nruntime=mochiberry\n' > /out/etc/mochi-ide-ready; \\
    fi
FROM scratch
COPY --from=0 /out /
EOF

IMAGE="mochiide/mini-linux:${ARCH}"
docker build --platform="${PLATFORM}" -f "$DOCKERFILE" -t "$IMAGE" "$CTX"
docker create --name mochi-mini-tmp "$IMAGE" /bin/sh >/dev/null
docker export mochi-mini-tmp -o "$OUT_DIR/alpine-minirootfs-${ARCH}-raw.tar"
docker rm mochi-mini-tmp >/dev/null
gzip -c "$OUT_DIR/alpine-minirootfs-${ARCH}-raw.tar" > "$OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz"
rm -f "$OUT_DIR/alpine-minirootfs-${ARCH}-raw.tar" "$DOCKERFILE"
rm -rf "$CTX"
SIZE=$(du -h "$OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz" | cut -f1)
echo "Wrote $OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz ($SIZE)"
sha256sum "$OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz" 2>/dev/null || certutil -hashfile "$OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz" SHA256
