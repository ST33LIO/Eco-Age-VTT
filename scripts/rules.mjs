/* Core Eco Age rules data and pure calculations.
 *
 * Nothing here touches Foundry documents: derive() and friends take plain data and return plain
 * data, so they are easy to test and are shared by the sheet, the data model and the combat code.
 */
import {colored, coloredRest} from "./eco-pools.mjs";

/** The six core attributes. Keys are used throughout the system (e.g. `system.base.mgt`). */
export const CORE = {
  mgt: "Might",
  grt: "Grit",
  agi: "Agility",
  int: "Intellect",
  ins: "Instinct",
  pre: "Presence",
};
/** The two additional traits. */
export const SECONDARY = {pcp: "Perception", att: "Attractiveness"};
/** Every attribute, core first. */
export const STATS = {...CORE, ...SECONDARY};
/** Saving throws: key -> [label, attribute that adds to the roll]. */
export const SAVES = {
  fort: ["Fortitude", "grt"],
  devices: ["Devices", "int"],
  trans: ["Transformation", "grt"],
  reflex: ["Reflex", "agi"],
  will: ["Will", "ins"],
};
/**
 * Per-class numbers: [Health bonus, weapon slots, non-weapon slots, then the level-one target
 * (DN) for each save in SAVES order: fort, devices, trans, reflex, will].
 */
export const CLASSES = {
  "Eco Channeler": [4, 3, 3, 22, 20, 18, 24, 20],
  Wastelander: [6, 4, 2, 18, 24, 20, 22, 22],
  Operative: [2, 3, 4, 24, 20, 22, 18, 20],
  "Tech Specialist": [2, 2, 5, 24, 18, 22, 22, 20],
  "Racer/Pilot": [3, 3, 3, 22, 20, 24, 18, 22],
  "Sky Pirate": [4, 4, 3, 20, 22, 24, 18, 22],
  Exterminator: [3, 3, 4, 20, 18, 22, 24, 22],
  "Brood Warden": [5, 3, 3, 18, 20, 18, 24, 22],
  "Precursor Monk": [4, 3, 4, 20, 22, 20, 18, 18],
};
/** Racial attribute adjustments added to the base scores. */
export const RACES = {
  Human: {},
  Ottsel: {agi: 2, pre: 1, mgt: -1, att: 2},
  Babak: {mgt: 2, grt: 1, att: -1},
  "Yeti Babak": {mgt: 2, grt: 1, att: -1},
  Moncaw: {int: 2, agi: 1, mgt: -1, pcp: 1},
  "Metal Head": {grt: 2, ins: 1, pre: -1, pcp: 1},
  Android: {int: 2, grt: 1, pre: -1, pcp: 1},
  Veyrali: {agi: 2, ins: 1, mgt: -1, pcp: 1},
};
/** Proficiencies each race gets for free (they cost no training slots). */
export const FREE = {
  Ottsel: ["Eco Lore"],
  Babak: ["Tribal Grappling"],
  "Yeti Babak": ["Frost Tracking"],
  Moncaw: ["Persuasion", "Mimicry"],
  "Metal Head": ["Metal Head Lore"],
  Android: ["Self-Diagnostics"],
  Veyrali: ["Springbound"],
};
/**
 * Normalise a race name. Older content calls the Veyrali "Jackalope" / "Humanoid Jackalope";
 * all of those map to "Veyrali". Any other name is returned trimmed but otherwise unchanged.
 *
 * @param {string} name - A race name as typed or stored (may be blank or an old alias).
 * @returns {string} "Veyrali" for any Veyrali/Jackalope alias, otherwise the trimmed name.
 */
export function canonicalRace(name) {
  const label = String(name ?? "").trim();
  return /^(?:veyrali|(?:(?:human|humanoid)\s+)?jackalopes?)$/i.test(label) ? "Veyrali" : label;
}

