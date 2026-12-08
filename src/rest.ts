import type { PsetDefinition, PsetInstance, PsetLibrary, PsetPort, SharedConfig, StorePort } from "./types";
import { ConflictError } from "./types";
import { log } from "./util";

type TokenFn = () => Promise<string>;

const MASTER_API = "https://app.connect.trimble.com/tc/api/2.0/";

async function http<T>(token: TokenFn, url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${await token()}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new HttpError(res.status, `${init.method ?? "GET"} ${shortUrl(url)} → HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get("Content-Type") ?? "";
  return (ct.includes("json") ? res.json() : res.text()) as Promise<T>;
}

export class HttpError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}

function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    return x.host + x.pathname;
  } catch {
    return u;
  }
}

const slash = (s: string) => (s.endsWith("/") ? s : s + "/");

export interface RegionEndpoints {
  tcApi: string;
  psetApi: string;
  rootId: string;
}

interface Server {
  location?: string;
  origin?: string;
  awsRegion?: string;
  tcApi?: string;
  psetApi?: string;
}

/** Pset-Endpunkte je AWS-Region (wie im offiziellen trimble-connect-sdk hinterlegt). */
const PSET_BY_AWS_REGION: Record<string, string> = {
  "us-east-1": "https://pset-api.us-east-1.connect.trimble.com/v1/",
  "eu-west-1": "https://pset-api.eu-west-1.connect.trimble.com/v1/",
  "eu-west-2": "https://pset-api.eu-west-2.connect.trimble.com/v1/",
  "ap-southeast-1": "https://pset-api.ap-southeast-1.connect.trimble.com/v1/",
  "ap-southeast-2": "https://pset-api.ap-southeast-2.connect.trimble.com/v1/",
};

/** Ergänzt fehlendes Protokoll („//host“ oder „host/…“) und abschließenden Schrägstrich. */
function absUrl(u: string): string {
  let x = u.trim();
  if (x.startsWith("//")) x = "https:" + x;
  else if (!/^https?:\/\//i.test(x)) x = "https://" + x;
  return slash(x);
}

/** Core-API-Basis eines Servers: wie im SDK aus „origin“ gebildet, sonst aus „tcApi“. */
function tcCandidates(s: Server): string[] {
  const out: string[] = [];
  if (s.origin) out.push(absUrl(s.origin.replace(/\/+$/, "") + "/tc/api/2.0/"));
  if (s.tcApi) {
    const t = absUrl(s.tcApi);
    out.push(/\/tc\/api\/2\.0\/$/.test(t) ? t : t + (t.endsWith("/tc/") ? "api/2.0/" : "tc/api/2.0/"));
    out.push(t);
  }
  return [...new Set(out)];
}

function psetOf(s: Server): string | null {
  if (s.psetApi) return absUrl(s.psetApi);
  if (s.awsRegion && PSET_BY_AWS_REGION[s.awsRegion]) return PSET_BY_AWS_REGION[s.awsRegion];
  return null;
}

/**
 * Ermittelt die regionalen Endpunkte des Projekts über die Core-API „regions“
 * (Zuordnung Projektstandort → Dienst-URLs) und liest die Stammordner-ID des Projekts.
 */
export async function resolveRegion(token: TokenFn, projectId: string, location?: string): Promise<RegionEndpoints> {
  const raw = await http<unknown>(token, MASTER_API + "regions");
  const servers: Server[] = Array.isArray(raw) ? raw : ((raw as { items?: Server[] })?.items ?? []);
  log.add(
    `Regionen: ${servers.length} (${servers
      .map((s) => `${s.location ?? "?"}/${s.awsRegion ?? "?"}: origin=${s.origin ?? "-"} tcApi=${s.tcApi ?? "-"} psetApi=${s.psetApi ?? "-"}`)
      .join("; ")}), Projektstandort: ${location ?? "unbekannt"}`,
  );
  const loc = (location ?? "").toLowerCase();
  const isLoc = (s: Server) => !!loc && [s.location, s.awsRegion].some((v) => (v ?? "").toLowerCase() === loc);
  const ordered = [...servers.filter(isLoc), ...servers.filter((s) => !isLoc(s))];
  const errors: string[] = [];
  for (const s of ordered) {
    for (const tc of tcCandidates(s)) {
      try {
        const project = await http<{ rootId?: string; id?: string }>(token, tc + `projects/${encodeURIComponent(projectId)}`);
        const pset = psetOf(s);
        if (!pset) {
          errors.push(`${s.location}: Projekt gefunden, aber keine Pset-Adresse`);
          continue;
        }
        if (!project?.rootId) {
          errors.push(`${s.location}: Projekt ohne rootId`);
          continue;
        }
        log.add(`Region: ${s.location ?? "?"} (Core ${shortUrl(tc)}, Pset ${shortUrl(pset)})`);
        return { tcApi: tc, psetApi: pset, rootId: project.rootId };
      } catch (e) {
        errors.push(String((e as Error).message ?? e));
      }
    }
  }
  errors.forEach((e) => log.add(`Region-Versuch: ${e}`));
  throw new Error("Region des Projekts konnte nicht ermittelt werden. Details unter „Diagnose“.");
}

/** Property Set Service (REST, Pfade wie im offiziellen trimble-connect-sdk). */
export class PsetClient implements PsetPort {
  constructor(private token: TokenFn, private base: string) {}

  private async pages<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let url: string | null = this.base + path;
    let guard = 0;
    while (url && guard++ < 1000) {
      const page: { items?: T[]; next?: string } = await http(this.token, url);
      out.push(...(page.items ?? []));
      url = page.next ? (page.next.startsWith("http") ? page.next : this.base + page.next.replace(/^\//, "")) : null;
    }
    return out;
  }

  async getLibrary(libId: string): Promise<PsetLibrary> {
    const lib = await http<{ id?: string; name?: string }>(this.token, this.base + `libs/${encodeURIComponent(libId)}`);
    // Bibliotheken dürfen in Connect einen leeren Namen haben → ID als Ersatz anzeigen.
    return { id: lib.id || libId, name: (lib.name ?? "").trim() || `Bibliothek ohne Namen (${libId.slice(0, 8)}…)` };
  }

  async listDefinitions(libId: string): Promise<PsetDefinition[]> {
    const defs = await this.pages<{ id: string; name: string; schema: unknown; i18n?: unknown; deleted?: boolean }>(
      `libs/${encodeURIComponent(libId)}/defs?top=500`,
    );
    return defs
      .filter((d) => !d.deleted)
      .map((d) => ({ libId, id: d.id, name: (d.name ?? "").trim() || d.id, props: propsFromSchema(d.schema) }));
  }

  async listByDefinition(libId: string, defId: string): Promise<PsetInstance[]> {
    const items = await this.pages<PsetInstance>(
      `libs/${encodeURIComponent(libId)}/defs/${encodeURIComponent(defId)}/psets?top=500`,
    );
    return items.filter((p) => !p.deleted);
  }

  async listForLink(link: string): Promise<PsetInstance[]> {
    try {
      return await this.pages<PsetInstance>(`psets/${encodeURIComponent(link)}?top=500`);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return [];
      throw e;
    }
  }

  async batchGet(keys: { link: string; libId: string; defId: string }[]): Promise<PsetInstance[]> {
    const out: PsetInstance[] = [];
    let pending = keys;
    for (let round = 0; round < 5 && pending.length; round++) {
      const res = await http<{ responses?: { psets?: PsetInstance[] }; unprocessed?: { psets?: typeof keys } }>(
        this.token,
        this.base + "batch-get",
        { method: "POST", body: JSON.stringify({ psets: pending.slice(0, 100) }) },
      );
      out.push(...(res.responses?.psets ?? []).filter((p) => !p.deleted));
      pending = [...(res.unprocessed?.psets ?? []), ...pending.slice(100)];
    }
    return out;
  }
}

/**
 * Liest die Eigenschaften aus dem Schema einer Pset-Definition.
 * Das Schemaformat ist in der öffentlichen Doku nicht beschrieben; unterstützt werden daher
 * die üblichen JSON-Schema-Varianten.
 */
export function propsFromSchema(schema: unknown): { key: string; label: string }[] {
  const s = (schema ?? {}) as Record<string, any>;
  const candidates = [s?.props, s?.properties?.props?.properties, s?.properties];
  for (const c of candidates) {
    if (c && typeof c === "object" && !Array.isArray(c) && Object.keys(c).length) {
      return Object.entries(c)
        .filter(([k]) => k !== "props")
        .map(([key, v]) => {
          const d = (v ?? {}) as Record<string, unknown>;
          const label = typeof d.title === "string" ? d.title : typeof d.name === "string" ? d.name : key;
          return { key, label };
        });
    }
  }
  return [];
}

/**
 * Speichert die Regelsätze als JSON-Datei in einem Projektordner (Core API v2.0).
 * Ablauf Upload wie im trimble-connect-sdk: files/fs/initiate → PUT uploadURL → files/fs/commit.
 */
export class FolderStore implements StorePort {
  static readonly FOLDER = "Farbregeln";
  static readonly FILE = "farbregeln.json";
  readonly location = `${FolderStore.FOLDER}/${FolderStore.FILE}`;
  private folderId: string | null = null;

  constructor(private token: TokenFn, private tcApi: string, private rootId: string) {}

  private async items(folderId: string): Promise<{ id: string; name: string; type: string; versionId?: string; modifiedOn?: string }[]> {
    return http(this.token, this.tcApi + `folders/${encodeURIComponent(folderId)}/items`);
  }

  private async findFolder(create: boolean): Promise<string | null> {
    if (this.folderId) return this.folderId;
    const root = await this.items(this.rootId);
    const f = root.find((i) => i.type === "FOLDER" && i.name === FolderStore.FOLDER);
    if (f) return (this.folderId = f.id);
    if (!create) return null;
    try {
      const created = await http<{ id: string }>(this.token, this.tcApi + "folders", {
        method: "POST",
        body: JSON.stringify({ name: FolderStore.FOLDER, parentId: this.rootId }),
      });
      log.add(`Ordner „${FolderStore.FOLDER}“ angelegt.`);
      return (this.folderId = created.id);
    } catch (e) {
      throw new Error(
        `Ordner „${FolderStore.FOLDER}“ konnte nicht angelegt werden. Bitte im Projektstamm manuell anlegen. (${String(e)})`,
      );
    }
  }

  /** Neueste Datei mit dem Konfigurationsnamen (falls Connect beim Hochladen ein Duplikat anlegt). */
  private async findFile(folderId: string) {
    const files = (await this.items(folderId)).filter((i) => i.type === "FILE" && i.name === FolderStore.FILE);
    files.sort((a, b) => (b.modifiedOn ?? "").localeCompare(a.modifiedOn ?? ""));
    return files[0] ?? null;
  }

  async load(): Promise<{ config: SharedConfig | null; version: string | null }> {
    const folderId = await this.findFolder(false);
    if (!folderId) return { config: null, version: null };
    const file = await this.findFile(folderId);
    if (!file) return { config: null, version: null };
    const { url } = await http<{ url: string }>(this.token, this.tcApi + `files/fs/${encodeURIComponent(file.id)}/downloadurl`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download der Regeldatei fehlgeschlagen (HTTP ${res.status}).`);
    const config = JSON.parse(await res.text()) as SharedConfig;
    return { config, version: versionOf(file) };
  }

  async save(config: SharedConfig, expectedVersion: string | null): Promise<string> {
    const folderId = await this.findFolder(true);
    const current = await this.findFile(folderId!);
    const currentVersion = current ? versionOf(current) : null;
    if (currentVersion !== expectedVersion) {
      throw new ConflictError("Die Regeldatei wurde inzwischen von jemand anderem geändert.");
    }
    const body = JSON.stringify(config, null, 2);
    const init = await http<{ uploadId: string; uploadURL: string }>(this.token, this.tcApi + "files/fs/initiate", {
      method: "POST",
      body: JSON.stringify({ parentId: folderId, parentType: "FOLDER", name: FolderStore.FILE }),
    });
    const put = await fetch(init.uploadURL, { method: "PUT", body: new Blob([body], { type: "application/json" }) });
    if (!put.ok) throw new Error(`Upload fehlgeschlagen (HTTP ${put.status}).`);
    const committed = await http<{ id: string; versionId?: string; modifiedOn?: string }>(
      this.token,
      this.tcApi + "files/fs/commit",
      { method: "POST", body: JSON.stringify({ uploadId: init.uploadId }) },
    );
    if (current && committed.id !== current.id) {
      log.add("Hinweis: Connect hat eine neue Datei statt einer neuen Version angelegt. Es wird immer die neueste verwendet.");
    }
    const after = await this.findFile(folderId!);
    return after ? versionOf(after) : versionOf(committed);
  }
}

function versionOf(f: { id: string; versionId?: string; modifiedOn?: string }): string {
  return `${f.id}:${f.versionId ?? ""}:${f.modifiedOn ?? ""}`;
}

/** Zwischenspeicher im Browser (nur Fallback, wenn der Projektordner nicht erreichbar ist). */
export const localCache = {
  key: (projectId: string) => `tc-farbregeln:${projectId}`,
  read(projectId: string): SharedConfig | null {
    try {
      const s = localStorage.getItem(this.key(projectId));
      return s ? (JSON.parse(s) as SharedConfig) : null;
    } catch {
      return null;
    }
  },
  write(projectId: string, c: SharedConfig): void {
    try {
      localStorage.setItem(this.key(projectId), JSON.stringify(c));
    } catch {
      /* Safari im privaten Modus o. ä. */
    }
  },
};
