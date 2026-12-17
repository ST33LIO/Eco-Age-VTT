/* Player-facing actions: rolls, using items, reloading, health changes and rests.
 *
 * This file runs on the CLIENT of whoever clicked the button. It collects input (dialogs), does
 * cheap pre-checks so the user gets friendly warnings, and rolls dice. Anything that spends or
 * restores a resource is NOT written here: it is sent to the active GM via requestResources()
 * (resource-authority.mjs), which re-validates everything and performs the writes.
 */
import {reactionKind} from "./reactions.mjs";
import {isSurge, surgePending} from "./staff-surge.mjs";
import {isWard} from "./staff-ward.mjs";
import {colored, ecoKey, ecoLabel, poolRows} from "./eco-pools.mjs";
import {
  ecoConsumable,
  consumableDescription,
  crystalCompatible,
  clusterCount,
} from "./eco-consumables.mjs";
import {STATS, interpret, n, rest, clamp, canonicalRace} from "./rules.mjs";
import {changeForm, endingGuise} from "./forms.mjs";
import {combatPayload} from "./combat.mjs";
import {attackConditionModifier} from "./conditions.mjs";
import {requestResources, currentTurnStamp} from "./resource-authority.mjs";
import {stockFor, loadedCapacity} from "./shared-ammo.mjs";

// ---------------------------------------------------------------------------
// HTML / dialog helpers
// ---------------------------------------------------------------------------

/**
 * HTML-escape text before it is placed in chat content or a dialog.
 *
 * @param {unknown} value - Text to escape.
 * @returns {string} The text with HTML special characters escaped.
 */
export const esc = value =>
  String(value ?? "").replace(
    /[&<>"']/g,
    c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c],
  );

/**
 * <option> tags for a {value: label} map, with one entry pre-selected.
 *
 * @param {EcoOptions} entries - value -> label.
 * @param {string} selected - The selected value.
 * @returns {string} <option> tags.
 */
const options = (entries, selected) =>
  Object.entries(entries)
    .map(
      ([k, v]) =>
        '<option value="' +
        esc(k) +
        '" ' +
        (k === selected ? "selected" : "") +
        ">" +
        esc(v) +
        "</option>",
    )
    .join("");

/**
 * A labelled form control. `input` is HTML containing the literal word FIELD, which is replaced
 * by the control's name (so number()/select() below only need to describe the control).
 *
 * @param {string} name - The field name.
 * @param {string} caption - The label text.
 * @param {string} input - Input HTML containing FIELD.
 * @returns {string} The labelled control.
 */
const field = (name, caption, input) =>
  '<label class="ea-question">' + caption + " " + input.replace("FIELD", name) + "</label>";
/**
 * A labelled whole-number input.
 *
 * @param {string} name - The field name.
 * @param {string} title - The label.
 * @param {number | string} value - The initial value.
 * @param {number | string} [min] - The minimum.
 * @param {number | string} [max] - The maximum.
 * @returns {string} A number input.
 */
const number = (name, title, value, min = "", max = "") =>
  field(
    name,
    title,
    '<input name="FIELD" type="number" step="1" min="' +
      min +
      '" max="' +
      max +
      '" value="' +
      value +
      '">',
  );
/**
 * A labelled dropdown.
 *
 * @param {string} name - The field name.
 * @param {string} title - The label.
 * @param {EcoOptions} opts - value -> label.
 * @param {string} value - The selected value.
 * @returns {string} A dropdown.
 */
const select = (name, title, opts, value) =>
  field(name, title, '<select name="FIELD">' + options(opts, value) + "</select>");
/**
 * A labelled checkbox.
 *
 * @param {string} name - The field name.
 * @param {string} title - The label.
 * @param {boolean} [checked] - Whether it starts checked.
 * @returns {string} A checkbox input.
 */
const checkbox = (name, title, checked = false) =>
  field(name, title, '<input type="checkbox" name="FIELD"' + (checked ? " checked" : "") + ">");

/**
 * Show a modal form and resolve with its values as a plain object, or null if the user
 * cancels (or the form fails browser validation).
 *
 * @param {string} title - The dialog title.
 * @param {string} body - Form HTML.
 * @param {string} [label] - The confirm button's label.
 * @returns {Promise<Record<string, string> | null>} The submitted values, or null if cancelled.
 */
export function ask(title, body, label = "Roll") {
  return new Promise(resolve =>
    new foundry.appv1.api.Dialog({
      title,
      content: '<form class="ea-prompt">' + body + "</form>",
      buttons: {
        ok: {
          icon: '<i class="fas fa-check"></i>',
          label,
          callback: html => {
            const form = html.find("form")[0];
            if (!form.reportValidity()) return resolve(null);
            resolve(Object.fromEntries(new FormData(form)));
          },
        },
        cancel: {label: "Cancel", callback: () => resolve(null)},
      },
      default: "ok",
      close: () => resolve(null),
    }).render(true),
  );
}

// ---------------------------------------------------------------------------
// Chat output
// ---------------------------------------------------------------------------

/**
 * The chat speaker for an actor (and its token, if any).
 *
 * @param {EcoActorDoc} a - The speaking actor.
 * @returns {object} A chat speaker.
 */
function speaker(a) {
  return foundry.documents.ChatMessage.getSpeaker({actor: a, token: a.token ?? undefined});
}

/**
 * Post a small titled chat card, honouring the world's roll visibility setting.
 *
 * @param {EcoActorDoc} a - The speaking actor.
 * @param {string} title - The card title.
 * @param {string} body - The text (escaped here).
 * @returns {Promise<ChatMessage>}
 */
async function message(a, title, body) {
  const data = {
    speaker: speaker(a),
    content:
      '<section class="ea-chat"><h3>' + esc(title) + "</h3><p>" + esc(body) + "</p></section>",
  };
  foundry.documents.ChatMessage.applyMode(data, game.settings.get("core", "messageMode"));
  return foundry.documents.ChatMessage.create(data);
}

/**
 * Post a roll to chat.
 * `attackFX` feeds the optional attack-animation module; `combat` is the payload that lets the
 * GM client apply damage automatically (see combat.mjs).
 *
 * @param {EcoActorDoc} a - The rolling actor.
 * @param {Roll} roll - The evaluated roll.
 * @param {string} flavor - HTML shown with the roll.
 * @param {object | null} [attackFX] - Attack animation data.
 * @param {EcoCombatPayload | null} [combat] - Data for automatic damage.
 * @returns {Promise<ChatMessage>}
 */
