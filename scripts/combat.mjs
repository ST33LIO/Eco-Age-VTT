/* Eco Age combat automation - Foundry VTT 12.331.
 *
 * How it works:
 *   1. actions.mjs rolls damage and tags the chat message with a "combat" payload
 *      (see combatPayload below): who attacked, with what, and which tokens were hit.
 *   2. Every client receives the new ChatMessage, but ONLY the active GM acts on it
 *      (processCombat). That gives exactly one writer, so damage is never applied twice.
 *   3. For each target the GM client rolls any saving throw, applies damage / healing to the
 *      Health pool, records conditions, and posts a summary message.
 *
 * Safety rules:
 *   - No target = chat-only roll; we never guess a saving throw or an unnamed condition.
 *   - We update the placed token's synthetic actor, NEVER its NPC template.
 *   - The payload is untrusted: processCombat re-checks scene, token, item, author and roll.
 */
import {clamp, n} from "./rules.mjs";
import {savePreview, resultFor} from "./saves.mjs";
import {endingGuise} from "./forms.mjs";

const NS = "eco-age";

/** Saves / attribute checks an attack can require, with their dropdown labels. */
const SAVE_TYPES = {
  none: "No save",
  fort: "Fortitude (Grit)",
  devices: "Devices (Intellect)",
  trans: "Transformation (Grit)",
  reflex: "Reflex (Agility)",
  will: "Will (Instinct)",
  "grt-check": "Grit check",
  "agi-check": "Agility check",
  "ins-check": "Instinct check",
  "int-check": "Intellect check",
};
/** Real saving throws use the defender's class target; "-check" types need a printed DN. */
const REAL_SAVES = ["fort", "devices", "trans", "reflex", "will"];
const CHECK_STATS = {
  "grt-check": "grt",
  "agi-check": "agi",
  "ins-check": "ins",
  "int-check": "int",
};

/** Damage categories. Resistances (baseReduction) and healing rules key off these. */
const DMG_TYPES = {
  untyped: "Unspecified / GM adjudication",
  physical: "Physical weapon",
  naturalHazard: "Natural hazard",
  darkHazard: "Dark Eco hazard",
  lightEco: "Hostile Light Eco",
  ecoHealing: "Eco-based healing",
  herbal: "Biological medicine / herbs",
  other: "Other typed damage",
};
/** What a save does to the damage. */
const DAMAGE_OPTIONS = {
  full: "Full damage",
  half: "Half damage (round down)",
  none: "No damage",
};

/** Item flag that stores the per-item save configuration. */
const ATTACK_CONFIG_KEY = "autoSave";
const MAX_TARGETS = 32;
const MAX_CONDITION_ROUNDS = 100;
const MAX_CONDITION_LENGTH = 70;

/** Messages being processed right now, and messages already done this session. */
const queues = new Set();
const processed = new Set();

/**
 * HTML-escape text before it is placed in chat content or a dialog.
 *
 * @param {unknown} s - Text to escape.
 * @returns {string} The text with HTML special characters escaped.
 */
const clean = s =>
  String(s ?? "").replace(
    /[&<>"']/g,
    c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c],
  );
/**
 * De-duplicate and drop anything that is not a non-empty string.
 *
 * @param {unknown[]} arr - Any values.
 * @returns {string[]} The distinct non-empty strings, in order.
 */
const unique = arr => [...new Set(arr.filter(x => typeof x === "string" && x.length))];

// ---------------------------------------------------------------------------
// Per-item configuration
// ---------------------------------------------------------------------------

/**
 * The saving throw an item forces on its targets.
 * Uses the GM's saved configuration if present; otherwise falls back to the few rules that are
 * printed unambiguously in the item itself. A "GRT check" is deliberately NOT treated as a save.
 *
 * @param {EcoItemDoc} item - A weapon, power, gear or feature.
 * @returns {EcoSaveConfig} The save it forces (type "none" if there is none).
 */
