import { promises } from "../dns.js";
export const { lookup, lookupService, resolve, resolve4, resolve6, reverse, resolveCname, resolveMx, resolveTxt, resolveSrv, resolveNs,
    getServers, setServers, setDefaultResultOrder, getDefaultResultOrder, Resolver } = promises;
export default promises;