async function sendRoll(a, roll, flavor, attackFX = null, combat = null) {
  const data = {speaker: speaker(a), flavor};
  if (attackFX) data.flags = {"eco-age-attack-animations": {attack: attackFX}};
  if (combat) {
    data.flags ??= {};
    data.flags["eco-age"] = {combat};
    if (!game.users.some(u => u.active && u.isGM))
      ui.notifications.warn(
        "Eco Age: no GM online. Damage was rolled, but automatic target updates require an active GM.",
      );
  }
  return roll.toMessage(data, {messageMode: game.settings.get("core", "messageMode")});
}

// ---------------------------------------------------------------------------
// Dice
// ---------------------------------------------------------------------------

/**
 * The token to animate an attack from. Only a token in the active scene qualifies, and an actor
 * represented by several tokens must have exactly one selected, so we never animate from the
 * wrong copy.
 *
 * @param {EcoActorDoc} a - The attacker.
 * @returns {Token | null} The token to animate from, or null if it is ambiguous.
 */
function fxOrigin(a) {
  if (!canvas?.ready) return null;
  if (a.token) return a.token.parent?.id === canvas.scene?.id ? a.token.object : null;
  const candidates = canvas.tokens.placeables.filter(t => t.actor?.id === a.id);
  const controlled = candidates.filter(t => t.controlled);
  return controlled.length === 1 ? controlled[0] : candidates.length === 1 ? candidates[0] : null;
}

/**
 * d20 expression for normal / advantage ("adv") / disadvantage ("dis") rolls.
 *
 * @param {"normal" | "adv" | "dis"} mode - The dice mode.
 * @returns {string} The d20 expression.
 */
function die(mode) {
  return mode === "adv" ? "2d20kh1" : mode === "dis" ? "2d20kl1" : "1d20";
}
/**
 * The "Dice" dropdown used by roll dialogs.
 *
 * @returns {string} A dropdown for choosing normal / advantage / disadvantage.
 */
const rollMode = () =>
  select("mode", "Dice", {normal: "Normal", adv: "Advantage", dis: "Disadvantage"}, "normal");

/**
 * Does the actor have this proficiency (a racial free one, or an owned proficiency item)?
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {string} name - A proficiency name.
 * @returns {boolean} True if the actor has it.
 */
function trained(a, name) {
  return Boolean(
    name &&
    (a.system.derived.free.includes(name) ||
      a.items.some(i => i.type === "proficiency" && i.name === name)),
  );
}

/**
 * IDs of the targets an attack roll hits. A natural 1 always misses and a natural 20 always hits.
 *
 * @param {EcoTargetDefense[] | undefined} targetDefenses - The targets' Defense values.
 * @param {number | undefined} face - The kept natural d20.
 * @param {number} total - The roll total.
 * @returns {string[]} IDs of targets hit.
 */
const hitIds = (targetDefenses, face, total) =>
  targetDefenses
    ?.filter(t => face !== 1 && (face === 20 || !t.defense || total >= t.defense))
    .map(t => t.id) ?? [];

/**
 * Roll a d20 check, post it to chat and report the result.
 *
 * @param {EcoActorDoc} a - The rolling actor.
 * @param {string} title - Name shown on the roll.
 * @param {string} stat - Attribute key whose score is added (ignored when `fixed` is given).
 * @param {number | string} bonus - Situational modifier.
 * @param {"normal" | "adv" | "dis"} mode - Dice mode.
 * @param {[string, number][]} targets - [name, DN] pairs used to word the result for each target.
 * @param {boolean | number} skill - true = +3 trained bonus, a number = that bonus, falsy = untrained.
 * @param {number | null} [fixed] - A recorded attack total to use instead of attribute + training.
 * @param {object | null} [attackFX] - Attack animation data (see sendRoll).
 * @param {string[]} [reactionNotes] - Extra text from Ward reactions, appended to the flavor.
 * @returns {Promise<EcoD20Result>} The natural die, final total and the IDs of the targets hit.
 */
async function d20(
  a,
  title,
  stat,
  bonus,
  mode,
  targets,
  skill,
  fixed = null,
  attackFX = null,
  reactionNotes = [],
) {
  const training = skill === true ? 3 : n(skill);
  let surge = 0;
  // A Surge leaves a one-use +2 on the next check. The active GM claims it atomically so two
  // clients cannot both use it.
  if (surgePending(a) || (game.users.activeGM && a.items.some(isSurge))) {
    try {
      surge = (
        await requestResources(a, {type: "surgeCheck", amount: 0, shots: 0, unitCost: 0, limit: 0})
      ).bonus;
    } catch (error) {
      ui.notifications.error("Surge check cancelled: " + error.message);
      throw error;
    }
  }
  bonus = n(bonus) + surge;
  const r =
    fixed === null
      ? await new foundry.dice.Roll(die(mode) + " + @score + @training + @modifier", {
          score: a.system.derived.scores[stat] ?? 0,
          training,
          modifier: n(bonus),
        }).evaluate()
      : await new foundry.dice.Roll(die(mode) + " + @listed + @modifier", {
          listed: fixed,
          modifier: n(bonus),
        }).evaluate();
  // With advantage / disadvantage two dice are rolled; the kept one is still "active".
  const face = r.dice[0].results.find(v => v.active !== false)?.result;
  const results = (targets.length ? targets : [["", 0]]).map(
    ([name, dn]) =>
      (name ? esc(name) + " · " : "") +
      (dn ? "Target " + n(dn) + " · " : "") +
      interpret(face, r.total, dn),
  );
  const hits = hitIds(attackFX?.targetDefenses, face, r.total);
  // The animation module wants the hit list, not the raw defenses.
  const fx = attackFX && {...attackFX, hits};
  if (fx) delete fx.targetDefenses;
  await sendRoll(
    a,
    r,
    "<strong>" +
      esc(title) +
      "</strong> · " +
      (fixed === null ? esc(STATS[stat]) : "Recorded attack " + String(fixed)) +
      (training && fixed === null ? " · trained " + (training >= 0 ? "+" : "") + training : "") +
      (surge ? " · Surge +2" : "") +
      (reactionNotes.length ? " · " + esc(reactionNotes.join("; ")) : "") +
      "<br>" +
      results.join("<br>"),
    fx,
  );
  return {face, total: r.total, hits};
}

// ---------------------------------------------------------------------------
// Attribute / skill tests and character creation
// ---------------------------------------------------------------------------

/**
 * Roll an attribute test, or a proficiency test when `item` is given.
 * `kind` is accepted for the caller's convenience but the dialog decides everything.
 *
 * @param {EcoActorDoc} a - The rolling actor.
 * @param {string} key - Attribute key.
 * @param {string} kind - Unused; kept for callers.
 * @param {EcoItemDoc | {name: string}} [item] - A proficiency (or named free skill) for a skill test.
 * @returns {Promise<EcoD20Result | undefined>} The roll, or undefined if cancelled.
 */