export function autoSaveConfig(item) {
  const raw = item?.getFlag?.(NS, ATTACK_CONFIG_KEY);
  if (raw?.type && SAVE_TYPES[raw.type]) return raw;

  const d = String(item?.system?.description ?? "");
  if (/\bRiot Baton\b/i.test(item?.name ?? ""))
    return {
      type: "fort",
      dn: 10,
      success: "full",
      failure: "full",
      condition: "Stunned",
      rounds: 1,
    };
  const match = d.match(/\bGRT\s+check\s+DN\s*(\d+)\s+or\s+Choked\b/i);
  if (match)
    return {
      type: "grt-check",
      dn: Number(match[1]),
      success: "full",
      failure: "full",
      condition: "Choked",
      rounds: 0,
    };
  return {type: "none", dn: 0, success: "full", failure: "full", condition: "", rounds: 0};
}

/**
 * The damage category configured on an item (or imported from the Tunnel Bestiary module).
 *
 * @param {EcoItemDoc} item - The attacking item.
 * @returns {string} A key of the damage categories ("untyped" if not set).
 */
export function damageCategory(item) {
  const configured = item?.getFlag?.(NS, "damageCategory");
  if (configured && Object.hasOwn(DMG_TYPES, configured)) return configured;
  const bestiary = item?.getFlag?.("eco-age-tunnel-bestiary", "damageType");
  if (/^(?:physical|piercing|slashing|bludgeoning)$/i.test(String(bestiary ?? "")))
    return "physical";
  return "untyped";
}

/**
 * Healing is only given a specific category when its source makes the type obvious (herbal
 * medicine, or Green/Light Eco). That category matters because Androids resist both.
 *
 * @param {EcoItemDoc} item - The healing item.
 * @param {string} category - The category it already has.
 * @returns {string} "herbal", "ecoHealing" or the unchanged category.
 */
function healingCategory(item, category) {
  const label = (item.name + " " + (item.system.description ?? "")).toLowerCase();
  if (/\bherbal\b|\bherbs?\b|\btonic\b/.test(label)) return "herbal";
  if (
    item.system.requireAffinity === "Green" ||
    item.system.mechanic === "light" ||
    /\b(?:green|light)\s+eco\b/i.test(label)
  )
    return "ecoHealing";
  return category;
}

/**
 * Build the payload attached to a damage roll's chat message.
 * Returns null when the roll cannot be automated (no origin token or no targets), in which case
 * the roll stays a plain chat message the GM applies by hand.
 *
 * @param {object} args - The attack.
 * @param {EcoItemDoc} args.item - The attacking item.
 * @param {Token} args.origin - The attacker's token.
 * @param {(Token | string)[]} args.targets - The targeted tokens or their IDs.
 * @param {boolean} [args.healing] - True for healing.
 * @param {string | null} [args.damageType] - Overrides the item's damage category.
 * @param {number} [args.shot] - Which shot of the action this is.
 * @param {boolean} [args.noAttack] - True if there was no to-hit roll.
 * @returns {EcoCombatPayload | null} The payload, or null if the roll cannot be automated.
 */
export function combatPayload({
  item,
  origin,
  targets,
  healing = false,
  damageType = null,
  shot = 1,
  noAttack = false,
}) {
  if (!origin?.document?.parent?.id || !Array.isArray(targets) || !targets.length) return null;
  const config = autoSaveConfig(item);
  const category = damageType ?? damageCategory(item);
  return {
    v: 1, // payload version; processCombat ignores anything else
    scene: origin.document.parent.id,
    origin: origin.id,
    itemId: item.id,
    targets: unique(targets.map(t => (typeof t === "string" ? t : t?.id))).slice(0, MAX_TARGETS),
    healing: Boolean(healing),
    // Only untyped healing is inspected; an explicit category is always respected.
    category: !healing || category !== "untyped" ? category : healingCategory(item, category),
    save: config,
    shot,
    noAttack: Boolean(noAttack),
  };
}

// ---------------------------------------------------------------------------
// Resolving one target
// ---------------------------------------------------------------------------

/**
 * Deterministic single writer across clients; no duplicate damage with several GMs online.
 *
 * @returns {User | null} The active GM, if any.
 */
function responsibleGM() {
  return game.users.activeGM ?? null;
}

/**
 * Return `value` if it is a key of `allowed`, otherwise `fallback`.
 *
 * @param {string} value - The submitted value.
 * @param {Record<string, string>} allowed - The allowed options.
 * @param {string} fallback - Used if the value is not allowed.
 * @returns {string} The value or the fallback.
 */
