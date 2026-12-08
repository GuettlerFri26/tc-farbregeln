import { BUILTIN_ID, BUILTIN_SPECS, buildBuiltinRuleSet } from "./builtin";
import type { Catalog } from "./catalog";
import type { Engine } from "./engine";
import { localCache } from "./rest";
import type { Condition, OthersMode, Rule, RuleSet, SharedConfig, StorePort, ViewInfo, ViewerPort } from "./types";
import { ConflictError } from "./types";
import { APP_VERSION, esc, log, uid } from "./util";

const DEFAULT_CONFIG: SharedConfig = { schema: 1, ruleSets: [], viewBindings: [], libraryIds: [], pollSeconds: 60 };

const COND_LABEL: Record<Condition, string> = {
  exists: "Attribut vorhanden",
  equals: "Wert =",
  contains: "Wert enthält",
};
const OTHERS_LABEL: Record<OthersMode, string> = {
  unchanged: "unverändert lassen",
  grey: "grau darstellen",
  transparent: "transparent darstellen",
};

type Tab = "rules" | "views" | "settings";

export interface AppDeps {
  projectId: string;
  viewer: ViewerPort;
  store: StorePort;
  catalog: Catalog;
  engine: Engine;
  demo: boolean;
}

/** Panel-Oberfläche und Steuerung. */
export class App {
  private config: SharedConfig = structuredClone(DEFAULT_CONFIG);
  private version: string | null = null;
  private builtin: RuleSet = buildBuiltinRuleSet([], new Map());
  private tab: Tab = "rules";
  private activeId: string;
  private draft: RuleSet | null = null;
  private ruleDraft: Rule | null = null;
  private views: ViewInfo[] = [];
  private notice = "";
  private readonly activeKey: string;

  constructor(private root: HTMLElement, private d: AppDeps) {
    this.activeKey = `tc-farbregeln:aktiv:${d.projectId}`;
    this.activeId = localStorage.getItem(this.activeKey) ?? BUILTIN_ID;
    d.engine.enabled = localStorage.getItem(this.activeKey + ":an") !== "0";
    d.engine.onStatus = () => this.renderStatus();
    log.listeners.add(() => this.renderLog());
    root.addEventListener("click", (e) => void this.onClick(e));
    root.addEventListener("change", (e) => this.onChange(e));
  }

  // ---------- Start ----------

  async start(): Promise<void> {
    this.render();
    await this.loadConfig();
    await this.loadCatalog(true);
    this.views = await this.d.viewer.getViews().catch(() => []);
    this.d.engine.startPolling(this.config.pollSeconds);
    this.render();
    await this.d.engine.activate(this.activeSet());
  }

  private async loadConfig(): Promise<void> {
    try {
      const { config, version } = await this.d.store.load();
      this.config = { ...structuredClone(DEFAULT_CONFIG), ...(config ?? {}) };
      this.version = version;
      localCache.write(this.d.projectId, this.config);
      log.add(config ? `Regelsätze geladen (${this.d.store.location}).` : "Noch keine gespeicherten Regelsätze.");
    } catch (e) {
      const cached = localCache.read(this.d.projectId);
      if (cached) this.config = cached;
      this.notice = `Regeldatei nicht lesbar, zeige Zwischenspeicher. ${String((e as Error).message ?? e)}`;
      log.add(this.notice);
    }
  }

