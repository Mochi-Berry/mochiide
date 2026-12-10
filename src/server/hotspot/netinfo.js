/*
 * hotspot/netinfo.js — what a phone can actually reach.
 *
 * mbjs has no os.networkInterfaces(), so the addresses come from `ipconfig`
 * through mochinode's host exec. Windows puts the Mobile Hotspot on
 * 192.168.137.0/24 with an adapter named "Local Area Connection*"; that pair is
 * what marks an address as the hotspot one rather than plain LAN.
 */
import { exec } from "../../../vendor/sevm/node_modules/mochinode/index.js";
import { IS_WINDOWS } from "../paths.js";

const VIRTUAL_HINTS = [/vmware/i, /virtualbox/i, /hyper-v/i, /vethernet/i, /loopback/i, /wsl/i, /tailscale/i, /zerotier/i];

function classify(address, adapter) {
  if (address.startsWith("169.254.")) return "linklocal";
  if (address === "127.0.0.1") return "loopback";
  if (address.startsWith("192.168.137.") || /local area connection \*/i.test(adapter) || /mobile hotspot/i.test(adapter)) {
    return "hotspot";
  }
  if (VIRTUAL_HINTS.some((re) => re.test(adapter))) return "virtual";
  if (/^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(address)) return "lan";
  return "other";
}

/* POSIX: "ip -4 -o addr" (iproute2/busybox), else ifconfig; one {address, adapter} per IPv4. */
const IP_LINE = /^\d+:\s+(\S+)\s+inet\s+([0-9.]+)/;
const IFCONFIG_HEAD = /^([A-Za-z0-9_.:-]+)[:\s]/;
const IFCONFIG_INET = /inet (?:addr:)?([0-9.]+)/;
const NEWLINE = /\r?\n/;
function posixAddresses() {
  const found = [];
  const add = (address, adapter) => {
    if (address && !found.some((a) => a.address === address)) found.push({ address, adapter });
  };
  try {
    const res = exec("ip -4 -o addr show 2>/dev/null", { mergeStderr: true });
    for (const line of String(res.stdout || "").split(NEWLINE)) {
      const m = IP_LINE.exec(line.trim());
      if (m) add(m[2], m[1]);
    }
  } catch { /* try ifconfig */ }
  if (!found.length) {
    try {
      const res = exec("ifconfig 2>/dev/null", { mergeStderr: true });
      let adapter = "";
      for (const line of String(res.stdout || "").split(NEWLINE)) {
        const head = IFCONFIG_HEAD.exec(line);
        if (head && line[0] !== " " && line[0] !== "\t") adapter = head[1].replace(/:$/, "");
        const m = IFCONFIG_INET.exec(line);
        if (m) add(m[1], adapter);
      }
    } catch { /* nothing */ }
  }
  return found;
}

export function listAddresses() {
  if (!IS_WINDOWS) {
    const addresses = posixAddresses().map(({ address, adapter }) => ({
      address,
      adapter,
      kind: address.startsWith("127.") ? "loopback" : /^(ap|swlan|softap)/i.test(adapter) || address.startsWith("192.168.43.") ? "hotspot" : classify(address, adapter)
    }));
    const usable = addresses.filter((a) => a.kind === "lan" || a.kind === "hotspot");
    return {
      available: usable.length > 0,
      addresses,
      reachable: usable,
      hotspot: usable.filter((a) => a.kind === "hotspot").map((a) => a.address),
      lan: usable.filter((a) => a.kind === "lan").map((a) => a.address),
      error: usable.length ? "" : addresses.length ? "no LAN/hotspot IPv4 address found" : "ip/ifconfig returned nothing"
    };
  }
  let text = "";
  try {
    const res = exec("ipconfig", { mergeStderr: true });
    text = String(res.stdout || "");
  } catch {
    return { available: false, error: "ipconfig failed", addresses: [] };
  }
  if (!text.trim()) return { available: false, error: "ipconfig returned nothing", addresses: [] };

  const addresses = [];
  let adapter = "";
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\S/.test(line) && /adapter|Ethernet|Wi-Fi|connection/i.test(line)) {
      adapter = line.replace(/:$/, "").trim();
      continue;
    }
    const m = /IPv4[^:]*:\s*([0-9.]+)/i.exec(line) || /IPv4 Address[^:]*:\s*([0-9.]+)/i.exec(line);
    if (!m) continue;
    const address = m[1];
    if (addresses.some((a) => a.address === address)) continue;
    addresses.push({ address, adapter, kind: classify(address, adapter) });
  }

  const usable = addresses.filter((a) => a.kind === "lan" || a.kind === "hotspot");
  return {
    available: usable.length > 0,
    addresses,
    reachable: usable,
    hotspot: usable.filter((a) => a.kind === "hotspot").map((a) => a.address),
    lan: usable.filter((a) => a.kind === "lan").map((a) => a.address),
    error: usable.length ? "" : "no LAN/hotspot IPv4 address found"
  };
}

/* All URLs a phone could use for a given port, loopback last. */
export function urlsForPort(port) {
  const info = listAddresses();
  const out = [];
  for (const addr of info.reachable) {
    out.push({ address: addr.address, kind: addr.kind, url: `http://${addr.address}:${port}/` });
  }
  return { port, urls: out, info };
}

export function firewallHint(basePort) {
  if (!IS_WINDOWS) return `Allow inbound TCP ${basePort}-${basePort + 99} in the host firewall if a phone cannot connect.`;
  return (
    `Windows Firewall may block inbound ${basePort}-${basePort + 99}. ` +
    `Run as admin if the phone cannot connect:\n` +
    `netsh advfirewall firewall add rule name="MBBIDE Hotspot" dir=in action=allow protocol=TCP localport=${basePort}-${basePort + 99}`
  );
}
