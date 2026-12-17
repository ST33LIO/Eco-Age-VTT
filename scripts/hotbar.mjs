/* Hotbar macros for weapons, powers and features.
 * Macros are thin: they only store the actor UUID and item ID, and ask this module to "fire"
 * them. All the rules (costs, modes, limits) are enforced by useItem() in actions.mjs.
 */
import {useItem} from "./actions.mjs";

// Resolve the live owned document on every click. Never snapshot stats, charges,
// ammunition, weapon mode or image inside a macro command.
/**
 * Can this item be put on the hotbar?
 *
 * @param {EcoItemDoc} item - Any item (or nullish).
 * @returns {boolean} True for weapons, powers and features.
 */
const validItem = item => item && ["weapon", "power", "feature"].includes(item.type);
/**
 * The icon to use for an item's macro.
 *
 * @param {EcoItemDoc} item - The item.
 * @returns {string} Its image, or a default sword icon if it has only a generic one.
 */
const imageFor = item =>
  item.img && !["icons/svg/item-bag.svg", "icons/svg/mystery-man.svg"].includes(item.img)
    ? item.img
    : "icons/svg/sword.svg";
/**
 * HTML-escape text before it is shown in a notification.
 *
 * @param {unknown} value - Text to escape.
 * @returns {string} The text with HTML special characters escaped.
 */
const escapeText = value =>
  String(value ?? "").replace(
    /[&<>"']/g,
    c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c],
  );

/**
 * Find the actor a macro refers to, preferring the selected token's own (possibly unlinked) copy.
 *
 * @param {string} actorUuid - The actor's UUID.
 * @returns {EcoActorDoc | Promise<EcoActorDoc | null>} The actor (the selected token's copy if it matches).
 */
function resolveActor(actorUuid) {
  const controlled = canvas?.tokens?.controlled ?? [];
  // Favor the *selected instance* for unlinked tokens, but don't run a macro
  // owned by some other actor merely because a different token was selected.
  if (controlled.length === 1 && controlled[0].actor?.uuid === actorUuid)
    return controlled[0].actor;
  return foundry.utils.fromUuid(actorUuid);
}

/**
 * Run a hotbar macro. `action` is "use", or "switch" for an "Equip" macro.
 *
 * @param {string} actorUuid - The actor's UUID.
 * @param {string} itemId - The item's ID.
 * @param {"use" | "switch"} [action] - What the macro does.
 * @returns {Promise<unknown>}
 */
export async function fire(actorUuid, itemId, action = "use") {
  const actor = await resolveActor(actorUuid);
  if (!actor?.isOwner)
    return ui.notifications.warn("Eco Age: you must own this actor to use its hotbar actions.");
  const item = actor.items?.get(itemId);
  if (!validItem(item))
    return ui.notifications.warn(
      "Eco Age: this action was removed or is no longer usable. Reassign it from the character sheet.",
    );
  if (action === "switch") {
    if (!item.system.platform) return ui.notifications.warn("This weapon has no switchable mode.");
    if (actor.system.modes?.[item.system.platform] === item.id)
      return ui.notifications.info(`${item.name} is already the active mode.`);
  }
  // The core engine enforces its own mode-switch Action, resource costs, checks,
  // reload rules and per-turn restrictions. Do not recreate combat logic here.
  return useItem(actor, item);
}

/**
 * The script stored in the macro. It holds only IDs, never a snapshot of item data.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {EcoItemDoc} item - The item.
 * @param {string} action - "use" or "switch".
 * @returns {string} The macro script.
 */
function commandFor(actor, item, action) {
  return `await game.ecoAgeHotbar.fire(${JSON.stringify(actor.uuid)}, ${JSON.stringify(item.id)}, ${JSON.stringify(action)});`;
}
/**
 * The flags that tie a macro to its actor, item and action.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {EcoItemDoc} item - The item.
 * @param {string} action - "use" or "switch".
 * @returns {{actorUuid: string, actorId: string, itemId: string, action: string}} The flags stored on the macro.
 */
function macroFlags(actor, item, action) {
  return {actorUuid: actor.uuid, actorId: actor.id, itemId: item.id, action};
}
/**
 * The display name of an item's macro.
 *
 * @param {EcoItemDoc} item - The item.
 * @param {string} action - "use" or "switch".
 * @returns {string} The macro's display name.
 */
function macroName(item, action) {
  return action === "switch" ? `Equip: ${item.name}` : item.name;
}

/**
 * Reuse the macro already made for this item and action (refreshing it), or create one.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {EcoItemDoc} item - The item.
 * @param {string} action - "use" or "switch".
 * @returns {Promise<Macro>} The macro.
 */
