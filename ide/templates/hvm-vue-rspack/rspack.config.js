/*
 * rspack.config.js — HRVM (Rspack + Vue 3)
 *
 * Emits plain ESM that mbjs-host loads without a bundler runtime:
 *   dist/main.js  (ES module, no webpack/rspack runtime globals required)
 *   dist/style.css
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rspack } from "@rspack/core";
import vueLoader from "rspack-vue-loader";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VueLoaderPlugin = vueLoader.VueLoaderPlugin || vueLoader.default?.VueLoaderPlugin;

/** @type {import('@rspack/core').Configuration} */
export default {
  entry: { main: "./src/main.js" },
  context: __dirname,
  output: {
    path: path.resolve(__dirname, "dist"),
    filename: "main.js",
    chunkFilename: "[name].js",
    module: true,
    clean: true
  },
  experiments: {
    css: true,
    outputModule: true
  },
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
  plugins: [new VueLoaderPlugin()],
  resolve: {
    extensions: [".js", ".vue", ".json"]
  },
  devServer: {
    host: "127.0.0.1",
    port: Number(process.env.HVM_DEV_PORT || 5174),
    hot: true
  },
  stats: "errors-warnings"
};