export async function test(a, key, kind, item) {
  const label = item?.name ?? STATS[key];
  // A proficiency lets the player pick which attribute applies; a plain attribute test does not.
  const pick = item ? select("stat", "Attribute", STATS, key) : "";
  const prof = item ? "" : checkbox("trained", "Relevant proficiency (+3)");
  const answer = await ask(
    label,
    pick +
      number("target", "Difficulty", 12, 1) +
      number("bonus", "Situational modifier", 0) +
      prof +
      rollMode(),
  );
  if (!answer) return;
  return d20(
    a,
    label,
    answer.stat ?? key,
    answer.bonus,
    answer.mode,
    [["", n(answer.target)]],
    item ? (item.system?.trainingBonus ?? 3) : answer.trained === "on",
  );
}

/**
 * Character creation: roll 4d6-drop-lowest eight times, let the player assign each result to a
 * trait, then replace the base scores. Racial adjustments are applied separately, afterwards.
 *
 * @param {EcoActorDoc} a - The actor being created.
 * @returns {Promise<ChatMessage | undefined>}
 */
export async function generate(a) {
  if (
    !(await foundry.appv1.api.Dialog.confirm({
      title: "Generate eight base traits",
      content:
        "<p>Replace all six core and two additional base scores? Existing racial adjustments remain. This is character creation, not level advancement.</p>",
      defaultYes: false,
    }))
  )
    return;
  const stats = Object.keys(STATS);
  const dice = await Promise.all(
    Array.from({length: stats.length}, () => new foundry.dice.Roll("4d6kh3").evaluate()),
  );
  // Which roll is assigned to each trait (as an index string); starts in rolled order.
  let selected = stats.map((_, i) => String(i));
  const vals = Object.fromEntries(
    dice.map((r, i) => [
      String(i),
      "Roll " +
        (i + 1) +
        " · " +
        r.total +
        " (" +
        r.dice[0].results.map(d => d.result).join(", ") +
        ")",
    ]),
  );
  // Keep asking until every roll is used exactly once. The dice are NOT re-rolled on a retry.
  while (true) {
    const result = await ask(
      "Assign eight trait scores",
      "<p>Choose each roll once. Applying replaces the eight base scores before racial adjustments.</p>" +
        stats.map((s, i) => select(s, STATS[s], vals, selected[i])).join(""),
      "Assign scores",
    );
    if (!result) return;
    selected = stats.map(s => result[s]);
    if (new Set(selected).size === stats.length && selected.every(v => Object.hasOwn(vals, v)))
      break;
    ui.notifications.warn("Use each roll once. Your dice have been kept.");
  }
  const update = Object.fromEntries(
    stats.map((s, i) => ["system.base." + s, dice[n(selected[i])].total]),
  );
  await a.update(update);
  return message(
    a,
    "Eight trait scores assigned",
    stats.map((s, i) => STATS[s] + " " + dice[n(selected[i])].total).join(" · "),
  );
}

// ---------------------------------------------------------------------------
// Turn bookkeeping and per-actor locking
// ---------------------------------------------------------------------------

/**
 * True if the actor already spent this turn's Action on switching weapon mode.
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {string | null} stamp - This turn's identifier.
 * @returns {boolean} True if the actor already switched mode this turn.
 */
function switchedThisTurn(a, stamp) {
  return stamp && a.getFlag("eco-age", "modeSwitchTurn") === stamp;
}

/**
 * Prevent overlapping attack/reload actions on the same client from spending the same inventory
 * twice. Other connected clients still need Foundry-side arbitration (the GM authority).
 */
const activeActorActions = new Set();
/**
 * Run an action unless another is already running for the same actor.
 *
 * @template T
 * @param {EcoActorDoc} actor - The actor.
 * @param {string} label - What the action is (for messages).
 * @param {() => Promise<T>} operation - The work to run.
 * @returns {Promise<T | undefined>}
 */