async function findOrCreate(actor, item, action) {
  const command = commandFor(actor, item, action);
  const matching = game.macros.contents.find(
    m =>
      m.isOwner &&
      m.type === "script" &&
      (m.command === command ||
        (m.getFlag("eco-age", "actorUuid") === actor.uuid &&
          m.getFlag("eco-age", "itemId") === item.id &&
          (m.getFlag("eco-age", "action") ?? "use") === action)),
  );
  const payload = {
    name: macroName(item, action),
    type: "script",
    img: imageFor(item),
    command,
    flags: {"eco-age": macroFlags(actor, item, action)},
  };
  if (!matching) return foundry.documents.Macro.create(payload);
  const changes = {};
  for (const key of ["name", "img", "command"])
    if (matching[key] !== payload[key]) changes[key] = payload[key];
  if (
    matching.getFlag("eco-age", "actorUuid") !== actor.uuid ||
    matching.getFlag("eco-age", "itemId") !== item.id ||
    matching.getFlag("eco-age", "action") !== action
  )
    changes["flags.eco-age"] = payload.flags["eco-age"];
  if (Object.keys(changes).length) await matching.update(changes);
  return matching;
}

/**
 * Create (or reuse) a macro for the item and put it on the hotbar; with no slot, the first free one.
 *
 * @param {EcoActorDoc} actor - The owning actor.
 * @param {EcoItemDoc} item - The item to assign.
 * @param {number | null} [slot] - The hotbar slot (first free if omitted).
 * @param {"use" | "switch"} [action] - What the macro does.
 * @returns {Promise<Macro | undefined>} The macro.
 */
export async function assign(actor, item, slot = null, action = "use") {
  if (!actor?.isOwner || !validItem(item) || item.parent?.uuid !== actor.uuid)
    return ui.notifications.warn(
      "Eco Age: choose an attack or ability belonging to your character.",
    );
  if (action === "switch" && !item.system.platform)
    return ui.notifications.warn("Only switchable weapon modes can be assigned as Equip macros.");
  const macro = await findOrCreate(actor, item, action);
  if (!macro) return;
  const used = game.user.hotbar ?? {};
  let target = slot;
  if (target === null || target === undefined) {
    target = Array.from({length: 10}, (_, i) => i + 1).find(i => !used[i]);
    if (!target) {
      ui.notifications.warn(
        "Eco Age: the current hotbar page is full. Clear a slot or drag the item onto the desired slot.",
      );
      return macro;
    }
  }
  await game.user.assignHotbarMacro(macro, Number(target));
  ui.notifications.info(`${escapeText(macro.name)} assigned to hotbar slot ${target}.`);
  return macro;
}

// Foundry's native hotbarDrop hook is synchronous; block the default item-drop
// handler only for actor-owned Eco Age weapon/power/feature items.
Hooks.on("hotbarDrop", (bar, data, slot) => {
  if (data?.type !== "Item" || !data.uuid || !String(data.uuid).startsWith("Actor.")) return;
  // Do not swallow native Foundry hotbar drops from other game systems or modules.
  // Foundry's hook return value is synchronous, so only claim drops with an
  // actor UUID that belongs to an accessible Eco Age actor/item we can resolve
  // synchronously. Unsupported and invalid drops retain normal Foundry handling.
  let item;
  try {
    item = foundry.utils.fromUuidSync(data.uuid);
  } catch {
    return;
  }
  if (
    !validItem(item) ||
    item.parent?.documentName !== "Actor" ||
    !item.parent?.isOwner ||
    !["weapon", "power", "feature"].includes(item.type)
  )
    return;
  void assign(item.parent, item, slot).catch(error => {
    console.error("Eco Age hotbar", error);
    ui.notifications.error(error.message);
  });
  return false;
});

// Keep already-created macros visually synchronized with renamed items and
// changed approved artwork. Only macros owned by the current user are updated.
/**
 * Refresh the name, image and command of macros that point at an updated item.
 *
 * @param {EcoItemDoc} item - An item that was updated.
 * @returns {void}
 */
function queueMacroRefresh(item) {
  if (!validItem(item) || !item.parent?.isOwner) return;
  const id = item.id,
    actorUuid = item.parent.uuid;
  const matches = game.macros.contents.filter(
    m =>
      m.isOwner &&
      m.getFlag("eco-age", "itemId") === id &&
      (m.getFlag("eco-age", "actorUuid") === actorUuid ||
        (!m.getFlag("eco-age", "actorUuid") && m.getFlag("eco-age", "actorId") === item.parent.id)),
  );
  for (const macro of matches) {
    const action = macro.getFlag("eco-age", "action") ?? "use";
    const data = {
      name: macroName(item, action),
      img: imageFor(item),
      command: commandFor(item.parent, item, action),
      "flags.eco-age": macroFlags(item.parent, item, action),
    };
    void macro.update(data).catch(e => console.warn("Eco Age | Hotbar artwork synchronization", e));
  }
}
Hooks.on("updateItem", queueMacroRefresh);
Hooks.once("ready", () => {
  game.ecoAgeHotbar = {fire, assign};
});
