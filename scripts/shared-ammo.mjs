// Canonical Jak II / Jak 3 color-linked Morph Gun ammunition reserves.
// A pool is held in synchronized owned weapon items, not in client socket claims.
// Existing unsynchronized item values are reconciled conservatively (lowest stock).
export const MORPH_AMMO = Object.freeze({
  red: Object.freeze({base: 50, upgraded: 100}),
  yellow: Object.freeze({base: 100, upgraded: 200}),
  blue: Object.freeze({base: 100, upgraded: 200}),
  dark: Object.freeze({base: 5, upgraded: 10}),
});
/**
 * Lowercase and trim a value for loose comparison.
 *
 * @param {unknown} v - Any value.
 * @returns {string} Lowercase, trimmed text.
 */
const normal = v =>
  String(v ?? "")
    .toLowerCase()
    .trim();
/**
 * Which Morph Gun ammunition color a weapon uses, if it is a Morph Gun.
 *
 * @param {EcoItemDoc} item - Any item.
 * @returns {string | null} The Morph Gun color (red, yellow, blue, dark), or null.
 */
export function morphColor(item) {
  if (
    item?.type !== "weapon" ||
    item?.system?.platform !== "morph" ||
    item.system.resource !== "stock" ||
    item.system.mechanic === "superNova"
  )
    return null;
  const s = normal(item.system.color);
  if (Object.hasOwn(MORPH_AMMO, s)) return s;
  // Some older approved compendium entries store the Eco color only in the name.
  const name = normal(item.name);
  if (/scatter gun|wave concussor|plasmite rpg/.test(name)) return "red";
  if (/blaster|beam reflexor|gyro burster/.test(name)) return "yellow";
  if (/vulcan fury|arc wielder|needle lazer/.test(name)) return "blue";
  if (/peace maker|mass inverter/.test(name)) return "dark";
  return null;
}
/**
 * The shared charge pool that all weapons of one Morph Gun color draw from.
 *
 * @param {EcoActorDoc} actor - The owning actor.
 * @param {EcoItemDoc} item - A Morph Gun weapon.
 * @returns {{color: string, members: EcoItemDoc[], stock: number, base: number, upgraded: number} | null} The shared pool, or null if the item has none.
 * @throws {Error} If a member's stock is invalid.
 */
export function morphPool(actor, item) {
  const color = morphColor(item);
  if (!color) return null;
  const members = Array.from(actor?.items ?? []).filter(i => morphColor(i) === color);
  if (!members.some(i => i.id === item.id)) return null;
  const stocks = members.map(i => Number(i.system.stock));
  if (stocks.some(v => !Number.isSafeInteger(v) || v < 0))
    throw Error("Invalid Morph Gun reserve.");
  return {color, members, stock: Math.min(...stocks), ...MORPH_AMMO[color]};
}
/**
 * The rounds or charges currently loaded in a weapon.
 *
 * @param {EcoActorDoc} actor - The owning actor.
 * @param {EcoItemDoc} item - A weapon.
 * @returns {number} The loaded stock (the pool's lowest value for Morph Guns).
 */
export function stockFor(actor, item) {
  return morphPool(actor, item)?.stock ?? Number(item?.system?.stock);
}
/**
 * Item updates that set every weapon in a Morph Gun pool to the same stock.
 *
 * @param {{members: EcoItemDoc[]}} pool - A Morph Gun pool.
 * @param {number} value - The stock to set.
 * @returns {{_id: string, "system.stock": number}[]} Item updates for every member.
 */
export function stockWrites(pool, value) {
  return pool.members.map(i => ({_id: i.id, "system.stock": value}));
}
/**
 * How many rounds / charges a weapon can hold. Morph Gun modes share one pool, so the limit is
 * the smallest capacity among the weapons that make up that pool.
 *
 * @param {EcoActorDoc} actor - The owning actor.
 * @param {EcoItemDoc} item - A weapon.
 * @returns {number} The number of rounds or charges it can hold.
 */
export function loadedCapacity(actor, item) {
  const pool = morphPool(actor, item);
  return pool
    ? Math.min(...pool.members.map(i => Number(i.system.capacity)))
    : Number(item.system.capacity);
}
