import {derive} from "./rules.mjs";
import {colored, poolRows, totalPools, validateAllocation, ecoColor} from "./eco-pools.mjs";
// Approved Step 69B: one shared budget, explicitly assigned to independent pools.
// Existing special access is preserved; new access requires an explicit affinity or an established dark race/class.

/**
 * Compare the Eco budget the rules give the actor (derive().eco) with what is allocated across
 * its colored pools. Returns the target, what is left to allocate, per-color rows (with whether
 * the actor may put Eco in that color), and a status message for the sheet.
 *
 * @param {EcoActorDoc} actor - A character.
 * @returns {{configured: boolean, target: number, allocated: EcoPool, remaining: number, rows: (EcoPoolRow & {eligible: boolean})[], ready: boolean, status: string}} The budget and what is left to allocate.
 */
export function capacityPlan(actor) {
  const s = actor.system,
    configured = colored(s),
    target = derive(s, Array.from(actor.items ?? []), actor.type).eco;
  const allocated = totalPools(s),
    remaining = target - (configured ? allocated.max : 0);
  const ready = actor.type === "character" && Boolean(s.race && s.career);
  const rows = poolRows(s).map(p => ({
    ...p,
    eligible:
      !["dark", "light"].includes(p.color) ||
      p.max > 0 ||
      ecoColor(s.affinity) === p.color ||
      (p.color === "dark" && (s.race === "Metal Head" || s.career === "Brood Warden")),
  }));
  return {
    configured,
    target,
    allocated,
    remaining,
    rows,
    ready,
    status: !ready
      ? "Complete race and class first"
      : !configured
        ? "Initial allocation required"
        : remaining > 0
          ? "Allocate new capacity"
          : remaining < 0
            ? "GM review required: capacity decreased"
            : "Balanced",
  };
}
/**
 * Validate a level-up allocation (throws if invalid) and return the clean pools. The new total
 * must equal the budget, restricted colors need approved access, and existing current Eco and
 * maximums must be kept or grown, never reduced.
 *
 * @param {EcoActorDoc} actor - The character.
 * @param {EcoPools} pools - The proposed allocation.
 * @returns {EcoPools} The cleaned allocation.
 * @throws {Error} If it is invalid.
 */
export function validateProgression(actor, pools) {
  const s = actor.system,
    p = capacityPlan(actor);
  if (!p.ready) throw Error("Complete race and class on a character first.");
  if (p.configured && p.remaining <= 0)
    throw Error("No additional capacity available. Decreases require explicit GM review.");
  const out = validateAllocation(s, pools),
    total = totalPools({ecoPools: out});
  if (total.max !== p.target) throw Error(`Allocate exactly ${p.target} maximum Eco in total.`);
  for (const r of p.rows) {
    const v = out[r.color];
    if (!r.eligible && v.max > r.max) throw Error(`${r.label} Eco requires approved access.`);
    if (p.configured && (v.value !== r.value || v.max < r.max))
      throw Error("Existing current Eco and maximum allocations must be preserved during growth.");
  }
  return out;
}
