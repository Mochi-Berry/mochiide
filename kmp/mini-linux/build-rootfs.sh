#!/bin/sh
# Build a ~10 MB Alpine Linux rootfs for proot-based terminals.
# Works for Android/Termux (proot-distro), WSL, Raspberry Pi OS, and any Linux host.
#
# Usage:
#   ./build-rootfs.sh [arch]          # arch: aarch64 (default) | x86_64
#   ./build-rootfs.sh aarch64 --with-node   # add Node runtime for the KMP backend
#
# Requirements: Docker (or podman). Output: dist/alpine-minirootfs-<arch>.tar.gz
set -eu

ARCH="${1:-aarch64}"
WITH_NODE="${2:-}"
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${REPO_DIR}/dist"
mkdir -p "$OUT_DIR"

case "$ARCH" in
  aarch64|arm64) PLATFORM=linux/arm64 ;;
  x86_64|amd64)  PLATFORM=linux/amd64 ;;
  *) echo "unsupported arch: $ARCH (use aarch64 or x86_64)" >&2; exit 1 ;;
esac

NODE_PKGS=""
if [ "$WITH_NODE" = "--with-node" ]; then
  # Node 22 on alpine is ~28 MB uncompressed; kept optional to stay near the 10 MB budget.
  NODE_PKGS="nodejs-current"
fi

DOCKERFILE="$(mktemp)"
cat > "$DOCKERFILE" <<EOF
FROM --platform=${PLATFORM} alpine:3.21
RUN mkdir -p /out && \\
    apk --root /out --initdb add --no-cache \\
      busybox busybox-extras alpine-baselayout musl ca-certificates \\
      tzdata-utils ${NODE_PKGS} && \\
    rm -rf /out/usr/share/man /out/usr/share/doc /var/cache/apk/* && \\
    echo "LANG=C.UTF-8" > /out/etc/environment
FROM scratch
COPY --from=0 /out /
EOF

IMAGE="mochiide/mini-linux:${ARCH}"
docker build --platform="${PLATFORM}" -f "$DOCKERFILE" -t "$IMAGE" "$OUT_DIR"
mkdir -p "$OUT_DIR/rootfs"
docker create --name mochi-mini-tmp "$IMAGE" >/dev/null
docker export mochi-mini-tmp -o "$OUT_DIR/alpine-minirootfs-${ARCH}-raw.tar"
docker rm mochi-mini-tmp >/dev/null
tar -C "$OUT_DIR" -xzf /dev/null 2>/dev/null || true
gzip -c "$OUT_DIR/alpine-minirootfs-${ARCH}-raw.tar" > "$OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz"
rm "$OUT_DIR/alpine-minirootfs-${ARCH}-raw.tar"
SIZE=$(du -h "$OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz" | cut -f1)
echo "Wrote $OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz ($SIZE)"
sha256sum "$OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz" 2>/dev/null || certutil -hashfile "$OUT_DIR/alpine-minirootfs-${ARCH}.tar.gz" SHA256
rm "$DOCKERFILE"
