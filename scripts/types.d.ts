/**
 * Shared type declarations for the Eco Age system's JSDoc comments.
 *
 * This file contains no runtime code. It exists so editors can show real types for the
 * `@param` / `@returns` tags in the .mjs files. It declares only the Eco Age data shapes;
 * Foundry's own classes come from the foundry-vtt-types package.
 */

// ---- Foundry types come from @league-of-foundry-developers/foundry-vtt-types ----------------

/** jQuery-wrapped sheet / dialog HTML. */
type JQueryHtml = JQuery;

// ---- Eco Age documents -------------------------------------------------------------------------

/** An actor (character, NPC or vehicle) with Eco Age system data. */
type EcoActorDoc = Actor.Implementation & {system: EcoSystem};
/** An item of any type with Eco Age system data. */
type EcoItemDoc = Item.Implementation & {system: EcoItemSystem};
// ---- Data shapes ----------------------------------------------------------------------------

/** Attribute key -> number (keys are those of STATS: mgt, grt, agi, int, ins, pre, pcp, att). */
type EcoScores = Record<string, number>;

/** A resource pool such as Health or one Eco color. */
interface EcoPool {
  value: number;
  max: number;
}

/** The six Eco colors. */
type EcoColor = "red" | "blue" | "green" | "yellow" | "dark" | "light";

/** Six colored pools keyed by color. */
type EcoPools = Record<EcoColor, EcoPool>;

/** One row from poolRows(): a pool with its color and display label. */
interface EcoPoolRow extends EcoPool {
  color: EcoColor;
  label: string;
}

/** Proficiency slots: dedicated weapon and non-weapon pools plus a shared flexible pool. */
interface EcoSlots {
  weapon: number;
  skill: number;
  flex: number;
}

/** Values calculated by derive() and stored (not persisted) on `actor.system.derived`. */
interface EcoDerived {
  scores: EcoScores;
  hp: number;
  eco: number;
  speed: number;
  defense: number;
  passive: number;
  initiative: number;
  /** Save key (fort, devices, trans, reflex, will) -> target DN. */
  saves: Record<string, number>;
  slots: EcoSlots;
  /** Proficiency names the actor gets for free. */
  free: string[];
}

/** The `system` data of a character, NPC or vehicle (see PersonData in models.mjs). */
interface EcoSystem {
  derived: EcoDerived;
  tokenForms: {active: string; human: string; dragon: string; until: number};
  race: string;
  career: string;
  customRace: string;
  level: number;
  humanCore: string;
  humanSecondary: string;
  humanSkill: string;
  base: EcoScores;
  targets: Record<string, number>;
  health: EcoPool;
  eco: EcoPool;
  ecoPoolsEnabled: boolean;
  ecoPools: EcoPools;
  saveAdjust: Record<string, number>;
  saveMods: Record<string, number>;
  record: Record<string, any>;
  ecoOverride: number;
  hpBonus: number;
  ecoBonus: number;
  hpOverride: number;
  defenseBonus: number;
  initBonus: number;
  baseSpeed: number;
  armorId: string;
  rests: number;
  boost: number;
  fuel: number;
  tempHp: number;
  credits: Record<string, number>;
  /** Equipped weapon item ID per platform (morph, gunstaff, sprayer). */
  modes: Record<string, string>;
  hullMax: number;
  faction: string;
  reputation: string;
  callsign: string;
  affinity: string;
  augment: string;
  replaced: string;
  guise: string;
  notes: string;
  conditions: string;
  resistances: string;
  vehicleRole: string;
}

/** The `system` data of any item (see ItemData in models.mjs). */
interface EcoItemSystem {
  description: string;
  source: string;
  price: string;
  /** "weapon" | "skill" for proficiencies; "healing" for healing effects. */
  group: string;
  slotOverride: number;
  stat: string;
  proficiency: string;
  damage: string;
  range: string;
  shots: number;
  /** "none" | "stock" | "eco" | "fuel" | "boost". */
  resource: string;
  cost: number;
  attackTotal: number | null;
  trainingBonus: number;
  recordedAttack: string;
  recordedCost: string;
  stock: number;
  capacity: number;
  ammoItemId: string;
  quantity: number;
  armor: number;
  speedAdjust: number;
  mechanic: string;
  color: string;
  check: boolean;
  /** "single" | "area". */
  shape: string;
  timing: string;
  /** "morph" | "gunstaff" | "sprayer" | "". */
  platform: string;
  requireRace: string;
  requireClass: string;
  requireAffinity: string;
  minLevel: number;
  period: string;
  limit: number;
  used: number;
  variableCost: number;
}

/** A request for the active GM to change resources (see resource-authority.mjs). */
interface EcoResourceRequest {
  type: string;
  itemId?: string;
  ammoId?: string;
  amount?: number;
  shots?: number;
  unitCost?: number;
  limit?: number;
  modeId?: string;
  stamp?: string;
  superNova?: boolean;
  period?: string;
  crystalId?: string;
  sceneId?: string;
  pools?: EcoPools;
  wardTokenUuid?: string;
  reactionMode?: string;
  [extra: string]: any;
}

/** A resource request after the authority has resolved the actor, item and sender. */
interface EcoResourceContext extends EcoResourceRequest {
  a: EcoActorDoc;
  item: EcoItemDoc | null;
  userId: string;
  actorUuid: string;
}

/** The saving throw an attack forces (see autoSaveConfig in combat.mjs). */
interface EcoSaveConfig {
  type: string;
  dn: number;
  success: "full" | "half" | "none";
  failure: "full" | "half" | "none";
  condition: string;
  rounds: number;
}

/** Data attached to a damage roll's chat message so the GM client can apply it. */
interface EcoCombatPayload {
  v: 1;
  scene: string;
  origin: string;
  itemId: string;
  targets: string[];
  healing: boolean;
  category: string;
  save: EcoSaveConfig;
  shot: number;
  noAttack: boolean;
  rollIndex?: number;
}

/** What a save needs, from savePreview(). */
interface EcoSavePreview {
  label: string;
  key: string;
  stat: string;
  score: number;
  saved: number;
  situation: number;
  target: number;
  source: string;
  bonus: number;
  needed: number;
  mode: "normal" | "adv" | "dis";
  /** Percent chance of success. */
  chance: number;
}

/** The outcome of one rolled save, from resultFor(). */
interface EcoSaveResult {
  face: number;
  total: number;
  outcome: string;
  success: boolean;
}

/** Tracked Reaction state stored in the `eco-age.reactionState` actor flag. */
interface EcoReactionState {
  combatId: string;
  monk: {round: number; cycle: number} | null;
  last: {name: string; round: number; cycle: number} | null;
}

/** Position of an actor within a started combat (see reactionContext). */
interface EcoReactionContext {
  combatId: string;
  round: number;
  cycle: number;
}

/** A defender's Defense as seen at attack time. */
interface EcoTargetDefense {
  id: string;
  defense: number;
}

/** Result of a d20 roll made by actions.mjs. */
interface EcoD20Result {
  face: number;
  total: number;
  /** IDs of the targets that were hit. */
  hits: string[];
}

/** A named {value: label} map used for dropdown options. */
type EcoOptions = Record<string, string>;

// ---- Globals from other modules -------------------------------------------------------------

/** The SocketLib module's global (required for resource requests). */
declare const socketlib: any;
