/* Converts a campaign's paper-sheet JSON export into an Eco Age actor document (with items).
 * Used by party-import.mjs. Pure data transformation: it creates nothing in Foundry itself.
 * Values are cleaned defensively because the export is hand-edited text.
 */
import {CORE, STATS, CLASSES, RACES, SAVES, derive, canonicalRace} from "./rules.mjs";
import {recordKeys, tables} from "./records.mjs";

/**
 * Is there a real value (not null / blank)?
 *
 * @param {unknown} v - Any value.
 * @returns {boolean} True unless it is null, undefined or blank.
 */
const has = v => v !== null && v !== undefined && String(v).trim() !== "";
/**
 * Text of a value, trimmed, or "" if blank.
 *
 * @param {unknown} v - Any value.
 * @returns {string} The trimmed text, or "" if there is none.
 */
const str = v => (has(v) ? String(v).trim() : "");
/**
 * A whole number from text like "+3" or "12"; null for anything else.
 *
 * @param {unknown} v - Any value.
 * @returns {number | null} The whole number, or null.
 */
const int = v => (has(v) && /^[+-]?\d+$/.test(str(v)) ? Number(v) : null);
/**
 * A deterministic 16-character document ID so re-imports line up ("eco0000000000001").
 *
 * @param {number} i - A 1-based sequence number.
 * @returns {string} A 16-character document ID.
 */
const docId = i => "eco" + String(i).padStart(13, "0");
/**
 * Does a table row have anything filled in? Empty rows are dropped.
 *
 * @param {object} row - A table row.
 * @returns {boolean} True if any cell has a value.
 */
const filled = row =>
  row && typeof row === "object" && Object.values(row).some(v => has(v) && v !== false);
/** Default icon (in Foundry's icons/svg folder) for each item type. */
const icons = {
  weapon: "sword",
  gear: "item-bag",
  proficiency: "book",
  power: "aura",
  feature: "upgrade",
};
/**
 * Name used for matching catalog entries: lowercase letters and digits only.
 *
 * @param {unknown} s - A name.
 * @returns {string} Lowercase letters and digits only.
 */
const canon = s =>
  str(s)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
/** Names used on paper sheets that differ from the catalog entry they mean. */
const alias = {
  staff: "Gunstaff — Staff Strike",
  pistol: "Standard Pistol",
  stdpistol: "Standard Pistol",
  lobbergunstaff: "Gunstaff — Lobber",
  precursorstaffbolt: "Precursor Bolt",
  precursorstaffwrath: "Precursor’s Wrath",
  precursorstaffward: "Resonant Ward",
  precursorstaffsurge: "Ancestral Surge",
  unarmed: "Trained Strikes",
};
/**
 * Interpret a weapon's "attack" cell: a fixed total ("d20+5"), no attack roll ("n/a"), or a
 * Might/Agility choice ("d20+mgt/agi"). Anything else is left for the catalog item to decide.
 *
 * @param {unknown} raw - The weapon's attack cell.
 * @returns {{attackTotal?: number, check?: boolean, stat?: string}} The parsed attack settings (empty if unrecognised).
 */
function attackProfile(raw) {
  const compact = str(raw).toLowerCase().replace(/\s+/g, "");
  const fixed = compact.match(/^(?:1?d20)((?:[+-]\d+)*)$/);
  if (fixed)
    return {
      attackTotal: (fixed[1].match(/[+-]\d+/g) ?? []).reduce((s, n) => s + Number(n), 0),
      check: true,
    };
  if (compact === "n/a" || compact === "na") return {check: false};
  if (compact === "d20+mgt/agi" || compact === "1d20+mgt/agi") return {check: true, stat: "mgt"};
  return {};
}
/**
 * Build the actor data for one exported sheet. `catalog` is the list of compendium items
 * (equipment, training, powers) used to enrich rows that match by name.
 * Stats are stored as differences from the formula (e.g. hpBonus) so derived values match the
 * sheet's written numbers exactly.
 *
 * @param {{id?: string, label?: string, data: Record<string, any>}} rec - One exported sheet.
 * @param {EcoItemDoc[]} [catalog] - Compendium items used to enrich rows by name.
 * @returns {object} Actor creation data including embedded items.
 * @throws {Error} If the sheet has no data or name.
 */
