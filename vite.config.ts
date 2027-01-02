import path from "node:path";
import { defineConfig, type Connect, type Plugin } from "vite";
import { VERSION_FILE, isVersioned } from "./src/shared/version.ts";

const cleanUrlMiddleware: Connect.NextHandleFunction = (req, _res, next) => {
  const raw = req.url ?? "/";
  const qIdx = raw.indexOf("?");
  const pathname = qIdx === -1 ? raw : raw.slice(0, qIdx);
  const query = qIdx === -1 ? "" : raw.slice(qIdx);

  if (pathname === "/hc" || pathname === "/hc/") {
    req.url = `/index.html${query}`;
  } else if (pathname === "/how" || pathname === "/how/") {
    req.url = `/how.html${query}`;
  } else if (
    pathname !== "/" &&
    pathname !== "/index.html" &&
    pathname !== "/item.html" &&
    pathname !== "/how.html" &&
    pathname !== "/404.html" &&
    !pathname.startsWith("/@") &&
    !pathname.startsWith("/src/") &&
    !pathname.startsWith("/node_modules/") &&
    !pathname.startsWith("/assets/") &&
    !pathname.startsWith("/icons/") &&
    !pathname.startsWith("/history/") &&
    !/\.[a-z0-9]+$/i.test(pathname)
  ) {
    req.url = `/item.html${query}`;
  }
  next();
};

const cleanUrlsPlugin = {
  name: "divview-clean-urls",
  configureServer(server: { middlewares: Connect.Server }) {
    server.middlewares.use(cleanUrlMiddleware);
  },
  configurePreviewServer(server: { middlewares: Connect.Server }) {
    server.middlewares.use(cleanUrlMiddleware);
  },
};

/** Lets open tabs find out that a newer version is deployed, see src/web/update.ts. */
const versionPlugin: Plugin = {
  name: "divview-version",
  apply: "build",
  generateBundle: {
    order: "post",
    handler(_options, bundle) {
      const files = Object.keys(bundle).filter(isVersioned).sort();
      this.emitFile({ type: "asset", fileName: VERSION_FILE, source: JSON.stringify(files) });
    },
  },
};

export default defineConfig({
  root: "web",
  publicDir: "../public",
  envDir: "..",
  plugins: [cleanUrlsPlugin, versionPlugin],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.resolve("web/index.html"),
        item: path.resolve("web/item.html"),
        how: path.resolve("web/how.html"),
        // Firebase Hosting serves /404.html for every unknown address.
        notFound: path.resolve("web/404.html"),
      },
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: [".."],
    },
  },
});