const optionText = (value, allowed, fallback) => (allowed[value] ? value : fallback);

/**
 * Resolve payload target IDs to tokens that really exist in the payload's scene and have an
 * actor. The payload is untrusted, so unknown IDs are silently dropped.
 *
 * @param {EcoCombatPayload} payload - The untrusted payload.
 * @returns {TokenDocument[]} The tokens that exist in the scene and have an actor.
 */
function validTargets(payload) {
  const scene = game.scenes.get(payload.scene);
  if (!scene || !scene.tokens.get(payload.origin)) return [];
  const out = [];
  for (const id of unique(payload.targets).slice(0, MAX_TARGETS)) {
    const token = scene.tokens.get(id);
    if (token?.actor) out.push(token);
  }
  return out;
}

/**
 * Racial resistance to a damage category: positive numbers reduce damage taken, negative
 * numbers (a weakness) increase it.
 *
 * @param {EcoActorDoc} actor - The defender.
 * @param {string} category - The damage category.
 * @returns {number} Damage reduction (negative for a weakness).
 */
function baseReduction(actor, category) {
  const race = actor.system?.race;
  if (race === "Metal Head") {
    if (category === "physical" || category === "naturalHazard") return 1;
    if (category === "darkHazard") return 2;
    if (category === "lightEco") return -2;
  }
  if (race === "Babak" && category === "naturalHazard") return 1;
  if (race === "Yeti Babak" && category === "naturalHazard") return 2;
  return 0;
}

/**
 * Add a condition note to the actor's free-text conditions field.
 * Returns the entry text (for the chat summary), or "" if there was nothing to add.
 * Mechanical penalties are NOT applied automatically; the GM adjudicates them.
 *
 * @param {EcoActorDoc} actor - The defender.
 * @param {string} label - The condition name.
 * @param {number} rounds - Duration in rounds (0 = GM decides).
 * @returns {Promise<string>} The entry text, or "" if there was none.
 */
async function doCondition(actor, label, rounds) {
  label = String(label ?? "")
    .trim()
    .slice(0, MAX_CONDITION_LENGTH);
  if (!label) return "";
  const entry =
    label + (rounds > 0 ? ` (${rounds} round${rounds === 1 ? "" : "s"})` : " (duration per GM)");
  const old = String(actor.system.conditions ?? "");
  // Preserve the original condition notes; do not duplicate identical automated entries.
  const alreadyListed = old
    .split(/[\n;]+/)
    .map(s => s.trim())
    .includes(entry);
  if (!alreadyListed)
    await actor.update({"system.conditions": old ? old.trimEnd() + "\n" + entry : entry});
  return entry;
}

/**
 * Work out what a target must roll: a real save (via savePreview) or a plain attribute check
 * against the printed DN. Returns null if the configuration is not rollable.
 *
 * @param {EcoActorDoc} actor - The defender.
 * @param {EcoSaveConfig} configuration - The attack's save configuration.
 * @returns {EcoSavePreview | null} What to roll, or null if it cannot be rolled.
 */
function targetSave(actor, configuration) {
  const kind = configuration?.type;
  const printed =
    Number.isSafeInteger(Number(configuration.dn)) && Number(configuration.dn) > 0
      ? Number(configuration.dn)
      : null;
  if (REAL_SAVES.includes(kind)) return savePreview(actor, kind, {printed});

  const stat = CHECK_STATS[kind];
  if (!stat || printed === null) return null;
  const bonus = n(actor.system.derived.scores[stat]);
  return {
    key: kind,
    label: stat.toUpperCase() + " check",
    mode: "normal",
    // d20 result needed, clamped to the 2..20 range a d20 can actually deliver.
    needed: Math.max(2, Math.min(20, printed - bonus)),
    bonus,
    target: printed,
    stat,
    source: "Printed attribute check DN",
  };
}