async function exclusiveActorAction(actor, label, operation) {
  const key = actor?.uuid ?? actor?.id;
  if (!key) return ui.notifications.warn(`Eco Age: cannot ${label} without an actor.`);
  if (activeActorActions.has(key))
    return ui.notifications.warn(
      `Eco Age: another action is already processing for this character.`,
    );
  activeActorActions.add(key);
  try {
    return await operation();
  } finally {
    activeActorActions.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Reloading
// ---------------------------------------------------------------------------

/**
 * Reload a weapon from its linked ammunition reserve.
 *
 * @param {EcoActorDoc} a - The owner.
 * @param {EcoItemDoc} item - The weapon.
 * @returns {Promise<unknown>}
 */
export async function reloadItem(a, item) {
  return exclusiveActorAction(a, "reload", () => reloadItemInternal(a, item));
}

/**
 * The reload steps, run while the actor is locked.
 *
 * @param {EcoActorDoc} a - The owner.
 * @param {EcoItemDoc} item - The weapon.
 * @returns {Promise<unknown>}
 */
async function reloadItemInternal(a, item) {
  if (!a?.isOwner || !item || item.parent?.id !== a.id)
    return ui.notifications.warn("You must own this weapon to reload it.");
  const s = item.system;
  if (item.type !== "weapon" || s.resource !== "stock")
    return ui.notifications.warn("This weapon does not use reloadable ammunition or charges.");
  const capacity = loadedCapacity(a, item);
  const stock = stockFor(a, item);
  if (
    !Number.isSafeInteger(capacity) ||
    capacity <= 0 ||
    !Number.isSafeInteger(stock) ||
    stock < 0 ||
    stock > capacity
  )
    return ui.notifications.warn(
      "This weapon has an invalid loaded stock or capacity; correct its item data before reloading.",
    );
  const missing = Math.max(0, capacity - stock);
  if (!missing) return ui.notifications.info(`${item.name} is already fully loaded.`);

  // Ammunition comes from a separate "reserve" gear item linked on the weapon sheet.
  // It is never created for free.
  const reserveId = s.ammoItemId;
  if (!reserveId)
    return ui.notifications.warn(
      "Link an ammunition reserve item on the weapon sheet before reloading. Ammo is never created for free.",
    );
  const reserve = a.items.get(reserveId);
  if (!reserve || reserve.id === item.id)
    return ui.notifications.warn("Linked ammunition reserve not found on this character.");
  if (reserve.type !== "gear")
    return ui.notifications.warn(
      "Reserve must be a gear item whose quantity tracks spare ammunition or charges.",
    );
  const available = Number(reserve.system.quantity);
  if (!Number.isSafeInteger(available) || available < 0)
    return ui.notifications.warn("This ammunition reserve has an invalid quantity.");
  if (!available) return ui.notifications.warn(`${reserve.name} has no ammunition remaining.`);

  const maxLoad = Math.min(missing, available);
  const choice = await ask(
    `Reload ${item.name}`,
    `<p>Loaded ${stock}/${capacity} · ${esc(reserve.name)} reserve: ${available}</p>` +
      number("amount", "Rounds / charges to load", maxLoad, 1, maxLoad),
    "Reload",
  );
  if (!choice) return;
  const amount = Math.floor(n(choice.amount));
  if (amount < 1 || amount > maxLoad) return ui.notifications.warn("Invalid reload quantity.");

  // The dialog may have been open for a while. Re-fetch current values after confirmation
  // and never spend more than the current reserve.
  const now = a.items.get(item.id);
  const ammo = a.items.get(reserveId);
  if (
    !now ||
    !ammo ||
    !Number.isSafeInteger(Number(ammo.system.quantity)) ||
    !Number.isSafeInteger(stockFor(a, now)) ||
    !Number.isSafeInteger(loadedCapacity(a, now)) ||
    ammo.system.quantity < amount ||
    stockFor(a, now) + amount > loadedCapacity(a, now) ||
    stockFor(a, now) < 0
  )
    return ui.notifications.warn("Reload quantities changed; please retry.");
  try {
    await requestResources(a, {
      type: "reload",
      itemId: now.id,
      ammoId: ammo.id,
      amount,
      shots: 0,
      unitCost: 0,
      limit: 0,
    });
  } catch (error) {
    return ui.notifications.warn("Reload rejected: " + error.message);
  }
  await message(a, "Reload", `${item.name}: +${amount} charges/rounds from ${ammo.name}.`);
}

// ---------------------------------------------------------------------------
// Using an item (attack, power, feature, consumable)
// ---------------------------------------------------------------------------

/**
 * Use an item: attack, power, feature or consumable.
 *
 * @param {EcoActorDoc} a - The owner.
 * @param {EcoItemDoc} item - The weapon, power, feature or consumable.
 * @returns {Promise<unknown>}
 */
export async function useItem(a, item) {
  return exclusiveActorAction(a, "use an item", () => useItemInternal(a, item));
}

/**
 * Does the actor miss the item's race / class / affinity / level requirement?
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {EcoItemSystem} s - The item's system data.
 * @returns {boolean} True if a requirement is not met.
 */
function failsPrerequisites(a, s) {
  return Boolean(
    (s.requireRace && canonicalRace(a.system.race) !== canonicalRace(s.requireRace)) ||
    (s.requireClass && a.system.career !== s.requireClass) ||
    (s.requireAffinity && a.system.affinity !== s.requireAffinity) ||
    a.system.level < s.minLevel,
  );
}

/**
 * Uses per period. Some mechanics raise the listed limit. (The GM re-derives this independently.)
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {EcoItemSystem} s - The item's system data.
 * @returns {number} Uses per period (0 = unlimited).
 */
function usageLimit(a, s) {
  if (s.mechanic === "superNova") return Math.max(1, s.limit);
  if (s.mechanic === "guardian" && a.system.level >= 6) return Math.max(2, s.limit);
  return s.limit;
}

/**
 * Eco Cluster consumable: confirm, then ask the GM to apply it to the current scene's allowance.
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {EcoItemDoc} item - The cluster.
 * @returns {Promise<unknown>}
 */
async function useCluster(a, item) {
  const sceneId = canvas?.scene?.id;
  if (!sceneId) return ui.notifications.warn("Open the character’s scene first.");
  if (
    !(await ask(
      item.name,
      "<p>" +
        esc(consumableDescription(item)) +
        "</p><p>Used here: " +
        clusterCount(a, sceneId) +
        "/3.</p>",
      "Consume",
    ))
  )
    return;
  try {
    const result = await requestResources(a, {
      type: "cluster",
      itemId: item.id,
      sceneId,
      amount: 0,
      shots: 0,
      unitCost: 0,
      limit: 0,
    });
    return message(
      a,
      item.name,
      "Restored " +
        result.restored +
        " " +
        ecoLabel(result.color) +
        " Eco · " +
        result.count +
        "/3 clusters used in scene.",
    );
  } catch (e) {
    return ui.notifications.warn(e.message);
  }
}

/**
 * Equip a different weapon mode. Costs a full Action, so it is refused if the mode was already
 * switched this turn. Returns after the player confirms or cancels.
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {EcoItemDoc} item - The weapon to equip.
 * @param {EcoItemSystem} s - Its system data.
 * @param {string | null} stamp - This turn's identifier.
 * @returns {Promise<unknown>}
 */
async function switchMode(a, item, s, stamp) {
  if (switchedThisTurn(a, stamp))
    return ui.notifications.warn("You have already used your Action to switch modes this turn.");
  const swap = await ask(
    "Switch equipped mode",
    "<p>Equip " + esc(item.name) + " for one full Action. You can fire on a later Action.</p>",
    "Switch mode",
  );
  if (!swap) return;
  // A mode can become invalid while the confirmation dialog is open.
  if (a.items.get(item.id) !== item || !a.isOwner)
    return ui.notifications.warn("This mode is no longer available on the character.");
  await a.update({["system.modes." + s.platform]: item.id});
  if (stamp) await a.setFlag("eco-age", "modeSwitchTurn", stamp);
  // Selection is recorded only after a confirmed switch, never on a cancelled dialog.
  if (item.type === "weapon" && a.getFlag("eco-age", "hudWeaponId") !== item.id)
    await a.setFlag("eco-age", "hudWeaponId", item.id);
  await message(a, "Mode switched", item.name + " · one full Action.");
}

/**
 * Tokens the user has targeted in the current scene.
 *
 * @returns {Token[]} Tokens the user targeted in this scene.
 */
const targetedTokens = () =>
  Array.from(game.user.targets).filter(t => t.actor && t.document?.parent?.id === canvas.scene?.id);

/**
 * Build and show the "use" dialog for an item. Which controls appear depends on the item:
 * attack options, Ward recipient, Light Eco choice, crystal fuel, multi-shot and so on.
 * Resolves with the form values, or null if cancelled.
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {EcoItemDoc} item - The item.
 * @param {EcoItemSystem} s - Its system data.
 * @param {Token[]} ts - The targeted tokens.
 * @param {{multi: boolean, attacks: boolean, fixed: number | null}} opts - Whether it fires several shots, makes attack rolls, or has a recorded attack total.
 * @returns {Promise<Record<string, string> | null>} The form values, or null if cancelled.
 */
function promptUse(a, item, s, ts, {multi, attacks, fixed}) {
  const ownTraining = trained(a, s.proficiency);
  // Controls only relevant to attacks.
  const attackFields = attacks
    ? (fixed !== null
        ? "<p>Recorded attack: d20 " + (fixed >= 0 ? "+ " : "− ") + Math.abs(fixed) + "</p>"
        : select(
            "stat",
            "Roll with",
            /mgt\s*\/\s*agi/i.test(s.recordedAttack) ? {mgt: "Might", agi: "Agility"} : STATS,
            s.stat,
          ) + checkbox("training", "Apply one +3 proficiency bonus", ownTraining)) +
      number("bonus", "Situational modifier", 0) +
      rollMode()
    : "";
  // With no token targeted, let the player type a Defense/DN to compare against.
  const chooseTarget =
    attacks && !ts.length ? number("target", "Defense or DN (optional)", "", 1) : "";
  const short = esc(isSurge(item) ? "Self" : s.range || s.timing);
  const costLabel =
    s.resource === "none" ? "" : " · " + esc(s.cost) + " " + esc(s.resource) + " per use";
  const light =
    s.mechanic === "light"
      ? select(
          "light",
          "Choose effect",
          {
            heal: "Heal allies within 15 ft",
            shield: "+5 Defense for one round",
            fly: "Fly for the duration",
          },
          "heal",
        )
      : "";
  const ricochet =
    s.mechanic === "beamReflexor" || /beam reflexor/i.test(item.name)
      ? checkbox("ricochet", "Attempt a ricochet (additional charge only on a successful hit)")
      : "";
  const brace =
    s.mechanic === "vulcanCannon" ? checkbox("braced", "Braced or flying straight") : "";
  // Eco crystals can pay for a power instead of the personal pool.
  const compatibleCrystals = Array.from(a.items).filter(i =>
    crystalCompatible(item, i, Math.max(1, Number(s.cost)), 1),
  );
  const fuelOptions = compatibleCrystals.length
    ? select(
        "crystalId",
        "Fuel source",
        {
          "": "Personal Eco pool",
          ...Object.fromEntries(
            compatibleCrystals.map(i => [i.id, i.name + " ×" + i.system.quantity]),
          ),
        },
        "",
      )
    : "";
  const wardOptions = isWard(item)
    ? select(
        "wardTarget",
        "Ward recipient",
        {"": "Self", ...Object.fromEntries(ts.map(t => [t.document.uuid, t.name]))},
        "",
      ) +
      (game.combat?.started
        ? select(
            "reactionMode",
            "Activation timing",
            {
              action: "Action",
              reaction: "Reaction to incoming attack (GM adjudicates trigger)",
            },
            "action",
          )
        : "")
    : "";
  const description = isSurge(item)
    ? "<p>Once per encounter. Restore 1d6 Light Eco (up to maximum); +2 on the next check.</p>"
    : s.description
      ? "<p>" + esc(s.description) + "</p>"
      : "";
  return ask(
    item.name,
    "<p>" +
      short +
      costLabel +
      "</p>" +
      description +
      wardOptions +
      light +
      brace +
      ricochet +
      fuelOptions +
      (multi ? number("shots", "Shots this Action", 1, 1, s.shots) : "") +
      (s.variableCost ? number("cost", "Charge expenditure", s.cost, s.cost, s.variableCost) : "") +
      attackFields +
      chooseTarget +
      (ts.length > 1 && multi
        ? select(
            "spread",
            "Target allocation",
            {cycle: "Alternate through targeted tokens", first: "All shots at first target"},
            "cycle",
          )
        : ""),
    "Use",
  );
}

/**
 * Work out how many shots are fired and what they cost, rejecting bad item data or a bad request.
 * Invalid quantity/cost data must never turn into fractional or negative stock.
 * Returns {shots, cost, chosenCost} or {warn: message}.
 *
 * @param {EcoItemSystem} s - The item's system data.
 * @param {Record<string, string>} form - The submitted form.
 * @returns {{shots: number, cost: number, chosenCost: number} | {warn: string}} The plan or a warning.
 */
function planCost(s, form) {
  const maxShots = Number(s.shots);
  const baseCost = Number(s.cost);
  // Variable-cost items let the player choose any cost between the base cost and the maximum.
  const chosenCost = s.variableCost
    ? Math.max(baseCost, Math.min(Number(s.variableCost), Number(form.cost)))
    : baseCost;
  if (
    !Number.isSafeInteger(maxShots) ||
    maxShots < 1 ||
    !Number.isSafeInteger(baseCost) ||
    baseCost < 0 ||
    !Number.isSafeInteger(chosenCost) ||
    chosenCost < 0
  )
    return {warn: "This item has an invalid shots or resource cost configuration."};
  const shots = Number(form.shots ?? 1);
  if (!Number.isSafeInteger(shots) || shots < 1 || shots > maxShots)
    return {warn: "Invalid number of shots requested."};
  const cost = shots * chosenCost;
  if (!Number.isSafeInteger(cost) || cost < 0)
    return {warn: "This attack's total resource cost is invalid."};
  return {shots, cost, chosenCost};
}

/**
 * The damage / effect formula for this use, after level-based and Light Eco overrides.
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {EcoItemSystem} s - The item's system data.
 * @param {Record<string, string>} form - The submitted form.
 * @returns {string} The formula (may be empty).
 */
function damageFormula(a, s, form) {
  let formula = s.damage;
  if (s.mechanic === "trainedStrikes" && a.system.level >= 9) formula = "1d10";
  if (s.mechanic === "restoringPalm" && a.system.level >= 3)
    formula = "2d6 + " + Math.max(0, a.system.derived.scores.ins);
  if (form.light === "heal") formula = "2d6";
  return formula;
}

/**
 * Check that the actor can pay for this use BEFORE any shot is rolled (the GM re-checks too).
 * Returns {crystalId} on success, or {warn} with the reason it cannot be afforded.
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {EcoItemDoc} item - The item as first used.
 * @param {EcoItemDoc} currentItem - The item re-fetched after the dialog.
 * @param {EcoItemSystem} s - Its current system data.
 * @param {Record<string, string>} form - The submitted form.
 * @param {{cost: number, shots: number}} plan - The total cost and shots.
 * @returns {{crystalId: string} | {warn: string}} The crystal chosen, or a warning.
 */
function checkAffordable(a, item, currentItem, s, form, {cost, shots}) {
  const resource = s.resource;
  const actorKey =
    resource === "eco" ? ecoKey(a.system, currentItem) : {fuel: "fuel", boost: "boost"}[resource];
  if (resource === "eco" && !actorKey)
    return {warn: "GM: assign this ability an unambiguous Eco color."};
  const crystalId = form.crystalId || "";
  const crystal = crystalId ? a.items.get(crystalId) : null;
  if (crystalId && !crystalCompatible(currentItem, crystal, cost, shots))
    return {warn: "This crystal cannot fuel that use."};
  if (item.type === "weapon" && resource === "stock" && cost < 1 && s.mechanic !== "superNova")
    return {warn: "Configure at least 1 ammunition/charge cost for this weapon."};
  const available = Number(
    actorKey ? foundry.utils.getProperty(a.system, actorKey) : stockFor(a, currentItem),
  );
  if (resource !== "none" && (!Number.isSafeInteger(available) || available < 0))
    return {warn: "Invalid current resource value; correct the character or item before using it."};
  // Super Nova drains all other Dark-Morph charge pools; these do not replace its daily limit.
  const darkCharges =
    s.mechanic === "superNova"
      ? a.items.filter(
          i =>
            i.id !== item.id &&
            i.system.platform === "morph" &&
            /dark/i.test(i.system.color) &&
            i.system.resource === "stock" &&
            stockFor(a, i) > 0,
        )
      : [];
  if (
    s.mechanic === "superNova" &&
    !darkCharges.length &&
    !(s.resource === "stock" && stockFor(a, currentItem) > 0)
  )
    return {warn: "Super Nova requires available Dark Morph Gun charges."};
  if (
    resource !== "none" &&
    !(s.mechanic === "superNova" && resource === "stock") &&
    !crystal &&
    available < cost
  )
    return {warn: "Insufficient " + resource + " for this use."};
  return {crystalId};
}

/**
 * The tracked combatant for an unlinked token's actor (needed for per-combatant conditions).
 *
 * @param {EcoActorDoc} a - The actor.
 * @returns {object | undefined} Its combatant in the active combat.
 */
function trackedCombatantFor(a) {
  return Array.from(game.combat?.combatants ?? []).find(
    c =>
      c.tokenId === a.token?.id &&
      (game.combat?.scene?.id === a.token?.parent?.id ||
        game.combat?.sceneId === a.token?.parent?.id),
  );
}

/**
 * Fire one shot of an attack roll (to-hit, optional ricochet charge, then damage on a hit).
 * Returns "stop" if the whole action must be abandoned (the Ward window failed).
 *
 * @param {EcoActorDoc} a - The attacker.
 * @param {EcoItemDoc} item - The item.
 * @param {EcoItemSystem} s - Its system data.
 * @param {Record<string, string>} form - The submitted form.
 * @param {Token[]} ts - The targeted tokens.
 * @param {{i: number, shots: number, label: string, fixed: number | null, healing: boolean, formula: string}} shot - Which shot this is.
 * @returns {Promise<"stop" | undefined>} "stop" if the whole action must be abandoned.
 */
async function rollAttackShot(a, item, s, form, ts, {i, shots, label, fixed, healing, formula}) {
  // "area" attacks make one roll against every target; otherwise each shot picks one target.
  const chosen =
    s.shape === "area" ? ts : ts.length ? [ts[form.spread === "first" ? 0 : i % ts.length]] : [];
  // Vulcan Cannon's third shot is penalised unless braced.
  const adjustment = s.mechanic === "vulcanCannon" && i === 2 && !form.braced ? -2 : 0;
  // The Choked penalty applies to attacks (not generic checks or saving
  // throws). On unlinked tokens, resolve the specific scene combatant.
  const trackedConditions =
    trackedCombatantFor(a)?.getFlag("eco-age-haven-roster", "encounterConditions") ?? [];
  const attackPenalty = attackConditionModifier(
    a.system.conditions,
    trackedConditions,
    game.combat?.round ?? null,
  );
  const origin = fxOrigin(a);
  let reactionNotes = [];
  let defense = chosen.map(t => ({id: t.id, defense: t.actor.system.derived.defense}));

  // GM window is before the d20 (and therefore before damage). Use the GM's
  // returned Defense values, not a potentially stale player-side actor cache.
  if (
    origin &&
    chosen.length &&
    game.combat?.started &&
    (game.combat.scene?.id ?? game.combat.sceneId) === canvas.scene.id &&
    game.settings.get("eco-age", "incomingWardWindow")
  ) {
    try {
      const result = await requestResources(a, {
        type: "incomingWard",
        itemId: item.id,
        sceneId: canvas.scene.id,
        originId: origin.id,
        targetIds: chosen.map(t => t.id),
      });
      defense = result.defenses;
      reactionNotes = result.notes;
    } catch (error) {
      ui.notifications.error(
        "Attack stopped before roll; resources already committed. GM reconcile before retrying: " +
          error.message,
      );
      return "stop";
    }
  }

  // Data for the attack-animation module.
  const fx = origin
    ? {
        scene: canvas.scene.id,
        origin: origin.id,
        targets: chosen.map(t => t.id),
        targetDefenses: defense,
        actorType: a.type,
        itemId: item.id,
        itemName: item.name,
        itemType: item.type,
        shape: s.shape,
        color: s.color,
        group: s.group,
        mechanic: s.mechanic,
        platform: s.platform,
        range: s.range,
        damage: s.damage,
        shot: i + 1,
        totalShots: shots,
      }
    : null;
  const hit = await d20(
    a,
    label,
    form.stat,
    n(form.bonus) + adjustment + attackPenalty,
    form.mode,
    chosen.length
      ? chosen.map(t => [t.name, defense.find(d => d.id === t.id).defense])
      : [["", n(form.target)]],
    form.training === "on",
    fixed,
    fx ?? {targetDefenses: defense},
    reactionNotes,
  );

  // Beam Reflexor ricochet: an extra charge, paid only if the shot actually hit something.
  if (form.ricochet === "on" && s.resource === "stock" && hit.hits.length) {
    const live = a.items.get(item.id);
    if (live && stockFor(a, live) > 0) {
      try {
        await requestResources(a, {
          type: "bonusSpend",
          itemId: item.id,
          amount: 1,
          shots: 0,
          unitCost: 0,
          limit: 0,
        });
        await message(
          a,
          "Beam Reflexor ricochet",
          `${item.name}: 1 additional charge spent on successful ricochet.`,
        );
      } catch (error) {
        ui.notifications.warn("Beam Reflexor ricochet charge unavailable: " + error.message);
      }
    } else
      ui.notifications.warn("Beam Reflexor hit, but no extra charge remains for the ricochet.");
  }

  if (formula) {
    // Keep untargeted rolls manual, and do not roll damage on a targeted miss.
    if (chosen.length && !hit.hits.length) return;
    const damage = await new foundry.dice.Roll(formula, a.getRollData()).evaluate();
    const payload = origin
      ? combatPayload({item, origin, targets: hit.hits, healing, shot: i + 1})
      : null;
    if (payload) payload.rollIndex = 0;
    await sendRoll(
      a,
      damage,
      "<strong>" +
        esc(label) +
        "</strong> · " +
        (healing ? "Healing" : "Damage") +
        (payload ? " (automatic on hit)" : " (apply manually: no target or origin token)"),
      null,
      payload,
    );
  }
}

/**
 * A non-attack effect: roll damage / healing straight at the selected targets, no to-hit roll.
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {EcoItemDoc} item - The item.
 * @param {Token[]} ts - The targeted tokens.
 * @param {{i: number, label: string, healing: boolean, formula: string}} shot - Which shot this is.
 * @returns {Promise<void>}
 */
async function rollEffectShot(a, item, ts, {i, label, healing, formula}) {
  const origin = fxOrigin(a);
  const damage = await new foundry.dice.Roll(formula, a.getRollData()).evaluate();
  // Untargeted healing applies to the user.
  const payload = origin
    ? combatPayload({
        item,
        origin,
        targets: ts.length ? ts : healing ? [origin] : [],
        healing,
        shot: i + 1,
        noAttack: true,
      })
    : null;
  if (payload) payload.rollIndex = 0;
  await sendRoll(
    a,
    damage,
    "<strong>" +
      esc(label) +
      "</strong> · " +
      (healing ? "Healing" : "Effect") +
      (payload
        ? " (automatic on selected targets)"
        : " (apply manually: no target or origin token)"),
    null,
    payload,
  );
}

/**
 * The full "use an item" flow:
 *   1. Pre-checks that need no dialog (ownership, prerequisites, limits, mode switching).
 *   2. A dialog collects the player's choices.
 *   3. The choices are re-validated, because the world may have changed while the dialog was open.
 *   4. The active GM spends the resources (nothing is rolled if that fails).
 *   5. Each shot is rolled and posted.
 *
 * @param {EcoActorDoc} a - The owner.
 * @param {EcoItemDoc} item - The item.
 * @returns {Promise<unknown>}
 */
async function useItemInternal(a, item) {
  // Do not allow hotbar macros with stale or unauthorized items to spend resources.
  if (!a?.isOwner || !item?.id || a.items.get(item.id) !== item)
    return ui.notifications.warn(
      "Eco Age: this action requires an item owned by the current character.",
    );
  let s = item.system;

  // --- 1. Pre-checks ---------------------------------------------------------------------
  const consumable = ecoConsumable(item);
  if (consumable?.kind === "cluster") return useCluster(a, item);
  if (consumable?.kind === "crystal")
    return ui.notifications.info(
      "Select this crystal as the fuel source when using a compatible Eco power.",
    );
  if (failsPrerequisites(a, s))
    return ui.notifications.warn("This actor does not meet the listed prerequisites.");
  // Human Guise is an innate Metal Head power; it is handled by the form system instead.
  if (item.type === "power" && item.name === "Human Guise" && s.requireRace === "Metal Head") {
    if (a.system.tokenForms.active === "human")
      return ui.notifications.info("Human Guise is already active.");
    if (await changeForm(a, "human"))
      return message(a, "Human Guise", "Assumed the fixed human identity for 2 Eco.");
    return;
  }
  const limit = usageLimit(a, s);
  if (limit && s.used >= limit)
    return ui.notifications.warn("This ability has used its allowance for this " + s.period + ".");
  if (s.mechanic === "staff" && !trained(a, "Precursor Staff"))
    return ui.notifications.warn("Add the Precursor Staff proficiency to use this relic ability.");
  const stamp = currentTurnStamp(a);
  // Using a weapon platform that is not currently equipped means switching modes instead.
  if (s.platform && a.system.modes[s.platform] !== item.id) return switchMode(a, item, s, stamp);
  if (!reactionKind(item) && switchedThisTurn(a, stamp))
    return ui.notifications.warn(
      "Mode switching used your full Action this turn. Fire on your next turn.",
    );

  // --- 2. Ask the player ---------------------------------------------------------------
  const multi = s.shots > 1;
  const attacks = s.check;
  const fixed = s.attackTotal ?? null; // a recorded attack total replaces attribute + training
  const ts = targetedTokens();
  const form = await promptUse(a, item, s, ts, {multi, attacks, fixed});
  if (!form) return;

  // --- 3. Re-validate against live data -----------------------------------------------------
  // Dialogs can remain open while other clients or the GM change inventory.
  // Revalidate live stock, mode and limited-use allowances before committing.
  const currentItem = a.items.get(item.id);
  if (!currentItem || currentItem.type !== item.type)
    return ui.notifications.warn("This item no longer exists on the character.");
  s = currentItem.system;
  if (s.platform && a.system.modes[s.platform] !== item.id)
    return ui.notifications.warn(
      "The equipped weapon mode changed while the action dialog was open. Try again.",
    );
  if (
    (!reactionKind(currentItem) || (isWard(currentItem) && form.reactionMode !== "reaction")) &&
    switchedThisTurn(a, currentTurnStamp(a))
  )
    return ui.notifications.warn("Mode switching used your Action this turn.");
  const latestLimit = usageLimit(a, s);
  if (latestLimit && s.used >= latestLimit)
    return ui.notifications.warn("This ability has reached its usage limit.");

  // Verify a complete multi-shot action can be paid for BEFORE any shot rolls.
  const costPlan = planCost(s, form);
  if (costPlan.warn) return ui.notifications.warn(costPlan.warn);
  const {shots, cost, chosenCost} = costPlan;
  const formula = damageFormula(a, s, form);
  if (formula && !foundry.dice.Roll.validate(formula))
    return ui.notifications.error("Edit the item's damage or effect formula before rolling.");
  const affordable = checkAffordable(a, item, currentItem, s, form, {cost, shots});
  if (affordable.warn) return ui.notifications.warn(affordable.warn);
  const {crystalId} = affordable;

  // --- 4. Spend resources --------------------------------------------------------------------
  // The active GM serializes spending across every client before any attack rolls.
  // If it cannot confirm the mutation, we do not roll or animate the action.
  let transaction;
  try {
    transaction = await requestResources(a, {
      type: "spend",
      itemId: item.id,
      amount: cost,
      shots,
      unitCost: chosenCost,
      limit: latestLimit || 0,
      modeId: s.platform || "",
      stamp: currentTurnStamp(a) || "",
      superNova: s.mechanic === "superNova",
      crystalId,
      wardTokenUuid: form.wardTarget || "",
      reactionMode: form.reactionMode || "",
    });
  } catch (error) {
    return ui.notifications.warn("Attack cancelled: " + error.message);
  }

  // Some powers resolve entirely in a chat card; nothing is rolled.
  if (transaction.surge)
    return message(
      a,
      item.name,
      `Rolled 1d6: ${transaction.rolled}. Restored ${transaction.restored} ${colored(a.system) ? "Light " : ""}Eco; +2 on the next ability, skill or attack check. Once per encounter.`,
    );
  if (isWard(currentItem))
    return message(
      a,
      item.name,
      `${transaction.reaction ? "Reaction · " : "Action · "}${transaction.wardTarget ?? a.name}: +4 Defense. ${transaction.wardTimed ? "Expires after one combat round." : "Outside combat: expires after one Foundry world-time round, at the start of the next tracked encounter for the recipient, or when the GM advances their turn."}`,
    );
  if (reactionKind(currentItem) && !isWard(currentItem))
    return message(
      a,
      item.name,
      (transaction.reaction ? "Reaction recorded. " : "GM-managed reaction. ") +
        (s.description || s.timing) +
        " Resolve the trigger, target and effect manually with the GM.",
    );

  // Brood Warden's Apex Adaptation ends an active Human Guise.
  if (
    item.name === "Apex Adaptation" &&
    s.requireClass === "Brood Warden" &&
    a.system.tokenForms.active === "human"
  )
    await a.update(endingGuise());
  // Once spent, update the HUD weapon only after confirmed expenditure.
  if (item.type === "weapon" && a.getFlag("eco-age", "hudWeaponId") !== item.id)
    await a.setFlag("eco-age", "hudWeaponId", item.id);

  // --- 5. Roll every shot ----------------------------------------------------------------------
  const healing = s.group === "healing" || form.light === "heal";
  for (let i = 0; i < shots; i++) {
    const label = item.name + (multi ? " · " + (i + 1) + "/" + shots : "");
    if (attacks && !healing) {
      const outcome = await rollAttackShot(a, item, s, form, ts, {
        i,
        shots,
        label,
        fixed,
        healing,
        formula,
      });
      if (outcome === "stop") return;
    } else if (formula) {
      await rollEffectShot(a, item, ts, {i, label, healing, formula});
    } else
      await message(
        a,
        label,
        form.light === "shield"
          ? "+5 Defense for one round."
          : form.light === "fly"
            ? "Flight for the duration."
            : s.description || s.timing,
      );
  }
}

// ---------------------------------------------------------------------------
// Health and rests
// ---------------------------------------------------------------------------

/**
 * Manual Health / Hull adjustment: damage (with reduction and temp Health), healing, or Eco healing.
 *
 * @param {EcoActorDoc} a - The actor.
 * @returns {Promise<void>}
 */
export async function changeHealth(a) {
  const answer = await ask(
    a.type === "vehicle" ? "Adjust Hull" : "Adjust Health",
    select(
      "kind",
      "Operation",
      {
        damage: "Take damage",
        heal: "Recover / repair",
        eco: "Green or Light Eco healing",
        herbal: "Biological medicine or herbs",
      },
      "damage",
    ) +
      number("amount", "Rolled or fixed amount", 1, 0) +
      number("reduction", "Applicable damage reduction", 0, 0),
    "Apply",
  );
  if (!answer) return;
  const s = a.system;
  const android = s.race === "Android";
  const raw = Math.max(0, n(answer.amount));
  const change = {};
  let delta = raw; // positive = heal, negative = damage
  if (answer.kind === "damage") {
    // Reduction first, then temporary Health absorbs before real Health drops.
    const amount = Math.max(0, raw - Math.max(0, n(answer.reduction)));
    const absorbed = Math.min(s.tempHp, amount);
    change["system.tempHp"] = s.tempHp - absorbed;
    delta = absorbed - amount;
  } else if (android && answer.kind === "eco")
    delta = Math.floor(raw / 2); // Androids: half effect
  else if (android && answer.kind === "herbal") delta = 0; // Androids: no effect
  change["system.health.value"] = clamp(s.health.value + delta, s.health.max);
  await a.update(change);
  await message(
    a,
    a.type === "vehicle" ? "Hull" : "Health",
    a.system.health.value + " / " + a.system.health.max,
  );
}

/** Titles for each recovery period. */
const RECOVERY_NAMES = {
  short: "Short rest",
  full: "Full rest",
  encounter: "New encounter",
  session: "New session",
  turn: "New turn",
  day: "New day",
};

/**
 * Rest or refresh limited uses: kind is short | full | encounter | session | turn | day.
 *
 * @param {EcoActorDoc} a - The actor.
 * @param {"short" | "full" | "encounter" | "session" | "turn" | "day"} kind - What is recovered.
 * @returns {Promise<unknown>}
 */
export async function recover(a, kind) {
  const short = kind === "short";
  const full = kind === "full";
  // Rests restore Eco. Work out the result first so we can warn when no rests remain.
  let change = null;
  if (short || full) {
    change = rest(a.system, kind);
    if (!change) return ui.notifications.warn("Both Eco-restoring short rests have been used.");
  }
  const explanation = full
    ? "Restore all Eco and renew short-rest allowances."
    : short
      ? "Recover half maximum Eco, rounded down separately for each configured color."
      : "Refresh limited uses for this period.";
  if (!(await ask(RECOVERY_NAMES[kind], "<p>" + explanation + "</p>", "Apply"))) return;
  try {
    await requestResources(a, {
      type: "recover",
      period: kind,
      itemId: "",
      amount: 0,
      shots: 0,
      unitCost: 0,
      limit: 0,
    });
  } catch (error) {
    return ui.notifications.warn("Recovery cancelled: " + error.message);
  }
  // Players cannot reset the GM-managed Monk / Surge counters, so tell them if any exist.
  const protectedCounters =
    !game.user.isGM &&
    ["encounter", "session"].includes(kind) &&
    a.items.some(i => isSurge(i) || reactionKind(i) === "monk");
  return message(
    a,
    RECOVERY_NAMES[kind],
    change
      ? colored(a.system)
        ? poolRows(a.system)
            .map(p => p.label + " " + p.value + "/" + p.max)
            .join(" · ")
        : "Eco " + a.system.eco.value + " / " + a.system.eco.max
      : protectedCounters
        ? "Eligible limited uses refreshed. The GM manages protected Monk and Surge counters; a new tracked encounter resets encounter-limited powers."
        : "Limited uses refreshed.",
  );
}
