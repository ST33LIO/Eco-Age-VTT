/* The party's approved six-color Eco allocations (Step 68), kept as a one-off migration snapshot.
 * approvedPartyPlan() compares them with the live world and reports what is safe to apply.
 */
import {ECO_COLORS, colored, totalPools, validateAllocation, ecoColor} from "./eco-pools.mjs";

/** [actor ID, exact name, [value, max] for each color in ECO_COLORS order]. */
const definitions = [
  [
    "uAn68AtEMkNcnadC",
    "Astra",
    [
      [2, 3],
      [1, 2],
      [3, 4],
      [2, 3],
      [0, 0],
      [0, 0],
    ],
  ],
  [
    "3fBOWk3HTU867WNW",
    "CERØ",
    [
      [4, 4],
      [3, 3],
      [3, 3],
      [4, 4],
      [0, 0],
      [0, 0],
    ],
  ],
  [
    "LVwaBmGxbBrLhJa2",
    "Cannix-786",
    [
      [3, 3],
      [4, 4],
      [2, 2],
      [3, 3],
      [0, 0],
      [0, 0],
    ],
  ],
  [
    "WDzMMcmruvHXilkV",
    "Captain Yuri Blacktail",
    [
      [3, 3],
      [2, 2],
      [2, 2],
      [3, 3],
      [0, 0],
      [12, 12],
    ],
  ],
  [
    "QY3NsBXRu0D2Stw1",
    "Felduviing",
    [
      [3, 3],
      [2, 2],
      [2, 2],
      [0, 0],
      [5, 5],
      [0, 0],
    ],
  ],
];
/** Yuri's Precursor Staff powers that must be tagged as Light Eco: [item ID, name, Eco cost]. */
const staff = [
  ["eco0000000000003", "Precursor Staff: Bolt", 1],
  ["eco0000000000004", "Precursor Staff: Wrath", 5],
  ["eco0000000000005", "Precursor Staff: Ward", 2],
];
/**
 * Check each approved actor and staff power against the live world. A row is "ready" (safe to
 * apply), "already-configured" (skip, balances are preserved) or "blocked" (something differs
 * from the approved snapshot, so a person must review). `blocked` is true if anything is.
 *
 * @param {Collection<EcoActorDoc>} actors - The world's actors (`game.actors`).
 * @returns {{rows: object[], powers: object[], blocked: boolean}} Each approved actor and staff power with its status.
 */
export function approvedPartyPlan(actors) {
  const rows = definitions.map(([id, name, pairs]) => {
    const a = actors.get(id),
      pools = Object.fromEntries(
        ECO_COLORS.map((c, i) => [c, {value: pairs[i][0], max: pairs[i][1]}]),
      ),
      expected = totalPools({ecoPools: pools});
    let status = "ready",
      reason = "";
    if (!a || a.name !== name || a.type !== "character") {
      status = "blocked";
      reason = "Exact world character missing or identity changed.";
    } else if (colored(a.system)) {
      status = ECO_COLORS.every(c => a.system.ecoPools?.[c]?.max === pools[c].max)
        ? "already-configured"
        : "blocked";
      reason =
        status === "blocked"
          ? "Existing configured maxima differ; manual review required."
          : "Preserve live balances.";
    } else if (a.system.eco?.value !== expected.value || a.system.eco?.max !== expected.max) {
      status = "blocked";
      reason = "Live legacy balance or maximum differs from approved snapshot.";
    } else {
      try {
        validateAllocation(a.system, pools);
      } catch (e) {
        status = "blocked";
        reason = e.message;
      }
    }
    return {
      id,
      name,
      pools,
      expected,
      status,
      reason,
      live: a ? {value: a.system.eco?.value, max: a.system.eco?.max} : null,
    };
  });
  const y = actors.get(definitions[3][0]);
  const powers = staff.map(([id, name, cost]) => {
    const i = y?.items.get(id);
    let status = "ready",
      reason = "";
    if (!i || i.name !== name || i.system.resource !== "eco" || Number(i.system.cost) !== cost) {
      status = "blocked";
      reason = "Owned ability identity, resource or cost differs.";
    } else if (
      (i.system.requireAffinity &&
        !["light", "light eco"].includes(String(i.system.requireAffinity).trim().toLowerCase())) ||
      (String(i.system.color ?? "").trim() && ecoColor(i.system.color) !== "light")
    ) {
      status = "blocked";
      reason = "Existing color or affinity conflicts; do not overwrite.";
    } else if (ecoColor(i.system.color) === "light") status = "already-configured";
    return {id, name, cost, status, reason};
  });
  return {rows, powers, blocked: [...rows, ...powers].some(x => x.status === "blocked")};
}