/**
 * Does the actor fail the race / class / affinity / level requirement printed on an item?
 * `system` is the item's system data. Empty requirements always pass.
 *
 * @param {EcoActorDoc} actor - The actor being checked.
 * @param {EcoItemSystem} system - The item's system data holding the requirements.
 * @returns {boolean} True if any requirement is not met.
 */
export function lacksPrerequisites(actor, system) {
  const s = system;
  return Boolean(
    (s.requireRace && canonicalRace(actor.system.race) !== canonicalRace(s.requireRace)) ||
    (s.requireClass && actor.system.career !== s.requireClass) ||
    (s.requireAffinity && actor.system.affinity !== s.requireAffinity) ||
    Number(actor.system.level) < Number(s.minLevel ?? 1),
  );
}

/**
 * If an actor is (or is custom-named as) a Veyrali, return the update that converts it to the
 * built-in Veyrali race; otherwise null. Custom-race base scores in older sheets already
 * included every racial adjustment, so those are subtracted to avoid counting them twice.
 *
 * @param {EcoSystem} system - The actor's system data (live or plain object).
 * @returns {Record<string, any> | null} Dotted-path update to apply to the actor, or null if none is needed.
 */
export function veyraliUpdate(system) {
  const custom = system.race === "Custom";
  if (canonicalRace(custom ? system.customRace : system.race) !== "Veyrali") return null;
  const change = {};
  if (system.race !== "Veyrali") change["system.race"] = "Veyrali";
  if (system.customRace) change["system.customRace"] = "";
  if (custom) {
    for (const [key, bonus] of Object.entries(RACES.Veyrali)) {
      change["system.base." + key] = n(system.base?.[key]) - bonus;
    }
  }
  return Object.keys(change).length ? change : null;
}
/** Proficiencies available to every class at the cheap (1 slot) price. */
export const GENERAL = [
  "Athletics",
  "Climbing",
  "Swimming",
  "Running/Sprinting",
  "Balance",
  "Haggling",
  "Local Lore",
  "Cooking",
  "Riding (Zoomer)",
  "Basic Melee",
  "Perception",
  "Stealth",
  "Persuasion",
  "Survival",
  "First Aid",
  "Pistols",
  "Intimidation",
  "Deception",
  "Tracking",
  "Streetwise",
  "Navigation",
  "Insight",
];
/** Class-specific cheap proficiencies, as "|"-separated lists (see slotCost). */
export const LISTS = {
  "Eco Channeler":
    "Morph Gun|Gunstaff|Melee (Bladed)|Melee (Blunt)|Brawling|Thrown Eco Charges|Acrobatics|Eco Lore|Athletics|Intimidation|Meditation|Precursor Lore",
  Wastelander:
    "Heavy Weapons|Thrown Weapons|Melee (Blunt)|Improvised Explosives|Survival|Intimidation|Animal Handling|Endurance Running|Desert Navigation",
  Operative:
    "Pistols|SMGs|Melee (Knife)|Crossbow/Silent Ranged|Stealth|Streetwise|Tactics|Deception|Lockpicking|Forgery|Disguise",
  "Tech Specialist":
    "Pistols|Deployable Turrets|Engineering/Electronics|Precursor Lore|Research|Medicine|Chemistry|Appraisal",
  "Racer/Pilot":
    "Vehicle-Mounted Guns|Pistols|Ramming Tactics|Driving|Piloting|Mechanics|Fast-Reflexes|Navigation|Showmanship",
  "Sky Pirate":
    "Pistols|Melee (Bladed)|Gunstaff|Crossbow/Silent Ranged|Thrown Weapons|Vehicle-Mounted Guns|Ramming Tactics|Piloting|Navigation|Climbing|Balance|Tactics|Appraisal|Haggling|Mechanics|Showmanship|Streetwise|Shiphandling",
  Exterminator:
    "Sprayer|Pistols|Basic Melee|Melee (Blunt)|Crossbow/Silent Ranged|Thrown Weapons|Deployable Turrets|Pest Lore|Tracking|Perception|Stealth|Chemistry|First Aid|Engineering/Electronics|Climbing|Balance|Survival|Metal Head Lore",
  "Brood Warden":
    "Dark Eco Blaster|Basic Melee|Melee (Blunt)|Gunstaff|Heavy Weapons|Vehicle-Mounted Guns|Sprayer|Dark Eco Attunement|Metal Head Lore|Intimidation|Survival|Tracking|Tactics|Stealth|Deception|Disguise|Eco Lore",
  "Precursor Monk":
    "Acrobatics|Athletics|Balance|Eco Lore|First Aid|Medicine|Meditation|Precursor Lore|Insight|Perception|Survival|Herbalism",
};
/**
 * Coerce to a whole number; anything that is not a finite number becomes 0.
 *
 * @param {unknown} v - Any value.
 * @returns {number} The value truncated to a whole number, or 0 if it is not a finite number.
 */
