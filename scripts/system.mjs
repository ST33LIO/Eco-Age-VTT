/* Eco Age system entry point (loaded via system.json "esmodules").
 *
 * Responsibilities:
 *   1. Pull in every feature module (several only register hooks as a side effect of being imported).
 *   2. Define the actor and item sheets, including the data each Handlebars template needs.
 *   3. Register the document classes, data models and sheets with Foundry during "init".
 */
import {reactionView} from "./reactions.mjs";
import {requestResources} from "./resource-authority.mjs";
import {registerSurgeMigration} from "./surge-migration.mjs";
import {surgePending} from "./staff-surge.mjs";
import {registerWardHooks} from "./staff-ward.mjs";
import {capacityPlan} from "./capacity-progression.mjs";
import "./hotbar.mjs";
import {colored, poolRows} from "./eco-pools.mjs";
import {ecoConsumable, consumableDescription} from "./eco-consumables.mjs";
import {configureEcoPools, resetClusterAllowance, allocateProgression} from "./eco-pool-ui.mjs";
import "./combat.mjs";
import {SAVE_USES, savePreview, rollSave} from "./saves.mjs";
import {recordView, wireRecords} from "./records.mjs";
import "./party-import.mjs";
import "./race-upgrade.mjs";
import {formView, changeForm, configureForms} from "./forms.mjs";
import {installPartyArt} from "./party-art.mjs";
import {CORE, SECONDARY, STATS, SAVES, RACES, CLASSES, slotCost, canonicalRace} from "./rules.mjs";
import {PersonData, ItemData, EcoActor, ensureEcoDerived} from "./models.mjs";
import {characterReadiness} from "./readiness.mjs";
import {ask, test, generate, useItem, recover, esc, changeHealth, reloadItem} from "./actions.mjs";

// ---------------------------------------------------------------------------
// Start-up side effects (run once, when this module is first evaluated)
// ---------------------------------------------------------------------------
registerSurgeMigration();
registerWardHooks();

// Party token artwork can only be assigned by a GM, so a failure here is shown to the user
// rather than silently swallowed.
Hooks.once("ready", () =>
  installPartyArt().catch(error => {
    console.error("Eco Age | Party token art", error);
    ui.notifications.error("Reopen the world as GM to finish assigning the party token artwork.");
  }),
);

// ---------------------------------------------------------------------------
// Constants and small helpers
// ---------------------------------------------------------------------------
const ROOT = "systems/eco-age/";

/**
 * Turn ["A", "B"] into {A: "A", B: "B"}: the shape Handlebars' selectOptions helper expects.
 *
 * @param {string[]} list - Values.
 * @returns {Record<string, string>} An object mapping each value to itself.
 */
const map = list => Object.fromEntries(list.map(k => [k, k]));

/** Actors (by UUID) that currently have a sheet button action running; blocks double-clicks. */
const busy = new Set();

/** Item types the system defines, with the label shown in the "Add item" dialog and inventory. */
const itypes = {
  weapon: "Weapon",
  power: "Power",
  gear: "Gear",
  feature: "Feature",
  proficiency: "Proficiency",
};

const AFFINITIES = ["Green", "Yellow", "Red", "Blue"];
const AUGMENTS = ["Reinforced Frame", "Powered Legs", "Sensor Array", "Interface Hand"];

/**
 * Describe a list of [key, label] rows as form-field descriptors for the templates.
 * `root` is the data path prefix (e.g. "system.credits") and `obj` supplies the current values.
 *
 * @param {string} root - The data path prefix.
 * @param {[string, string][]} rows - [key, label] pairs.
 * @param {Record<string, any>} obj - The object holding the current values.
 * @returns {{path: string, label: string, value: any}[]} Field descriptors.
 */
function fields(root, rows, obj) {
  return rows.map(([key, label]) => ({path: root + "." + key, label, value: obj[key]}));
}

/**
 * Case- and whitespace-insensitive form used to compare free-text requirements.
 *
 * @param {unknown} value - A requirement or race text.
 * @returns {string} Trimmed lowercase text.
 */