/**
 * Roll a save/check for one target and post it to chat (respecting whisper/blind visibility).
 * Returns {ok:false, why} when there is nothing valid to roll.
 *
 * @param {EcoActorDoc} actor - The defender.
 * @param {EcoSaveConfig} config - The save to roll.
 * @param {string} attacker - The attacker's name.
 * @param {string} itemName - The attacking item's name.
 * @param {{whisper?: string[], blind?: boolean}} [visibility] - Who may see the roll.
 * @returns {Promise<{ok: boolean, why?: string, saved?: boolean, outcome?: EcoSaveResult, p?: EcoSavePreview}>} The result.
 */
async function makeSave(actor, config, attacker, itemName, visibility = {}) {
  const p = targetSave(actor, config);
  if (!p) return {ok: false, why: "No valid save target or printed check DN"};
  const roll = await new foundry.dice.Roll("1d20").evaluate();
  const outcome = resultFor(p, roll.total);
  await roll.toMessage(
    {
      speaker: foundry.documents.ChatMessage.getSpeaker({actor, token: actor.token ?? undefined}),
      ...visibility,
      flavor: `<strong>Automatic ${clean(p.label)}</strong> vs ${clean(itemName)} · DN ${p.target} · ${clean(outcome.outcome)} (needs ${p.needed}+ on the d20)`,
      flags: {
        [NS]: {
          automaticSave: {
            source: attacker,
            item: itemName,
            sourceType: p.source,
            target: p.target,
            result: outcome,
          },
        },
      },
    },
    {messageMode: visibility.blind ? "blind" : visibility.whisper?.length ? "gm" : "public"},
  );
  return {ok: true, saved: outcome.success, outcome, p};
}

/**
 * Apply healing or damage to an actor's Health, honouring temporary Health and racial rules.
 * Returns what changed so the chat summary can report it.
 *
 * @param {EcoActorDoc} actor - The target.
 * @param {number} raw - The damage or healing rolled.
 * @param {string} category - The damage category.
 * @param {boolean} healing - True to heal.
 * @returns {Promise<{before: number, after: number, tempBefore: number, tempAfter: number, applied: number, reduction: number, absorbed?: number}>} What changed.
 */
async function updateHealth(actor, raw, category, healing) {
  const s = actor.system;
  let amount = Math.max(0, Math.floor(Number(raw) || 0));

  if (healing) {
    // Androids cannot benefit from herbs and only get half of Eco healing.
    if (s.race === "Android" && category === "herbal") amount = 0;
    else if (s.race === "Android" && category === "ecoHealing") amount = Math.floor(amount / 2);
    const before = s.health.value;
    const next = clamp(before + amount, s.health.max);
    if (next !== before) await actor.update({"system.health.value": next});
    return {
      before,
      after: next,
      tempBefore: n(s.tempHp),
      tempAfter: n(s.tempHp),
      applied: next - before,
      reduction: 0,
    };
  }

  // Damage: resistance first, then temporary Health absorbs, the rest hits real Health.
  const reduction = baseReduction(actor, category);
  amount = Math.max(0, amount - reduction);
  const tempBefore = Math.max(0, n(s.tempHp));
  const absorbed = Math.min(tempBefore, amount);
  const tempAfter = tempBefore - absorbed;
  const before = n(s.health.value);
  const after = clamp(before - (amount - absorbed), s.health.max);
  // Write only the fields that changed, in a single update.
  const delta = {};
  if (tempAfter !== tempBefore) delta["system.tempHp"] = tempAfter;
  if (before !== after) delta["system.health.value"] = after;
  if (Object.keys(delta).length) await actor.update(delta);
  return {before, after, tempBefore, tempAfter, applied: before - after, reduction, absorbed};
}

/**
 * Scale raw damage by the save outcome ("full", "half" rounds down, or "none").
 *
 * @param {number} raw - The rolled damage.
 * @param {"full" | "half" | "none"} mode - What the save outcome does.
 * @returns {number} The damage to apply.
 */
function damageForSave(raw, mode) {
  if (mode === "none") return 0;
  if (mode === "half") return Math.floor(Math.max(0, raw) / 2);
  return Math.max(0, raw);
}

