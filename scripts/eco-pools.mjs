/* Personal Eco pools.
 * An actor either has ONE general pool (`system.eco`, the legacy layout) or, once a GM allocates
 * them, six independent colored pools (`system.ecoPools`, flagged by ecoPoolsEnabled). Moving
 * from one to the other never invents Eco: an old balance is never copied into six colors.
 */

/** The six Eco colors, in display order. */
export const ECO_COLORS = Object.freeze(["red", "blue", "green", "yellow", "dark", "light"]);
/**
 * "red" -> "Red"; no color -> "Unassigned".
 *
 * @param {string | null} c - A color, or nullish.
 * @returns {string} The capitalised color, or "Unassigned".
 */
export const ecoLabel = c => (c ? c[0].toUpperCase() + c.slice(1) : "Unassigned");
/**
 * Normalise "Red Eco" / " red " to "red"; null if it is not one of the six colors.
 *
 * @param {unknown} v - Text such as "Red Eco" or " red ".
 * @returns {EcoColor | null} The color, or null if it is not one of the six.
 */
export const ecoColor = v => {
  const c = String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/ eco$/, "");
  return ECO_COLORS.includes(c) ? c : null;
};
/**
 * Has this actor been switched to the six colored pools?
 *
 * @param {EcoSystem} s - An actor's system data.
 * @returns {boolean} True if the actor uses the six colored pools.
 */
export const colored = s => s?.ecoPoolsEnabled === true;
/**
 * One {color, label, value, max} row per color (zeros when the pools do not exist).
 *
 * @param {EcoSystem} s - An actor's system data.
 * @returns {EcoPoolRow[]} One row per color.
 */
export const poolRows = s =>
  ECO_COLORS.map(color => ({
    color,
    label: ecoLabel(color),
    value: Number(s?.ecoPools?.[color]?.value ?? 0),
    max: Number(s?.ecoPools?.[color]?.max ?? 0),
  }));
/**
 * Sum of current and maximum Eco across all six colored pools.
 *
 * @param {EcoSystem | {ecoPools: EcoPools}} s - Data holding the six pools.
 * @returns {EcoPool} The summed value and maximum.
 */
export const totalPools = s =>
  poolRows(s).reduce((a, p) => ({value: a.value + p.value, max: a.max + p.max}), {
    value: 0,
    max: 0,
  });
/**
 * A non-negative whole number.
 *
 * @param {number} n - A number.
 * @returns {boolean} True for a non-negative whole number.
 */
const valid = n => Number.isSafeInteger(n) && n >= 0;
/**
 * Check a proposed six-pool allocation and return it in clean form (throws if invalid).
 * The first allocation must account for exactly the existing Eco balance: nothing is created
 * or lost during migration.
 *
 * @param {EcoSystem} s - The actor's system data.
 * @param {EcoPools} pools - The proposed allocation.
 * @returns {EcoPools} The cleaned allocation.
 * @throws {Error} If the allocation is invalid.
 */
export function validateAllocation(s, pools) {
  if (!pools || Object.keys(pools).length !== 6) throw Error("All six Eco pools are required.");
  const out = {};
  for (const c of ECO_COLORS) {
    const p = pools[c];
    if (!p || !valid(p.value) || !valid(p.max) || p.value > p.max)
      throw Error("Invalid " + ecoLabel(c) + " Eco allocation.");
    out[c] = {value: p.value, max: p.max};
  }
  const total = totalPools({ecoPools: out});
  if (!valid(total.value) || !valid(total.max)) throw Error("Invalid total Eco.");
  if (!colored(s) && total.value !== Number(s.eco.value))
    throw Error(
      "Allocate exactly the existing Eco balance; no current Eco is created or lost during migration.",
    );
  return out;
}
/**
 * The Eco color an item draws on: its explicit color, else its required affinity, else the
 * color in its name ("Red Eco ..."). Null when none apply or the first two disagree.
 *
 * @param {EcoItemDoc} item - Any item.
 * @returns {EcoColor | null} The Eco color it draws on, or null.
 */
export function itemEcoColor(item) {
  if (item?.system?.resource !== "eco") return null;
  const s = item.system,
    explicit = ecoColor(s.color),
    affinity = ecoColor(s.requireAffinity);
  if (explicit && affinity && explicit !== affinity) return null;
  const name = /^(Red|Blue|Green|Yellow|Dark|Light) Eco(?:\b|$)/i.exec(item.name ?? "");
  return explicit ?? affinity ?? (name ? ecoColor(name[1]) : null);
}
/**
 * Path (relative to `system`) of the pool an item spends from: the general pool for legacy
 * actors, the item's colored pool otherwise, or null if its color is ambiguous.
 *
 * @param {EcoSystem} s - The actor's system data.
 * @param {EcoItemDoc} item - The item being used.
 * @returns {string | null} The pool path relative to `system`, or null if ambiguous.
 */
export function ecoKey(s, item) {
  if (!colored(s)) return "eco.value";
  const c = itemEcoColor(item);
  return c ? `ecoPools.${c}.value` : null;
}
/**
 * The pool object an item spends from (same rule as ecoKey), or null.
 *
 * @param {EcoSystem} s - The actor's system data.
 * @param {EcoItemDoc} item - The item being used.
 * @returns {EcoPool | null} The pool it spends from, or null.
 */
export function itemPool(s, item) {
  if (!colored(s)) return s.eco;
  const c = itemEcoColor(item);
  return c ? s.ecoPools[c] : null;
}
/**
 * Actor updates for a rest across colored pools: full restores everything, short restores half of each maximum.
 *
 * @param {EcoSystem} s - The actor's system data.
 * @param {"short" | "full"} kind - Which rest is taken.
 * @returns {Record<string, number>} Dotted-path updates for each pool.
 */
export function coloredRest(s, kind) {
  const updates = {};
  for (const p of poolRows(s))
    updates[`system.ecoPools.${p.color}.value`] =
      kind === "full" ? p.max : Math.min(p.max, p.value + Math.floor(p.max / 2));
  return updates;
}
