import {capacityPlan, validateProgression} from "./capacity-progression.mjs";
import {capacityReview} from "./capacity-review.mjs";
import {colored, poolRows, validateAllocation, itemEcoColor} from "./eco-pools.mjs";
import {ask, esc} from "./actions.mjs";
import {requestResources} from "./resource-authority.mjs";
import {approvedPartyPlan} from "./approved-party-pools.mjs";
/* GM tools for the six-pool Eco system: dialogs to allocate pools and capacity, plus console
 * helpers on `game.ecoAgeResources` for reviewing and migrating a whole world. Every change is
 * made through requestResources() so it is validated and written by the active GM.
 */

/** Fields every resource request needs (these operations spend nothing). */
const base = {amount: 0, shots: 0, unitCost: 0, limit: 0};

/**
 * GM dialog to set all six pools' current and maximum values.
 *
 * @param {EcoActorDoc} actor - The actor to configure.
 * @returns {Promise<void>}
 */
export async function configureEcoPools(actor) {
  if (!game.user.isGM || actor?.type === "vehicle") return;
  const s = actor.system,
    enabled = colored(s),
    preset = approvedPartyPlan(game.actors).rows.find(
      r => r.id === actor.id && r.status === "ready" && !actor.isToken,
    ),
    rows = preset ? poolRows({ecoPools: preset.pools}) : poolRows(s);
  const result = await ask(
    actor.name + " · Six Eco pools",
    `<p>${enabled ? "Set independent current and maximum values." : "Allocate the existing " + s.eco.value + " Eco across colors; original maximum " + s.eco.max + " is a reference. The first allocation must preserve current Eco exactly."}</p>${preset ? "<p>Approved party allocation prefilled; review before applying.</p>" : ""}<p>Choose each maximum explicitly. Zero means the pool has no capacity. No color is automatically granted extra Eco.</p>` +
      rows
        .map(
          p =>
            `<div class="ea-row"><strong>${esc(p.label)} Eco</strong><label>Current <input name="${p.color}Value" type="number" min="0" step="1" required value="${p.value}"></label><label>Maximum <input name="${p.color}Max" type="number" min="0" step="1" required value="${p.max}"></label></div>`,
        )
        .join(""),
    "Apply",
  );
  if (!result) return;
  try {
    const pools = Object.fromEntries(
      rows.map(p => [
        p.color,
        {value: Number(result[p.color + "Value"]), max: Number(result[p.color + "Max"])},
      ]),
    );
    const submitted = Object.values(pools).reduce((sum, p) => sum + p.value, 0);
    if (!colored(actor.system) && submitted !== actor.system.eco.value)
      throw Error(
        `Entered current total ${submitted}; expected ${actor.system.eco.value}. Check the Current column (not Maximum).`,
      );
    validateAllocation(actor.system, pools);
    await requestResources(actor, {...base, type: "configurePools", pools});
    ui.notifications.info("Six Eco pools saved.");
  } catch (e) {
    ui.notifications.warn(e.message);
  }
}
/**
 * GM action: start a new narrative scene for the actor (clears the cluster count for this map).
 *
 * @param {EcoActorDoc} actor - The actor to reset.
 * @returns {Promise<void>}
 */
export async function resetClusterAllowance(actor) {
  if (!game.user.isGM) return;
  const sceneId = canvas?.scene?.id;
  if (!sceneId) return ui.notifications.warn("Open the campaign scene.");
  if (
    !(await ask(
      "Reset cluster allowance",
      "<p>Start a new narrative scene for this character on the current map? Resets only the three-cluster allowance.</p>",
      "Reset",
    ))
  )
    return;
  try {
    await requestResources(actor, {...base, type: "resetClusters", sceneId});
    ui.notifications.info("Cluster allowance reset.");
  } catch (e) {
    ui.notifications.warn(e.message);
  }
}

// A read-only migration overview: do not infer how much of each color belongs to anyone.
/**
 * A read-only overview of every actor's Eco setup.
 *
 * @returns {object[]} One row per eligible actor showing its pools and any unassigned Eco powers.
 */
