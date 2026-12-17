/* One-off world upgrade: the Veyrali race used to be called "Jackalope" / a Custom race. On load the
 * GM converts existing actors (and unlinked tokens) to the built-in race without changing their
 * final scores. See veyraliUpdate() in rules.mjs for the per-actor conversion.
 */
import {RACES, veyraliUpdate} from "./rules.mjs";

/** Token flag holding an unlinked token's intended values until the upgrade has finished. */
const pendingFlag = "pendingVeyraliUpdate";

/**
 * Run the upgrade (only on the active GM's client). Safe to run again if it was interrupted.
 *
 * @returns {Promise<void>}
 */
export async function upgradeVeyrali() {
  if (!game.user.isGM || (game.users.activeGM && !game.users.activeGM.isSelf)) return;
  const tokenUpdates = [];
  // Unlinked tokens can override individual scores while inheriting their race.
  // Capture their intended values before the world actor changes its stored bases.
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink || !token.delta || !token.baseActor) continue;
      const pending = token.getFlag("eco-age", pendingFlag);
      if (pending) {
        tokenUpdates.push({token, desired: pending});
        continue;
      }
      const overrides = token.delta.toObject().system;
      if (!overrides || !(overrides.race || overrides.customRace || overrides.base)) continue;
      const actor = token.actor;
      if (!actor) continue;
      const source = actor.system.toObject(),
        renamed = veyraliUpdate(source);
      if (!renamed && !veyraliUpdate(token.baseActor.system)) continue;
      const desired = {system: {race: source.race, customRace: source.customRace, base: {}}};
      for (const key of Object.keys(RACES.Veyrali)) desired.system.base[key] = source.base[key];
      for (const [path, value] of Object.entries(renamed ?? {}))
        foundry.utils.setProperty(desired, path, value);
      // Retain the intended token values across a GM disconnect during the upgrade.
      await token.setFlag("eco-age", pendingFlag, desired);
      tokenUpdates.push({token, desired});
    }
  }
  // Now convert the world actors themselves.
  for (const actor of game.actors) {
    const update = veyraliUpdate(actor.system.toObject());
    if (update) await actor.update(update);
  }
  // Finally restore each unlinked token's own values on top of the converted actor.
  for (const {token, desired} of tokenUpdates) {
    const actor = token.actor;
    const source = actor.toObject();
    const changes = Object.fromEntries(
      Object.entries(foundry.utils.flattenObject(desired)).filter(
        ([path, value]) => foundry.utils.getProperty(source, path) !== value,
      ),
    );
    if (Object.keys(changes).length) await actor.update(changes);
    await token.unsetFlag("eco-age", pendingFlag);
  }
}

Hooks.once("ready", () =>
  upgradeVeyrali().catch(error => {
    console.error("Eco Age | Veyrali character update", error);
    ui.notifications.error(
      "The Veyrali character update could not finish. Reopen the world as GM to retry.",
    );
  }),
);
