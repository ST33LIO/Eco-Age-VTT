/* Eco clusters and crystals: gear items that restore or fuel Eco. Only the exact approved item
 * names below are recognised; rare encased relics and ammunition are not consumables.
 *   - Clusters restore up to 1 (small) or 2 (large) Eco to the matching colored pool, at most
 *     three per character per scene.
 *   - Crystals pay (once) for one compatible power costing 1-4 Eco instead of the personal pool.
 */
import {colored, itemEcoColor, ecoLabel, ECO_COLORS} from "./eco-pools.mjs";
const COLORS = ["Red", "Blue", "Green", "Yellow", "Dark", "Light"];
const definitions = new Map(
  COLORS.flatMap(color => [
    [`${color} Eco Cluster — Small`, {kind: "cluster", color: color.toLowerCase(), amount: 1}],
    [`${color} Eco Cluster — Large`, {kind: "cluster", color: color.toLowerCase(), amount: 2}],
    [`${color} Eco Crystal`, {kind: "crystal", color: color.toLowerCase(), amount: 4}],
  ]),
);
/** Maximum clusters one character may use per scene. */
export const clusterLimit = 3;
/**
 * The consumable definition ({kind, color, amount}) for a gear item, or null.
 *
 * @param {EcoItemDoc} item - Any item.
 * @returns {{kind: "cluster" | "crystal", color: string, amount: number} | null} Its consumable definition, or null.
 */
export function ecoConsumable(item) {
  return item?.type === "gear" ? (definitions.get(item.name) ?? null) : null;
}
/**
 * Rules text shown for a consumable on the sheet.
 *
 * @param {EcoItemDoc} item - Any item.
 * @returns {string} The rules text, or "" if it is not a consumable.
 */
export function consumableDescription(item) {
  const d = ecoConsumable(item);
  if (!d) return "";
  return d.kind === "cluster"
    ? `Restore up to ${d.amount} ${ecoLabel(d.color)} Eco. Maximum three clusters per character per scene, across all colors and sizes.`
    : `Consume to fuel one compatible ${d.color} Eco power costing 1–4 Eco; does not restore a personal Eco pool.`;
}
/**
 * The Eco color of a power item (null for anything else).
 *
 * @param {EcoItemDoc} item - Any item.
 * @returns {EcoColor | null} The power's Eco color, or null.
 */
export function powerColor(item) {
  return item?.type === "power" ? itemEcoColor(item) : null;
}
/**
 * Can this crystal fuel this power? Same color, 1-4 Eco, a single shot, and at least one left.
 *
 * @param {EcoItemDoc} power - The power (or an object shaped like one) being fuelled.
 * @param {EcoItemDoc} crystal - The crystal item.
 * @param {number} cost - The Eco cost to pay.
 * @param {number} [shots] - Shots in this use (must be 1).
 * @returns {boolean} True if the crystal can pay for the use.
 */
export function crystalCompatible(power, crystal, cost, shots = 1) {
  const d = ecoConsumable(crystal);
  return (
    d?.kind === "crystal" &&
    powerColor(power) === d.color &&
    Number.isSafeInteger(cost) &&
    cost >= 1 &&
    cost <= 4 &&
    shots === 1 &&
    Number.isSafeInteger(Number(crystal.system?.quantity)) &&
    Number(crystal.system.quantity) > 0
  );
}
/**
 * Pure calculation for using a cluster: given the pool, how many were used this scene and the
 * cluster size, return the new value, new count and amount restored (throws if not allowed).
 *
 * @param {{value: number, max: number, count: number, amount: number}} state - The pool's value and maximum, clusters used this scene, and the cluster's size.
 * @returns {{value: number, count: number, restored: number}} The new pool value, new count and Eco restored.
 * @throws {Error} If the cluster cannot be used.
 */
export function clusterPlan({value, max, count, amount}) {
  if (
    ![value, max, count, amount].every(Number.isSafeInteger) ||
    value < 0 ||
    max < 0 ||
    value > max ||
    count < 0 ||
    ![1, 2].includes(amount)
  )
    throw Error("Invalid Eco pool or scene counter.");
  if (count >= clusterLimit)
    throw Error("Three Eco Clusters already used by this character in this scene.");
  if (value === max) throw Error("Eco is already full; cluster was not consumed.");
  const restored = Math.min(amount, max - value);
  return {value: value + restored, count: count + 1, restored};
}
/**
 * Validate that clusters may be used in `sceneId` by this actor and user; returns the scene.
 *
 * @param {EcoActorDoc} actor - The actor using the cluster.
 * @param {User} user - The user making the request.
 * @param {string} sceneId - The scene ID.
 * @returns {Scene} The scene.
 * @throws {Error} If clusters cannot be used there.
 */
export function sceneForActor(actor, user, sceneId) {
  const scene = game.scenes?.get(sceneId);
  if (!scene) throw Error("A valid campaign scene is required.");
  if (actor.token) {
    if (actor.token.parent?.id !== sceneId) throw Error("Character token is on a different scene.");
  } else if (
    !Array.from(scene.tokens ?? []).some(
      t => t.actorLink && t.actorId === actor.id && !t.getFlag?.("eco-age-loot", "helper"),
    )
  )
    throw Error("Character must have a linked token in this scene.");
  if (!user.isGM && user.viewedScene !== sceneId)
    throw Error("Use clusters in your currently viewed scene.");
  return scene;
}
/** Actor flag path holding {sceneId: clusters used} counters. */
export const counterPath = "flags.eco-age.clusterSceneUses";
/**
 * How many clusters the actor has used in a scene.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {string} sceneId - The scene ID.
 * @returns {number} Clusters used in that scene.
 */
export function clusterCount(actor, sceneId) {
  return Number(actor.getFlag("eco-age", "clusterSceneUses")?.[sceneId] ?? 0);
}
/**
 * clusterPlan() for a real actor; throws if its colored pools are not set up.
 *
 * @param {EcoActorDoc} actor - The actor using the cluster.
 * @param {string} sceneId - The scene ID.
 * @param {{kind: string, color: string, amount: number}} d - The cluster's definition.
 * @returns {{value: number, count: number, restored: number}} The plan from clusterPlan().
 * @throws {Error} If it cannot be used.
 */
export function planActorCluster(actor, sceneId, d) {
  if (!colored(actor.system)) throw Error("Ask the GM to configure the six Eco pools first.");
  if (!ECO_COLORS.includes(d.color)) throw Error("Invalid Eco color.");
  const pool = actor.system.ecoPools[d.color];
  return clusterPlan({
    value: Number(pool.value),
    max: Number(pool.max),
    count: clusterCount(actor, sceneId),
    amount: d.amount,
  });
}
/**
 * Add a cluster's Eco to the actor's pool and bump the scene counter in one update.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {string} sceneId - The scene ID.
 * @param {{kind: string, color: string, amount: number}} d - The cluster's definition.
 * @returns {Promise<{value: number, count: number, restored: number, color: string}>} What was applied.
 */
export async function applyCluster(actor, sceneId, d) {
  if (actor.type === "vehicle" || actor.getFlag("eco-age-loot", "helper"))
    throw Error("Only characters and NPCs collect personal Eco.");
  const result = planActorCluster(actor, sceneId, d);
  await actor.update({
    [`system.ecoPools.${d.color}.value`]: result.value,
    [`${counterPath}.${sceneId}`]: result.count,
  });
  return {...result, color: d.color};
}
