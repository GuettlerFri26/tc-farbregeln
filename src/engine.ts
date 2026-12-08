import type { ColorRGBA, ModelIds, OthersMode, PsetInstance, PsetPort, Rule, RuleSet, ViewerPort } from "./types";
import { VIEWER_LIB } from "./types";
import { guidFromLink, hexToRgba, log, sleep } from "./util";

interface Entry {
  v: number;
  link: string;
  props: Record<string, unknown>;
}

const OTHERS: Record<Exclude<OthersMode, "unchanged">, ColorRGBA> = {
  grey: { r: 170, g: 174, b: 179, a: 255 },
  transparent: { r: 200, g: 200, b: 200, a: 38 },
};

const keyOf = (c: ColorRGBA) => `${c.r},${c.g},${c.b},${c.a}`;
const defKey = (libId: string, defId: string) => `${libId}|${defId}`;

/** Zeichenkettenwert einer Eigenschaft (Zahlen, Wahrheitswerte und Listen werden umgewandelt). */
function valueText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(valueText).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Für tolerante Vergleiche: Kleinbuchstaben, ohne Punkte und Leerzeichen. */
export function looseNorm(s: string): string {
  return s.toLowerCase().replace(/[.\s]/g, "");
}

export function ruleMatches(rule: Rule, entry: Entry | undefined): boolean {
  if (!entry) return false;
  if (!rule.prop) return rule.condition === "exists";
  let raw = entry.props[rule.prop];
  if (raw === undefined) {
    // Schlüssel kann sich in Schreibweise unterscheiden
    const k = Object.keys(entry.props).find((x) => x.trim().toLowerCase() === rule.prop.trim().toLowerCase());
    if (k) raw = entry.props[k];
  }
  const text = valueText(raw).trim();
  const want = (rule.value ?? "").trim().toLowerCase();
  switch (rule.condition) {
    case "exists":
      return text !== "";
    case "equals":
      return rule.loose ? looseNorm(text) === looseNorm(want) : text.toLowerCase() === want;
    case "contains":
      return want !== "" && text.toLowerCase().includes(want);
  }
}

export interface EngineStatus {
  busy: boolean;
  message: string;
  colored: number;
  lastRun?: Date;
}

/**
 * Wertet einen Regelsatz aus und färbt die Objekte aller geladenen Modelle ein.
 * - Vollständige Auswertung: beim Aktivieren, nach Laden von Modellen/Ansichten.
 * - Differenz-Auswertung: beim Polling und im Schnellpfad (nur geänderte Objekte werden neu gefärbt).
 */
export class Engine {
  ruleSet: RuleSet | null = null;
  enabled = true;
  status: EngineStatus = { busy: false, message: "Bereit", colored: 0 };
  onStatus: () => void = () => {};

  /** Pset-Daten je Definition: GUID → Eintrag */
  private cache = new Map<string, Map<string, Entry>>();
  /** Aktuell gesetzte Farbe je GUID (Schlüssel) */
  private applied = new Map<string, string>();
  /** GUID → Laufzeit-ID je Modell */
  private runtime = new Map<string, Map<string, number>>();
  private queue: Promise<void> = Promise.resolve();
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private recheckTimers: ReturnType<typeof setTimeout>[] = [];

  constructor(private viewer: ViewerPort, private pset: PsetPort) {}

  private setStatus(p: Partial<EngineStatus>) {
    this.status = { ...this.status, ...p };
    this.onStatus();
  }

  /** Führt Aufgaben nacheinander aus, damit sich Einfärbungen nicht überlagern. */
  private run(label: string, job: () => Promise<void>): Promise<void> {
    this.queue = this.queue
      .catch(() => undefined)
      .then(async () => {
        this.setStatus({ busy: true, message: label });
        try {
          await job();
          this.setStatus({ busy: false, lastRun: new Date(), message: this.summary() });
        } catch (e) {
          log.add(`${label}: ${String(e)}`);
          this.setStatus({ busy: false, message: `Fehler: ${String((e as Error).message ?? e)}` });
        }
      });
    return this.queue;
  }