  private async loadCatalog(discover: boolean): Promise<void> {
    try {
      if (discover) await this.d.catalog.discover();
      this.d.engine.linkEncoded = this.d.catalog.linkEncoded;
      await this.d.catalog.load(this.config.libraryIds);
    } catch (e) {
      log.add(`Bibliotheken: ${String(e)}`);
    }
    this.builtin = buildBuiltinRuleSet(this.d.catalog.definitions, this.d.catalog.libNames());
    log.add(
      `Feste Regel: ${this.builtin.rules.map((r) => `${r.libName ?? r.libId} › ${r.defName} (${r.defId}) › ${r.prop}`).filter((v, i, a) => a.indexOf(v) === i).join("; ") || "keine"}`,
    );
    for (const d of this.d.catalog.definitions) log.add(`Eigenschaftssatz ${d.name} (${d.id}): ${d.props.map((p) => `${p.label}=${p.key}`).join(", ") || "Schema ohne erkannte Eigenschaften"}`);
    // Gefundene Bibliotheken dauerhaft merken, damit die Suche beim nächsten Start nicht vom Zufall abhängt.
    const newIds = [...this.d.catalog.discoveredLibIds].filter((id) => !this.config.libraryIds.includes(id));
    if (newIds.length && this.d.catalog.libraries.some((l) => newIds.includes(l.id))) {
      void this.persist((c) => {
        c.libraryIds = [...new Set([...c.libraryIds, ...newIds])];
      }, `Bibliothek(en) gespeichert: ${newIds.join(", ")}`);
    }
    if (this.builtin.rules.some((r) => r.libId === "viewer"))
      log.add(`Eigenschaftssatz „${BUILTIN_SPECS[0].defName}“ nicht im Property Set Service gefunden – Werte werden aus den Objekteigenschaften im Viewer gelesen.`);
  }

  // ---------- Zustand ----------

  private allSets(): RuleSet[] {
    return [this.builtin, ...this.config.ruleSets];
  }

  private activeSet(): RuleSet | null {
    return this.allSets().find((s) => s.id === this.activeId) ?? this.builtin;
  }

  private async setActive(id: string): Promise<void> {
    this.activeId = id;
    localStorage.setItem(this.activeKey, id);
    this.render();
    await this.d.engine.activate(this.activeSet());
  }

  /** Speichert die gemeinsame Konfiguration; bei Konflikt wird neu geladen. */
  private async persist(mutate: (c: SharedConfig) => void, okMsg: string): Promise<boolean> {
    const next = structuredClone(this.config);
    mutate(next);
    next.updatedAt = new Date().toISOString();
    try {
      this.version = await this.d.store.save(next, this.version);
      this.config = next;
      localCache.write(this.d.projectId, next);
      this.notice = okMsg;
      log.add(okMsg);
      return true;
    } catch (e) {
      if (e instanceof ConflictError) {
        await this.loadConfig();
        this.notice = "Jemand anderes hat die Regelsätze inzwischen geändert. Sie wurden neu geladen – bitte Änderung wiederholen.";
      } else {
        this.notice = `Speichern fehlgeschlagen: ${String((e as Error).message ?? e)}`;
      }
      log.add(this.notice);
      return false;
    } finally {
      this.render();
    }
  }

  // ---------- Ereignisse aus Connect ----------

  /** Gespeicherte Ansicht wurde geöffnet (view.onViewAction mit action "set"). */
  async onViewSet(viewId: string | undefined): Promise<void> {
    if (!viewId) return;
    const b = this.config.viewBindings.find((x) => x.viewId === viewId);
    if (!b) return;
    log.add(`Ansicht „${b.viewName}“ geöffnet → Regelsatz anwenden.`);
    if (!this.d.engine.enabled) {
      this.d.engine.enabled = true;
      localStorage.setItem(this.activeKey + ":an", "1");
    }
    // Connect setzt beim Öffnen die gespeicherten Ansichtsfarben; danach neu einfärben.
    await new Promise((r) => setTimeout(r, 800));
    await this.setActive(b.ruleSetId);
  }

  /** Nach dem Laden von Modellen: Falls noch keine Bibliothek bekannt ist, erneut suchen. */
  async onModelsLoaded(): Promise<void> {
    if (!this.d.catalog.libraries.length) {
      await this.loadCatalog(true);
      this.render();
      await this.d.engine.activate(this.activeSet());
    } else {
      await this.d.engine.onModelsChanged();
    }
  }

  async onViewsChanged(): Promise<void> {
    this.views = await this.d.viewer.getViews().catch(() => this.views);
    if (this.tab === "views") this.render();
  }

  // ---------- Klicks ----------

