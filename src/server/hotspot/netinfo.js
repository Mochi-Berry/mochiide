/*
 * hotspot/netinfo.js — what a phone can actually reach.
 *
 * mbjs has no os.networkInterfaces(), so the addresses come from `ipconfig`
 * through mochinode's host exec. Windows puts the Mobile Hotspot on
 * 192.168.137.0/24 with an adapter named "Local Area Connection*"; that pair is
 * what marks an address as the hotspot one rather than plain LAN.
 */
import { exec } from "E:/bcf/sevm/node_modules/mochinode/index.js";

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

export function listAddresses() {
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
  return (
    `Windows Firewall may block inbound ${basePort}-${basePort + 99}. ` +
    `Run as admin if the phone cannot connect:\n` +
    `netsh advfirewall firewall add rule name="MBBIDE Hotspot" dir=in action=allow protocol=TCP localport=${basePort}-${basePort + 99}`
  );
}
