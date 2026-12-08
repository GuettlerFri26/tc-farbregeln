/**
 * Demo-Modus: Läuft die Seite nicht in Trimble Connect (kein übergeordnetes Fenster),
 * simulieren diese Klassen Viewer, Property Set Service und Speicher.
 * So lässt sich die Oberfläche lokal im Browser testen.
 */
import type {
  ColorRGBA, ModelIds, ModelInfo, PsetDefinition, PsetInstance, PsetLibrary, PsetPort, SharedConfig,
  StorePort, ViewInfo, ViewerPort,
} from "./types";
import { ConflictError } from "./types";

const STATUS = ["i.O", "n.i.O.", "offen"];
const NAHT = ["Kehlnaht", "Stumpfnaht", "HV-Naht"];

interface DemoObject {
  modelId: string;
  id: number;
  guid: string;
  color: string;
  selected: boolean;
}

export class DemoWorld {
  objects: DemoObject[] = [];
  psets = new Map<string, PsetInstance>(); // key: link|defId
  onChange: () => void = () => {};
  onSelect: () => void = () => {};

  constructor() {
    const models = ["modell-a", "modell-b"];
    let n = 0;
    for (const m of models) {
      for (let i = 0; i < 48; i++) {
        const guid = `DEMO${m.slice(-1).toUpperCase()}${String(i).padStart(4, "0")}xxxxxxxxxxxxxx`.slice(0, 22);
        this.objects.push({ modelId: m, id: 1000 + i, guid, color: "", selected: false });
        if (n % 3 !== 2) this.setPset(guid, "wpk", { Status: STATUS[n % STATUS.length] });
        if (n % 2 === 0) this.setPset(guid, "naht", { Nahtart: NAHT[n % NAHT.length], Pruefklasse: n % 4 === 0 ? "B" : "C" });
        n++;
      }
    }
  }

  setPset(guid: string, defId: string, props: Record<string, unknown>): void {
    const link = `frn:entity:${guid}`;
    const k = `${link}|${defId}`;
    const prev = this.psets.get(k);
    this.psets.set(k, { link, libId: "demo-lib", defId, v: (prev?.v ?? 0) + 1, props: { ...(prev?.props ?? {}), ...props } });
  }

  /** Demo: Status des ausgewählten Objekts weiterschalten (simuliert eine Änderung in Connect). */
  cycleSelected(): void {
    for (const o of this.objects.filter((o) => o.selected)) {
      const cur = this.psets.get(`frn:entity:${o.guid}|wpk`)?.props.Status as string | undefined;
      const next = STATUS[(STATUS.indexOf(cur ?? "") + 1) % STATUS.length];
      this.setPset(o.guid, "wpk", { Status: next });
    }
  }

  toggleSelect(modelId: string, id: number): void {
    const o = this.objects.find((x) => x.modelId === modelId && x.id === id);
    if (o) o.selected = !o.selected;
    this.onChange();
    this.onSelect();
  }
}

const toCss = (c: ColorRGBA) => `rgba(${c.r},${c.g},${c.b},${(c.a / 255).toFixed(2)})`;

export class DemoViewer implements ViewerPort {
  constructor(private w: DemoWorld) {}
  async getLoadedModels(): Promise<ModelInfo[]> {
    return [
      { id: "modell-a", name: "Modell A.ifc" },
      { id: "modell-b", name: "Modell B.ifc" },
    ];
  }
  async sampleGuids(count: number): Promise<string[]> {
    return this.w.objects.slice(0, count).map((o) => o.guid);
  }
  async guidsToRuntime(modelId: string, guids: string[]): Promise<Map<string, number>> {
    const m = new Map<string, number>();
    const set = new Set(guids);
    this.w.objects.filter((o) => o.modelId === modelId && set.has(o.guid)).forEach((o) => m.set(o.guid, o.id));
    return m;
  }
  async runtimeToGuids(modelId: string, ids: number[]): Promise<string[]> {
    return this.w.objects.filter((o) => o.modelId === modelId && ids.includes(o.id)).map((o) => o.guid);
  }
  async setColor(target: ModelIds[] | "all", color: ColorRGBA | "reset"): Promise<void> {
    const css = color === "reset" ? "" : toCss(color);
    for (const o of this.w.objects) {
      if (target === "all" || target.some((t) => t.modelId === o.modelId && t.ids.includes(o.id))) o.color = css;
    }
    this.w.onChange();
  }
  async getSelection(): Promise<ModelIds[]> {
    const sel = this.w.objects.filter((o) => o.selected);
    const by = new Map<string, number[]>();
    sel.forEach((o) => by.set(o.modelId, [...(by.get(o.modelId) ?? []), o.id]));
    return [...by].map(([modelId, ids]) => ({ modelId, ids }));
  }
  async getAllObjects(): Promise<ModelIds[]> {
    const by = new Map<string, number[]>();
    this.w.objects.forEach((o) => by.set(o.modelId, [...(by.get(o.modelId) ?? []), o.id]));
    return [...by].map(([modelId, ids]) => ({ modelId, ids }));
  }
  async getPropertySets(modelId: string, ids: number[]) {
    return this.w.objects
      .filter((o) => o.modelId === modelId && ids.includes(o.id))
      .map((o) => {
        const p = this.w.psets.get(`frn:entity:${o.guid}|wpk`);
        return { id: o.id, sets: p ? [{ name: "WPK", props: p.props }] : [] };
      });
  }
  async getViews(): Promise<ViewInfo[]> {
    return [
      { id: "view-1", name: "Achse A – Schweißnähte" },
      { id: "view-2", name: "Übersicht Halle 2" },
    ];
  }
  async selectView(): Promise<void> {
    await this.setColor("all", "reset");
  }
}