  private async onClick(e: Event): Promise<void> {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-a]");
    if (!el) return;
    const a = el.dataset.a!;
    const arg = el.dataset.arg ?? "";
    const val = (sel: string) => (this.root.querySelector(sel) as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
    switch (a) {
      case "tab":
        this.tab = arg as Tab;
        if (this.tab === "views") void this.onViewsChanged();
        this.notice = "";
        this.render();
        break;
      case "toggle": {
        const on = !this.d.engine.enabled;
        localStorage.setItem(this.activeKey + ":an", on ? "1" : "0");
        this.render();
        await this.d.engine.setEnabled(on);
        this.render();
        break;
      }
      case "reset":
        this.d.engine.enabled = false;
        localStorage.setItem(this.activeKey + ":an", "0");
        await this.d.engine.resetColors();
        this.render();
        break;
      case "refresh":
        await this.d.engine.applyFull("manuell");
        break;
      case "new-set":
        this.draft = { id: uid(), name: "Neuer Regelsatz", rules: [], others: "unchanged" };
        this.render();
        break;
      case "copy-set": {
        const src = this.activeSet();
        if (src) this.draft = { ...structuredClone(src), id: uid(), name: `${src.name} (Kopie)`, builtin: undefined };
        this.render();
        break;
      }
      case "edit-set": {
        const s = this.config.ruleSets.find((x) => x.id === this.activeId);
        if (s) this.draft = structuredClone(s);
        this.render();
        break;
      }
      case "cancel-set":
        this.draft = null;
        this.ruleDraft = null;
        this.render();
        break;
      case "save-set": {
        if (!this.draft) break;
        this.draft.name = val("#set-name").trim() || "Regelsatz";
        this.draft.others = val("#set-others") as OthersMode;
        const set = this.draft;
        const ok = await this.persist((c) => {
          const i = c.ruleSets.findIndex((x) => x.id === set.id);
          if (i >= 0) c.ruleSets[i] = set;
          else c.ruleSets.push(set);
        }, `Regelsatz „${set.name}“ gespeichert.`);
        if (ok) {
          this.draft = null;
          await this.setActive(set.id);
        }
        break;
      }
      case "delete-set": {
        const s = this.config.ruleSets.find((x) => x.id === this.activeId);
        if (!s || !confirmTouch(`Regelsatz „${s.name}“ für alle Projektmitglieder löschen?`)) break;
        const ok = await this.persist((c) => {
          c.ruleSets = c.ruleSets.filter((x) => x.id !== s.id);
          c.viewBindings = c.viewBindings.filter((b) => b.ruleSetId !== s.id);
        }, `Regelsatz „${s.name}“ gelöscht.`);
        if (ok) {
          this.draft = null;
          await this.setActive(BUILTIN_ID);
        }
        break;
      }
      case "rule-up":
      case "rule-down": {
        if (!this.draft) break;
        const i = this.draft.rules.findIndex((r) => r.id === arg);
        const j = a === "rule-up" ? i - 1 : i + 1;
        if (i < 0 || j < 0 || j >= this.draft.rules.length) break;
        [this.draft.rules[i], this.draft.rules[j]] = [this.draft.rules[j], this.draft.rules[i]];
        this.keepDraftFields();
        this.render();
        break;
      }
      case "rule-del":
        if (this.draft) this.draft.rules = this.draft.rules.filter((r) => r.id !== arg);
        this.keepDraftFields();
        this.render();
        break;
      case "rule-new": {
        const lib = this.d.catalog.libraries[0];
        const def = lib ? this.d.catalog.defsOf(lib.id)[0] : undefined;
        this.keepDraftFields();
        this.ruleDraft = {
          id: uid(), libId: lib?.id ?? "", libName: lib?.name, defId: def?.id ?? "", defName: def?.name ?? "",
          prop: def?.props[0]?.key ?? "", condition: "equals", value: "", color: "#0063a3", transparency: 0,
        };
        this.render();
        break;
      }
      case "rule-edit":
        this.keepDraftFields();
        this.ruleDraft = structuredClone(this.draft?.rules.find((r) => r.id === arg) ?? null);
        this.render();
        break;
      case "rule-cancel":
        this.ruleDraft = null;
        this.render();
        break;
      case "rule-ok": {
        if (!this.draft || !this.ruleDraft) break;
        this.readRuleForm();
        const r = this.ruleDraft;
        if (!r.libId || !r.defId) {
          this.notice = "Bitte Bibliothek und Eigenschaftssatz auswählen.";
          this.render();
          break;
        }
        if (r.condition !== "exists" && !(r.value ?? "").trim()) {
          this.notice = "Bitte einen Vergleichswert eingeben.";
          this.render();
          break;
        }
        const i = this.draft.rules.findIndex((x) => x.id === r.id);
        if (i >= 0) this.draft.rules[i] = r;
        else this.draft.rules.push(r);
        this.ruleDraft = null;
        this.notice = "";
        this.render();
        break;
      }
      case "view-open": {
        const b = this.config.viewBindings.find((x) => x.viewId === arg);
        if (!b) break;
        await this.d.viewer.selectView(b.viewId);
        await this.onViewSet(b.viewId);
        break;
      }
      case "view-bind": {
        const viewId = val("#bind-view");
        const ruleSetId = val("#bind-set");
        const view = this.views.find((v) => v.id === viewId);
        if (!view || !ruleSetId) break;
        await this.persist((c) => {
          c.viewBindings = c.viewBindings.filter((b) => b.viewId !== viewId);
          c.viewBindings.push({ viewId, viewName: view.name, ruleSetId });
        }, `Ansicht „${view.name}“ verknüpft.`);
        break;
      }
      case "view-unbind":
        await this.persist((c) => {
          c.viewBindings = c.viewBindings.filter((b) => b.viewId !== arg);
        }, "Verknüpfung entfernt.");
        break;
      case "save-settings": {
        const poll = Math.max(0, Math.round(Number(val("#set-poll")) || 0));
        const libs = val("#set-libs").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
        const ok = await this.persist((c) => {
          c.pollSeconds = poll === 0 ? 0 : Math.max(10, poll);
          c.libraryIds = [...new Set(libs)];
        }, "Einstellungen gespeichert.");
        if (ok) {
          this.d.engine.startPolling(this.config.pollSeconds);
          await this.loadCatalog(false);
          this.render();
        }
        break;
      }
      case "discover":
        this.notice = "Suche Bibliotheken …";
        this.render();
        await this.loadCatalog(true);
        this.notice = `${this.d.catalog.libraries.length} Bibliothek(en) gefunden.`;
        this.render();
        await this.d.engine.activate(this.activeSet());
        break;
    }
  }