/**
 * Resolve the whole attack against one target token: optional save -> damage/healing ->
 * special rules. Returns a result row for the summary message.
 *
 * @param {string} source - The attacker's name.
 * @param {TokenDocument} token - The target token.
 * @param {EcoCombatPayload} payload - The attack.
 * @param {number} raw - The rolled damage or healing.
 * @param {string} itemName - The attacking item's name.
 * @param {{whisper?: string[], blind?: boolean}} visibility - Who may see rolls.
 * @returns {Promise<object>} A result row for the summary.
 */
async function applyOne(source, token, payload, raw, itemName, visibility) {
  const target = token.actor;
  const conf = payload.save ?? {};
  const heal = payload.healing;
  let reductionMode = "full";
  let saved = null;
  let condition = "";

  // Healing never allows a save; damage only does if the item is configured with one.
  if (!heal && conf.type && conf.type !== "none") {
    const result = await makeSave(target, conf, source, itemName, visibility);
    if (!result.ok) return {name: target.name, error: result.why};
    saved = result.saved;
    reductionMode = optionText(saved ? conf.success : conf.failure, DAMAGE_OPTIONS, "full");
    if (!saved)
      condition = await doCondition(
        target,
        conf.condition,
        Math.max(0, Math.min(MAX_CONDITION_ROUNDS, n(conf.rounds))),
      );
  }

  const amount = damageForSave(raw, reductionMode);
  const hp = await updateHealth(target, amount, payload.category, heal);

  // Per the saved Metal Head rule: hostile Light Eco damage prompts a Grit DN 12
  // check to maintain Human Guise, separate from any attack-specific saving throw.
  if (
    !heal &&
    payload.category === "lightEco" &&
    target.system.race === "Metal Head" &&
    target.system.tokenForms?.active === "human"
  ) {
    const guiseSave = await makeSave(
      target,
      {type: "grt-check", dn: 12},
      source,
      "Human Guise (Light Eco damage)",
      visibility,
    );
    if (guiseSave.ok && !guiseSave.saved) {
      await target.update(endingGuise());
      condition = [condition, "Human Guise ended"].filter(Boolean).join("; ");
    }
  }

  return {
    name: target.name,
    save: saved,
    mode: reductionMode,
    condition,
    applied: hp.applied,
    old: hp.before,
    hp: hp.after,
    temp: hp.tempAfter,
    absorbed: hp.absorbed ?? 0,
    reduction: hp.reduction,
  };
}

/**
 * Post one "Applied results" chat message listing what happened to every target.
 *
 * @param {ChatMessage} message - The original damage roll.
 * @param {EcoCombatPayload} payload - The attack.
 * @param {object[]} results - One result row per target.
 * @returns {Promise<void>}
 */
async function summarize(message, payload, results) {
  const lines = results.map(r =>
    r.error
      ? `${clean(r.name)}: not applied — ${clean(r.error)}`
      : `${clean(r.name)}: ${payload.healing ? "healed" : "damaged"} ${r.applied}, Health ${r.old} → ${r.hp}` +
        (r.absorbed ? ` (temporary Health absorbed ${r.absorbed})` : "") +
        (r.reduction
          ? ` (typed resistance ${r.reduction > 0 ? "−" : "+"}${Math.abs(r.reduction)})`
          : "") +
        (r.save === null ? "" : ` · save ${r.save ? "succeeded" : "failed"}`) +
        (r.condition ? ` · ${clean(r.condition)}` : ""),
  );
  await foundry.documents.ChatMessage.create({
    // Keep the summary as private as the roll it came from.
    whisper: Array.from(message.whisper ?? []),
    blind: message.blind,
    speaker: {alias: "Eco Age • Combat"},
    content: `<section class="ea-chat"><strong>Applied results</strong><p>${lines.join("<br>")}</p></section>`,
    flags: {[NS]: {appliedFrom: message.id}},
  });
}

// ---------------------------------------------------------------------------
// Chat message entry point
// ---------------------------------------------------------------------------

/**
 * Validate a combat chat message and, if it is genuine, apply it to every target.
 * Every early `return` below is a deliberate "do nothing": the message is not ours to handle,
 * or it failed a safety check.
 *
 * @param {ChatMessage} message - A new chat message.
 * @returns {Promise<void>}
 */