const normalized = value =>
  String(value ?? "")
    .trim()
    .toLowerCase();

/**
 * Join the non-empty parts of a summary line with a middle dot.
 *
 * @param {string[]} parts - Summary fragments (empty ones are dropped).
 * @returns {string} The fragments joined with a middle dot.
 */
const joinDetail = parts => parts.filter(Boolean).join(" · ");

// ---------------------------------------------------------------------------
// Actor sheet: data preparation
//
// getData() is split into small builders below so each concern (inventory, advancement, training
// slots, active effects) can be read on its own. All of them are READ-ONLY views: nothing here
// changes item types, IDs, resources or actor data.
// ---------------------------------------------------------------------------

/**
 * Which inventory section an item belongs to. Never guesses from item names.
 *
 * @param {EcoItemDoc} item - An item.
 * @param {Set<string>} ammoReserveIds - IDs of items linked as ammunition by a weapon.
 * @returns {"weapons" | "abilities" | "armor" | "ammunition" | "supplies" | "other"} The inventory group.
 */
function inventoryCategory(item, ammoReserveIds) {
  if (item.type === "weapon") return "weapons";
  if (item.type === "power" || item.type === "feature") return "abilities";
  if (item.type !== "gear") return "other";
  if (ammoReserveIds.has(item.id)) return "ammunition";
  if (Number(item.system.armor) || Number(item.system.speedAdjust)) return "armor";
  // Unknown gear stays in Supplies instead of being categorised by its name.
  return "supplies";
}

/**
 * The "Stock 3 / 6", "Sprayer Fuel" or "2 Eco" fragment describing what an item spends.
 *
 * @param {EcoItemSystem} system - The item's system data.
 * @returns {string} Text such as "Stock 3 / 6", or "".
 */
function resourceSummary(system) {
  if (system.resource === "stock") {
    return "Stock " + system.stock + (system.capacity ? " / " + system.capacity : "");
  }
  if (system.resource === "fuel") return "Sprayer Fuel";
  if (system.resource === "eco") return system.cost + " Eco";
  return "";
}

/**
 * One inventory row for the sheet. `s` is the actor's system data (for equipped-mode checks).
 *
 * @param {EcoItemDoc} item - An item.
 * @param {EcoSystem} s - The owning actor's system data.
 * @param {Set<string>} ammoReserveIds - IDs of items linked as ammunition.
 * @returns {object} The row the template renders.
 */
function inventoryRow(item, s, ammoReserveIds) {
  const system = item.system;
  const hasPlatform = Boolean(system.platform);
  const isEquippedMode = hasPlatform && s.modes[system.platform] === item.id;
  const isWeapon = item.type === "weapon";
  return {
    id: item.id,
    name: item.name,
    img: item.img,
    type: item.type,
    label: itypes[item.type],
    description: consumableDescription(item) || system.description,
    category: inventoryCategory(item, ammoReserveIds),
    equipped: isWeapon && isEquippedMode,
    switchable: isWeapon && hasPlatform,
    reloadable: isWeapon && system.resource === "stock" && system.capacity > 0,
    // Show the "use" button for anything that can actually be activated.
    usable:
      Boolean(ecoConsumable(item)) ||
      isWeapon ||
      item.type === "power" ||
      item.type === "feature" ||
      system.resource !== "none" ||
      Boolean(system.damage),
    detail: joinDetail([
      system.range,
      item.type === "gear" ? "×" + system.quantity : "",
      system.damage,
      resourceSummary(system),
      system.limit ? system.used + "/" + system.limit + " used" : "",
      hasPlatform ? (isEquippedMode ? "Equipped mode" : "Switch to equip") : "",
    ]),
  };
}

/** Group rows into the ordered, non-empty sections shown on the inventory tab. */
const INVENTORY_GROUPS = [
  {key: "weapons", label: "Weapons & modes"},
  {key: "abilities", label: "Powers & features"},
  {key: "armor", label: "Armor"},
  {key: "ammunition", label: "Ammunition reserves"},
  {key: "supplies", label: "Supplies & gear"},
  {key: "other", label: "Other"},
];