  private onChange(e: Event): void {
    const t = e.target as HTMLElement;
    if (t.id === "active-set") {
      void this.setActive((t as HTMLSelectElement).value);
      return;
    }
    if (!this.ruleDraft) return;
    if (t.id === "r-lib" || t.id === "r-def" || t.id === "r-cond") {
      this.readRuleForm();
      const r = this.ruleDraft;
      if (t.id === "r-lib") {
        const def = this.d.catalog.defsOf(r.libId)[0];
        r.defId = def?.id ?? "";
      }
      if (t.id === "r-lib" || t.id === "r-def") {
        const def = this.d.catalog.def(r.libId, r.defId);
        r.defName = def?.name ?? "";
        r.prop = def?.props[0]?.key ?? "";
      }
      this.keepDraftFields();
      this.render();
    }
    if (t.id === "r-trans") {
      const out = this.root.querySelector("#r-trans-out");
      if (out) out.textContent = `${(t as HTMLInputElement).value} %`;
    }
  }

  private keepDraftFields(): void {
    if (!this.draft) return;
    const n = this.root.querySelector<HTMLInputElement>("#set-name");
    const o = this.root.querySelector<HTMLSelectElement>("#set-others");
    if (n) this.draft.name = n.value;
    if (o) this.draft.others = o.value as OthersMode;
  }

  private readRuleForm(): void {
    const r = this.ruleDraft;
    if (!r) return;
    const v = (id: string) => this.root.querySelector<HTMLInputElement | HTMLSelectElement>(id)?.value;
    r.libId = v("#r-lib") ?? r.libId;
    r.libName = this.d.catalog.libNames().get(r.libId);
    r.defId = v("#r-def") ?? r.defId;
    r.defName = this.d.catalog.def(r.libId, r.defId)?.name ?? r.defName;
    r.prop = v("#r-prop") ?? r.prop;
    r.condition = (v("#r-cond") as Condition) ?? r.condition;
    r.value = v("#r-val") ?? r.value;
    r.color = v("#r-color") ?? r.color;
    r.transparency = Number(v("#r-trans") ?? r.transparency);
  }