export function resourceOverview() {
  const actors = [...game.actors].filter(
    a => a.type !== "vehicle" && !a.getFlag("eco-age-loot", "helper"),
  );
  const synthetic = [];
  for (const scene of game.scenes)
    for (const token of scene.tokens) {
      if (
        !token.actorLink &&
        !token.getFlag("eco-age-loot", "helper") &&
        token.actor?.type !== "vehicle" &&
        token.actor
      )
        synthetic.push(token.actor);
    }
  return [...actors, ...synthetic].map(a => ({
    name: a.name,
    uuid: a.uuid,
    configured: colored(a.system),
    legacy: colored(a.system) ? null : {value: a.system.eco.value, max: a.system.eco.max},
    pools: poolRows(a.system),
    unassigned: [...a.items]
      .filter(i => i.system.resource === "eco" && !itemEcoColor(i))
      .map(i => ({name: i.name, id: i.id, cost: i.system.cost})),
  }));
}
/**
 * GM-only: log what the approved-party migration would do, without changing anything.
 *
 * @returns {ReturnType<typeof import("./approved-party-pools.mjs").approvedPartyPlan>} The migration plan.
 * @throws {Error} If the user is not a GM.
 */
export function previewApprovedParty() {
  if (!game.user.isGM) throw Error("GM only.");
  const plan = approvedPartyPlan(game.actors);
  console.table(
    plan.rows.map(({name, expected, live, status, reason}) => ({
      name,
      expected: `${expected.value}/${expected.max}`,
      live: live ? `${live.value}/${live.max}` : "missing",
      status,
      reason,
    })),
  );
  console.table(plan.powers);
  return plan;
}
/**
 * GM-only: apply the approved party's Eco allocations. Safety steps: refuse if the preview is
 * blocked, ask for confirmation, re-check that nothing changed, and download a backup first.
 * Already-configured characters are skipped, so spent Eco is preserved.
 *
 * @returns {Promise<{cancelled: true} | {applied: string[], preview: object}>} The result.
 * @throws {Error} If the migration is blocked or the data changed.
 */
export async function applyApprovedParty() {
  if (!game.user.isGM) throw Error("GM only.");
  const before = previewApprovedParty();
  if (before.blocked)
    throw Error("Approved migration blocked; review preview. No changes applied.");
  if (
    !(await foundry.appv1.api.Dialog.confirm({
      title: "Apply approved Step 68 Eco allocations",
      content:
        "<p>Apply the approved five character allocations and three Yuri staff colors. Already configured characters are skipped, preserving spent Eco. Back up your campaign first.</p>",
      defaultYes: false,
    }))
  )
    return {cancelled: true};
  const plan = approvedPartyPlan(game.actors);
  if (plan.blocked || JSON.stringify(plan) !== JSON.stringify(before))
    throw Error("Live data changed; run preview again. No changes applied.");
  foundry.utils.saveDataToFile(
    JSON.stringify({actors: plan.rows.map(r => game.actors.get(r.id).toObject()), plan}, null, 2),
    "application/json",
    `eco-age-step68-pre-migration-${Date.now()}.json`,
  );
  const applied = [];
  try {
    // Yuri's actor ID is hard-coded: this one-off migration targets that specific world actor.
    const y = game.actors.get("WDzMMcmruvHXilkV");
    // Set staff metadata before activating Yuri's pools; no cost/damage edits.
    const pending = plan.powers.filter(p => p.status === "ready");
    if (pending.length) {
      await y.updateEmbeddedDocuments(
        "Item",
        pending.map(p => ({_id: p.id, "system.color": "light"})),
      );
      applied.push("Yuri staff colors");
    }
    for (const r of plan.rows.filter(r => r.status === "ready")) {
      const fresh = approvedPartyPlan(game.actors).rows.find(x => x.id === r.id);
      if (fresh.status !== "ready")
        throw Error(`${r.name}: changed during migration; review before continuing.`);
      await requestResources(game.actors.get(r.id), {
        ...base,
        type: "configurePools",
        pools: r.pools,
      });
      applied.push(r.name);
    }
  } catch (e) {
    console.error("Eco Age | Step68 migration stopped", applied, e);
    ui.notifications.error(
      "Migration stopped; check console and backup. Already completed changes were retained.",
    );
    throw e;
  }
  ui.notifications.info("Approved Eco allocations applied; already configured balances preserved.");
  return {applied, preview: previewApprovedParty()};
}
// Console helpers for the GM (e.g. `await game.ecoAgeResources.preview()`).
Hooks.once("ready", () => {
  if (!game.user.isGM) return;
  game.ecoAgeResources = {
    allocateCapacity: allocateProgression,
    reviewCapacity: () => {
      const rows = [...game.actors].filter(a => a.type === "character").map(capacityReview);
      console.table(
        rows.map(({name, level, legacyFormulaReference, allocatedTotal, status}) => ({
          name,
          level,
          legacyFormulaReference,
          allocatedMax: allocatedTotal.max,
          status,
        })),
      );
      return rows;
    },
    previewApprovedParty,
    applyApprovedParty,
    configure: configureEcoPools,
    resetScene: resetClusterAllowance,
    preview: () => {
      const result = resourceOverview();
      console.table(
        result.map(a => ({
          name: a.name,
          configured: a.configured,
          legacy: a.legacy?.value,
          unassigned: a.unassigned.map(i => i.name).join(", "),
        })),
      );
      return result;
    },
    exportReport: () => {
      const result = {
        step: 69,
        revision: "B",
        capacity: [...game.actors]
          .filter(a => a.type === "character")
          .map(a => ({name: a.name, uuid: a.uuid, ...capacityPlan(a)})),
        actors: resourceOverview(),
      };
      foundry.utils.saveDataToFile(
        JSON.stringify(result, null, 2),
        "application/json",
        `eco-age-step69-resources-${Date.now()}.json`,
      );
      return result;
    },
  };
});

