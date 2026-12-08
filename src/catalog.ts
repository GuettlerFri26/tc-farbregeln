import type { PsetDefinition, PsetLibrary, PsetPort, ViewerPort } from "./types";
import { log } from "./util";

/** Verzeichnis der im Projekt verfügbaren Property-Set-Bibliotheken und -Definitionen. */
export class Catalog {
  libraries: PsetLibrary[] = [];
  definitions: PsetDefinition[] = [];
  /** Beim Durchsuchen gefundene Bibliotheks-IDs (zusätzlich zu den manuell eingetragenen) */
  discoveredLibIds = new Set<string>();
  /** true, wenn Treffer nur mit URL-kodierter GUID im Link kamen */
  linkEncoded = false;

  constructor(private pset: PsetPort, private viewer: ViewerPort) {}

  libNames(): Map<string, string> {
    return new Map(this.libraries.map((l) => [l.id, l.name]));
  }

  defsOf(libId: string): PsetDefinition[] {
    return this.definitions.filter((d) => d.libId === libId).sort((a, b) => a.name.localeCompare(b.name, "de"));
  }

  def(libId: string, defId: string): PsetDefinition | undefined {
    return this.definitions.find((d) => d.libId === libId && d.id === defId);
  }

  /**
   * Es gibt keine dokumentierte Funktion, die die Bibliotheken eines Projekts auflistet.
   * Daher: Stichprobe von Objekten der geladenen Modelle → deren Property Sets → libId.
   */
  async discover(sampleSize = 40): Promise<number> {
    // Ausgewählte Objekte zuerst prüfen (dort sieht der Nutzer die Attribute), dann Stichprobe.
    const selected: string[] = [];
    for (const s of await this.viewer.getSelection().catch(() => [])) {
      selected.push(...(await this.viewer.runtimeToGuids(s.modelId, s.ids.slice(0, 20))));
    }
    const guids = [...new Set([...selected, ...(await this.viewer.sampleGuids(sampleSize))])];
    if (guids[0]) log.add(`Bibliothekssuche: Beispiel-Link frn:entity:${guids[0]} (${selected.length} ausgewählte Objekte zuerst).`);
    let hits = 0;
    let found = 0;
    for (const g of guids) {
      if (found >= sampleSize) break;
      const variants = [`frn:entity:${g}`, `frn:entity:${encodeURIComponent(g)}`];
      for (const link of [...new Set(variants)]) {
        const psets = await this.pset.listForLink(link).catch(() => []);
        if (psets.length) {
          hits++;
          this.linkEncoded = link !== variants[0];
          psets.forEach((p) => this.discoveredLibIds.add(p.libId));
          break;
        }
      }
      found++;
    }
    log.add(`Bibliothekssuche: ${found} Objekte geprüft, ${hits} mit Property Sets, ${this.discoveredLibIds.size} Bibliothek(en).`);
    return this.discoveredLibIds.size;
  }

  /** Lädt Namen und Definitionen aller bekannten Bibliotheken. */
  async load(manualLibIds: string[]): Promise<void> {
    const ids = [...new Set([...manualLibIds.map((s) => s.trim()).filter(Boolean), ...this.discoveredLibIds])];
    const libs: PsetLibrary[] = [];
    const defs: PsetDefinition[] = [];
    for (const id of ids) {
      try {
        const lib = await this.pset.getLibrary(id);
        libs.push(lib);
        defs.push(...(await this.pset.listDefinitions(id)));
      } catch (e) {
        log.add(`Bibliothek ${id} nicht lesbar: ${String(e)}`);
      }
    }
    this.libraries = libs.sort((a, b) => a.name.localeCompare(b.name, "de"));
    this.definitions = defs;
    log.add(`${libs.length} Bibliothek(en), ${defs.length} Eigenschaftssätze geladen.`);
  }
}
