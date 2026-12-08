import { defineConfig, loadEnv, type Plugin } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";

/**
 * Erzeugt die manifest.json für Trimble Connect.
 * - Build: Ist PUBLIC_URL gesetzt (z. B. https://firma.github.io/farbregeln/), enthält das
 *   Manifest absolute URLs. Ohne PUBLIC_URL werden relative Pfade geschrieben.
 * - Dev-Server: /manifest.json wird mit der absoluten Adresse des Dev-Servers ausgeliefert.
 */
function manifest(base: string): object {
  return {
    title: "Farbregeln",
    description: "Färbt Bauteile automatisch nach Property-Set-Attributen ein (Regelsätze, Ansichten, automatische Aktualisierung).",
    url: `${base}index.html`,
    icon: `${base}icon.svg`,
    infoUrl: `${base}index.html`,
    enabled: true,
    type: "panel",
    extensionType: ["3dviewer"],
  };
}

function manifestPlugin(publicUrl: string): Plugin {
  return {
    name: "tc-manifest",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.split("?")[0].endsWith("/manifest.json")) return next();
        const host = req.headers.host ?? "localhost:5173";
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.end(JSON.stringify(manifest(`https://${host}/`), null, 2));
      });
    },
    generateBundle() {
      const base = publicUrl ? (publicUrl.endsWith("/") ? publicUrl : publicUrl + "/") : "./";
      this.emitFile({ type: "asset", fileName: "manifest.json", source: JSON.stringify(manifest(base), null, 2) });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    base: "./",
    plugins: [basicSsl(), manifestPlugin(env.PUBLIC_URL ?? "")],
    server: { host: true, port: 5173, cors: true },
    build: { target: "es2019", outDir: "dist", assetsDir: "assets", sourcemap: false },
  };
});