/**
 * Build the inventory rows and group them into the sections shown on the sheet.
 *
 * @param {EcoItemDoc[]} items - The actor's items, sorted.
 * @param {EcoSystem} s - The actor's system data.
 * @returns {{inventory: object[], inventoryGroups: {key: string, label: string, items: object[]}[]}} All rows and the non-empty groups.
 */
function buildInventory(items, s) {
  // Gear that a weapon links as its ammunition is displayed as an "ammunition reserve".
  const ammoReserveIds = new Set(
    items.filter(i => i.type === "weapon" && i.system.ammoItemId).map(i => i.system.ammoItemId),
  );
  // Proficiencies have their own tab (see buildTraining), so they are not inventory.
  const inventory = items
    .filter(i => i.type !== "proficiency")
    .map(i => inventoryRow(i, s, ammoReserveIds));
  const inventoryGroups = INVENTORY_GROUPS.map(g => ({
    ...g,
    items: inventory.filter(i => i.category === g.key),
  })).filter(g => g.items.length);
  return {inventory, inventoryGroups};
}

/**
 * Read-only advancement overview: for each power/feature, list which prerequisites the actor does
 * not yet meet. Requirements are read from the owned items; nothing unlocks automatically.
 *
 * @param {EcoItemDoc[]} items - The actor's items.
 * @param {EcoSystem} s - The actor's system data.
 * @returns {{progressionReady: object[], progressionLocked: object[]}} Powers and features split by whether their requirements are met.
 */
function buildProgression(items, s) {
  const progression = items
    .filter(i => i.type === "power" || i.type === "feature")
    .map(i => {
      const p = i.system;
      const missing = [];
      if (Number(p.minLevel || 1) > Number(s.level || 1)) missing.push("Level " + p.minLevel);
      // A custom race is matched against its free-text name as well as the race dropdown.
      if (
        p.requireRace &&
        normalized(p.requireRace) !== normalized(s.race) &&
        normalized(p.requireRace) !== normalized(s.customRace)
      )
        missing.push("Race: " + p.requireRace);
      if (p.requireClass && normalized(p.requireClass) !== normalized(s.career))
        missing.push("Class: " + p.requireClass);
      if (p.requireAffinity && normalized(p.requireAffinity) !== normalized(s.affinity))
        missing.push("Affinity: " + p.requireAffinity);
      return {
        id: i.id,
        name: i.name,
        img: i.img,
        type: i.type,
        minLevel: p.minLevel || 1,
        eligible: missing.length === 0,
        requirements: missing.join(" · "),
        detail: joinDetail([
          p.period ? "Use: " + p.period : "",
          p.limit ? "Uses: " + p.used + " / " + p.limit : "",
        ]),
      };
    });
  return {
    progressionReady: progression.filter(i => i.eligible),
    progressionLocked: progression.filter(i => !i.eligible),
  };
}

/**
 * Proficiency slots. Weapon and non-weapon proficiencies each have a dedicated pool; whatever
 * overflows either pool has to be paid for from the shared "flex" pool.
 *
 * @param {EcoItemDoc[]} items - The actor's items.
 * @param {EcoSystem} s - The actor's system data.
 * @param {EcoDerived} d - Its derived data.
 * @returns {{training: object[], spent: (group: string) => number, pool: EcoSlots, overspend: boolean, slotText: string}} Proficiencies and slot usage.
 */
function buildTraining(items, s, d) {
  const training = items
    .filter(i => i.type === "proficiency")
    .map(i => ({
      id: i.id,
      name: i.name,
      label: i.system.group === "weapon" ? "Weapon" : "Non-weapon",
      group: i.system.group,
      cost: slotCost(i, s),
    }));
  /**
   * Total training slots used by one group of proficiencies.
   *
   * @param {string} group - "weapon" or "skill".
   * @returns {number} Slots used by that group.
   */
  const spent = group =>
    training.filter(i => i.group === group).reduce((sum, i) => sum + i.cost, 0);
  const pool = d.slots;
  const overflow =
    Math.max(0, spent("weapon") - pool.weapon) + Math.max(0, spent("skill") - pool.skill);
  return {
    training,
    spent,
    pool,
    overspend: overflow > pool.flex,
    slotText:
      "Weapon " +
      spent("weapon") +
      " / " +
      pool.weapon +
      " · Non-weapon " +
      spent("skill") +
      " / " +
      pool.skill +
      " · Flexible " +
      pool.flex,
  };
}

