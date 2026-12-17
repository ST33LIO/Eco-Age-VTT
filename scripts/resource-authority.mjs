/* Eco Age resource authority.
 *
 * Every change to a spendable resource (Eco, ammunition, fuel, limited uses, rests...) goes
 * through ONE active GM client. Players and secondary GMs send a request over SocketLib; the
 * active GM validates it against live Actor / Combat data and performs the writes.
 *
 * Why it is built this way:
 *   - A single writer protects against simultaneous player/GM spending (while a GM is online).
 *   - SocketLib gives us the authenticated sender ID from Foundry's socket callback, so we never
 *     trust a user ID that arrives inside the request payload.
 *   - Everything the client sends (limit, modeId, stamp, superNova, costs...) is only a claim to
 *     compare against server-derived values; it is never authorization on its own.
 *   - Requests for the same actor are queued (withResourceLock) so spends cannot interleave.
 *   - Foundry updates to the Actor and to its embedded Items are separate writes, so multi-step
 *     operations snapshot the old values and attempt a best-effort rollback if a later step fails.
 *
 * Other notes:
 *   - Human Guise is an innate Metal Head racial ability, not an owned Item (see HUMAN_GUISE).
 *   - Dark Eco is the assigned color in the split-pool rules; legacy unsplit actors still spend
 *     from their original general Eco pool.
 */
import {incomingWard} from "./incoming-ward.mjs";
import {reactionKind, planReaction, reactionOverride} from "./reactions.mjs";
import {isSurge, surgePending, surgeRecovery} from "./staff-surge.mjs";
import {isWard, wardTarget, applyWard, clearOutsideWard} from "./staff-ward.mjs";
import {validateProgression} from "./capacity-progression.mjs";
import {colored, ecoKey, validateAllocation, itemEcoColor} from "./eco-pools.mjs";
import {
  ecoConsumable,
  crystalCompatible,
  sceneForActor,
  applyCluster,
  planActorCluster,
  counterPath,
} from "./eco-consumables.mjs";
import {rest, lacksPrerequisites} from "./rules.mjs";
import {morphPool, stockFor, stockWrites, loadedCapacity} from "./shared-ammo.mjs";

/**
 * The Human Guise power, as immutable shared metadata. The button / crystal picker and the GM
 * validation both read it, so a client can never supply its own color or cost.
 */
export const HUMAN_GUISE = Object.freeze({
  name: "Human Guise",
  type: "power",
  system: Object.freeze({
    color: "dark",
    resource: "eco",
    cost: 2,
    requireRace: "Metal Head",
    shots: 1,
  }),
});

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** actor UUID -> tail of that actor's queue of pending resource operations. */
const perActor = new Map();

/**
 * A non-negative safe integer (the only kind of number a resource request may contain).
 *
 * @param {number} v - A number.
 * @returns {boolean} True for a non-negative whole number.
 */
const valid = v => Number.isSafeInteger(v) && v >= 0;

/**
 * True when this client is the elected active GM: the only client allowed to write resources.
 *
 * @returns {boolean} True if this client is the active GM.
 */
const isActiveGM = () => Boolean(game.user?.isGM) && game.users.activeGM?.id === game.user.id;

/**
 * True when the (authenticated) sender is a GM user.
 *
 * @param {string} userId - The authenticated sender.
 * @returns {boolean} True if that user is a GM.
 */
const senderIsGM = userId => Boolean(game.users.get(userId)?.isGM);

/**
 * The sender must be connected and own the actor.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {string} userId - The authenticated sender.
 * @returns {boolean} True if the sender is connected and owns the actor.
 */
const senderCanOwn = (actor, userId) => {
  const u = game.users.get(userId);
  return Boolean(u?.active && actor?.testUserPermission(u, "OWNER"));
};

/**
 * Identifies the current combat turn (combat id : round : turn) if it is `actor`'s turn, else null.
 * Used to enforce "switching weapon mode takes your whole Action this turn".
 * The GM derives this itself from Combat data; the client's `stamp` is never trusted.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @returns {string | null} The turn identifier, or null if it is not the actor's turn.
 */
export function currentTurnStamp(actor) {
  const combat = game.combat;
  if (!combat?.started || !combat.combatant) return null;
  const owner = combat.combatant.token?.actor ?? combat.combatant.actor;
  if (!owner || (owner.uuid !== actor.uuid && owner.id !== actor.id)) return null;
  return `${combat.id}:${combat.round}:${combat.turn}`;
}