async function processCombat(message) {
  const payload = message.getFlag(NS, "combat");
  if (!payload || payload.v !== 1 || !Array.isArray(payload.targets) || !payload.targets.length)
    return;
  // Only the one responsible GM client applies results.
  if (!game.user.isGM || responsibleGM()?.id !== game.user.id) return;
  // Skip messages already handled (in memory, or recorded on the message itself).
  if (queues.has(message.id) || processed.has(message.id) || message.getFlag(NS, "combatApplied"))
    return;
  queues.add(message.id);
  try {
    const scene = game.scenes.get(payload.scene);
    const origin = scene?.tokens.get(payload.origin);
    if (!origin?.actor || !origin.actor.items.get(payload.itemId)) return;
    const author = message.author;
    if (!author) return;
    // The message author must be a GM or own the attacking actor.
    if (!author.isGM && !origin.actor.testUserPermission(author, "OWNER")) return;
    // Never allow combat metadata to affect other scenes, actors, or non-targeted tokens:
    // the chat speaker must match the attacking actor.
    if (
      message.speaker?.actor &&
      message.speaker.actor !== origin.actor.id &&
      message.speaker.actor !== origin.actor._id &&
      message.speaker.actor !== origin.actor.parent?.actorId
    )
      return;
    // The damage comes from the message's actual roll, never from a number in the payload.
    const idx = n(payload.rollIndex);
    const damageRoll = message.rolls?.[idx];
    if (!damageRoll || !Number.isFinite(Number(damageRoll.total))) return;
    const targets = validTargets(payload);
    if (!targets.length) return;

    const item = origin.actor.items.get(payload.itemId);
    const raw = Math.max(0, Math.floor(damageRoll.total));
    const visibility = {whisper: Array.from(message.whisper ?? []), blind: message.blind};
    const result = [];
    for (const token of targets) {
      // One failing target must not stop the others being resolved.
      try {
        result.push(await applyOne(origin.actor.name, token, payload, raw, item.name, visibility));
      } catch (error) {
        console.error("Eco Age | Auto combat", error);
        result.push({name: token.actor?.name ?? token.name, error: error.message});
      }
    }
    await summarize(message, payload, result);
    processed.add(message.id);
    if (processed.size > 2000) processed.clear(); // bound memory use in long sessions
    // Persist an application receipt to protect against message replay after reload.
    if (typeof message.setFlag === "function")
      await message.setFlag(NS, "combatApplied", {by: game.user.id, targets: result.length});
  } finally {
    queues.delete(message.id);
  }
}

// ---------------------------------------------------------------------------
// "Save & Damage" item configuration dialog
// ---------------------------------------------------------------------------

/**
 * Build <option> tags for a {value: label} map with one pre-selected entry.
 *
 * @param {Record<string, string>} entries - Value -> label.
 * @param {string} selected - The selected value.
 * @returns {string} <option> tags.
 */
const options = (entries, selected) =>
  Object.entries(entries)
    .map(
      ([k, v]) =>
        `<option value="${clean(k)}" ${k === selected ? "selected" : ""}>${clean(v)}</option>`,
    )
    .join("");

/**
 * Show the dialog and resolve to the submitted form values (or null if cancelled).
 *
 * @param {EcoItemDoc} item - The item being configured.
 * @param {EcoSaveConfig} current - Its current save configuration.
 * @param {string} category - Its current damage category.
 * @returns {Promise<Record<string, string> | null>} The submitted values, or null if cancelled.
 */