export const n = v => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0);
/**
 * Clamp a value into 0..max (never negative, even if max is).
 *
 * @param {unknown} v - The value to limit (coerced with n()).
 * @param {number} max - The upper limit.
 * @returns {number} A whole number from 0 up to max (0 if max is negative).
 */
export const clamp = (v, max) => Math.min(Math.max(0, n(v)), Math.max(0, max));
/**
 * Proficiency names this actor gets for free: racial ones, the Human pick, and Martial Arts for Monks.
 *
 * @param {EcoSystem} s - The actor's system data.
 * @returns {string[]} Names of the proficiencies the actor gets for free.
 */
export function freeSkills(s) {
  const racial = [...(FREE[canonicalRace(s.race)] ?? [])];
  if (s.race === "Human" && s.humanSkill) racial.push(s.humanSkill);
  const kept = racial.filter(name => !(s.augment === "Interface Hand" && s.replaced === name));
  if (s.career === "Precursor Monk") kept.push("Martial Arts");
  return kept;
}
/**
 * Training slots a proficiency item uses: 0 if free, an explicit override if set, Monk weapon
 * rules, otherwise 1 for general or class-list skills and 2 for everything else.
 *
 * @param {EcoItemDoc} item - A proficiency item.
 * @param {EcoSystem} s - The owning actor's system data.
 * @returns {number} Training slots the proficiency uses (0 if free).
 */
export function slotCost(item, s) {
  if (freeSkills(s).includes(item.name)) return 0;
  if (n(item.system.slotOverride) >= 0) return n(item.system.slotOverride);
  if (s.career === "Precursor Monk" && item.system.group === "weapon")
    return item.name === "Precursor Staff" ? 2 : 1;
  return GENERAL.includes(item.name) || LISTS[s.career]?.split("|").includes(item.name) ? 1 : 2;
}
/**
 * Calculate every derived value for an actor from its stored system data:
 * final attribute scores, Health, Eco, speed, Defense, saves, proficiency slots and free skills.
 * `items` supplies the worn armor; `type` switches vehicles to hull-based Health and no Eco.
 *
 * @param {EcoSystem} s - The actor's stored system data.
 * @param {EcoItemDoc[]} [items] - The actor's items (used to find worn armor).
 * @param {string} [type] - Actor type; "vehicle" uses hull-based Health and no Eco.
 * @returns {EcoDerived} Every calculated value for the actor.
 */
