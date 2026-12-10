# Android Backend on Alpine Linux aarch64

This document describes a deployment model, not a tested release artifact.
It targets Android devices using an Alpine Linux aarch64 userland, for example
through Termux + `proot-distro`, a rooted chroot, or a device running a native
Linux distribution. The same layout applies to ARM64 Linux containers.

## What Runs Where

The IDE is split into three responsibilities:

| Responsibility | Component | Android/Alpine role |
| --- | --- | --- |
| Browser frontend | Vue SFC built into `dist/` | Static files served by the UI server |
| UI server and filesystem API | Node 20+ + Hono (`server/`) | Runs in Alpine aarch64 |
| Script runtime | MochiBerry `mbjs` | Requires an aarch64-compatible build |

The Node UI server is not the MochiBerry compiler or interpreter. It serves the
SPA, scans/edits workspace files, and invokes `mbjs` when the Run feature is used.
If `mbjs` is not available for aarch64, the explorer and editor still work; the
engine status reports offline.

## Recommended Split Build

Build the frontend on a development machine, copy the result to the device, and
run only the Node UI server there.

```text
Developer machine (x64)                 Android + Alpine (aarch64)
-----------------------                 --------------------------
npm run build                           /opt/mbbide/
  -> dist/                    copy        dist/
                             ------>      server/
                                          package.json
                                          package-lock.json
                                          node_modules/ (production only)
```

This avoids relying on Rspack on musl/Alpine. Rspack ships Node-API binaries and
musl aarch64 may not be supported by the prebuilt package. If you want to build
on-device anyway, test `npm ci` and `npm run build` first and install
compatibility layers only if the loader fails.

## Alpine Setup

Inside the Alpine userland:

```sh
apk update
apk add nodejs npm git
node --version
```

Copy the IDE folder (or clone the repository). Then install production
dependencies:

```sh
cd /opt/mbbide
npm ci --omit=dev
```

`dist/` must already exist. Start the UI server:

```sh
MBBIDE_PROJECTS_ROOT=/home/berry/projects \
HOST=0.0.0.0 \
PORT=3001 \
node server/index.js
```

Check it:

```sh
curl http://127.0.0.1:3001/healthz
curl http://127.0.0.1:3001/api/workspace
```

The second request should return the opened workspace. If the projects root does
not contain a bootstrap project, the starter workspace is returned; use the
**Open Folder** button afterward.

## Termux + proot-distro Sketch

Termux is not a full Linux distribution. `proot-distro` runs Alpine in a
user-space root, which is usually the least invasive Android option.

```sh
pkg install proot-distro
proot-distro install alpine
proot-distro login alpine
```

Inside the Alpine shell, install Node and place the IDE:

```sh
apk add nodejs npm git
mkdir -p /opt/mbbide /home/berry/projects
# copy dist/, server/, package.json, package-lock.json into /opt/mbbide
cd /opt/mbbide
npm ci --omit=dev
MBBIDE_PROJECTS_ROOT=/home/berry/projects HOST=127.0.0.1 PORT=3001 node server/index.js
```

Access options:

- From the device browser: `http://127.0.0.1:3001`.
- From another device on the same LAN/hotspot: bind `HOST=0.0.0.0` and use the
  Android device address. Do not do this on an untrusted network.
- Prefer WireGuard/Tailscale or SSH port forwarding over exposing the server
  directly.

### Storage Permissions

`proot-distro` is not root. Shared Android storage via `/sdcard` is FUSE-backed
and may have restricted permissions. Options:

- Keep projects inside the Alpine/Termux home directory.
- Place projects under a directory the Termux process can access.
- On rooted/device-native Linux, mount the desired storage normally.

Avoid scanning huge shared directories. The workspace scanner skips common
generated folders, but a shallow project directory is faster and safer.

## Service Supervision

For a simple setup, use a process supervisor available in Alpine:

```sh
apk add openrc
```

Example `/etc/init.d/mbbide`:

```sh
#!/sbin/openrc-run
name="mbbide"
command="/usr/bin/node"
command_args="/opt/mbbide/server/index.js"
command_user="mbbide"
directory="/opt/mbbide"
pidfile="/run/mbbide.pid"
command_background="yes"

depend() {
  need net
}

start_pre() {
  export MBBIDE_PROJECTS_ROOT="/home/mbbide/projects"
  export HOST="127.0.0.1"
  export PORT="3001"
}
```

Create a dedicated user:

```sh
adduser -D -h /home/mbbide mbbide
chown -R mbbide:mbbide /opt/mbbide /home/mbbide/projects
rc-service mbbide start
rc-update add mbbide default
```

In `proot-distro`, OpenRC may not be usable; use `nohup`, `tmux`, or a Termux
boot script instead.

## Container Alternative

If the Android environment supports containers or you are deploying to an ARM64
Linux host, a minimal image can be built from the production artifacts:

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY dist ./dist
ENV HOST=0.0.0.0
ENV PORT=3001
ENV MBBIDE_PROJECTS_ROOT=/projects
EXPOSE 3001
CMD ["node", "server/index.js"]
```

Mount projects:

```sh
docker build -f Dockerfile.alpine -t mbbide .
docker run --rm -p 3001:3001 -v /path/to/projects:/projects mbbide
```

The `dist/` directory must be built on a compatible machine before the image
build. The image does not need Rspack or the dev dependencies at runtime.

## Engine Options

The UI server resolves `mbjs` from `MBJS_PATH` or known `E:/bcf/mochiberry`
locations. On aarch64 Linux, set an explicit path:

```sh
MBJS_PATH=/opt/mochiberry/mbjs node server/index.js
```

If the current `mbjs` build is not available for aarch64:

- Explorer, editing, folder management, and project creation still work.
- The status bar shows the engine as offline.
- Run output reports the missing binary.
- Build or obtain an aarch64 `mbjs` before enabling script execution.

A future packaging step should produce an aarch64 `mbjs` artifact and validate it
against the engine endpoints on Alpine.

## Ports and Access

| Service | Default | Notes |
| --- | --- | --- |
| UI server | `3001` | Node/Hono, SPA + workspace API |
| Embedded mbjs UI | `8080` | Legacy UI, optional |
| Hotspot lobby | `9000` | Embedded mode, optional |
| Hotspot devices | `9001+` | Embedded mode, optional |
| Rspack dev server | `5173` | Development only |

For Android, bind `127.0.0.1` when only the device browser is used. Bind
`0.0.0.0` only on a trusted hotspot/LAN and firewall the port. The UI server has
full filesystem access as its OS user.

## Security Checklist

- Run as a non-root user with access limited to project directories.
- Keep `.ide/` owner tokens out of backups and source control.
- Do not expose the folder picker to untrusted clients.
- Use a private network or authenticated reverse proxy for remote access.
- Back up project folders before bulk rename/delete operations.
- Treat workspace edits as direct disk edits; there is no trash/undo yet.

## Known Gaps

- No ARM64 CI or published Alpine package exists yet.
- Rspack on-device builds are unverified on musl aarch64.
- An aarch64 `mbjs` build is required for Run.
- Hotspot mode has only been validated on the existing Windows development host.