/**
 * Human-readable time remaining on an active effect (Staff Ward effects have custom rules).
 *
 * @param {ActiveEffect} effect - An active effect.
 * @returns {string} Text describing the time left.
 */
function effectRemaining(effect) {
  const ward = effect.getFlag("eco-age", "staffWard");
  if (!ward) return effect.duration?.label || "GM-managed";

  const combatId = effect.getFlag("eco-age", "wardCombat");
  if (combatId) {
    // Timed to a specific combat: show the round/turn it lapses, or flag it once combat is over.
    const combat = game.combats?.get(combatId);
    if (!combat?.started) return "Combat ended / GM review";
    return (
      "Until round " +
      (Number(effect.getFlag("eco-age", "wardRound")) + 1) +
      ", turn " +
      (Number(effect.getFlag("eco-age", "wardTurn")) + 1)
    );
  }
  // Cast outside combat: expiry is tracked against Foundry's world clock instead.
  const end = effect.getFlag("eco-age", "wardWorldExpiry");
  if (Number.isFinite(end)) {
    return (
      Math.max(0, end - Number(game.time.worldTime)) +
      " world-time seconds / next tracked encounter"
    );
  }
  return "GM removal / next GM turn";
}

/**
 * Describe the actor's active effects for the template.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @returns {{id: string, name: string, img: string, disabled: boolean, remaining: string}[]} Its effects for the template.
 */
const buildEffects = actor =>
  Array.from(actor.effects ?? []).map(e => ({
    id: e.id,
    name: e.name,
    img: e.img,
    disabled: e.disabled,
    remaining: effectRemaining(e),
  }));

/** Manual override fields on the Adjustments tab. */
const ADJUSTMENT_ROWS = [
  ["hpBonus", "Extra Health"],
  ["hpOverride", "Fixed maximum Health (0 = formula)"],
  ["ecoBonus", "Legacy Eco formula adjustment (before pool setup)"],
  ["ecoOverride", "Legacy fixed maximum Eco (−1 = formula)"],
  ["defenseBonus", "Defense modifier"],
  ["initBonus", "Initiative modifier"],
  ["baseSpeed", "Base speed (ft)"],
];

/**
 * Build the fields on the Adjustments tab.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {EcoSystem} s - Its system data.
 * @returns {{path: string, label: string, value: any}[]} The manual adjustment fields.
 */
function buildAdjustments(actor, s) {
  const adjustments = fields("system", ADJUSTMENT_ROWS, s);
  // Show the stored Defense modifier rather than the value after active effects (e.g. Ward's +4)
  // have been applied, so editing the field does not bake a temporary bonus into the actor.
  adjustments.find(f => f.path === "system.defenseBonus").value =
    actor._source?.system?.defenseBonus ?? s.defenseBonus;
  return adjustments;
}

const FINANCE_ROWS = [
  ["orbs", "Precursor Orbs"],
  ["cells", "Power Cells"],
  ["gems", "Skull Gems"],
  ["rations", "Rations"],
  ["water", "Water supplies"],
];

