/* Compatibility repair for the Surge power. Older copies of "Precursor Staff: Surge" were saved
 * with different resource / cost / limit settings than the rules now require. The active GM fixes
 * them as they appear (and once on load), so the Surge check in resource-authority.mjs can
 * trust its configuration.
 */
import {isSurge} from "./staff-surge.mjs";
import {withResourceLock} from "./resource-authority.mjs";

// Exactly the five configuration fields verified in live QA. Never reset used,
// grant items, write actor pools, edit packs, or replace an embedded Item.
const required = Object.freeze({
  resource: "none",
  cost: 0,
  limit: 1,
  period: "encounter",
  shots: 1,
});
/**
 * The item updates (if any) that bring a Surge power to the required configuration.
 *
 * @param {EcoItemDoc} item - An item.
 * @returns {Record<string, any>} Dotted-path updates (empty if none are needed).
 */
export function surgeConfigurationPatch(item) {
  if (!isSurge(item)) return {};
  return Object.fromEntries(
    Object.entries(required)
      .filter(([k, v]) => item.system[k] !== v)
      .map(([k, v]) => ["system." + k, v]),
  );
}
/**
 * Is this client the active GM?
 *
 * @returns {boolean} True if this client is the active GM.
 */
const activeGM = () => game.user?.isGM && game.users.activeGM?.id === game.user.id;
/**
 * Only real, non-vehicle, non-helper actors are repaired.
 *
 * @param {EcoActorDoc} a - Any actor.
 * @returns {boolean} True if the actor should be repaired.
 */
const eligible = a =>
  a?.documentName === "Actor" &&
  !a.pack &&
  a.type !== "vehicle" &&
  !a.getFlag?.("eco-age-loot", "helper");
/**
 * World actors plus the synthetic actors of unlinked tokens, each once.
 *
 * @returns {EcoActorDoc[]} Every eligible actor.
 */
function allActors() {
  const map = new Map();
  for (const a of game.actors ?? []) if (eligible(a)) map.set(a.uuid, a);
  for (const scene of game.scenes ?? [])
    for (const token of scene.tokens ?? []) {
      const a = token.actor;
      if (!token.actorLink && eligible(a)) map.set(a.uuid, a);
    }
  return [...map.values()];
}
/**
 * List the Surge items that would change, without changing anything.
 *
 * @param {EcoActorDoc[]} [actors] - The actors to check (defaults to all).
 * @returns {{actor: string, actorUuid: string, itemId: string, used: number, changes: Record<string, any>}[]} One row per Surge item.
 */
export function previewSurgeMigration(actors = allActors()) {
  return actors.filter(eligible).flatMap(a =>
    Array.from(a.items)
      .filter(isSurge)
      .map(i => ({
        actor: a.name,
        actorUuid: a.uuid,
        itemId: i.id,
        used: i.system.used,
        changes: surgeConfigurationPatch(i),
      })),
  );
}
/**
 * Repair one actor's Surge items (queued behind that actor's other resource operations).
 *
 * @param {EcoActorDoc} actor - The actor to repair.
 * @returns {Promise<object[]>} The rows that were changed.
 */
export async function migrateSurgeActor(actor) {
  if (!activeGM() || !eligible(actor)) return [];
  return withResourceLock(actor.uuid, async () => {
    const plan = previewSurgeMigration([actor]).filter(r => Object.keys(r.changes).length);
    if (plan.length)
      await actor.updateEmbeddedDocuments(
        "Item",
        plan.map(r => ({_id: r.itemId, ...r.changes})),
      );
    return plan;
  });
}
/**
 * Repair every actor; returns what was repaired and any errors.
 *
 * @returns {Promise<{repaired: object[], errors: {actor: string, uuid: string, error: string}[]}>} What was repaired and any failures.
 * @throws {Error} If this client is not the active GM.
 */
export async function migrateOwnedSurge() {
  if (!activeGM()) throw Error("Only the active GM may migrate existing owned Surge powers.");
  const repaired = [],
    errors = [];
  for (const a of allActors())
    try {
      repaired.push(...(await migrateSurgeActor(a)));
    } catch (e) {
      errors.push({actor: a.name, uuid: a.uuid, error: String(e.message ?? e)});
    }
  const report = {repaired, errors};
  if (repaired.length || errors.length)
    console.info("Eco Age | Surge compatibility migration", report);
  if (errors.length)
    ui.notifications.error(
      "Eco Age: some Surge powers could not be migrated. Review the GM console before using them.",
    );
  return report;
}
/**
 * Hook up the automatic repairs, and `game.ecoAgeSurgeMigration` preview/run helpers for the GM.
 *
 * @returns {void}
 */
export function registerSurgeMigration() {
  /**
   * Queue a Surge repair for the actor if this client is the active GM.
   *
   * @param {EcoActorDoc} a - An actor that may hold a Surge power.
   * @returns {void}
   */
  const repair = a => {
    if (activeGM() && eligible(a))
      void migrateSurgeActor(a).catch(e => {
        console.error("Eco Age | Surge migration", a.uuid, e);
        ui.notifications.error("Eco Age: Surge compatibility repair failed for " + a.name);
      });
  };
  // Normalize a newly owned item in the originating client's pre-create hook.
  Hooks.on("preCreateItem", item => {
    if (eligible(item.parent)) {
      const patch = surgeConfigurationPatch(item);
      if (Object.keys(patch).length) item.updateSource(patch);
    }
  });
  // Imported actor data and unlinked token deltas can bypass item pre-create.
  Hooks.on("createActor", repair);
  Hooks.on("createToken", token => {
    if (!token.actorLink) repair(token.actor);
  });
  Hooks.on("createItem", item => {
    if (isSurge(item)) repair(item.parent);
  });
  Hooks.once("ready", () => {
    if (!game.user.isGM) return;
    game.ecoAgeSurgeMigration = {
      preview: () => {
        const rows = previewSurgeMigration();
        console.table(rows.map(r => ({...r, changes: JSON.stringify(r.changes)})));
        return rows;
      },
      run: migrateOwnedSurge,
    };
    if (activeGM()) void migrateOwnedSurge().catch(console.error);
  });
}