export function convertSheet(rec, catalog = []) {
  const d = rec?.data;
  if (!d || typeof d !== "object" || Array.isArray(d)) throw Error("A sheet has no data object.");
  const name = str(d.character_name) || str(rec.label);
  if (!name) throw Error("A sheet has no character name or label.");
  // Find the catalog entry of this type with the same (normalised) name.
  /**
   * Find the catalog entry of this type with the same (normalised) name.
   *
   * @param {string} type - The item type.
   * @param {string} name - The name to look for.
   * @returns {EcoItemDoc | undefined} The matching catalog entry.
   */
  const pick = (type, name) => catalog.find(i => i.type === type && canon(i.name) === canon(name));
  const items = [];
  // Add an embedded item, layering the sheet's values over the catalog entry's data.
  // The original row is kept in a flag so nothing from the paper sheet is lost.
  /**
   * Add an item to the actor being built, layering the sheet's values over the catalog entry.
   *
   * @param {string} type - The item type.
   * @param {string} name - The item name.
   * @param {object} [props] - System values to set.
   * @param {object | null} [original] - The source row, kept in a flag.
   * @param {EcoItemDoc | null} [source] - A catalog entry to copy from.
   * @returns {object} The item data that was added.
   */
  function add(type, name, props = {}, original = null, source = null) {
    const item = {
      _id: docId(items.length + 1),
      type,
      name,
      img: source?.img ?? "icons/svg/" + icons[type] + ".svg",
      system: {...(source?.system ?? {}), ...props},
      ...(original ? {flags: {"eco-age": {sourceRow: original}}} : {}),
    };
    items.push(item);
    return item;
  }
  const parsedRace = canonicalRace(d.race_species),
    career = str(d.class);
  const s = {
    race: Object.hasOwn(RACES, parsedRace) ? parsedRace : parsedRace ? "Custom" : "",
    customRace: Object.hasOwn(RACES, parsedRace) ? "" : parsedRace,
    career: Object.hasOwn(CLASSES, career) ? career : "",
    level: Math.max(1, int(d.level) ?? 1),
    base: {},
    health: {},
    eco: {},
    credits: {},
    targets: {},
    saveAdjust: {},
    saveMods: {},
    record: {},
    ecoOverride: -1,
    baseSpeed: int(d.speed) ?? 30,
    tempHp: int(d.temp_hp) ?? 0,
    boost: int(d.vehicle_boost) ?? 0,
    callsign: str(d.crew_callsign),
    reputation: str(d.faction_reputation),
    notes: str(d.background_allies_notes),
  };
  // Copy the campaign record fields and tables across (only keys the record tab knows).
  for (const key of recordKeys()) {
    if (Object.hasOwn(tables, key))
      s.record[key] = Array.isArray(d[key]) ? d[key].filter(filled) : [];
    else if (has(d[key])) s.record[key] = d[key];
  }
  // The sheet lists final scores; store base = final - racial adjustment.
  for (const k of Object.keys(STATS)) {
    const value = int(d[Object.hasOwn(CORE, k) ? k + "_score" : k]);
    s.base[k] = (value ?? 0) - (RACES[s.race]?.[k] ?? 0);
  }
  for (const [k, src] of Object.entries({
    orbs: "precursor_orbs",
    cells: "power_cells",
    gems: "skull_gems",
    rations: "rations",
    water: "water",
  }))
    s.credits[k] = int(d[src]) ?? 0;
  const armor = int(d.armor) ?? 0;
  if (armor || str(d.armor_worn)) {
    const worn = add("gear", str(d.armor_worn) || "Recorded armor", {
      armor,
      quantity: 1,
      description: "Worn armor from the campaign sheet.",
    });
    s.armorId = worn._id;
  }
  // Derive once with no manual bonuses, then store the gaps to the sheet's own numbers as bonuses.
  const initial = derive(
    s,
    items.map(i => ({...i, id: i._id})),
  );
  s.hpBonus = (int(d.max_health) ?? initial.hp) - initial.hp;
  const ecoMax = int(d.eco_max);
  if (ecoMax !== null && ecoMax !== initial.eco) s.ecoOverride = ecoMax;
  s.initBonus = (int(d.initiative) ?? initial.initiative) - initial.initiative;
  s.defenseBonus = (int(d.defense) ?? initial.defense + (int(d.def_bonus) ?? 0)) - initial.defense;
  for (const key of Object.keys(SAVES)) {
    const p = key === "trans" ? "transform" : key,
      t = int(d["save_" + p + "_target"]);
    s.saveAdjust[key] = s.career && t !== null ? t - initial.saves[key] : 0;
    s.targets[key] = t ?? 0;
    s.saveMods[key] = int(d["save_" + p + "_mod"]) ?? 0;
  }
  // Derive again with those bonuses so current Health and Eco default to full.
  const derived = derive(
    s,
    items.map(i => ({...i, id: i._id})),
  );
  s.health.value = int(d.current_hp) ?? derived.hp;
  s.eco.value = int(d.eco_now) ?? derived.eco;
  // Weapons (and attack-like powers): one item per row.
  for (const row of (d.weapons ?? []).filter(filled)) {
    const name = str(row.weapon_mode) || "Weapon",
      match = alias[canon(name)] ?? name,
      source = pick("weapon", match) ?? pick("power", match),
      type = source?.type ?? "weapon";
    const props = {
      ...attackProfile(row.weapon_attack),
      source: "Campaign character sheet",
      description: [str(row.weapon_notes), source?.system.description].filter(Boolean).join("\n"),
      range: str(row.weapon_range) || source?.system.range || "",
      recordedAttack: str(row.weapon_attack),
      recordedCost: str(row.weapon_cost),
    };
    if (has(row.weapon_damage)) {
      const dmg = str(row.weapon_damage).toLowerCase();
      props.damage = /^\d*d\d+(?:\s*[+-]\s*\d+)?$/.test(dmg) ? dmg : "";
    }
    const stock = str(row.weapon_shots_cur_max).match(/^(\d+)(?:\s*\/\s*(\d+))?$/);
    if (int(row.weapon_shots) > 0) props.shots = int(row.weapon_shots);
    if (stock) {
      props.stock = +stock[1];
      props.capacity = stock[2] ? +stock[2] : (source?.system.capacity ?? 0);
      props.resource = "stock";
      props.cost = int(row.weapon_cost) ?? source?.system.cost ?? 1;
    } else if (source?.system.resource === "stock") {
      // The paper sheet gives no ammunition count for this profile. Leave spending manual until the owner supplies a count.
      props.resource = "none";
      props.stock = 0;
      props.cost = int(row.weapon_cost) ?? source.system.cost;
    } else if (int(row.weapon_cost) !== null) props.cost = int(row.weapon_cost);
    if (name === "Healing Projector") props.group = "healing";
    add(type, name, props, row, source);
  }
  // Proficiencies, in the weapon and non-weapon tables.
  for (const [table, prefix, group] of [
    ["weapon_proficiencies", "weapon_proficiency", "weapon"],
    ["nonweapon_proficiencies", "nonweapon_proficiency", "skill"],
  ]) {
    for (const row of (d[table] ?? []).filter(filled)) {
      const skill = str(row[prefix]) || "Unnamed proficiency";
      const src = pick("proficiency", skill);
      add(
        "proficiency",
        skill,
        {
          group,
          stat: src?.system.stat ?? (group === "weapon" ? "agi" : "ins"),
          slotOverride: int(row[prefix + "_cost"]) ?? -1,
          trainingBonus: int(row[prefix + "_bonus"]) ?? 3,
        },
        row,
        src,
      );
    }
  }
  // Equipment rows become gear.
  for (const row of (d.equipment ?? []).filter(filled)) {
    const name = str(row.item_gear) || "Equipment",
      src = pick("gear", name),
      qty = int(row.item_qty);
    const props = {quantity: qty ?? 1};
    if (src?.system.resource === "stock" && qty !== null) props.stock = qty;
    add("gear", name, props, row, src);
  }
  // Class features: pick up the Eco affinity, tracked powers and the Nanite Repair Module.
  const classText = str(d.class_features_upgrades);
  const affinity = classText.match(/eco affinity\s*\(?(green|red|yellow|blue)/i);
  if (affinity) s.affinity = affinity[1][0].toUpperCase() + affinity[1].slice(1).toLowerCase();
  for (const row of s.record.class_tracker_rows ?? []) {
    const power = pick("power", row.tracker_name);
    if (power)
      add(
        "power",
        str(row.tracker_name),
        {
          description: [str(row.tracker_notes), power.system.description]
            .filter(Boolean)
            .join("\n"),
        },
        row,
        power,
      );
  }
  if (/nanite repair module/i.test(classText) && /3 times at 1d8/i.test(classText))
    add("feature", "Nanite Repair Module", {
      check: false,
      damage: "1d8",
      group: "healing",
      limit: 3,
      period: "full",
      description: classText,
    });
  return {
    name,
    type: "character",
    img: "icons/svg/mystery-man.svg",
    system: s,
    items,
    ownership: {default: 0},
    prototypeToken: {name, actorLink: true, bar1: {attribute: "health"}, bar2: {attribute: "eco"}},
    flags: {"eco-age": {sheetId: str(rec.id), importedName: name, originalSheet: rec}},
  };
}
