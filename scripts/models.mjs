/* Foundry data models and the actor document class.
 *   - PersonData: the stored schema for characters, NPCs and vehicles, plus derived data.
 *   - ItemData:   the one shared schema used by every item type.
 *   - EcoActor:   the Actor subclass; it keeps stored Health/Eco consistent with the derived
 *                 maximums whenever something changes.
 */
import {STATS, SAVES, derive, clamp, veyraliUpdate} from "./rules.mjs";
import {ECO_COLORS, colored, totalPools} from "./eco-pools.mjs";
import {partyTokenData} from "./party-art.mjs";
const F = foundry.data.fields;

// Short constructors for the field types used below.
// A required, non-null text field.
/**
 * A required text field.
 *
 * @param {string} [initial] - The default value.
 * @returns {foundry.data.fields.StringField} A required text field.
 */
const str = (initial = "") => new F.StringField({required: true, nullable: false, initial});
/**
 * A required whole-number field.
 *
 * @param {number} [initial] - The default value.
 * @param {number} [min] - The minimum, if any.
 * @returns {foundry.data.fields.NumberField} A required whole-number field.
 */
const num = (initial = 0, min) =>
  new F.NumberField({
    required: true,
    nullable: false,
    integer: true,
    initial,
    ...(min === undefined ? {} : {min}),
  });
// A group of named fields.
/**
 * A group of named fields.
 *
 * @param {Record<string, foundry.data.fields.DataField>} fields - The member fields.
 * @returns {foundry.data.fields.SchemaField} A group of fields.
 */
const obj = fields => new F.SchemaField(fields);
// A {value, max} resource pool.
/**
 * A {value, max} resource pool.
 *
 * @returns {foundry.data.fields.SchemaField} A field group with value and max.
 */
const pool = () => obj({value: num(0, 0), max: num(0, 0)});
// A group of whole-number fields, all defaulting to 0.
/**
 * A group of whole-number fields, all defaulting to 0.
 *
 * @param {string[]} keys - The member names.
 * @returns {foundry.data.fields.SchemaField} A group of whole-number fields.
 */
const numbers = keys => obj(Object.fromEntries(keys.map(k => [k, num()])));
// V14: prepare transient data in the system model's documented post-effect lifecycle.
// The existing Eco Age formulas and resource clamping are unchanged.
// Fills system.derived and brings the Health/Eco maximums and current values in line with it.
/**
 * Calculate derived data and bring Health and Eco in line with it.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @param {EcoSystem} [s] - Its system data.
 * @returns {EcoDerived} The derived data that was stored.
 */
function prepareEcoDerived(actor, s = actor.system) {
  const d = derive(s, Array.from(actor.items), actor.type);
  s.derived = d;
  s.health.max = d.hp;
  s.eco.max = d.eco;
  s.health.value = clamp(s.health.value, d.hp);
  if (colored(s)) {
    for (const c of ECO_COLORS) s.ecoPools[c].value = clamp(s.ecoPools[c].value, s.ecoPools[c].max);
    const total = totalPools(s);
    s.eco.value = total.value;
    s.eco.max = total.max;
    d.eco = total.max;
  } else s.eco.value = clamp(s.eco.value, d.eco);
  return d;
}
// Last-resort recovery for an actor opened before its derived data has been
// prepared. Never fabricate a save DN, defense or trait score.
/**
 * Return the actor's derived data, preparing it first if it is missing.
 *
 * @param {EcoActorDoc} actor - The actor.
 * @returns {EcoDerived} Its derived data, preparing it if missing.
 * @throws {Error} If the actor's system data is not initialised.
 */