export class DemoPset implements PsetPort {
  constructor(private w: DemoWorld) {}
  async getLibrary(): Promise<PsetLibrary> {
    return { id: "demo-lib", name: "Demo-Bibliothek Stahlbau" };
  }
  async listDefinitions(libId: string): Promise<PsetDefinition[]> {
    return [
      { libId, id: "wpk", name: "WPK", props: [{ key: "Status", label: "Status" }] },
      { libId, id: "naht", name: "Schweißnaht", props: [{ key: "Nahtart", label: "Nahtart" }, { key: "Pruefklasse", label: "Prüfklasse" }] },
    ];
  }
  async listByDefinition(_libId: string, defId: string): Promise<PsetInstance[]> {
    return [...this.w.psets.values()].filter((p) => p.defId === defId).map((p) => ({ ...p }));
  }
  async listForLink(link: string): Promise<PsetInstance[]> {
    return [...this.w.psets.values()].filter((p) => p.link === link);
  }
  async batchGet(keys: { link: string; libId: string; defId: string }[]): Promise<PsetInstance[]> {
    return keys.map((k) => this.w.psets.get(`${k.link}|${k.defId}`)).filter((p): p is PsetInstance => !!p).map((p) => ({ ...p }));
  }
}

export class DemoStore implements StorePort {
  readonly location = "Demo (localStorage)";
  private key = "tc-farbregeln:demo-store";
  async load(): Promise<{ config: SharedConfig | null; version: string | null }> {
    const s = localStorage.getItem(this.key);
    if (!s) return { config: null, version: null };
    const { config, version } = JSON.parse(s);
    return { config, version };
  }
  async save(config: SharedConfig, expectedVersion: string | null): Promise<string> {
    const cur = await this.load();
    if (cur.version !== expectedVersion) throw new ConflictError("Konflikt");
    const version = String(Date.now());
    localStorage.setItem(this.key, JSON.stringify({ config, version }));
    return version;
  }
}

/** Einfache Darstellung der Demo-Objekte als Kacheln. */
export function renderDemoViewer(host: HTMLElement, w: DemoWorld): void {
  const draw = () => {
    host.innerHTML =
      `<div class="demo-head"><strong>Demo-Viewer</strong> – Kachel antippen = auswählen.
       <button class="btn small" data-demo="cycle">WPK-Status der Auswahl ändern</button></div>` +
      ["modell-a", "modell-b"]
        .map(
          (m) =>
            `<div class="demo-model"><span>${m === "modell-a" ? "Modell A" : "Modell B"}</span><div class="demo-grid">` +
            w.objects
              .filter((o) => o.modelId === m)
              .map((o) => {
                const st = w.psets.get(`frn:entity:${o.guid}|wpk`)?.props.Status ?? "–";
                return `<button class="demo-obj${o.selected ? " sel" : ""}" data-m="${o.modelId}" data-id="${o.id}" title="${o.guid} · WPK.Status: ${st}" style="background:${o.color || "#e6e9ed"}"></button>`;
              })
              .join("") +
            `</div></div>`,
        )
        .join("");
  };
  host.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.dataset.demo === "cycle") {
      w.cycleSelected();
      draw();
      return;
    }
    if (t.dataset.m) w.toggleSelect(t.dataset.m, Number(t.dataset.id));
  });
  w.onChange = draw;
  draw();
}