  // ---------- Darstellung ----------

  private render(): void {
    const e = this.d.engine;
    this.root.innerHTML = `
      ${this.d.demo ? `<div class="demo-banner">Demo-Modus (nicht in Trimble Connect geladen)</div>` : ""}
      <nav class="tabs">
        ${(["rules", "views", "settings"] as Tab[])
          .map((t) => `<button class="tab${this.tab === t ? " on" : ""}" data-a="tab" data-arg="${t}">${{ rules: "Regeln", views: "Ansichten", settings: "Einstellungen" }[t]}</button>`)
          .join("")}
      </nav>
      <section class="bar">
        <button class="switch${e.enabled ? " on" : ""}" data-a="toggle" role="switch" aria-checked="${e.enabled}">
          <span class="knob"></span><span>${e.enabled ? "Farbregel an" : "Farbregel aus"}</span>
        </button>
        <button class="btn" data-a="refresh" title="Neu auswerten">↻ Neu</button>
        <button class="btn" data-a="reset">Farben zurücksetzen</button>
      </section>
      <div id="status" class="status"></div>
      ${this.notice ? `<div class="notice">${esc(this.notice)}</div>` : ""}
      <main>${this.tab === "rules" ? this.rulesTab() : this.tab === "views" ? this.viewsTab() : this.settingsTab()}</main>`;
    this.renderStatus();
    this.renderLog();
  }

  private renderStatus(): void {
    const el = this.root.querySelector("#status");
    if (!el) return;
    const s = this.d.engine.status;
    el.innerHTML = `${s.busy ? `<span class="spin"></span>` : ""}${esc(s.message)}${
      s.lastRun && !s.busy ? ` <span class="muted">· ${s.lastRun.toLocaleTimeString("de-DE")}</span>` : ""
    }`;
  }

  private renderLog(): void {
    const el = this.root.querySelector("#log");
    if (el) el.textContent = log.lines.slice().reverse().join("\n");
  }

  private ruleText(r: Rule): string {
    const prop = r.prop ? this.d.catalog.def(r.libId, r.defId)?.props.find((p) => p.key === r.prop)?.label ?? r.prop : "";
    const target = `${esc(r.defName || "?")}${prop ? ` › ${esc(prop)}` : ""}`;
    if (r.condition === "exists") return `${target} vorhanden`;
    return `${target} ${r.condition === "equals" ? "=" : "enthält"} „${esc(r.value)}“`;
  }

  private swatch(r: Rule): string {
    const a = (1 - r.transparency / 100).toFixed(2);
    return `<span class="swatch" style="--c:${esc(r.color)};opacity:${a}"></span>`;
  }