  private summary(): string {
    if (!this.enabled || !this.ruleSet) return "Farbregel ausgeschaltet";
    return `${this.ruleSet.name}: ${this.status.colored} Objekte eingefärbt`;
  }

  private usedDefs(): { libId: string; defId: string }[] {
    const seen = new Map<string, { libId: string; defId: string }>();
    for (const r of this.ruleSet?.rules ?? []) seen.set(defKey(r.libId, r.defId), { libId: r.libId, defId: r.defId });
    return [...seen.values()];
  }

  private colorFor(guid: string): ColorRGBA | null {
    for (const rule of this.ruleSet?.rules ?? []) {
      const entry = this.cache.get(defKey(rule.libId, rule.defId))?.get(guid);
      if (ruleMatches(rule, entry)) return hexToRgba(rule.color, rule.transparency);
    }
    return null;
  }

  private othersColor(): ColorRGBA | "reset" {
    const m = this.ruleSet?.others ?? "unchanged";
    return m === "unchanged" ? "reset" : OTHERS[m];
  }

  private store(libId: string, defId: string, items: PsetInstance[], replace: boolean): string[] {
    const k = defKey(libId, defId);
    const old = this.cache.get(k) ?? new Map<string, Entry>();
    const next = replace ? new Map<string, Entry>() : new Map(old);
    const changed: string[] = [];
    for (const p of items) {
      const g = guidFromLink(p.link);
      if (!g) continue;
      const prev = old.get(g);
      next.set(g, { v: p.v, link: p.link, props: (p.props ?? {}) as Record<string, unknown> });
      if (!prev || prev.v !== p.v) changed.push(g);
    }
    if (replace) for (const g of old.keys()) if (!next.has(g)) changed.push(g);
    this.cache.set(k, next);
    return changed;
  }

  private async fetchAll(verbose = false): Promise<string[]> {
    const changed: string[] = [];
    for (const { libId, defId } of this.usedDefs()) {
      const items =
        libId === VIEWER_LIB
          ? await this.viewerInstances(defId, await this.viewer.getAllObjects(), verbose)
          : await this.psetInstances(libId, defId, verbose);
      changed.push(...this.store(libId, defId, items, true));
      if (verbose) {
        const sample = items[0];
        const rules = (this.ruleSet?.rules ?? []).filter((r) => r.libId === libId && r.defId === defId);
        const props = rules.map((r) => r.prop).filter(Boolean);
        const values = new Map<string, number>();
        for (const it of items) {
          for (const pr of props) {
            const t = valueText((it.props ?? {})[pr]).trim() || "(leer)";
            values.set(t, (values.get(t) ?? 0) + 1);
          }
        }
        log.add(
          `Definition ${defId}: ${items.length} Objekte mit Property Set.` +
            (sample ? ` Beispiel-Link: ${sample.link}; Eigenschaften: ${Object.keys(sample.props ?? {}).join(", ") || "(keine)"}.` : "") +
            (props.length ? ` Werte von ${props.join("/")}: ${[...values].slice(0, 10).map(([v, n]) => `„${v}“×${n}`).join(", ")}` : ""),
        );
      }
    }
    return changed;
  }

  /** Je Definition gemerkt: Liefert die Liste „psets je Definition“ nichts, wird je Objekt abgefragt. */
  private perObjectDefs = new Set<string>();
  /** Link-Schreibweise, mit der die Bibliothekssuche Treffer hatte */
  linkEncoded = false;

  private async psetInstances(libId: string, defId: string, verbose: boolean): Promise<PsetInstance[]> {
    const k = defKey(libId, defId);
    if (!this.perObjectDefs.has(k)) {
      try {
        const items = await this.pset.listByDefinition(libId, defId);
        if (items.length) return items;
        if (verbose) log.add(`Liste je Definition ${defId} ist leer – frage je Objekt der geladenen Modelle ab.`);
      } catch (e) {
        log.add(`Liste je Definition ${defId} nicht abrufbar (${String((e as Error).message ?? e)}) – frage je Objekt ab.`);
      }
    }
    const items = await this.perObject(libId, defId, verbose);
    if (items.length) this.perObjectDefs.add(k);
    return items;
  }