class EcoActorSheet extends foundry.appv1.sheets.ActorSheet {
  /**
   * Window size, template and tabs for the actor sheet.
   *
   * @returns {object} The sheet's window options.
   */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["eco-age", "sheet", "actor"],
      template: ROOT + "templates/actor.hbs",
      width: 760,
      height: 720,
      tabs: [{navSelector: ".ea-tabs", contentSelector: ".ea-body", initial: "play"}],
      scrollY: [".ea-body"],
    });
  }

  /**
   * Assemble everything templates/actor.hbs renders.
   *
   * @param {object} options - Foundry sheet options.
   * @returns {Promise<object>} The data templates/actor.hbs renders.
   */
  async getData(options) {
    const a = this.actor;
    // Make sure derived values exist before reading them (see ensureEcoDerived in models.mjs).
    ensureEcoDerived(a);
    const ctx = await super.getData(options);
    const s = a.system;
    const d = ensureEcoDerived(a);

    // Attribute rows: stored base score next to the final derived score.
    /**
     * Build attribute rows: the stored base score next to the final score.
     *
     * @param {Record<string, string>} obj - Attribute key -> label.
     * @returns {{key: string, label: string, base: number, value: number}[]} Rows for the attribute table.
     */
    const stats = obj =>
      Object.entries(obj).map(([key, label]) => ({
        key,
        label,
        base: s.base[key],
        value: d.scores[key],
      }));
    const saves = Object.entries(SAVES).map(([key, [label, stat]]) => ({
      key,
      label,
      stat: stat.toUpperCase(),
      needed: savePreview(a, key)?.needed,
      usage: SAVE_USES[key],
      target: d.saves[key] || "Set DN",
      modifier: s.saveMods[key],
      offset: s.saveAdjust[key],
    }));

    const items = Array.from(a.items).sort((x, y) => x.name.localeCompare(y.name));
    const {inventory, inventoryGroups} = buildInventory(items, s);
    const {progressionReady, progressionLocked} = buildProgression(items, s);
    const {training, spent, overspend, slotText} = buildTraining(items, s, d);

    const readiness = characterReadiness(
      s,
      items,
      d,
      {weapon: spent("weapon"), skill: spent("skill"), overBudget: overspend},
      progressionLocked.length,
    );

    return {
      ...ctx,
      system: s,
      d,
      // Actor kind and race flags used by the template to show or hide sections.
      vehicle: a.type === "vehicle",
      npc: a.type === "npc",
      human: s.race === "Human",
      veyrali: s.race === "Veyrali",
      android: s.race === "Android",
      unknownRace: s.race === "Custom",
      manualTargets: !s.career,
      down: s.health.value === 0 && d.hp > 0,
      // Combat helpers.
      effects: buildEffects(a),
      reaction: reactionView(a),
      surgePending: surgePending(a),
      readiness,
      tokenForm: formView(a),
      ...recordView(s.record),
      // Eco pools.
      ecoCapacity: a.type === "character" ? capacityPlan(a) : null,
      ecoSplit: colored(s),
      ecoRows: poolRows(s),
      ecoGM: game.user.isGM,
      // Dropdown choices.
      raceOptions: map([...Object.keys(RACES), "Custom"]),
      classOptions: map(Object.keys(CLASSES)),
      coreOptions: CORE,
      secondaryOptions: SECONDARY,
      armorOptions: Object.fromEntries(
        items
          .filter(i => i.type === "gear" && (i.system.armor || i.system.speedAdjust))
          .map(i => [i.id, i.name]),
      ),
      augments: map(AUGMENTS),
      affinities: map(AFFINITIES),
      // Attribute and save tables.
      core: stats(CORE),
      secondary: stats(SECONDARY),
      saves,
      // Inventory and advancement.
      inventory,
      inventoryGroups,
      progressionReady,
      progressionLocked,
      // Proficiencies. "free" are racial proficiencies the actor has not yet taken as an item.
      training,
      free: d.free.filter(name => !training.some(i => i.name === name)),
      slotText,
      overspend,
      // Misc tabs.
      finance: fields("system.credits", FINANCE_ROWS, s.credits),
      adjustment: buildAdjustments(a, s),
    };
  }

  /**
   * Attach the sheet's click, keyboard and filter behaviour.
   *
   * @param {JQueryHtml} html - The sheet's rendered HTML.
   * @returns {void}
   */
  activateListeners(html) {
    super.activateListeners(html);
    wireRecords(this, html);
    // Everything below is sheet-only UI behaviour: no actor updates, and Foundry's own tab
    // controller is left untouched.
    this.#wireTabKeyboard(html);
    this.#wireInventoryFilter(html);
    html.find("[data-ea]").on("click", event => this.#onAction(event));
  }

  /**
   * Arrow keys / Home / End move between tabs, as the ARIA tabs pattern expects.
   *
   * @param {JQueryHtml} html - The sheet's rendered HTML.
   * @returns {void}
   */
  #wireTabKeyboard(html) {
    const tabs = html.find('.ea-tabs [role="tab"]');
    tabs.on("keydown", event => {
      const key = event.key;
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
      event.preventDefault();
      const entries = tabs.toArray();
      const current = entries.indexOf(event.currentTarget);
      if (current < 0) return;
      const next =
        key === "Home"
          ? 0
          : key === "End"
            ? entries.length - 1
            : // Arrow keys wrap around at both ends.
              (current + (key === "ArrowRight" ? 1 : -1) + entries.length) % entries.length;
      entries[next]?.focus();
      // Foundry's tab controller activates a tab on click.
      entries[next]?.click();
    });
  }

  /**
   * Live-filter inventory rows as the user types, hiding groups that end up empty.
   *
   * @param {JQueryHtml} html - The sheet's rendered HTML.
   * @returns {void}
   */
  #wireInventoryFilter(html) {
    html.find(".ea-inventory-filter").on("input", event => {
      const query = String(event.currentTarget.value || "")
        .trim()
        .toLocaleLowerCase();
      let shown = 0;
      html.find(".ea-inventory-group").each((_index, group) => {
        let count = 0;
        group.querySelectorAll(".ea-item-row").forEach(row => {
          // Each row carries its own searchable text in data-search.
          const matches =
            !query ||
            String(row.dataset.search || "")
              .toLocaleLowerCase()
              .includes(query);
          row.hidden = !matches;
          if (matches) {
            count++;
            shown++;
          }
        });
        group.hidden = Boolean(query) && count === 0;
        const empty = group.querySelector(".ea-group-no-matches");
        if (empty) empty.hidden = count !== 0;
      });
      const result = html.find(".ea-inventory-search-count")[0];
      if (result) {
        result.textContent = query
          ? shown === 1
            ? "1 matching item"
            : shown + " matching items"
          : "";
      }
    });
  }

  /**
   * Handle a click on any element with a data-ea="<action>" attribute.
   * Optional data-id / data-key attributes identify the item or the roll/save/period involved.
   *
   * @param {JQuery.ClickEvent} event - The click.
   * @returns {Promise<void>}
   */
  async #onAction(event) {
    event.preventDefault();
    const el = event.currentTarget;
    const a = this.actor;
    const id = el.dataset.id;
    const item = a.items.get(id);
    const action = el.dataset.ea;

    // These two only open windows, so they work on read-only sheets and are never serialised.
    if (action === "edit") {
      item?.sheet.render(true);
      return;
    }
    if (action === "books") {
      const pack = game.packs.get("eco-age-library.books");
      if (pack) pack.render(true);
      else
        ui.notifications.info("The GM can enable Eco Age • Rules and Equipment in Manage Modules.");
      return;
    }

    // Everything else can change the actor: require edit rights and allow one action at a time
    // per actor so a double-click cannot spend a resource twice.
    if (!this.isEditable || busy.has(a.uuid)) return;
    busy.add(a.uuid);
    try {
      await this.#runAction(action, {a, el, id, item});
    } catch (e) {
      console.error("Eco Age", e);
      ui.notifications.error(e.message);
    } finally {
      busy.delete(a.uuid);
    }
  }

  /**
   * Dispatch one sheet action. Actions that need an item do nothing when the item is missing.
   *
   * @param {string} action - The data-ea action name.
   * @param {{a: EcoActorDoc, el: HTMLElement, id: string | undefined, item: EcoItemDoc | undefined}} context - The actor, clicked element, item ID and item (if any).
   * @returns {Promise<unknown>}
   */
  async #runAction(action, {a, el, id, item}) {
    const key = el.dataset.key;
    switch (action) {
      case "effect-toggle":
      case "effect-remove": {
        if (!game.user.isGM) return ui.notifications.warn("Only the GM manages active effects.");
        const effect = a.effects.get(id);
        if (!effect) return;
        if (action === "effect-toggle") return effect.update({disabled: !effect.disabled});
        const confirmed = await foundry.appv1.api.Dialog.confirm({
          title: "Remove effect",
          content: "<p>Remove " + esc(effect.name) + "?</p>",
          defaultYes: false,
        });
        if (confirmed) await effect.delete();
        return;
      }
      case "reaction-restore": {
        if (!game.user.isGM)
          return ui.notifications.warn("Only the GM may restore a tracked Reaction.");
        const confirmed = await foundry.appv1.api.Dialog.confirm({
          title: "Restore reaction",
          content:
            "<p>Clear the tracked reaction for this combatant? Limited-use ability counters and Eco will not be restored.</p>",
          defaultYes: false,
        });
        // The GM-side authority performs the actual write (see resource-authority.mjs).
        if (confirmed)
          await requestResources(a, {
            type: "reactionOverride",
            amount: 0,
            shots: 0,
            unitCost: 0,
            limit: 0,
          });
        return;
      }
      case "save":
      case "save-options":
        return rollSave(a, key, action === "save-options");
      case "eco-progress":
        return allocateProgression(a);
      case "eco-config":
        return configureEcoPools(a);
      case "eco-reset-clusters":
        return resetClusterAllowance(a);
      case "form-config":
        return configureForms(a);
      case "form-human":
        return changeForm(a, "human");
      case "form-dragon":
        return changeForm(a, "dragon");
      case "roll":
        return test(a, key, action);
      case "training":
        if (item) return test(a, item.system.stat, "skill", item);
        return;
      case "free":
        // Racial free proficiencies have no item, so roll them against Instinct by name.
        return test(a, "ins", "skill", {name: key});
      case "generate":
        return generate(a);
      case "health":
        return changeHealth(a);
      case "use":
        if (item) return useItem(a, item);
        return;
      case "reload":
        if (item) return reloadItem(a, item);
        return;
      case "hotbar":
        if (item) return game.ecoAgeHotbar.assign(a, item);
        return;
      case "hotbar-switch":
        if (item) return game.ecoAgeHotbar.assign(a, item, null, "switch");
        return;
      case "period":
        return recover(a, key);
      case "initiative":
        return a.rollInitiative({createCombatants: true});
      case "new":
        return this.#createItem(a);
      case "remove": {
        if (!item) return;
        const confirmed = await foundry.appv1.api.Dialog.confirm({
          title: "Remove item",
          content: "<p>Remove " + esc(item.name) + " from this actor?</p>",
          defaultYes: false,
        });
        if (confirmed) await item.delete();
        return;
      }
    }
  }

  /**
   * Ask for a name and type, create the item on the actor, then open its sheet.
   *
   * @param {EcoActorDoc} a - The actor to add the item to.
   * @returns {Promise<void>}
   */
  async #createItem(a) {
    const typeOptions = Object.entries(itypes)
      .map(([k, v]) => '<option value="' + k + '">' + v + "</option>")
      .join("");
    const result = await ask(
      "Add item",
      '<label>Name <input name="title" required></label><label>Type <select name="type">' +
        typeOptions +
        "</select></label>",
      "Create",
    );
    if (!result?.title?.trim()) return;
    const [doc] = await a.createEmbeddedDocuments("Item", [
      {name: result.title.trim(), type: result.type},
    ]);
    doc.sheet.render(true);
  }
}