export function ensureEcoDerived(actor) {
  const s = actor?.system,
    d = s?.derived;
  if (d?.saves && d?.scores && d?.slots && Array.isArray(d?.free)) return d;
  if (!s?.base || !s?.health || !s?.eco || !actor?.items)
    throw new Error(
      "Eco Age: actor system data is not initialized (" +
        (actor?.type ?? "unknown") +
        "/" +
        (s?.constructor?.name ?? "unknown") +
        ").",
    );
  return prepareEcoDerived(actor, s);
}
/** Stored data for characters, NPCs and vehicles. */
export class PersonData extends foundry.abstract.TypeDataModel {
  /**
   * The stored fields for characters, NPCs and vehicles.
   *
   * @returns {Record<string, foundry.data.fields.DataField>} The actor schema.
   */
  static defineSchema() {
    return {
      // Derived values are calculated locally and excluded from database serialization.
      derived: new F.ObjectField({
        required: true,
        nullable: false,
        initial: () => ({}),
        persisted: false,
      }),
      tokenForms: obj({active: str(), human: str(), dragon: str(), until: num(0)}),
      race: str(),
      career: str(),
      customRace: str(),
      level: num(1, 1),
      humanCore: str(),
      humanSecondary: str(),
      humanSkill: str(),
      base: numbers(Object.keys(STATS)),
      targets: numbers(Object.keys(SAVES)),
      health: pool(),
      eco: pool(),
      ecoPoolsEnabled: new F.BooleanField({initial: false}),
      ecoPools: obj(Object.fromEntries(ECO_COLORS.map(c => [c, pool()]))),
      saveAdjust: numbers(Object.keys(SAVES)),
      saveMods: numbers(Object.keys(SAVES)),
      record: new F.ObjectField(),
      ecoOverride: num(-1, -1),
      hpBonus: num(),
      ecoBonus: num(),
      hpOverride: num(0, 0),
      defenseBonus: num(),
      initBonus: num(),
      baseSpeed: num(30, 0),
      armorId: str(),
      rests: num(0, 0),
      boost: num(0, 0),
      fuel: num(0, 0),
      tempHp: num(0, 0),
      credits: numbers(["orbs", "cells", "gems", "rations", "water"]),
      modes: obj({morph: str(), gunstaff: str(), sprayer: str()}),
      hullMax: num(0, 0),
      faction: str(),
      reputation: str(),
      callsign: str(),
      affinity: str(),
      augment: str(),
      replaced: str(),
      guise: str(),
      notes: str(),
      conditions: str(),
      resistances: str(),
      vehicleRole: str(),
    };
  }
  /**
   * Foundry calls this after embedded items and effects are ready.
   *
   * @returns {void}
   */
  prepareDerivedData() {
    super.prepareDerivedData();
    if (this.parent?.items) prepareEcoDerived(this.parent, this);
  }
}
/** Stored data shared by weapons, powers, gear, features and proficiencies (unused fields stay at defaults). */
export class ItemData extends foundry.abstract.TypeDataModel {
  /**
   * The stored fields shared by every item type.
   *
   * @returns {Record<string, foundry.data.fields.DataField>} The item schema.
   */
  static defineSchema() {
    return {
      description: str(),
      source: str(),
      price: str(),
      group: str("skill"),
      slotOverride: num(-1, -1),
      stat: str("agi"),
      proficiency: str(),
      damage: str(),
      range: str(),
      shots: num(1, 1),
      resource: str("none"),
      cost: num(0, 0),
      attackTotal: new F.NumberField({nullable: true, initial: null, integer: true}),
      trainingBonus: num(3),
      recordedAttack: str(),
      recordedCost: str(),
      stock: num(0, 0),
      capacity: num(0, 0),
      ammoItemId: str(),
      quantity: num(1, 0),
      armor: num(),
      speedAdjust: num(),
      mechanic: str(),
      color: str(),
      check: new F.BooleanField({initial: true}),
      shape: str("single"),
      timing: str("Action"),
      platform: str(),
      requireRace: str(),
      requireClass: str(),
      requireAffinity: str(),
      minLevel: num(1, 1),
      period: str(),
      limit: num(0, 0),
      used: num(0, 0),
      variableCost: num(0, 0),
    };
  }
}
/** Actor subclass: rolls use the derived scores, and creation/updates keep resources valid. */
export class EcoActor extends foundry.documents.Actor {
  /**
   * Make sure derived data exists after Foundry has prepared the actor.
   *
   * @returns {void}
   */
  prepareDerivedData() {
    super.prepareDerivedData();
    // PersonData has already prepared the values in the normal V14 lifecycle.
    ensureEcoDerived(this);
  }
  /**
   * Roll data exposes every score by key plus @initiative, for formulas like "1d20 + @agi".
   *
   * @returns {Record<string, any>} The roll data plus `initiative` and every attribute score.
   */
  getRollData() {
    const d = ensureEcoDerived(this);
    return {...super.getRollData(), initiative: d.initiative, ...d.scores};
  }
  /**
   * New actors start at full Health and Eco, with sensible token settings and party art if applicable.
   *
   * @param {object} data - The creation data.
   * @param {object} options - Foundry creation options.
   * @param {User} user - The user creating the actor.
   * @returns {Promise<boolean | void>} False to cancel creation.
   */
  async _preCreate(data, options, user) {
    if ((await super._preCreate(data, options, user)) === false) return false;
    const renamed = veyraliUpdate(this.system);
    if (renamed) this.updateSource(renamed);
    const d = derive(this.system, Array.from(this.items), this.type),
      change = {};
    if (data.system?.health?.value == null) change["system.health.value"] = d.hp;
    if (data.system?.eco?.value == null) change["system.eco.value"] = d.eco;
    if (!data.prototypeToken) {
      change["prototypeToken.actorLink"] = this.type === "character";
      change["prototypeToken.bar1.attribute"] = "health";
      if (this.type !== "vehicle") change["prototypeToken.bar2.attribute"] = "eco";
    }
    const tokenArt = partyTokenData(this);
    if (tokenArt && !this.getFlag("eco-age", "partyPucks"))
      Object.assign(change, tokenArt, {"flags.eco-age.partyPucks": 1});
    this.updateSource(change);
  }
  /**
   * Before an update is saved, add whatever follow-on changes keep the actor consistent:
   * race conversions, Android augment rules, ending Human Guise when Downed, and clamping Health
   * and Eco to their (possibly just changed) maximums.
   *
   * @param {object} delta - The update about to be saved; follow-on changes are added to it.
   * @param {object} options - Foundry update options.
   * @param {User} user - The user making the update.
   * @returns {Promise<boolean | void>} False to cancel the update.
   */
  async _preUpdate(delta, options, user) {
    if ((await super._preUpdate(delta, options, user)) === false) return false;
    if (!delta.system) return;
    // `next` is what the actor's data will look like after this update.
    const next = foundry.utils.mergeObject(this.system.toObject(), delta.system, {inplace: false});
    if (Object.hasOwn(delta.system, "race") || Object.hasOwn(delta.system, "customRace")) {
      const renamed = veyraliUpdate(next);
      if (renamed) {
        for (const [path, value] of Object.entries(renamed)) {
          foundry.utils.setProperty(delta, path, value);
          foundry.utils.setProperty(next, path.slice(7), value);
        }
      }
    }
    // Androids cannot take cyborg augments.
    if (next.race === "Android" && next.augment) {
      next.augment = "";
      next.replaced = "";
      foundry.utils.setProperty(delta, "system.augment", "");
      foundry.utils.setProperty(delta, "system.replaced", "");
    }
    // A Downed Metal Head cannot keep Human Guise.
    if (next.tokenForms.active === "human" && next.health.value === 0) {
      foundry.utils.setProperty(delta, "system.tokenForms.active", "dragon");
      foundry.utils.setProperty(delta, "system.tokenForms.until", 0);
    }
    const d = derive(next, Array.from(this.items), this.type);
    // With colored pools, clamp any pool the update touches to its own maximum.
    if (colored(next)) {
      for (const c of ECO_COLORS) {
        const p = next.ecoPools[c];
        if (Object.hasOwn(delta.system?.ecoPools ?? {}, c))
          foundry.utils.setProperty(
            delta,
            "system.ecoPools." + c + ".value",
            clamp(p.value, p.max),
          );
      }
      // Aggregate Eco is display-only once split. Do not persist it as a spendable pool.
      if (delta.system.eco) delete delta.system.eco;
    }
    // Keep Health (and legacy Eco) valid against the new maximum. A pool that was full stays
    // full when its maximum grows; an explicit new value is honoured but clamped.
    for (const [key, max] of colored(next)
      ? [["health", d.hp]]
      : [
          ["health", d.hp],
          ["eco", d.eco],
        ]) {
      const old = this.system[key];
      const explicit = Object.hasOwn(delta.system?.[key] ?? {}, "value");
      if (explicit || max !== old.max) {
        const v = explicit ? next[key].value : old.value === old.max ? max : old.value;
        foundry.utils.setProperty(delta, "system." + key + ".value", clamp(v, max));
      }
    }
  }
}
