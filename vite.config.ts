import { defineConfig, loadEnv, type Plugin } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";

/**
 * Erzeugt die manifest.json für Trimble Connect.
 * - Build: Ist PUBLIC_URL gesetzt (z. B. https://firma.github.io/farbregeln/), enthält das
 *   Manifest absolute URLs. Ohne PUBLIC_URL werden relative Pfade geschrieben.
 * - Dev-Server: /manifest.json wird mit der absoluten Adresse des Dev-Servers ausgeliefert.
 */
function manifest(base: string, version: string): object {
  return {
    title: "Farbregeln",
    description: "Färbt Bauteile automatisch nach Property-Set-Attributen ein (Regelsätze, Ansichten, automatische Aktualisierung).",
    url: `${base}index.html?v=${version}`,
    icon: `${base}icon.svg`,
    infoUrl: `${base}index.html`,
    enabled: true,
    type: "panel",
    extensionType: ["3dviewer"],
  };
}

function manifestPlugin(publicUrl: string, version: string): Plugin {
  return {
    name: "tc-manifest",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.split("?")[0].endsWith("/manifest.json")) return next();
        const host = req.headers.host ?? "localhost:5173";
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.end(JSON.stringify(manifest(`https://${host}/`, "dev"), null, 2));
      });
    },
    generateBundle() {
      const base = publicUrl ? (publicUrl.endsWith("/") ? publicUrl : publicUrl + "/") : "./";
      this.emitFile({ type: "asset", fileName: "manifest.json", source: JSON.stringify(manifest(base, version), null, 2) });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // Version für Anzeige und Cache-Busting (GitHub Actions: Commit-SHA, sonst Zeitstempel)
  const version = (env.GITHUB_SHA ?? "").slice(0, 7) || new Date().toISOString().replace(/\D/g, "").slice(0, 12);
  return {
    define: { __APP_VERSION__: JSON.stringify(version) },
    base: "./",
    plugins: [basicSsl(), manifestPlugin(env.PUBLIC_URL ?? "", version)],
    server: { host: true, port: 5173, cors: true },
    build: { target: "es2019", outDir: "dist", assetsDir: "assets", sourcemap: false },
  };
});