// ---------------------------------------------------------------------------
// Item sheet
// ---------------------------------------------------------------------------

/** Labels for the item sheet's dropdowns. */
const ITEM_RESOURCES = {
  none: "None",
  stock: "Item stock / ammunition / charges",
  eco: "Personal Eco (matching color after allocation)",
  fuel: "Shared Sprayer Fuel",
  boost: "Vehicle Boost",
};
const ITEM_PERIODS = {
  encounter: "Encounter",
  short: "Short rest",
  full: "Full rest",
  session: "Session",
  turn: "Turn",
  day: "Day",
};
const ITEM_NUMBER_ROWS = [
  ["shots", "Shots or uses per Action"],
  ["cost", "Cost per use"],
  ["variableCost", "Maximum selectable cost (0 = fixed)"],
  ["stock", "Current item stock"],
  ["capacity", "Listed capacity (0 = unspecified)"],
  ["limit", "Uses per period (0 = unlimited)"],
  ["used", "Uses spent"],
  ["minLevel", "Minimum level"],
];

class EcoItemSheet extends foundry.appv1.sheets.ItemSheet {
  /**
   * Window size, template and CSS classes for the item sheet.
   *
   * @returns {object} The sheet's window options.
   */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["eco-age", "sheet", "item"],
      template: ROOT + "templates/item.hbs",
      width: 570,
      height: 620,
      scrollY: [".ea-item-fields"],
    });
  }

  /**
   * Assemble everything templates/item.hbs renders.
   *
   * @param {object} options - Foundry sheet options.
   * @returns {Promise<object>} The data templates/item.hbs renders.
   */
  async getData(options) {
    const ctx = await super.getData(options);
    const i = this.item;
    const s = i.system;
    return {
      ...ctx,
      system: s,
      pro: i.type === "proficiency",
      gear: i.type === "gear",
      stats: STATS,
      races: map(Object.keys(RACES)),
      // Older items may store an alias (e.g. "Jackalope"); show the current race name.
      requiredRace: canonicalRace(s.requireRace),
      careers: map(Object.keys(CLASSES)),
      affinities: map(AFFINITIES),
      groups: {skill: "Non-weapon", weapon: "Weapon"},
      effects: {effect: "Effect or damage", healing: "Healing"},
      resources: ITEM_RESOURCES,
      shapes: {single: "Separate attack", area: "One roll against all targets"},
      platforms: {morph: "Morph Gun", gunstaff: "Gunstaff", sprayer: "Sprayer"},
      periods: ITEM_PERIODS,
      numbers: fields("system", ITEM_NUMBER_ROWS, s),
    };
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------
Hooks.once("init", () => {
  CONFIG.Actor.documentClass = EcoActor;
  // Characters, NPCs and vehicles share one data model; vehicles simply ignore some fields.
  for (const type of ["character", "npc", "vehicle"]) CONFIG.Actor.dataModels[type] = PersonData;
  for (const type of Object.keys(itypes)) CONFIG.Item.dataModels[type] = ItemData;
  foundry.applications.apps.DocumentSheetConfig.registerSheet(
    foundry.documents.Actor,
    "eco-age",
    EcoActorSheet,
    {makeDefault: true, label: "Eco Age"},
  );
  foundry.applications.apps.DocumentSheetConfig.registerSheet(
    foundry.documents.Item,
    "eco-age",
    EcoItemSheet,
    {makeDefault: true, label: "Eco Age"},
  );
  // @initiative comes from EcoActor.getRollData() (see models.mjs).
  CONFIG.Combat.initiative = {formula: "1d20 + @initiative", decimals: 0};
});

// ---------------------------------------------------------------------------
// Keep open actor sheets in sync with combat state
// ---------------------------------------------------------------------------

/**
 * Re-render open Eco Age sheets whose actor has a tracked Reaction to display.
 *
 * @returns {void}
 */
function refreshReactionSheets() {
  for (const app of Object.values(ui.windows ?? {}))
    if (app instanceof EcoActorSheet && app.rendered && reactionView(app.actor)) app.render(false);
}
Hooks.on("updateCombat", (_c, change) => {
  // Only turn/round/active changes can alter whose Reaction is available.
  if ("round" in change || "turn" in change || "active" in change) refreshReactionSheets();
});
Hooks.on("deleteCombat", refreshReactionSheets);
Hooks.on("createCombatant", refreshReactionSheets);
Hooks.on("deleteCombatant", refreshReactionSheets);
