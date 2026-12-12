import path from "node:path";
import { fileURLToPath } from "node:url";
import { rspack } from "@rspack/core";
import vueLoader from "rspack-vue-loader";
import { mochiberryExternals } from "./mochi_modules/rspack_compat/mochiberry-target.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VueLoaderPlugin = vueLoader.VueLoaderPlugin || vueLoader.default?.VueLoaderPlugin;
const apiTarget = process.env.RSPACK_API_TARGET || "http://localhost:3001";

// MOCHI_TARGET=mochiberry builds a bundle that runs on mbjs, not Node: keep mochiberry's own
// modules (mbjs:*, node:*, mochi_modules/*) external so the bundler does not mangle them.
// The mochiberry Node layer provides them at runtime. (See mochi_modules/rspack_compat/mochiberry-target.js.)
const MOCHI_TARGET = String(process.env.MOCHI_TARGET || "").toLowerCase() === "mochiberry";

/** @type {import('@rspack/core').Configuration} */
export default {
  context: __dirname,
  entry: { main: "./src/main.js" },
  output: {
    path: path.resolve(__dirname, "dist"),
    filename: "main.js",
    chunkFilename: "[name].js",
    publicPath: "/",
    module: true,
    clean: true
  },
  experiments: {
    css: true,
    outputModule: true
  },
  ...(MOCHI_TARGET ? { externals: [...mochiberryExternals()] } : {}),
  module: {
    rules: [
      {
        test: /\.vue$/,
        loader: "rspack-vue-loader",
        options: { experimentalInlineMatchResource: true }
      },
      {
        test: /\.css$/,
        type: "css"
      }
    ]
  },
  plugins: [
    new VueLoaderPlugin(),
    new rspack.DefinePlugin({
      __VUE_OPTIONS_API__: JSON.stringify(true),
      __VUE_PROD_DEVTOOLS__: JSON.stringify(false),
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: JSON.stringify(false)
    }),
    new rspack.HtmlRspackPlugin({ template: "./index.html" })
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src")
    },
    extensions: [".js", ".vue", ".json"]
  },
  devServer: {
    host: "127.0.0.1",
    port: Number(process.env.RSPACK_DEV_PORT || 5173),
    hot: true,
    historyApiFallback: true,
    proxy: [
      {
        context: ["/api", "/healthz", "/lang"],
        target: apiTarget,
        changeOrigin: true
      }
    ]
  },
  stats: "errors-warnings"
};
