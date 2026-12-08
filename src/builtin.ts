import type { BuiltinRuleSpec, PsetDefinition, Rule, RuleSet } from "./types";
import { VIEWER_LIB } from "./types";

/**
 * Fest eingebaute Farbregel (Vorgabe Friedrich, 08.12.2026):
 * Eigenschaftssatz „WPK“, Eigenschaft „Status“:
 *   „i.O.“   → grün
 *   „n.i.O.“ → rot
 * Verglichen wird auf Gleichheit, wobei Groß-/Kleinschreibung, Punkte und Leerzeichen ignoriert werden
 * („i.O“, „i.O.“, „IO“ → io; „n.i.O“ → nio). Kein „enthält“, da „n.i.O.“ den Text „i.O.“ enthält.
 */
export const BUILTIN_ID = "builtin-wpk-status";
export const BUILTIN_NAME = "WPK-Status (fest eingebaut)";

export const BUILTIN_SPECS: BuiltinRuleSpec[] = [
  { defName: "WPK", prop: "Status", condition: "equals", value: "i.O.", loose: true, color: "#1e9e4a", transparency: 0 },
  { defName: "WPK", prop: "Status", condition: "equals", value: "n.i.O.", loose: true, color: "#d62f2f", transparency: 0 },
];

const norm = (s: string) => s.trim().toLowerCase();

/** Löst die fest eingebauten Regeln gegen die im Projekt gefundenen Definitionen auf. */
export function buildBuiltinRuleSet(defs: PsetDefinition[], libNames: Map<string, string>): RuleSet {
  const rules: Rule[] = [];
  BUILTIN_SPECS.forEach((spec, i) => {
    const found = defs.filter((d) => norm(d.name) === norm(spec.defName));
    if (!found.length) {
      // Eigenschaftssatz nicht im Property Set Service gefunden → Werte direkt aus den Objekteigenschaften im Viewer lesen.
      rules.push({
        id: `${BUILTIN_ID}-${i}-viewer`,
        libId: VIEWER_LIB,
        libName: "Objekteigenschaften (Viewer)",
        defId: spec.defName,
        defName: spec.defName,
        prop: spec.prop,
        condition: spec.condition,
        value: spec.value,
        loose: spec.loose,
        color: spec.color,
        transparency: spec.transparency,
      });
      return;
    }
    for (const d of found) {
      const prop =
        d.props.find((p) => norm(p.key) === norm(spec.prop)) ?? d.props.find((p) => norm(p.label) === norm(spec.prop));
      rules.push({
        id: `${BUILTIN_ID}-${i}-${d.libId}-${d.id}`,
        libId: d.libId,
        libName: libNames.get(d.libId),
        defId: d.id,
        defName: d.name,
        prop: prop?.key ?? spec.prop,
        condition: spec.condition,
        value: spec.value,
        loose: spec.loose,
        color: spec.color,
        transparency: spec.transparency,
      });
    }
  });
  return { id: BUILTIN_ID, name: BUILTIN_NAME, rules, others: "unchanged", builtin: true };
}
