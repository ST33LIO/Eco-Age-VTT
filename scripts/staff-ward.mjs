/* Precursor Staff: Ward. Grants +4 Defense through an ActiveEffect that expires after one combat
 * round (or, outside combat, after one world-time round). Effects are tagged with flags so the
 * expiry code below can find them and remove them; only the active GM does the removing.
 */

// Ward is a named power, not a generic user-supplied modifier.
/**
 * Is this item the Ward power?
 *
 * @param {EcoItemDoc} item - Any item.
 * @returns {boolean} True if it is the Ward power.
 */
export const isWard = item => item?.type === "power" && item.name === "Precursor Staff: Ward";
/**
 * The actor's Ward effects (identified by the staffWard flag).
 *
 * @param {EcoActorDoc} actor - Any actor.
 * @returns {ActiveEffect[]} Its Ward effects.
 */
export const wardEffects = actor =>
  Array.from(actor.effects ?? []).filter(e => e.getFlag("eco-age", "staffWard") === true);
/**
 * The actor a Ward lands on: the caster, or a (non-vehicle) token in the scene the sender is viewing.
 *
 * @param {EcoActorDoc} actor - The caster.
 * @param {User} user - The user casting.
 * @param {string} [tokenUuid] - The recipient token, or blank for the caster.
 * @returns {EcoActorDoc} The recipient actor.
 * @throws {Error} If the recipient is not valid.
 */
export function wardTarget(actor, user, tokenUuid) {
  if (!tokenUuid) return actor;
  const token = foundry.utils.fromUuidSync(tokenUuid);
  if (
    token?.documentName !== "Token" ||
    !token.actor ||
    token.parent?.id !== user.viewedScene ||
    token.actor.type === "vehicle"
  )
    throw Error("Ward target must be a character in your current scene.");
  return token.actor;
}
/**
 * ActiveEffect data for a Ward. In a started combat it lasts one round and remembers the round
 * and turn it began; outside combat it lasts one world-time round (6 seconds by default).
 *
 * @param {Combat} [combat] - The active combat, if any.
 * @returns {object} ActiveEffect data for the Ward.
 */
export function wardData(combat) {
  const active = Boolean(combat?.started);
  const now = Number(globalThis.game?.time?.worldTime ?? 0);
  const seconds = Number(globalThis.CONFIG?.time?.roundTime) || 6;
  return {
    type: "base",
    name: "Precursor Staff: Ward",
    img: "icons/svg/shield.svg",
    disabled: false,
    transfer: false,
    changes: [
      {key: "system.defenseBonus", type: "add", phase: "initial", value: "4", priority: 20},
    ],
    start: {
      time: now,
      combat: active ? combat.id : null,
      round: active ? combat.round : null,
      turn: active ? combat.turn : null,
      combatant: active ? (combat.combatant?.id ?? null) : null,
      initiative: active ? (combat.combatant?.initiative ?? null) : null,
    },
    duration: {
      units: active ? "rounds" : "seconds",
      value: active ? 1 : seconds,
      expiry: null,
      expired: false,
    },
    flags: {
      "eco-age": {
        staffWard: true,
        wardCombat: active ? combat.id : null,
        wardRound: active ? combat.round : null,
        wardTurn: active ? combat.turn : null,
        wardWorldExpiry: active ? null : now + seconds,
      },
    },
  };
}
/**
 * Put a Ward on the actor, replacing any existing one (there is never more than one).
 *
 * @param {EcoActorDoc} actor - The recipient.
 * @param {Combat | null} combat - The combat that times the effect, or null.
 * @returns {Promise<void>}
 */
export async function applyWard(actor, combat) {
  const existing = wardEffects(actor),
    data = wardData(combat);
  if (existing.length) {
    await existing[0].update(data);
    if (existing.length > 1)
      await actor.deleteEmbeddedDocuments(
        "ActiveEffect",
        existing.slice(1).map(e => e.id),
      );
  } else await actor.createEmbeddedDocuments("ActiveEffect", [data]);
}
/**
 * Has a combat-timed Ward run out? True once combat reaches the turn it began on, one round later.
 *
 * @param {ActiveEffect} effect - A Ward effect.
 * @param {Combat} combat - The combat to test against.
 * @param {boolean} [ended] - True if the combat has ended.
 * @returns {boolean} True if the Ward has run out.
 */
