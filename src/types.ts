/** Bedingungstypen einer Farbregel. */
export type Condition = "exists" | "equals" | "contains";

/** Darstellung aller Objekte, auf die keine Regel zutrifft. */
export type OthersMode = "unchanged" | "grey" | "transparent";

export interface Rule {
  id: string;
  /** Property-Set-Bibliothek */
  libId: string;
  libName?: string;
  /** Property-Set-Definition (Eigenschaftssatz) */
  defId: string;
  defName: string;
  /** Eigenschaft innerhalb des Eigenschaftssatzes; leer = nur „Eigenschaftssatz vorhanden“ */
  prop: string;
  condition: Condition;
  value?: string;
  /** Toleranter Vergleich: Punkte und Leerzeichen werden ignoriert („i.O“ = „i.O.“ = „IO“). */
  loose?: boolean;
  /** Farbe als #rrggbb */
  color: string;
  /** Transparenz 0 (deckend) … 100 (unsichtbar) */
  transparency: number;
}

export interface RuleSet {
  id: string;
  name: string;
  rules: Rule[];
  others: OthersMode;
  /** Fest eingebaute Regelsätze sind nicht änder- oder löschbar. */
  builtin?: boolean;
}

/**
 * Fest eingebaute Regeln, deren Eigenschaftssatz erst zur Laufzeit über den Namen gefunden wird
 * (die Bibliotheks- und Definitions-IDs sind projektabhängig).
 */
export interface BuiltinRuleSpec {
  defName: string;
  prop: string;
  condition: Condition;
  value?: string;
  loose?: boolean;
  color: string;
  transparency: number;
}

export interface ViewBinding {
  viewId: string;
  viewName: string;
  ruleSetId: string;
}

/** Inhalt der gemeinsamen JSON-Datei im Projekt. */
export interface SharedConfig {
  schema: 1;
  ruleSets: RuleSet[];
  viewBindings: ViewBinding[];
  /** Manuell eingetragene Property-Set-Bibliotheks-IDs */
  libraryIds: string[];
  /** Polling-Intervall in Sekunden (0 = aus) */
  pollSeconds: number;
  updatedAt?: string;
}

export interface ColorRGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Objekte eines Modells (Laufzeit-IDs des Viewers). */
export interface ModelIds {
  modelId: string;
  ids: number[];
}

export interface ModelInfo {
  id: string;
  name: string;
}

export interface ViewInfo {
  id: string;
  name: string;
}

export interface PsetLibrary {
  id: string;
  name: string;
}

export interface PsetDefinition {
  libId: string;
  id: string;
  name: string;
  /** Eigenschaften laut Schema: Schlüssel (wie in props) und Anzeigename */
  props: { key: string; label: string }[];
}

export interface PsetInstance {
  link: string;
  libId: string;
  defId: string;
  v: number;
  deleted?: boolean;
  props: Record<string, unknown>;
}

/** Schnittstelle zum 3D-Viewer (echte Workspace API oder Demo). */
export interface ViewerPort {
  getLoadedModels(): Promise<ModelInfo[]>;
  /** Stichprobe externer IDs (IFC-GUIDs) aus den geladenen Modellen, für die Bibliothekssuche. */
  sampleGuids(count: number): Promise<string[]>;
  /** Externe IDs (IFC-GUIDs) → Laufzeit-IDs; nicht gefundene werden ausgelassen. */
  guidsToRuntime(modelId: string, guids: string[]): Promise<Map<string, number>>;
  runtimeToGuids(modelId: string, ids: number[]): Promise<string[]>;
  setColor(target: ModelIds[] | "all", color: ColorRGBA | "reset"): Promise<void>;
  getSelection(): Promise<ModelIds[]>;
  /** Alle Objekte der geladenen Modelle (Laufzeit-IDs). */
  getAllObjects(): Promise<ModelIds[]>;
  /** Eigenschaftssätze von Objekten, wie der Viewer sie liefert (Name → Eigenschaften). */
  getPropertySets(modelId: string, ids: number[]): Promise<{ id: number; sets: { name: string; props: Record<string, unknown> }[] }[]>;
  getViews(): Promise<ViewInfo[]>;
  selectView(viewId: string): Promise<void>;
}

/** Schnittstelle zum Property Set Service. */
export interface PsetPort {
  getLibrary(libId: string): Promise<PsetLibrary>;
  listDefinitions(libId: string): Promise<PsetDefinition[]>;
  /** Alle Instanzen einer Definition, seitenweise geladen. */
  listByDefinition(libId: string, defId: string): Promise<PsetInstance[]>;
  /** Alle Property Sets eines Objekts (für die Bibliothekssuche). */
  listForLink(link: string): Promise<PsetInstance[]>;
  /** Gezielter Abruf einzelner Instanzen. Fehlende Instanzen fehlen im Ergebnis. */
  batchGet(keys: { link: string; libId: string; defId: string }[]): Promise<PsetInstance[]>;
}

/** Schnittstelle zum gemeinsamen Speicher der Regelsätze. */
export interface StorePort {
  /** Beschreibung des Speicherorts für die Anzeige */
  readonly location: string;
  load(): Promise<{ config: SharedConfig | null; version: string | null }>;
  /** Speichert; wirft ConflictError, wenn sich die Datei seit expectedVersion geändert hat. */
  save(config: SharedConfig, expectedVersion: string | null): Promise<string>;
}

/** Pseudo-Bibliothek: Werte werden aus den Objekteigenschaften im Viewer gelesen (defId = Name des Eigenschaftssatzes). */
export const VIEWER_LIB = "viewer";

export class ConflictError extends Error {}