function promptConfig(item, current, category) {
  const type = current.type ?? "none";
  const content = `<form class="eco-age-combat-form">
 <p>The affected creature rolls; saves use its class target unless a printed DN is entered. A Grit <em>check</em> is not a Fortitude <em>save</em>.</p>
 <label>Save / attribute check<select name="type">${options(SAVE_TYPES, type)}</select></label>
 <label>Printed difficulty (DN; blank = defender's class target)<input name="dn" type="number" min="1" step="1" value="${current.dn || ""}"></label>
 <label>Damage on successful save<select name="success">${options(DAMAGE_OPTIONS, current.success ?? "full")}</select></label>
 <label>Damage on failed save<select name="failure">${options(DAMAGE_OPTIONS, current.failure ?? "full")}</select></label>
 <label>Condition on failed save<input name="condition" maxlength="70" value="${clean(current.condition ?? "")}"></label>
 <label>Condition duration (rounds; 0 = GM determines)<input name="rounds" type="number" min="0" max="100" value="${n(current.rounds)}"></label>
 <label>Damage category<select name="category">${options(DMG_TYPES, category)}</select></label>
 <p>Conditions are added to the defender's notes; the GM handles their mechanical penalties and expiry. For a save against a damage attack, the save triggers only on a hit.</p>
 </form>`;
  return new Promise(resolve => {
    // Foundry calls close() after a button callback too, so only the first answer counts.
    let done = false;
    /**
     * Resolve the dialog's promise once; later calls are ignored.
     *
     * @param {Record<string, string> | null} x - The submitted values, or null if cancelled.
     * @returns {void}
     */
    const finish = x => {
      if (!done) {
        done = true;
        resolve(x);
      }
    };
    new foundry.appv1.api.Dialog({
      title: `Eco Age · Automated combat: ${item.name}`,
      content,
      buttons: {
        save: {
          label: "Save settings",
          callback: html => {
            const f = html.find("form")[0];
            finish(Object.fromEntries(new FormData(f)));
          },
        },
        cancel: {label: "Cancel", callback: () => finish(null)},
      },
      default: "save",
      close: () => finish(null),
    }).render(true);
  });
}

/**
 * Let the user edit an item's save and damage-category flags.
 *
 * @param {EcoItemDoc} item - The item to configure.
 * @returns {Promise<void>}
 */
async function configItem(item) {
  const result = await promptConfig(item, autoSaveConfig(item), damageCategory(item));
  if (!result) return;
  // Re-validate every submitted value; the form data is only trusted after clamping.
  const p = {
    type: SAVE_TYPES[result.type] ? result.type : "none",
    dn: Math.max(0, n(result.dn)),
    success: optionText(result.success, DAMAGE_OPTIONS, "full"),
    failure: optionText(result.failure, DAMAGE_OPTIONS, "full"),
    condition: String(result.condition ?? "")
      .trim()
      .slice(0, MAX_CONDITION_LENGTH),
    rounds: Math.max(0, Math.min(MAX_CONDITION_ROUNDS, n(result.rounds))),
  };
  await item.setFlag(NS, ATTACK_CONFIG_KEY, p);
  await item.setFlag(
    NS,
    "damageCategory",
    Object.hasOwn(DMG_TYPES, result.category) ? result.category : "untyped",
  );
  ui.notifications.info(`Combat automation saved for ${item.name}`);
}

// ---------------------------------------------------------------------------
// Hook registration
// ---------------------------------------------------------------------------
Hooks.once("init", () => {
  game.settings.register(NS, "incomingWardWindow", {
    name: "GM incoming attack Ward window",
    hint: "Before targeted attacks in active combat, the GM may resolve eligible Ward reactions. Touch and ally requirements remain GM-adjudicated. Disable for manual reactions.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
  game.settings.register(NS, "automaticCombat", {
    name: "Automatically apply targeted Health and saving throws",
    hint: "A GM must be online. Uses rolled damage on successful targeted attacks, selected save rules and token-specific Health. Untargeted rolls remain manual.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
});

Hooks.on("createChatMessage", message => {
  if (game.system?.id !== NS || !game.settings.get(NS, "automaticCombat")) return;
  // Fire and forget: a failure is reported to the GM but must not break chat rendering.
  void processCombat(message).catch(e => {
    console.error("Eco Age | Combat resolver", e);
    if (game.user.isGM) ui.notifications.error("Eco Age combat: " + e.message);
  });
});

// Add a "Save & Damage" button to the header of item sheets the user owns.
Hooks.on("getItemSheetHeaderButtons", (sheet, buttons) => {
  if (
    game.system?.id !== NS ||
    !sheet?.object?.isOwner ||
    !["weapon", "power", "gear", "feature"].includes(sheet.object.type)
  )
    return;
  buttons.unshift({
    label: "Save & Damage",
    class: "eco-age-combat-item",
    icon: "fas fa-shield-heart",
    onclick: () => configItem(sheet.object),
  });
});
