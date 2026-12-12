#!/usr/bin/env mbjs
/*
 * scripts/dev.js — development entry for the MochiBerry BundleIDE.
 *
 * The IDE is developed straight on the runtime that ships it, so "dev" is the
 * server itself: no Node.js supervisor and no bundler are involved (the public
 * workbench is plain ES modules served from public/). Run it with:
 *
 *   npm run dev            -> mbjs -m scripts/dev.js (via scripts/mbjs.js)
 *   npm run start          -> mbjs -m src/server.js  (same server)
 *
 * The SFC frontend keeps its own opt-in build flow: `npm run dev:web`.
 */
import * as std from "mbjs:std";
import { fileUrlToPath } from "../src/server/paths.js";

const SELF = fileUrlToPath(import.meta.url);
const SERVER = SELF.replace(/\/scripts\/dev\.js$/, "/src/server.js");

std.out.puts("[mbjs] dev mode — starting the MochiBerry IDE server\n");
await import(SERVER);