  private rulesTab(): string {
    if (this.draft) return this.editor();
    const active = this.activeSet();
    const sets = this.allSets();
    return `
      <label class="field"><span>Aktiver Regelsatz</span>
        <select id="active-set">${sets.map((s) => `<option value="${esc(s.id)}"${s.id === active?.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
      </label>
      <div class="row">
        <button class="btn" data-a="new-set">+ Neu</button>
        <button class="btn" data-a="copy-set">Kopieren</button>
        ${active && !active.builtin ? `<button class="btn" data-a="edit-set">Bearbeiten</button>` : ""}
      </div>
      ${active?.builtin ? `<p class="hint">Fest eingebaute Regel: Eigenschaftssatz „WPK“, Eigenschaft „Status“. Nicht änderbar; zum Anpassen „Kopieren“.</p>` : ""}
      <h3>Regeln (oben = höchste Priorität)</h3>
      ${
        active && active.rules.length
          ? `<ol class="rules">${active.rules.map((r) => `<li>${this.swatch(r)}<span>${this.ruleText(r)}</span></li>`).join("")}</ol>`
          : `<p class="muted">${active?.builtin ? "Eigenschaftssatz „WPK“ wurde in den Bibliotheken noch nicht gefunden (siehe Einstellungen)." : "Keine Regeln."}</p>`
      }
      <p class="muted">Übrige Objekte: ${OTHERS_LABEL[active?.others ?? "unchanged"]}</p>`;
  }

  private editor(): string {
    const d = this.draft!;
    if (this.ruleDraft) return this.ruleForm();
    return `
      <h3>Regelsatz bearbeiten</h3>
      <label class="field"><span>Name</span><input id="set-name" value="${esc(d.name)}" maxlength="80"></label>
      <label class="field"><span>Übrige Objekte</span>
        <select id="set-others">${(Object.keys(OTHERS_LABEL) as OthersMode[]).map((k) => `<option value="${k}"${d.others === k ? " selected" : ""}>${OTHERS_LABEL[k]}</option>`).join("")}</select>
      </label>
      <h3>Regeln (oben = höchste Priorität)</h3>
      <ol class="rules edit">
        ${d.rules
          .map(
            (r, i) => `<li>${this.swatch(r)}<span>${this.ruleText(r)}</span>
              <span class="tools">
                <button class="icon" data-a="rule-up" data-arg="${r.id}" ${i === 0 ? "disabled" : ""} aria-label="nach oben">▲</button>
                <button class="icon" data-a="rule-down" data-arg="${r.id}" ${i === d.rules.length - 1 ? "disabled" : ""} aria-label="nach unten">▼</button>
                <button class="icon" data-a="rule-edit" data-arg="${r.id}" aria-label="bearbeiten">✎</button>
                <button class="icon danger" data-a="rule-del" data-arg="${r.id}" aria-label="löschen">✕</button>
              </span></li>`,
          )
          .join("")}
      </ol>
      <button class="btn wide" data-a="rule-new">+ Regel hinzufügen</button>
      <div class="row end">
        ${this.config.ruleSets.some((s) => s.id === d.id) ? `<button class="btn danger" data-a="delete-set">Löschen</button>` : ""}
        <span class="grow"></span>
        <button class="btn" data-a="cancel-set">Abbrechen</button>
        <button class="btn primary" data-a="save-set">Speichern</button>
      </div>`;
  }

  private ruleForm(): string {
    const r = this.ruleDraft!;
    const cat = this.d.catalog;
    const defs = cat.defsOf(r.libId);
    const def = cat.def(r.libId, r.defId);
    const values = this.d.engine.knownValues(r.libId, r.defId, r.prop);
    if (!cat.libraries.length) {
      return `<p class="notice">Keine Property-Set-Bibliothek gefunden. Unter „Einstellungen“ suchen oder die Bibliotheks-ID eintragen.</p>
        <button class="btn" data-a="rule-cancel">Zurück</button>`;
    }
    return `
      <h3>Regel</h3>
      <label class="field"><span>Bibliothek</span>
        <select id="r-lib">${cat.libraries.map((l) => `<option value="${esc(l.id)}"${l.id === r.libId ? " selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>
      <label class="field"><span>Eigenschaftssatz</span>
        <select id="r-def">${defs.map((x) => `<option value="${esc(x.id)}"${x.id === r.defId ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
      <label class="field"><span>Eigenschaft</span>
        <select id="r-prop"><option value="">(nur Eigenschaftssatz vorhanden)</option>${(def?.props ?? [])
          .map((p) => `<option value="${esc(p.key)}"${p.key === r.prop ? " selected" : ""}>${esc(p.label)}</option>`)
          .join("")}</select></label>
      <label class="field"><span>Bedingung</span>
        <select id="r-cond">${(Object.keys(COND_LABEL) as Condition[]).map((c) => `<option value="${c}"${c === r.condition ? " selected" : ""}>${COND_LABEL[c]}</option>`).join("")}</select></label>
      ${
        r.condition === "exists"
          ? ""
          : `<label class="field"><span>Wert</span><input id="r-val" value="${esc(r.value)}" list="r-vals" autocomplete="off">
             <datalist id="r-vals">${values.map((v) => `<option value="${esc(v)}">`).join("")}</datalist></label>`
      }
      <div class="row">
        <label class="field color"><span>Farbe</span><input id="r-color" type="color" value="${esc(r.color)}"></label>
        <label class="field grow"><span>Transparenz <output id="r-trans-out">${r.transparency} %</output></span>
          <input id="r-trans" type="range" min="0" max="90" step="10" value="${r.transparency}"></label>
      </div>
      <div class="row end">
        <button class="btn" data-a="rule-cancel">Abbrechen</button>
        <button class="btn primary" data-a="rule-ok">Übernehmen</button>
      </div>`;
  }

  private viewsTab(): string {
    const sets = this.allSets();
    const setName = (id: string) => sets.find((s) => s.id === id)?.name ?? "(gelöschter Regelsatz)";
    const bound = this.config.viewBindings;
    return `
      <p class="hint">Beim Öffnen einer verknüpften Ansicht wird ihr Regelsatz automatisch neu ausgewertet. Alternativ hier antippen: Ansicht laden und Regel anwenden.</p>
      ${
        bound.length
          ? `<ul class="views">${bound
              .map(
                (b) => `<li><button class="btn view" data-a="view-open" data-arg="${esc(b.viewId)}">
                  <strong>${esc(this.views.find((v) => v.id === b.viewId)?.name ?? b.viewName)}</strong><small>${esc(setName(b.ruleSetId))}</small></button>
                  <button class="icon danger" data-a="view-unbind" data-arg="${esc(b.viewId)}" aria-label="Verknüpfung entfernen">✕</button></li>`,
              )
              .join("")}</ul>`
          : `<p class="muted">Noch keine Ansicht verknüpft.</p>`
      }
      <h3>Ansicht verknüpfen</h3>
      <label class="field"><span>Gespeicherte Ansicht</span>
        <select id="bind-view">${this.views.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join("") || `<option value="">(keine Ansichten)</option>`}</select></label>
      <label class="field"><span>Regelsatz</span>
        <select id="bind-set">${sets.map((s) => `<option value="${esc(s.id)}"${s.id === this.activeId ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
      <button class="btn primary wide" data-a="view-bind">Verknüpfen</button>`;
  }

  private settingsTab(): string {
    const c = this.config;
    const cat = this.d.catalog;
    return `
      <label class="field"><span>Automatische Prüfung alle … Sekunden (0 = aus)</span>
        <input id="set-poll" type="number" inputmode="numeric" min="0" step="10" value="${c.pollSeconds}"></label>
      <label class="field"><span>Bibliotheks-IDs (optional, eine pro Zeile)</span>
        <textarea id="set-libs" rows="3" placeholder="Wird automatisch gesucht">${esc(c.libraryIds.join("\n"))}</textarea></label>
      <div class="row"><button class="btn primary" data-a="save-settings">Speichern</button><button class="btn" data-a="discover">Bibliotheken suchen</button></div>
      <h3>Gefundene Bibliotheken</h3>
      ${
        cat.libraries.length
          ? `<ul class="plain">${cat.libraries.map((l) => `<li><strong>${esc(l.name)}</strong> <small class="muted">${esc(l.id)}</small><br><small>${cat.defsOf(l.id).map((d) => esc(d.name)).join(", ")}</small></li>`).join("")}</ul>`
          : `<p class="muted">Keine. Modelle laden und „Bibliotheken suchen“ antippen oder ID eintragen.</p>`
      }
      <p class="muted">Gespeichert für alle Projektmitglieder in: <code>${esc(this.d.store.location)}</code>${c.updatedAt ? `<br>Zuletzt geändert: ${new Date(c.updatedAt).toLocaleString("de-DE")}` : ""}</p>
      <p class="muted">Version ${esc(APP_VERSION)}</p>
      <details><summary>Diagnose</summary><pre id="log" class="log"></pre></details>`;
  }
}

/** confirm() blockiert in Connect ggf. den iframe nicht zuverlässig; auf dem iPad funktioniert es. */
function confirmTouch(msg: string): boolean {
  try {
    return window.confirm(msg);
  } catch {
    return true;
  }
}
