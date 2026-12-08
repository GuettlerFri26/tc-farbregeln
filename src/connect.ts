import * as WorkspaceAPI from "trimble-connect-workspace-api";
import type { WorkspaceAPI as WS, ModelSpec } from "trimble-connect-workspace-api";
import type { ColorRGBA, ModelIds, ModelInfo, ViewInfo, ViewerPort } from "./types";
import { chunk, log } from "./util";

type Handler = (data: unknown) => void;

/** Ereignisverteiler für Workspace-API-Ereignisse. */
export class Events {
  private handlers = new Map<string, Set<Handler>>();
  on(event: string, h: Handler): void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(h);
  }
  emit(event: string, data: unknown): void {
    this.handlers.get(event)?.forEach((h) => {
      try {
        h(data);
      } catch (e) {
        log.add(`Fehler in Ereignis ${event}: ${String(e)}`);
      }
    });
  }
}

export interface Connection {
  api: WS;
  events: Events;
  getToken(): Promise<string>;
}

/** Verbindet die Erweiterung mit Trimble Connect (läuft im iframe des 3D-Viewers). */
export async function connectToConnect(): Promise<Connection> {
  const events = new Events();
  let token: string | null = null;
  let tokenWaiters: ((t: string) => void)[] = [];

  const api = (await WorkspaceAPI.connect(
    window.parent,
    (event: string, args: unknown) => {
      const data = (args as { data?: unknown } | undefined)?.data;
      if (event === "extension.accessToken" && typeof data === "string" && looksLikeToken(data)) {
        token = data;
        tokenWaiters.forEach((w) => w(data));
        tokenWaiters = [];
      }
      events.emit(event, data);
    },
    30000,
  )) as WS;

  async function getToken(): Promise<string> {
    if (token) return token;
    const res = await api.extension.requestPermission("accesstoken");
    if (res === "denied") throw new Error("Zugriff verweigert: Bitte der Erweiterung den Zugriff erlauben.");
    if (looksLikeToken(res)) {
      token = res;
      return res;
    }
    // „pending“: Trimble Connect fragt den Nutzer; das Token kommt per Ereignis.
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Kein Zugriffstoken erhalten (Zeitüberschreitung).")), 120000);
      tokenWaiters.push((t) => {
        clearTimeout(timer);
        resolve(t);
      });
    });
  }

  return { api, events, getToken };
}

function looksLikeToken(s: unknown): s is string {
  return typeof s === "string" && s.length > 40 && s !== "pending" && s !== "denied" && s !== "granted";
}

/** ViewerPort auf Basis der Workspace API. */
export class WorkspaceViewer implements ViewerPort {
  constructor(private api: WS) {}

  async getLoadedModels(): Promise<ModelInfo[]> {
    const models: ModelSpec[] = await this.api.viewer.getModels("loaded");
    return models.map((m) => ({ id: m.id, name: m.name }));
  }

  async sampleGuids(count: number): Promise<string[]> {
    const all = await this.api.viewer.getObjects();
    const out: string[] = [];
    const perModel = Math.max(1, Math.ceil(count / Math.max(1, all.length)));
    for (const m of all) {
      const ids = m.objects.map((o) => o.id);
      const pick: number[] = [];
      for (let i = 0; i < perModel * 3 && i < ids.length; i++) pick.push(ids[Math.floor(Math.random() * ids.length)]);
      out.push(...(await this.runtimeToGuids(m.modelId, [...new Set(pick)])));
    }
    return [...new Set(out)].slice(0, count * 3);
  }

  async guidsToRuntime(modelId: string, guids: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const part of chunk(guids, 2000)) {
      const ids = await this.api.viewer.convertToObjectRuntimeIds(modelId, part);
      part.forEach((g, i) => {
        const id = ids?.[i];
        if (typeof id === "number" && id >= 0) map.set(g, id);
      });
    }
    return map;
  }

  async runtimeToGuids(modelId: string, ids: number[]): Promise<string[]> {
    if (!ids.length) return [];
    const guids = await this.api.viewer.convertToObjectIds(modelId, ids);
    return (guids ?? []).filter((g): g is string => typeof g === "string" && g.length > 0);
  }

  async setColor(target: ModelIds[] | "all", color: ColorRGBA | "reset"): Promise<void> {
    if (target === "all") {
      await this.api.viewer.setObjectState(undefined, { color });
      return;
    }
    const modelObjectIds = target
      .filter((t) => t.ids.length)
      .map((t) => ({ modelId: t.modelId, objectRuntimeIds: t.ids }));
    if (!modelObjectIds.length) return;
    // Ein Aufruf je Farbe mit allen Modellen: Farbänderungen werden gebündelt gesetzt.
    await this.api.viewer.setObjectState({ modelObjectIds }, { color });
  }

  async getSelection(): Promise<ModelIds[]> {
    const sel = await this.api.viewer.getSelection();
    return (sel ?? []).map((s) => ({ modelId: s.modelId, ids: s.objectRuntimeIds ?? [] }));
  }

  async getAllObjects(): Promise<ModelIds[]> {
    const all = await this.api.viewer.getObjects();
    return (all ?? []).map((m) => ({ modelId: m.modelId, ids: m.objects.map((o) => o.id) }));
  }

  async getPropertySets(modelId: string, ids: number[]) {
    const out: { id: number; sets: { name: string; props: Record<string, unknown> }[] }[] = [];
    for (const part of chunk(ids, 500)) {
      const res = await this.api.viewer.getObjectProperties(modelId, part);
      for (const o of res ?? []) {
        out.push({
          id: o.id,
          sets: (o.properties ?? []).map((ps) => ({
            name: ps.name ?? "",
            props: Object.fromEntries((ps.properties ?? []).map((p) => [p.name, p.value])),
          })),
        });
      }
    }
    return out;
  }

  async getViews(): Promise<ViewInfo[]> {
    const views = await this.api.view.getViews();
    return (views ?? [])
      .filter((v) => v.id)
      .map((v) => ({ id: v.id as string, name: v.name ?? "(ohne Namen)" }))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
  }

  async selectView(viewId: string): Promise<void> {
    await this.api.view.selectView(viewId);
  }
}