export function wardExpired(effect, combat, ended = false) {
  if (effect.getFlag("eco-age", "wardCombat") !== combat.id) return false;
  const round = effect.getFlag("eco-age", "wardRound"),
    turn = effect.getFlag("eco-age", "wardTurn");
  return ended || combat.round > round + 1 || (combat.round === round + 1 && combat.turn >= turn);
}
/**
 * Remove Wards that were cast outside combat (used when a rest or new encounter starts).
 *
 * @param {EcoActorDoc} actor - The actor to clear.
 * @returns {Promise<void>}
 */
export async function clearOutsideWard(actor) {
  const ids = wardEffects(actor)
    .filter(e => !e.getFlag("eco-age", "wardCombat"))
    .map(e => e.id);
  if (ids.length) await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
}
/**
 * Has an out-of-combat Ward passed its world-time expiry?
 *
 * @param {ActiveEffect} effect - A Ward effect.
 * @param {number} now - The current world time.
 * @returns {boolean} True if the out-of-combat Ward has run out.
 */
export function worldWardExpired(effect, now) {
  const end = effect.getFlag("eco-age", "wardWorldExpiry");
  return !effect.getFlag("eco-age", "wardCombat") && Number.isFinite(end) && now >= end;
}
/**
 * Remove world-time Wards that have run out, on every actor and unlinked token.
 *
 * @returns {Promise<void>}
 */
async function expireWorld() {
  if (!game.user?.isGM || game.users.activeGM?.id !== game.user.id) return;
  const actors = new Map();
  for (const a of game.actors) actors.set(a.uuid, a);
  for (const scene of game.scenes ?? [])
    for (const t of scene.tokens ?? []) if (t.actor) actors.set(t.actor.uuid, t.actor);
  for (const a of actors.values()) {
    const ids = wardEffects(a)
      .filter(e => worldWardExpired(e, game.time.worldTime))
      .map(e => e.id);
    if (ids.length) await a.deleteEmbeddedDocuments("ActiveEffect", ids);
  }
}
/**
 * Remove combat-timed Wards that have run out (or all of them, once combat has ended).
 *
 * @param {Combat} combat - The combat.
 * @param {boolean} [ended] - True if it has ended.
 * @returns {Promise<void>}
 */
async function expire(combat, ended = false) {
  if (!game.user?.isGM || game.users.activeGM?.id !== game.user.id) return;
  const actors = new Map();
  for (const a of game.actors) actors.set(a.uuid, a);
  for (const t of combat.scene?.tokens ?? []) {
    if (t.actor) actors.set(t.actor.uuid, t.actor);
  }
  for (const a of actors.values()) {
    const ids = wardEffects(a)
      .filter(e => wardExpired(e, combat, ended))
      .map(e => e.id);
    if (ids.length) await a.deleteEmbeddedDocuments("ActiveEffect", ids);
  }
}
/**
 * Register the hooks that expire Wards as rounds, turns and world time advance.
 *
 * @returns {void}
 */
export function registerWardHooks() {
  Hooks.on("updateCombat", (combat, change) => {
    if ("round" in change || "turn" in change) expire(combat, !combat.started).catch(console.error);
    if (
      change.round === 1 &&
      combat.started &&
      game.user?.isGM &&
      game.users.activeGM?.id === game.user.id
    ) {
      const actors = new Map();
      for (const c of combat.combatants ?? []) {
        const a = c.token?.actor ?? c.actor;
        if (a) actors.set(a.uuid, a);
      }
      for (const a of actors.values()) clearOutsideWard(a).catch(console.error);
    }
  });
  Hooks.on("updateWorldTime", () => expireWorld().catch(console.error));
  Hooks.on("deleteCombat", combat => expire(combat, true).catch(console.error));
  Hooks.once("ready", () => {
    if (game.combat?.started) expire(game.combat).catch(console.error);
    expireWorld().catch(console.error);
  });
}
