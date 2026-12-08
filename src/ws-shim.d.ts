// Das npm-Paket exportiert `connect` zur Laufzeit, die Typdefinitionen (0.3.40) deklarieren es
// aber nur in lib/publicAPI.d.ts, das nicht über den Paket-Einstieg re-exportiert wird.
import "trimble-connect-workspace-api";
declare module "trimble-connect-workspace-api" {
  export function connect(
    target: Window | HTMLIFrameElement,
    onEvent?: (event: string, data: unknown) => void,
    timeout?: number,
  ): Promise<unknown>;
}
