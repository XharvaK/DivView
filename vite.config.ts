import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  publicDir: "../public",
  envDir: "..",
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