  /** Alle GUIDs der geladenen Modelle */
  private async modelGuids(): Promise<string[]> {
    const out: string[] = [];
    for (const m of await this.viewer.getAllObjects()) {
      for (let i = 0; i < m.ids.length; i += 2000) out.push(...(await this.viewer.runtimeToGuids(m.modelId, m.ids.slice(i, i + 2000))));
    }
    return [...new Set(out)];
  }

  private linkOf(g: string): string {
    return this.linkEncoded ? `frn:entity:${encodeURIComponent(g)}` : `frn:entity:${g}`;
  }

  /** Fragt das Property Set für jedes Objekt der geladenen Modelle ab (gebündelt, sonst einzeln). */
  private async perObject(libId: string, defId: string, verbose: boolean): Promise<PsetInstance[]> {
    const guids = await this.modelGuids();
    const keys = guids.map((g) => ({ link: this.linkOf(g), libId, defId }));
    let items: PsetInstance[] = [];
    let mode = "batch-get";
    try {
      for (let i = 0; i < keys.length; i += 100) items.push(...(await this.pset.batchGet(keys.slice(i, i + 100))));
    } catch (e) {
      mode = "einzeln";
      log.add(`batch-get nicht möglich (${String((e as Error).message ?? e)}) – Einzelabfrage.`);
      items = [];
      let next = 0;
      const worker = async () => {
        while (next < keys.length) {
          const key = keys[next++];
          const list = await this.pset.listForLink(key.link).catch(() => []);
          items.push(...list.filter((p) => p.libId === libId && p.defId === defId));
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
    }
    if (verbose) log.add(`Je Objekt (${mode}): ${guids.length} Objekte abgefragt, ${items.length} mit ${defId}.`);
    return items;
  }

  /**
   * Liest einen Eigenschaftssatz (per Name) aus den Objekteigenschaften des Viewers und liefert
   * Einträge im selben Format wie der Property Set Service (Link = frn:entity:GUID).
   */
  private async viewerInstances(setName: string, objects: ModelIds[], verbose = false): Promise<PsetInstance[]> {
    const out: PsetInstance[] = [];
    const want = setName.trim().toLowerCase();
    const seenSets = new Set<string>();
    let scanned = 0;
    for (const m of objects) {
      const props = await this.viewer.getPropertySets(m.modelId, m.ids);
      scanned += props.length;
      const hits: { id: number; props: Record<string, unknown> }[] = [];
      for (const o of props) {
        o.sets.forEach((x) => seenSets.add(x.name));
        const set = o.sets.find((x) => x.name.trim().toLowerCase() === want);
        if (set) hits.push({ id: o.id, props: set.props });
      }
      if (!hits.length) continue;
      const guids = await this.viewer.runtimeToGuids(m.modelId, hits.map((h) => h.id));
      hits.forEach((h, i) => {
        const g = guids[i];
        if (!g) return;
        // Versionsersatz: Inhalt der Eigenschaften (für die Änderungserkennung)
        const v = hashText(JSON.stringify(h.props));
        out.push({ link: `frn:entity:${g}`, libId: VIEWER_LIB, defId: setName, v, props: h.props });
      });
    }
    if (verbose) {
      log.add(
        `Viewer: ${scanned} Objekte gelesen, ${out.length} mit Eigenschaftssatz „${setName}“.` +
          (out.length ? "" : ` Vorhandene Eigenschaftssätze: ${[...seenSets].slice(0, 30).join(", ") || "(keine)"}`),
      );
    }
    return out;
  }

  private allGuids(): string[] {
    const s = new Set<string>();
    for (const { libId, defId } of this.usedDefs()) this.cache.get(defKey(libId, defId))?.forEach((_, g) => s.add(g));
    for (const g of this.applied.keys()) s.add(g);
    return [...s];
  }

  /** Ordnet GUIDs den Laufzeit-IDs aller geladenen Modelle zu (nur fehlende werden nachgeschlagen). */
  private async mapGuids(guids: string[], refresh = false): Promise<void> {
    const models = await this.viewer.getLoadedModels();
    const ids = new Set(models.map((m) => m.id));
    for (const k of [...this.runtime.keys()]) if (!ids.has(k)) this.runtime.delete(k);
    for (const m of models) {
      if (refresh || !this.runtime.has(m.id)) this.runtime.set(m.id, new Map());
      const map = this.runtime.get(m.id)!;
      const missing = guids.filter((g) => !map.has(g));
      if (!missing.length) continue;
      const found = await this.viewer.guidsToRuntime(m.id, missing);
      found.forEach((id, g) => map.set(g, id));
      // Nicht gefundene merken (-1), damit sie nicht bei jedem Polling erneut abgefragt werden.
      missing.forEach((g) => map.has(g) || map.set(g, -1));
    }
  }

  private targets(guids: string[]): ModelIds[] {
    const out: ModelIds[] = [];
    this.runtime.forEach((map, modelId) => {
      const ids: number[] = [];
      for (const g of guids) {
        const id = map.get(g);
        if (id !== undefined && id >= 0) ids.push(id);
      }
      if (ids.length) out.push({ modelId, ids });
    });
    return out;
  }

  /** Setzt Farben gebündelt: ein Viewer-Aufruf je Farbe (über alle Modelle). */
  private async paint(guids: string[], full = false): Promise<void> {
    const groups = new Map<string, { color: ColorRGBA | "reset"; guids: string[] }>();
    const others = this.othersColor();
    for (const g of guids) {
      const c = this.colorFor(g);
      const key = c ? keyOf(c) : "others";
      if (full && !c) continue; // bei vollständiger Auswertung sind die übrigen bereits gesetzt
      if (this.applied.get(g) === key || (!c && !this.applied.has(g))) continue;
      if (!groups.has(key)) groups.set(key, { color: c ?? others, guids: [] });
      groups.get(key)!.guids.push(g);
      if (c) this.applied.set(g, key);
      else this.applied.delete(g);
    }
    for (const { color, guids: gs } of groups.values()) {
      await this.viewer.setColor(this.targets(gs), color);
    }
    this.status.colored = this.applied.size;
  }

  /** Vollständige Neuauswertung und Einfärbung. */
  applyFull(reason: string, refetch = true): Promise<void> {
    return this.run("Werte Regeln aus …", async () => {
      if (!this.enabled || !this.ruleSet) return;
      if (!this.ruleSet.rules.length) log.add(`Regelsatz „${this.ruleSet.name}“ hat keine (aufgelösten) Regeln.`);
      if (refetch) await this.fetchAll(true);
      this.applied.clear();
      const guids = this.allGuids();
      await this.mapGuids(guids, true);
      const mapped = new Set<string>();
      this.runtime.forEach((m) => m.forEach((id, g) => id >= 0 && mapped.add(g)));
      const matching = guids.filter((g) => this.colorFor(g)).length;
      log.add(`${guids.length} GUIDs, davon ${mapped.size} in geladenen Modellen gefunden, ${matching} erfüllen eine Regel.`);
      if (guids.length && !mapped.size) log.add(`Beispiel-GUID ohne Treffer im Modell: ${guids[0]}`);
      const others = this.othersColor();
      await this.viewer.setColor("all", others);
      await this.paint(guids, true);
      log.add(`Vollständig angewendet (${reason}): ${this.applied.size} Objekte.`);
    });
  }

  /** Polling: lädt die verwendeten Definitionen und färbt nur geänderte Objekte neu. */
  poll(): Promise<void> {
    return this.run("Prüfe auf Änderungen …", async () => {
      if (!this.enabled || !this.ruleSet) return;
      const changed = await this.fetchAll();
      if (!changed.length) return;
      await this.mapGuids(changed);
      await this.paint(changed);
      log.add(`Polling: ${changed.length} geänderte Objekte neu ausgewertet.`);
    });
  }

  /** Schnellpfad: prüft nur die ausgewählten Objekte (z. B. nach Bearbeitung im Eigenschaftenpanel). */
  checkSelection(): Promise<void> {
    return this.run("Prüfe Auswahl …", async () => {
      if (!this.enabled || !this.ruleSet) return;
      const sel = await this.viewer.getSelection();
      const guids: string[] = [];
      for (const s of sel) guids.push(...(await this.viewer.runtimeToGuids(s.modelId, s.ids.slice(0, 200))));
      if (!guids.length) return;
      const changed: string[] = [];
      for (const { libId, defId } of this.usedDefs()) {
        const map = this.cache.get(defKey(libId, defId)) ?? new Map<string, Entry>();
        const template = map.values().next().value?.link;
        const keys = guids.map((g) => ({ link: map.get(g)?.link ?? (template ? linkFor(g, template) : this.linkOf(g)), libId, defId }));
        const items =
          libId === VIEWER_LIB
            ? await this.viewerInstances(defId, sel.map((x) => ({ modelId: x.modelId, ids: x.ids.slice(0, 200) })))
            : await this.pset.batchGet(keys).catch(async () => {
                const out: PsetInstance[] = [];
                for (const k of keys) out.push(...(await this.pset.listForLink(k.link).catch(() => [])).filter((p) => p.libId === libId && p.defId === defId));
                return out;
              });
        const got = new Set(items.map((i) => guidFromLink(i.link)));
        changed.push(...this.store(libId, defId, items, false));
        // Attribut entfernt?
        for (const g of guids) {
          if (map.has(g) && !got.has(g)) {
            this.cache.get(defKey(libId, defId))!.delete(g);
            changed.push(g);
          }
        }
      }
      if (!changed.length) return;
      await this.mapGuids(changed);
      await this.paint([...new Set(changed)]);
      log.add(`Auswahl: ${changed.length} Objekte neu ausgewertet.`);
    });
  }

  /** Nach einer Auswahländerung kurz hintereinander nachprüfen (Zeit zum Bearbeiten der Attribute). */
  scheduleSelectionChecks(): void {
    this.recheckTimers.forEach(clearTimeout);
    this.recheckTimers = [2000, 8000, 20000, 45000].map((ms) => setTimeout(() => void this.checkSelection(), ms));
  }

  startPolling(seconds: number): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
    if (seconds > 0) this.pollTimer = setInterval(() => void this.poll(), Math.max(10, seconds) * 1000);
  }

  async activate(set: RuleSet | null): Promise<void> {
    this.ruleSet = set;
    this.cache.clear();
    await this.applyFull("Regelsatz gewechselt");
  }

  async setEnabled(on: boolean): Promise<void> {
    this.enabled = on;
    if (on) await this.applyFull("eingeschaltet");
    else await this.resetColors();
  }

  /** Setzt alle Farben im Viewer zurück. */
  resetColors(): Promise<void> {
    return this.run("Setze Farben zurück …", async () => {
      await this.viewer.setColor("all", "reset");
      this.applied.clear();
      this.status.colored = 0;
    });
  }

  /** Neu laden von Modellen: Zuordnung neu aufbauen; kurz warten, bis der Viewer bereit ist. */
  async onModelsChanged(): Promise<void> {
    await sleep(500);
    await this.applyFull("Modelle geändert", false);
  }

  /** Bekannte Werte einer Eigenschaft (für Vorschläge im Regel-Editor). */
  knownValues(libId: string, defId: string, prop: string): string[] {
    const s = new Set<string>();
    this.cache.get(defKey(libId, defId))?.forEach((e) => {
      const t = valueText(e.props[prop]).trim();
      if (t) s.add(t);
    });
    return [...s].sort().slice(0, 100);
  }
}

function hashText(t: string): number {
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
  return h;
}

function linkFor(guid: string, template?: string): string {
  if (template && template.includes("%")) return `frn:entity:${encodeURIComponent(guid)}`;
  return `frn:entity:${guid}`;
}