export function derive(s, items = [], type = "character") {
  const race = RACES[canonicalRace(s.race)] ?? {};
  const cls = CLASSES[s.career] ?? [0, 0, 0];
  const scores = {};
  const armor = items.find(i => i.id === s.armorId && i.type === "gear")?.system ?? {};
  // Final score = stored base + racial adjustment (+1 for the Human's two chosen traits).
  for (const key of Object.keys(STATS)) {
    const human = s.race === "Human" && (s.humanCore === key || s.humanSecondary === key);
    scores[key] = n(s.base?.[key]) + n(race[key]) + (human ? 1 : 0);
  }
  const level = Math.max(1, n(s.level));
  // Health: vehicles use their hull; others use 10 + 3*Grit + class bonus + 2 per level after 1.
  // A non-zero hpOverride replaces the formula.
  const hp =
    type === "vehicle"
      ? Math.max(0, n(s.hullMax))
      : Math.max(
          1,
          n(s.hpOverride) || 10 + 3 * scores.grt + cls[0] + 2 * (level - 1) + n(s.hpBonus),
        );
  // Eco: 5 + Instinct + Presence, capped (higher for Eco Channelers). An Interface Hand augment
  // that has not replaced a skill costs 1 Eco. A non-negative ecoOverride replaces the formula.
  const ecoCap = s.career === "Eco Channeler" ? 14 : 12;
  const calculatedEco = Math.max(
    0,
    Math.min(ecoCap, 5 + scores.ins + scores.pre + n(s.ecoBonus)) -
      (s.augment === "Interface Hand" && !s.replaced ? 1 : 0),
  );
  const eco =
    type === "vehicle"
      ? 0
      : s.ecoOverride != null && s.ecoOverride >= 0
        ? n(s.ecoOverride)
        : calculatedEco;
  // Speed: base + armor adjustment, minus 5 for a Reinforced Frame (except races built for it).
  const speed = Math.max(
    0,
    n(s.baseSpeed) +
      n(armor.speedAdjust) -
      (s.augment === "Reinforced Frame" && !["Babak", "Yeti Babak", "Metal Head"].includes(s.race)
        ? 5
        : 0),
  );
  // Save targets fall by 1 every two levels. Actors without a known class keep their stored targets.
  const saveTargets = Object.fromEntries(
    Object.keys(SAVES).map((k, i) => [
      k,
      cls.length > 3
        ? Math.max(2, cls[i + 3] + n(s.saveAdjust?.[k]) - Math.floor((level - 1) / 2))
        : n(s.targets?.[k]),
    ]),
  );
  return {
    scores,
    hp,
    eco,
    speed,
    defense: 10 + scores.agi + n(armor.armor) + n(s.defenseBonus),
    passive: 10 + scores.pcp,
    initiative: scores.agi + n(s.initBonus),
    saves: saveTargets,
    // "flex" slots can be spent on either kind of proficiency: one per level after 1 (+1 for Humans).
    slots: {weapon: cls[1], skill: cls[2], flex: level - 1 + (s.race === "Human" ? 1 : 0)},
    free: freeSkills(s),
  };
}
/**
 * Word the outcome of a d20 check. A natural 1 or 20 always decides it, whatever the target.
 *
 * @param {number | undefined} face - The kept natural d20 result.
 * @param {number} total - The final roll total.
 * @param {number} [target] - The DN to beat; falsy means there is none.
 * @returns {string} A short outcome phrase such as "Success" or "Automatic failure".
 */
export function interpret(face, total, target) {
  if (face === 1) return "Automatic failure";
  if (face === 20) return "Automatic success • bonus effect";
  if (!target) return "Rolled";
  return total >= target ? "Success" : "Failure";
}
/**
 * The actor update a short or full rest applies, or null if both short rests are already used.
 * Short rest: restore half of maximum Eco (rounded down); full rest: restore all and reset the
 * short-rest counter.
 *
 * @param {EcoSystem} s - The actor's system data.
 * @param {"short" | "full"} kind - Which rest is taken.
 * @returns {Record<string, number> | null} Dotted-path actor update, or null if no short rests remain.
 */
export function rest(s, kind) {
  if (kind === "short" && s.rests >= 2) return null;
  const full = kind === "full";
  return {
    ...(colored(s)
      ? coloredRest(s, kind)
      : {
          "system.eco.value": full
            ? s.eco.max
            : clamp(s.eco.value + Math.floor(s.eco.max / 2), s.eco.max),
        }),
    "system.rests": full ? 0 : s.rests + 1,
  };
}