/**
 * GM dialog to spend newly gained Eco capacity (after a level-up or trait change).
 *
 * @param {EcoActorDoc} actor - The character to allocate for.
 * @returns {Promise<void>}
 */
export async function allocateProgression(actor) {
  if (!game.user.isGM) return;
  const p = capacityPlan(actor);
  if (!p.ready || (p.configured && p.remaining <= 0)) return ui.notifications.info(p.status);
  const fields = p.rows
    .map(
      r =>
        `<div class="ea-row"><strong>${esc(r.label)} Eco</strong><label>Current ${p.configured ? r.value : `<input name="${r.color}Value" type="number" min="0" step="1" required value="0" ${r.eligible ? "" : "readonly"}>`}</label><label>Maximum <input name="${r.color}Max" type="number" min="${r.max}" step="1" required value="${r.max}" ${r.eligible ? "" : "readonly"}></label></div>`,
    )
    .join("");
  const result = await ask(
    actor.name + " · Eco capacity allocation",
    `<p>Calculated maximum: ${p.target}. ${p.configured ? `Allocate ${p.remaining} additional capacity. Current Eco will not change.` : `Distribute ${p.target} maximum and ${actor.system.eco.value} existing current Eco.`}</p><p>Dark and Light require established access. GM may use the separate manual configuration for explicitly approved exceptions.</p>` +
      fields,
    "Allocate",
  );
  if (!result) return;
  try {
    const pools = Object.fromEntries(
      p.rows.map(r => [
        r.color,
        {
          value: p.configured ? r.value : Number(result[r.color + "Value"]),
          max: Number(result[r.color + "Max"]),
        },
      ]),
    );
    validateProgression(actor, pools);
    await requestResources(actor, {...base, type: "progressPools", pools});
    ui.notifications.info("Eco capacity allocated.");
  } catch (e) {
    ui.notifications.warn(e.message);
  }
}
// Notify the active GM when an actual character budget changes; never silently write pools.
Hooks.on("updateActor", (actor, delta) => {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id || actor.type !== "character")
    return;
  const s = delta.system;
  if (
    !s ||
    ![
      "base",
      "race",
      "career",
      "level",
      "ecoBonus",
      "ecoOverride",
      "augment",
      "replaced",
      "humanCore",
      "humanSecondary",
    ].some(k => Object.hasOwn(s, k))
  )
    return;
  const p = capacityPlan(actor);
  if (p.ready && (!p.configured || p.remaining !== 0))
    ui.notifications.info(`${actor.name}: ${p.status}. Open the character sheet Eco section.`);
});
