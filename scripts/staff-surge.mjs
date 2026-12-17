/* Precursor Staff: Surge. Once per encounter it restores 1d6 Light Eco and gives +2 to the next
 * check. The roll and the usage count are handled by the GM authority (resource-authority.mjs);
 * this file only identifies the power and works out the recovery.
 */

/**
 * Surge is a specific named power, not a generic modifier.
 *
 * @param {EcoItemDoc} item - Any item.
 * @returns {boolean} True if it is the Surge power.
 */
export const isSurge = item => item?.type === "power" && item.name === "Precursor Staff: Surge";
/**
 * Is the +2 bonus from a Surge waiting to be used on the next check?
 *
 * @param {EcoActorDoc} actor - Any actor.
 * @returns {boolean} True if a +2 bonus is waiting.
 */
export const surgePending = actor => actor.getFlag("eco-age", "surgePending") === true;
/**
 * How much Eco a Surge roll restores (never past the maximum) and where to write the result.
 * Uses the Light pool when the actor has colored pools, otherwise the general pool.
 * Throws on invalid pool data or a roll outside 1-6.
 *
 * @param {EcoSystem} system - The actor's system data.
 * @param {number} rolled - The 1d6 result.
 * @returns {{restored: number, remaining: number, key: string}} Eco restored, the new pool value and its update path.
 * @throws {Error} If the pool data or roll is invalid.
 */
export function surgeRecovery(system, rolled) {
  const pool = system.ecoPoolsEnabled ? system.ecoPools?.light : system.eco;
  if (
    !pool ||
    !Number.isSafeInteger(pool.value) ||
    !Number.isSafeInteger(pool.max) ||
    pool.value < 0 ||
    pool.max < pool.value ||
    !Number.isSafeInteger(rolled) ||
    rolled < 1 ||
    rolled > 6
  )
    throw Error("Invalid Surge recovery data.");
  if (system.ecoPoolsEnabled && pool.max === 0)
    throw Error("Surge requires an allocated Light Eco pool.");
  const restored = Math.min(rolled, pool.max - pool.value);
  return {
    restored,
    remaining: pool.value + restored,
    key: system.ecoPoolsEnabled ? "system.ecoPools.light.value" : "system.eco.value",
  };
}
