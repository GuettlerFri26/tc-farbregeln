declare const __APP_VERSION__: string;
/** Build-Version (Commit bzw. Zeitstempel), zur Kontrolle im Panel angezeigt. */
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function hexToRgba(hex: string, transparency: number): { r: number; g: number; b: number; a: number } {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  const [r, g, b] = m ? [1, 2, 3].map((i) => parseInt(m[i], 16)) : [128, 128, 128];
  const t = Math.min(100, Math.max(0, transparency));
  return { r, g, b, a: Math.round(255 * (1 - t / 100)) };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function debounce<T extends (...a: never[]) => void>(fn: T, ms: number): T {
  let t: ReturnType<typeof setTimeout> | undefined;
  return ((...args: never[]) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  }) as T;
}

/** Zerlegt ein Array in Stücke fester Größe. */
export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Liest die IFC-GUID aus einem Pset-Link. Unterstützt „frn:entity:GUID“ (auch URL-kodiert)
 * sowie zusammengesetzte FRNs, bei denen das letzte Segment „frn:entity:GUID“ ist.
 */
export function guidFromLink(link: string): string | null {
  let s = link;
  try {
    s = decodeURIComponent(link);
  } catch {
    /* Link war nicht kodiert */
  }
  const m = /frn:entity:([^/]+)$/.exec(s);
  return m ? m[1] : null;
}

/** Protokoll für die Diagnose-Anzeige. */
export const log = {
  lines: [] as string[],
  listeners: new Set<() => void>(),
  add(msg: string) {
    const t = new Date().toLocaleTimeString("de-DE");
    this.lines.push(`${t}  ${msg}`);
    if (this.lines.length > 200) this.lines.shift();
    console.info("[Farbregeln]", msg);
    this.listeners.forEach((l) => l());
  },
};