/**
 * The real uses-per-period limit for an ability (some mechanics raise the listed limit).
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {EcoItemDoc} item - The ability.
 * @returns {number} Uses per period (0 = unlimited).
 * @throws {Error} If the stored limit is invalid.
 */
function serverLimit(actor, item) {
  const s = item.system;
  const listed = Number(s.limit ?? 0);
  if (!Number.isSafeInteger(listed) || listed < 0) throw Error("Invalid ability limit.");
  if (s.mechanic === "superNova") return Math.max(1, listed);
  if (s.mechanic === "guardian" && Number(actor.system.level) >= 6) return Math.max(2, listed);
  return listed;
}

/**
 * Look up an actor by UUID without throwing.
 *
 * @param {string} uuid - An actor UUID (including unlinked token actors).
 * @returns {EcoActorDoc | null} The actor, or null.
 */
function actorFor(uuid) {
  // Foundry V12 fromUuidSync supports embedded token actor UUIDs, including unlinked tokens.
  try {
    const a = foundry.utils.fromUuidSync(uuid);
    return a?.documentName === "Actor" ? a : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Request handlers
//
// Each handler receives one context object: the request fields plus `a` (the actor), `item`
// (null for the operations that do not use one), and `userId` (the authenticated sender).
// ---------------------------------------------------------------------------

/**
 * GM clears a combatant's tracked Reaction.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<{restored: true}>}
 */
async function reactionOverrideRequest({a, userId}) {
  if (!senderIsGM(userId)) throw Error("Only the GM may restore a tracked Reaction.");
  await a.update({"flags.eco-age.reactionState": reactionOverride(a)});
  return {restored: true};
}

/**
 * Claim the one-use "+2 on the next check" bonus left by a Surge, exactly once.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<{bonus: number}>} 2 if a Surge bonus was claimed, else 0.
 */
async function surgeCheckRequest({a}) {
  if (!surgePending(a)) return {bonus: 0};
  await a.update({"flags.eco-age.surgePending": false});
  return {bonus: 2};
}

/**
 * GM splits an actor's Eco into colored pools (initial setup, or level-up progression).
 *
 * @param {EcoResourceContext} ctx - The request (type "configurePools" or "progressPools").
 * @returns {Promise<{pools: EcoPools}>} The saved allocation.
 */
async function poolsRequest({a, userId, type, pools}) {
  if (!senderIsGM(userId) || a.type === "vehicle" || a.getFlag("eco-age-loot", "helper"))
    throw Error("Only the GM may allocate personal Eco pools.");
  const allocation =
    type === "progressPools" ? validateProgression(a, pools) : validateAllocation(a.system, pools);
  const changes = {"system.ecoPoolsEnabled": true, "system.ecoPools": allocation};
  // Remember the pre-split pool so the original values are not lost.
  if (!colored(a.system))
    changes["flags.eco-age.preSplitEco"] = {value: a.system.eco.value, max: a.system.eco.max};
  await a.update(changes);
  return {pools: allocation};
}

/**
 * Metal Head racial ability: pay Dark Eco (or a crystal) to take human form for a while.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<{remaining: number, crystalUsed: string | null}>}
 */
async function guiseRequest({a, crystalId}) {
  if (
    a.system.race !== "Metal Head" ||
    a.system.health.value === 0 ||
    a.system.tokenForms.active === "human"
  )
    throw Error("Human Guise unavailable.");
  // Resolve the innate ability on the authority; never accept a client color or cost.
  const power = HUMAN_GUISE;
  const cost = power.system.cost;
  const key = colored(a.system) ? "ecoPools." + power.system.color + ".value" : "eco.value";
  const current = Number(foundry.utils.getProperty(a.system, key));
  const crystal = crystalId ? a.items.get(crystalId) : null;
  if (crystalId && !crystalCompatible(power, crystal, cost))
    throw Error("Human Guise crystal incompatible.");
  if (!valid(current) || (!crystal && current < cost))
    throw Error(
      "Human Guise requires " + cost + (colored(a.system) ? " Dark Eco." : " compatible Eco."),
    );

  // Consume the crystal first so the Eco update below can be rolled back against it.
  const oldQuantity = crystal ? Number(crystal.system.quantity) : 0;
  if (crystal)
    await a.updateEmbeddedDocuments("Item", [
      {_id: crystal.id, "system.quantity": oldQuantity - 1},
    ]);
  try {
    await a.update({
      ...(!crystal ? {["system." + key]: current - cost} : {}),
      "system.tokenForms.active": "human",
      // Duration: one hour of world time per point of Instinct (minimum one).
      "system.tokenForms.until":
        game.time.worldTime + 3600 * Math.max(1, a.system.derived.scores.ins),
    });
  } catch (error) {
    // Refund the crystal if the form change did not go through.
    if (crystal && a.system.tokenForms.active !== "human") {
      try {
        await a.updateEmbeddedDocuments("Item", [
          {_id: crystal.id, "system.quantity": oldQuantity},
        ]);
      } catch (e) {
        console.error("Eco Age | Guise rollback failed", e);
      }
    }
    throw error;
  }
  return {remaining: crystal ? current : current - cost, crystalUsed: crystal?.name ?? null};
}

/**
 * GM resets the per-scene allowance of Eco clusters an actor may collect.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<{count: 0}>}
 */
async function resetClustersRequest({a, userId, sceneId}) {
  if (!senderIsGM(userId)) throw Error("Only the GM may reset a narrative scene allowance.");
  sceneForActor(a, game.users.get(userId), sceneId);
  await a.update({[`${counterPath}.${sceneId}`]: 0});
  return {count: 0};
}

/**
 * Consume one Eco cluster item and add its Eco to the actor's pool.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<{value: number, count: number, restored: number, color: string}>}
 */
async function clusterRequest({a, item, userId, sceneId}) {
  const d = ecoConsumable(item);
  const quantity = Number(item.system.quantity);
  if (d?.kind !== "cluster" || !valid(quantity) || quantity < 1)
    throw Error("No approved cluster remains.");
  sceneForActor(a, game.users.get(userId), sceneId);
  if (a.type === "vehicle" || a.getFlag("eco-age-loot", "helper"))
    throw Error("Only characters and NPCs collect personal Eco.");
  planActorCluster(a, sceneId, d); // validates the scene allowance before anything is spent
  await a.updateEmbeddedDocuments("Item", [{_id: item.id, "system.quantity": quantity - 1}]);
  try {
    return await applyCluster(a, sceneId, d);
  } catch (error) {
    // The cluster could not be applied: give the item back.
    try {
      await a.updateEmbeddedDocuments("Item", [{_id: item.id, "system.quantity": quantity}]);
    } catch (e) {
      console.error("Eco Age | Cluster rollback failed", a.uuid, e);
    }
    throw error;
  }
}

/**
 * Move `amount` rounds from a linked ammunition reserve into a weapon's loaded stock.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<{stock: number, reserve: number}>} The new loaded stock and reserve.
 */
async function reloadRequest({a, item, ammoId, amount}) {
  const s = item.system;
  const ammo = a.items.get(ammoId);
  if (
    item.type !== "weapon" ||
    s.resource !== "stock" ||
    s.ammoItemId !== ammoId ||
    ammo?.type !== "gear"
  )
    throw Error("Invalid reload link.");
  // Morph Gun modes share one charge pool; its capacity is the smallest member capacity.
  const pool = morphPool(a, item);
  const stock = stockFor(a, item);
  const cap = loadedCapacity(a, item);
  const reserve = Number(ammo.system.quantity);
  if (
    !valid(stock) ||
    !valid(cap) ||
    !valid(reserve) ||
    stock > cap ||
    amount < 1 ||
    amount > reserve ||
    stock + amount > cap
  )
    throw Error("Reload quantities changed.");
  await a.updateEmbeddedDocuments("Item", [
    ...(pool
      ? stockWrites(pool, stock + amount)
      : [{_id: item.id, "system.stock": stock + amount}]),
    {_id: ammo.id, "system.quantity": reserve - amount},
  ]);
  return {stock: stock + amount, reserve: reserve - amount};
}

/**
 * Beam Reflexor: spend one extra charge after a successful ricochet hit.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<{remaining: number}>} Charges left.
 */
async function bonusSpendRequest({a, item, amount, shots, unitCost}) {
  const s = item.system;
  if (
    s.resource !== "stock" ||
    !(s.mechanic === "beamReflexor" || /beam reflexor/i.test(item.name)) ||
    amount !== 1 ||
    shots !== 0 ||
    unitCost !== 0
  )
    throw Error("Invalid Beam Reflexor bonus charge.");
  const pool = morphPool(a, item);
  const stock = stockFor(a, item);
  if (!valid(stock) || stock < 1) throw Error("No charge remains for ricochet.");
  if (s.platform && a.system.modes?.[s.platform] !== item.id) throw Error("Equipped mode changed.");
  await a.updateEmbeddedDocuments(
    "Item",
    pool ? stockWrites(pool, stock - 1) : [{_id: item.id, "system.stock": stock - 1}],
  );
  return {remaining: stock - 1};
}

/** Which item `period` values a recovery of each kind refreshes. */
const RECOVERY_PERIODS = {
  short: ["short"],
  full: ["short", "full"],
  encounter: ["encounter", "turn"],
  session: ["session"],
  turn: ["turn"],
  day: ["day"],
};

/**
 * Rests and "new encounter/session/turn/day" recoveries: refresh uses and (for rests) Eco.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<{eco: number, rest: number, refreshed: number}>}
 */
async function recoverRequest({a, userId, period}) {
  if (!Object.hasOwn(RECOVERY_PERIODS, period)) throw Error("Invalid recovery period.");
  const isRest = period === "short" || period === "full";
  // Rests also restore Eco; rest() returns null once the allowed number of rests is used up.
  const values = isRest ? rest(a.system, period) : null;
  if (isRest && !values) throw Error("Short-rest allowances exhausted.");
  const periods = RECOVERY_PERIODS[period];
  const gm = senderIsGM(userId);
  // Surge and Monk Reaction counters are protected: only the GM may refresh them by hand.
  const changes = a.items
    .filter(
      i =>
        i.system.used &&
        ((!isSurge(i) && reactionKind(i) !== "monk") || gm) &&
        (periods.includes(i.system.period) ||
          (period === "day" && i.system.mechanic === "superNova")),
    )
    .map(i => ({_id: i.id, "system.used": 0}));
  // A recovery updates two Foundry document scopes; retain a snapshot for
  // best-effort compensation if the second write fails.
  const oldUsed = changes.map(c => ({
    _id: c._id,
    "system.used": Number(a.items.get(c._id).system.used),
  }));
  if (changes.length) await a.updateEmbeddedDocuments("Item", changes);
  try {
    if (values) await a.update(values);
  } catch (error) {
    if (oldUsed.length) {
      try {
        await a.updateEmbeddedDocuments("Item", oldUsed);
      } catch (rollbackError) {
        console.error(
          "Eco Age | CRITICAL: recovery rollback failed; GM must reconcile actor",
          a.uuid,
          rollbackError,
        );
      }
    }
    throw Error("Rest recovery failed; verify resources before retrying: " + error.message);
  }
  if (gm && ["turn", "encounter", "short", "full"].includes(period)) await clearOutsideWard(a);
  return {eco: a.system.eco.value, rest: a.system.rests, refreshed: changes.length};
}

/**
 * Spend resources to use a weapon, power or feature (the general case).
 *
 * Order of work:
 *   1. Validate the request against the item's real data and the actor's live state.
 *   2. Special case: Surge rolls recovery on the GM instead of spending anything.
 *   3. Build the Item changes (crystal, uses, stock) and the Actor change (Eco / fuel / boost).
 *   4. Write Items, then the Actor; if the Actor write fails, restore the Items.
 *   5. Apply a Staff Ward effect if this use targets one.
 *
 * @param {EcoResourceContext} ctx - The request.
 * @returns {Promise<object>} What was spent, and what remains.
 */
async function spendRequest({
  a,
  item,
  userId,
  amount,
  shots,
  unitCost,
  limit,
  modeId,
  superNova,
  crystalId,
  wardTokenUuid,
  reactionMode,
}) {
  const s = item.system;

  // --- 1. Validation -------------------------------------------------------
  if (s.resource === "eco" && lacksPrerequisites(a, s))
    throw Error("This actor does not meet the power prerequisites.");
  if (
    shots < 1 ||
    shots > Number(s.shots) ||
    amount !== shots * unitCost ||
    unitCost < Number(s.cost) ||
    (s.variableCost ? unitCost > Number(s.variableCost) : unitCost !== Number(s.cost))
  )
    throw Error("Attack costs changed.");
  // A malicious client could previously omit modeId/stamp, set limit=0 or
  // set superNova=true to bypass the normal costs. Check authoritative state.
  if ((modeId || "") !== (s.platform || "")) throw Error("Weapon platform changed.");
  if (s.platform && a.system.modes?.[s.platform] !== item.id) throw Error("Equipped mode changed.");
  const reaction = planReaction(a, item, reactionMode);
  if (reactionKind(item) && reactionKind(item) !== "ward" && lacksPrerequisites(a, s))
    throw Error("This actor does not meet the reaction prerequisites.");
  // A weapon-mode switch uses the whole Action, except for Reactions.
  const turn = currentTurnStamp(a);
  if (!reaction && turn && a.getFlag("eco-age", "modeSwitchTurn") === turn)
    throw Error("Mode switching spent this turn.");
  const actualLimit = serverLimit(a, item);
  if (limit !== actualLimit) throw Error("Ability limit changed.");
  if (actualLimit && Number(s.used) >= actualLimit) throw Error("Ability usage limit reached.");
  if (Boolean(superNova) !== (s.mechanic === "superNova"))
    throw Error("Special charge mode changed.");

  // Where the resource lives on the actor ("fuel" / "boost" / an Eco pool path); stock items
  // keep their quantity on the item instead, so they have no actor key.
  const key =
    s.resource === "eco" ? ecoKey(a.system, item) : {fuel: "fuel", boost: "boost"}[s.resource];
  if (s.resource === "eco" && !key)
    throw Error("GM: assign this ability an unambiguous Eco color.");
  const pool = s.resource === "stock" ? morphPool(a, item) : null;
  const crystal = crystalId ? a.items.get(crystalId) : null;
  if (crystalId && (!crystalCompatible(item, crystal, amount, shots) || superNova))
    throw Error("Crystal incompatible, exhausted, or power exceeds 4 Eco.");
  const available = Number(key ? foundry.utils.getProperty(a.system, key) : stockFor(a, item));
  if (s.resource !== "none" && !valid(available))
    throw Error("Current resource quantity is invalid.");
  if (item.type === "weapon" && s.resource === "stock" && amount < 1 && !superNova)
    throw Error("Weapons require an ammunition cost.");
  if (s.resource !== "none" && !superNova && !crystal && available < amount)
    throw Error("Insufficient resources.");

  // --- 2. Surge: no resource is spent; roll the recovery here, on the authority ------------
  if (isSurge(item)) {
    if (
      s.resource !== "none" ||
      Number(s.cost) !== 0 ||
      actualLimit !== 1 ||
      s.period !== "encounter" ||
      shots !== 1 ||
      crystalId
    )
      throw Error("Surge configuration is invalid; GM must review the owned power.");
    // Roll on the authoritative GM, not from a client-supplied recovery amount.
    const rolled = (await new foundry.dice.Roll("1d6").evaluate()).total;
    const plan = surgeRecovery(a.system, rolled);
    await a.updateEmbeddedDocuments("Item", [{_id: item.id, "system.used": Number(s.used) + 1}]);
    try {
      await a.update({[plan.key]: plan.remaining, "flags.eco-age.surgePending": true});
    } catch (error) {
      console.error(
        "Eco Age | Surge update failed; GM must reconcile usage and pool",
        a.uuid,
        error,
      );
      throw Error("Surge usage recorded but recovery failed; GM must reconcile before retrying.");
    }
    return {surge: true, rolled, restored: plan.restored, remaining: plan.remaining};
  }

  // A Ward may target another token; resolve and sanity-check the recipient now.
  const target = isWard(item) ? wardTarget(a, game.users.get(userId), wardTokenUuid) : null;
  if (
    target &&
    (s.resource !== "eco" || Number(s.cost) !== 2 || shots !== 1 || itemEcoColor(item) !== "light")
  )
    throw Error("Ward configuration is invalid.");

  // --- 3. Build the writes ---------------------------------------------------------------
  const changes = []; // embedded Item updates
  if (crystal)
    changes.push({_id: crystal.id, "system.quantity": Number(crystal.system.quantity) - 1});
  const itemChanges = {_id: item.id};
  if (limit) itemChanges["system.used"] = Number(s.used) + 1;
  if (s.resource === "stock" && !pool)
    itemChanges["system.stock"] = superNova ? 0 : available - amount;
  if (Object.keys(itemChanges).length > 1) changes.push(itemChanges);
  if (pool) changes.push(...stockWrites(pool, superNova ? 0 : available - amount));
  if (superNova) {
    // Super Nova empties every other Dark Morph charge pool as well.
    const dark = a.items.filter(
      i =>
        i.id !== item.id &&
        i.system.platform === "morph" &&
        /dark/i.test(i.system.color) &&
        i.system.resource === "stock" &&
        Number(i.system.stock) > 0,
    );
    const darkOther = dark.filter(i => !changes.some(c => c._id === i.id));
    if (!dark.length && !(s.resource === "stock" && available > 0))
      throw Error("Super Nova requires Dark charges.");
    changes.push(...darkOther.map(i => ({_id: i.id, "system.stock": 0})));
  }

  // --- 4. Commit: Items first, then the Actor ------------------------------------------------
  // Foundry actor and embedded Item changes are separate document updates. An
  // unexpected DB error between them is surfaced, not silently labeled atomic.
  // Snapshot the current value of every field we are about to change, for rollback.
  const previous = changes.map(c => {
    const current = a.items.get(c._id);
    const before = {_id: c._id};
    for (const field of Object.keys(c).filter(f => f !== "_id")) {
      const old = foundry.utils.getProperty(current, field);
      if (old === undefined) throw Error("Cannot snapshot resource field " + field);
      before[field] = old;
    }
    return before;
  });
  if (changes.length) await a.updateEmbeddedDocuments("Item", changes);
  try {
    const actorChanges = {
      // A crystal pays the cost instead of the actor's own pool.
      ...(key && amount && !crystal ? {["system." + key]: available - amount} : {}),
      ...(reaction ? {"flags.eco-age.reactionState": reaction} : {}),
    };
    if (Object.keys(actorChanges).length) await a.update(actorChanges);
  } catch (error) {
    // Compensation is best-effort, not an atomic transaction across Foundry docs.
    if (previous.length) {
      try {
        await a.updateEmbeddedDocuments("Item", previous);
      } catch (rollbackError) {
        console.error(
          "Eco Age | CRITICAL: attack rollback failed; GM must reconcile actor",
          a.uuid,
          rollbackError,
        );
      }
    }
    throw Error("Resource update failed; GM must inspect actor before retrying: " + error.message);
  }

  // --- 5. Ward effect ----------------------------------------------------------------------
  // Timed Wards only apply when combat is running in the scene the sender is viewing.
  const inViewedCombat = game.combat?.scene?.id === game.users.get(userId)?.viewedScene;
  if (target) {
    try {
      await applyWard(target, inViewedCombat ? game.combat : null);
    } catch (error) {
      throw Error(
        "Ward resource spent but effect update failed; GM must reconcile before retrying: " +
          error.message,
      );
    }
  }
  return {
    ...(reaction ? {reaction: true} : {}),
    wardTarget: target?.name ?? null,
    wardTimed: !!(target && game.combat?.started && inViewedCombat),
    crystalUsed: crystal?.name ?? null,
    remaining: key
      ? crystal
        ? available
        : available - amount
      : s.resource === "stock"
        ? superNova
          ? 0
          : available - amount
        : null,
  };
}

/**
 * Operation type -> handler. Types listed in NO_ITEM_TYPES act on the actor itself, so the
 * request needs no itemId; every other type must name an item the actor still owns.
 */
const HANDLERS = {
  reactionOverride: reactionOverrideRequest,
  surgeCheck: surgeCheckRequest,
  configurePools: poolsRequest,
  progressPools: poolsRequest,
  guise: guiseRequest,
  resetClusters: resetClustersRequest,
  cluster: clusterRequest,
  reload: reloadRequest,
  bonusSpend: bonusSpendRequest,
  recover: recoverRequest,
  spend: spendRequest,
};
const NO_ITEM_TYPES = [
  "recover",
  "resetClusters",
  "configurePools",
  "progressPools",
  "guise",
  "surgeCheck",
  "reactionOverride",
];

/**
 * Validate the envelope of a request, then hand it to the handler for its type.
 *
 * @param {EcoResourceRequest & {actorUuid: string, userId: string}} request - The request and its authenticated sender.
 * @returns {Promise<object>} The handler's result.
 * @throws {Error} If the request is invalid.
 */
async function transact(request) {
  const {actorUuid, userId, type, itemId, amount, shots, unitCost, limit} = request;
  const a = actorFor(actorUuid);
  if (!senderCanOwn(a, userId)) throw Error("Character ownership or actor unavailable.");
  if (!valid(amount) || !valid(shots) || !valid(unitCost) || !valid(limit))
    throw Error("Invalid resource request.");
  const needsItem = !NO_ITEM_TYPES.includes(type);
  const item = needsItem ? a.items.get(itemId) : null;
  if (needsItem && !item) throw Error("Weapon or ability is no longer owned.");
  if (!Object.hasOwn(HANDLERS, type)) throw Error("Unsupported resource operation.");
  return HANDLERS[type]({...request, a, item});
}

// ---------------------------------------------------------------------------
// Locking and the socket interface
// ---------------------------------------------------------------------------

/**
 * Run `operation` after every earlier operation queued under the same key has finished.
 * Keys are normally actor UUIDs; a few global keys serialise cross-actor work (e.g. Staff Ward).
 * All map restoration and inventory/power consumption share this same active-GM queue.
 *
 * @template T
 * @param {string} actorUuid - The queue key (an actor UUID or a global key).
 * @param {() => Promise<T> | T} operation - The work to run.
 * @returns {Promise<T>} The operation's result.
 * @throws {Error} If this client is not the active GM.
 */
export async function withResourceLock(actorUuid, operation) {
  if (!isActiveGM()) throw Error("Only the active GM can mutate Eco resources.");
  const before = perActor.get(actorUuid) ?? Promise.resolve();
  // A failure in an earlier operation must not block the next one.
  const task = before.catch(() => {}).then(operation);
  perActor.set(actorUuid, task);
  try {
    return await task;
  } finally {
    if (perActor.get(actorUuid) === task) perActor.delete(actorUuid);
  }
}

// Registered on every client during socketlib.ready; only the GM performs writes.
// SocketLib exposes the *server-relayed* sender ID through this.socketdata.userId.
// Never trust a userId or GM ID supplied inside request arguments.
let resourceSocket;
Hooks.on("socketlib.ready", () => {
  resourceSocket = socketlib.registerSystem("eco-age");
  if (!resourceSocket) return;
  // A regular `function` (not an arrow) is required: SocketLib supplies `this.socketdata`.
  resourceSocket.register("ecoAgeResourceTransaction", async function (details) {
    if (!isActiveGM()) throw new Error("Only the active GM may apply Eco Age resource requests.");
    const userId = this?.socketdata?.userId;
    if (typeof userId !== "string" || !game.users.get(userId)?.active)
      throw new Error("Authenticated sender unavailable.");
    if (!details || typeof details !== "object" || Array.isArray(details))
      throw new Error("Malformed resource request.");
    const {
      actorUuid,
      type,
      itemId,
      ammoId,
      amount,
      shots,
      unitCost,
      limit,
      modeId,
      stamp,
      superNova,
      period,
      crystalId,
      sceneId,
      pools,
      wardTokenUuid,
      reactionMode,
    } = details;
    if (typeof actorUuid !== "string" || actorUuid.length > 350)
      throw new Error("Invalid actor identifier.");

    if (type === "incomingWard") return handleIncomingWard(details, userId);

    // Serialize requests for the same actor to protect simultaneous resource spends.
    /**
     * Run the request under this actor's resource lock.
     *
     * @returns {Promise<object>} The transaction result.
     */
    const run = () =>
      withResourceLock(actorUuid, () =>
        transact({
          actorUuid,
          userId,
          type,
          itemId,
          ammoId,
          amount,
          shots,
          unitCost,
          limit,
          modeId,
          stamp,
          superNova,
          period,
          crystalId,
          sceneId,
          pools,
          wardTokenUuid,
          reactionMode,
        }),
      );
    // Ward spends also take a global lock so two Wards cannot be resolved at the same time.
    return isWard(actorFor(actorUuid)?.items.get(itemId))
      ? withResourceLock("staff-ward-global", run)
      : run();
  });
});

/**
 * The GM's "incoming attack" Ward window: before a targeted attack rolls, an eligible defender
 * may spend a Ward as a Reaction. The decision itself is made in incoming-ward.mjs; the spend it
 * triggers is routed back through transact() with the usual locks.
 *
 * @param {EcoResourceRequest} details - The request.
 * @param {string} userId - The authenticated sender.
 * @returns {Promise<{defenses: EcoTargetDefense[], notes: string[]}>}
 */
async function handleIncomingWard(details, userId) {
  const {actorUuid, itemId, sceneId} = details;
  if (!game.settings.get("eco-age", "incomingWardWindow"))
    throw Error("The GM disabled incoming Ward windows.");
  const actor = actorFor(actorUuid);
  const user = game.users.get(userId);
  if (!senderCanOwn(actor, userId)) throw Error("Character ownership or actor unavailable.");
  const item = actor.items.get(itemId);
  // Serialize windows but do not hold the attacker or defender resource lock
  // while the GM makes a decision. Ward uses its existing global write lock.
  return withResourceLock("incoming-ward-window", () =>
    incomingWard({
      actor,
      item,
      user,
      sceneId,
      originId: details.originId,
      targetIds: details.targetIds,
      spend: (a, i, t, check) =>
        withResourceLock("staff-ward-global", () =>
          withResourceLock(a.uuid, () => {
            check();
            return transact({
              actorUuid: a.uuid,
              userId: game.user.id,
              type: "spend",
              itemId: i.id,
              amount: 2,
              shots: 1,
              unitCost: 2,
              limit: serverLimit(a, i),
              modeId: i.system.platform || "",
              superNova: false,
              wardTokenUuid: t.uuid,
              reactionMode: "reaction",
            });
          }),
        ),
    }),
  );
}

/**
 * Ask the active GM to change resources on `actor`. This is the ONLY way client code should
 * spend or restore anything. Resolves with the handler's result object; rejects with a message
 * that tells the user to verify resources, because a failure can leave the outcome unknown.
 *
 * @param {EcoActorDoc} actor - The actor to change.
 * @param {EcoResourceRequest} details - What to do.
 * @returns {Promise<any>} The GM's result.
 * @throws {Error} If no GM or SocketLib is available, or the request fails.
 */
export async function requestResources(actor, details) {
  if (!actor?.uuid) throw new Error("Invalid character for Eco Age resource request.");
  if (!resourceSocket || !game.modules.get("socketlib")?.active)
    throw new Error(
      "SocketLib is required for authenticated Eco Age resource updates. Enable SocketLib and reload Foundry.",
    );
  const activeGM = game.users.activeGM;
  if (!activeGM) throw new Error("An active GM is required for synchronized resources.");
  // Do not allow callers to override actor identity with crafted details.
  const {userId: _ignoredUserId, actorUuid: _ignoredActorUuid, ...safe} = details || {};
  const payload = {...safe, actorUuid: actor.uuid};
  try {
    // SocketLib 1.1.4 executeAsGM runs locally for ANY GM caller, even
    // when that caller is not Foundry's elected active GM. Route secondary
    // GMs explicitly to the same authority used by players and the primary GM.
    // Retain the receiver's active-GM and authenticated-sender checks.
    if (game.user.isGM && game.user.id !== activeGM.id)
      return await resourceSocket.executeAsUser("ecoAgeResourceTransaction", activeGM.id, payload);
    return await resourceSocket.executeAsGM("ecoAgeResourceTransaction", payload);
  } catch (error) {
    throw new Error(
      `Resource transaction failed or status unknown: ${error.message}. Verify resources before retrying.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Encounter start: reset the per-encounter Surge and Monk Reaction counters
// ---------------------------------------------------------------------------
Hooks.on("updateCombat", (combat, change) => {
  // Only when a started combat moves into round 1, and only on the active GM's client.
  if (change.round !== 1 || !combat.started || !isActiveGM()) return;
  // Gather each participating actor once (tokens may be unlinked synthetic actors).
  const actors = new Map();
  for (const c of combat.combatants ?? []) {
    const a = c.token?.actor ?? c.actor;
    if (a) actors.set(a.uuid, a);
  }
  for (const a of actors.values())
    void withResourceLock(a.uuid, async () => {
      // Each reset is tagged with the combat id so it only ever happens once per combat.
      const items = Array.from(a.items).filter(isSurge);
      if (items.length && a.getFlag("eco-age", "surgeEncounter") !== combat.id) {
        await a.updateEmbeddedDocuments(
          "Item",
          items.map(i => ({_id: i.id, "system.used": 0})),
        );
        await a.update({"flags.eco-age.surgeEncounter": combat.id});
      }
      const monk = Array.from(a.items).filter(
        i => reactionKind(i) === "monk" && i.system.period === "encounter",
      );
      if (monk.length && a.getFlag("eco-age", "monkReactionEncounter") !== combat.id) {
        await a.updateEmbeddedDocuments(
          "Item",
          monk.map(i => ({_id: i.id, "system.used": 0})),
        );
        await a.update({"flags.eco-age.monkReactionEncounter": combat.id});
      }
    }).catch(console.error);
});
