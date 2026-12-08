import "./styles.css";
import { App } from "./app";
import { Catalog } from "./catalog";
import { connectToConnect, WorkspaceViewer } from "./connect";
import { DemoPset, DemoStore, DemoViewer, DemoWorld, renderDemoViewer } from "./demo";
import { Engine } from "./engine";
import { FolderStore, PsetClient, resolveRegion } from "./rest";
import { APP_VERSION, debounce, esc, log } from "./util";

const root = document.getElementById("app")!;

/** In Trimble Connect läuft die Erweiterung in einem iframe; sonst Demo-Modus. */
const inConnect = window.parent !== window && !new URLSearchParams(location.search).has("demo");

async function startConnect(): Promise<void> {
  const { api, events, getToken } = await connectToConnect();
  log.add(`Mit Trimble Connect verbunden (Version ${APP_VERSION}).`);
  await getToken();
  const project = await api.project.getProject();
  const region = await resolveRegion(getToken, project.id, project.location);

  const viewer = new WorkspaceViewer(api);
  const pset = new PsetClient(getToken, region.psetApi);
  const store = new FolderStore(getToken, region.tcApi, region.rootId);
  const catalog = new Catalog(pset, viewer);
  const engine = new Engine(viewer, pset);
  const app = new App(root, { projectId: project.id, viewer, store, catalog, engine, demo: false });

  // Neuauswertung nach Laden/Entladen von Modellen bzw. Modellversionen
  const modelsChanged = debounce(() => void engine.onModelsChanged(), 1500);
  events.on("viewer.onModelStateChanged", modelsChanged);
  events.on("viewer.onModelReset", debounce(() => void engine.applyFull("Viewer zurückgesetzt", false), 800));

  // Schnellpfad: ausgewählte Objekte nachprüfen (Attribute werden meist an der Auswahl bearbeitet)
  const selectionChanged = debounce(() => {
    void engine.checkSelection();
    engine.scheduleSelectionChecks();
  }, 600);
  events.on("viewer.onSelectionChanged", selectionChanged);
  events.on("propertyPanel.onModelChanged", selectionChanged);

  // Gespeicherte Ansichten
  events.on("view.onViewAction", (data) => {
    const d = data as { action?: string; view?: { id?: string } } | undefined;
    if (d?.action === "set") void app.onViewSet(d.view?.id);
    else void app.onViewsChanged();
  });

  await app.start();
}

async function startDemo(): Promise<void> {
  root.classList.add("with-demo");
  const world = new DemoWorld();
  const viewer = new DemoViewer(world);
  const pset = new DemoPset(world);
  const catalog = new Catalog(pset, viewer);
  const engine = new Engine(viewer, pset);
  const panel = document.createElement("div");
  panel.className = "panel";
  const stage = document.createElement("div");
  stage.className = "demo-stage";
  root.replaceChildren(panel, stage);
  renderDemoViewer(stage, world);
  const app = new App(panel, { projectId: "demo", viewer, store: new DemoStore(), catalog, engine, demo: true });
  world.onSelect = debounce(() => {
    void engine.checkSelection();
    engine.scheduleSelectionChecks();
  }, 300);
  await app.start();
}

(inConnect ? startConnect() : startDemo()).catch((e) => {
  log.add(`Start fehlgeschlagen: ${String(e)}`);
  root.innerHTML = `<div class="notice">Die Erweiterung konnte nicht starten.<br>${esc((e as Error).message ?? e)}</div>
    <pre class="log">${esc(log.lines.join("\n"))}</pre><p class="muted">Version ${esc(APP_VERSION)}</p>`;
});
