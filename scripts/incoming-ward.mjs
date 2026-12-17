/* GM-mediated "incoming attack" Ward window (Step 71C.4). No new reaction cap or range rule.
 *
 * Before a targeted attack rolls, the GM is shown any ally who could cast Ward on the target and
 * may let one do so. Everything is derived from live documents on the GM's client; the attacker
 * cannot choose a caster or a cost. The attack is then rolled against the (possibly raised)
 * Defense values this returns.
 */
import {isWard, wardEffects} from "./staff-ward.mjs";
import {reactionContext} from "./reactions.mjs";
import {ecoKey, itemEcoColor} from "./eco-pools.mjs";
import {lacksPrerequisites} from "./rules.mjs";
/**
 * HTML-escape text for the GM dialog.
 *
 * @param {unknown} s - Text to escape.
 * @returns {string} The text with HTML special characters escaped.
 */
const esc = s =>
  String(s ?? "").replace(
    /[&<>"']/g,
    c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c],
  );
/**
 * The actor a combatant represents (the token's own copy for unlinked tokens).
 *
 * @param {object} c - A combatant.
 * @returns {EcoActorDoc} Its actor.
 */
const actorOf = c => c.token?.actor ?? c.actor;
/**
 * Identifies a combat turn; if it changes mid-window, the window is abandoned.
 *
 * @param {Combat} c - A combat.
 * @returns {string} The turn identifier "id:round:turn".
 */
const stamp = c => `${c.id}:${c.round}:${c.turn}`;
/**
 * The target token's current Defense; throws if it cannot be read.
 *
 * @param {TokenDocument} t - A target token.
 * @returns {number} Its Defense.
 * @throws {Error} If it cannot be read.
 */
const defense = t => {
  const d = Number(t?.actor?.system?.derived?.defense);
  if (!Number.isFinite(d)) throw Error("Target Defense unavailable.");
  return d;
};
/**
 * Every (token, Ward item) pair that could protect `target` right now: a living, tracked,
 * non-vehicle combatant (not the attacker) on the target's side, with an affordable Ward
 * (2 Light Eco), a free use, and the prerequisites met. Empty if the target already has a Ward.
 * Touch and ally requirements are left to the GM to judge.
 *
 * @param {Combat} combat - The active combat.
 * @param {Scene} scene - The scene being fought in.
 * @param {TokenDocument} origin - The attacker's token.
 * @param {TokenDocument} target - The token being attacked.
 * @returns {{token: TokenDocument, item: EcoItemDoc, actor: EcoActorDoc}[]} Eligible casters.
 */
export function wardChoices(combat, scene, origin, target) {
  if (!reactionContext(target.actor, combat) || wardEffects(target.actor).some(e => !e.disabled))
    return [];
  const out = [];
  for (const c of combat.combatants ?? []) {
    const token = scene.tokens.get(c.tokenId ?? c.token?.id),
      a = actorOf(c);
    if (
      !token ||
      !a ||
      a.uuid !== token.actor?.uuid ||
      a.uuid === origin.actor.uuid ||
      !reactionContext(a, combat) ||
      a.type === "vehicle" ||
      Number(a.system.health?.value) <= 0
    )
      continue;
    // Disposition is only a candidate filter, not proof of alliance or touch.
    if (a.uuid !== target.actor.uuid && token.disposition !== target.disposition) continue;
    for (const item of a.items ?? []) {
      const s = item.system;
      if (
        !isWard(item) ||
        s.resource !== "eco" ||
        Number(s.cost) !== 2 ||
        Number(s.shots) < 1 ||
        itemEcoColor(item) !== "light" ||
        (s.limit && Number(s.used) >= Number(s.limit))
      )
        continue;
      if (lacksPrerequisites(a, s)) continue;
      // The staff-based Ward also needs the Precursor Staff proficiency.
      if (
        s.mechanic === "staff" &&
        !(
          a.system.derived?.free?.includes("Precursor Staff") ||
          Array.from(a.items).some(i => i.type === "proficiency" && i.name === "Precursor Staff")
        )
      )
        continue;
      // The caster must have at least the 2 Eco the Ward costs, in the right pool.
      const key = ecoKey(a.system, item);
      if (!key || !(Number(foundry.utils.getProperty(a.system, key)) >= 2)) continue;
      out.push({token, item, actor: a});
    }
  }
  return out;
}
/**
 * Dialog asking the GM which eligible caster (if any) resolves a Ward. Passes after 60 seconds.
 *
 * @param {{origin: TokenDocument, target: TokenDocument, choices: {token: TokenDocument, item: EcoItemDoc, actor: EcoActorDoc}[], item: Item}} args - The attack and the eligible casters.
 * @returns {Promise<number | null>} The index of the chosen caster, or null to pass.
 */
export function chooseWard({origin, target, choices, item}) {
  return new Promise(resolve => {
    let done = false;
    /**
     * Resolve the dialog's promise once and stop the timeout.
     *
     * @param {number | null} value - The chosen caster index, or null to pass.
     * @returns {void}
     */
    const finish = value => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(value);
      }
    };
    const dlg = new foundry.appv1.api.Dialog({
      title: "Eco Age • Incoming attack: Ward",
      content: `<p>${esc(origin.name)} declares ${esc(item.name)} against ${esc(target.name)} (Defense ${defense(target)}).</p><p>Choose a willing caster only if the incoming-attack trigger and ally/touch requirements are met. Costs 2 Light Eco. Closing or waiting 60 seconds passes.</p><select name="wardCaster">${choices.map((c, i) => `<option value="${i}">${esc(c.token.name)} — ${esc(c.item.name)}</option>`).join("")}</select>`,
      buttons: {
        ward: {
          label: "Resolve Ward",
          callback: html => finish(Number(html.find("[name=wardCaster]").val())),
        },
        pass: {label: "Pass / resolve attack", callback: () => finish(null)},
      },
      default: "pass",
      close: () => finish(null),
    });
    const timer = setTimeout(() => {
      finish(null);
      dlg.close();
    }, 60000);
    dlg.render(true);
  });
}
/**
 * Run the Ward window for an attack. Only the active GM calls this, after validating the socket
 * sender. For each target: find eligible casters, ask the GM (`choose`), re-check eligibility,
 * then `spend` the Ward. Returns the targets' final Defense values and notes about any Ward used.
 * Throws if the combat moves on while the GM is deciding.
 *
 * @param {object} args - The attack and the helpers it needs.
 * @param {EcoActorDoc} args.actor - The attacker.
 * @param {EcoItemDoc} args.item - The attack item.
 * @param {string} args.sceneId - The scene ID.
 * @param {string} args.originId - The attacker's token ID.
 * @param {string[]} args.targetIds - The targeted token IDs.
 * @param {User} args.user - The user who attacked.
 * @param {(actor: EcoActorDoc, item: EcoItemDoc, target: TokenDocument, check: () => void) => Promise<unknown>} args.spend - Spends the chosen Ward.
 * @param {typeof chooseWard} [args.choose] - Asks the GM which caster to use.
 * @returns {Promise<{defenses: EcoTargetDefense[], notes: string[]}>} Final Defense values and Ward notes.
 * @throws {Error} If the request is invalid or combat advances.
 */
export async function incomingWard({
  actor,
  item,
  sceneId,
  originId,
  targetIds,
  user,
  spend,
  choose = chooseWard,
}) {
  const combat = game.combat,
    scene = game.scenes.get(sceneId);
  if (
    !scene ||
    user.viewedScene !== sceneId ||
    !combat?.started ||
    (combat.scene?.id ?? combat.sceneId) !== sceneId
  )
    throw Error("Incoming attack is no longer in the active combat scene.");
  const origin = scene.tokens.get(originId);
  if (!origin?.actor || origin.actor.uuid !== actor.uuid || !item?.system?.check)
    throw Error("Invalid incoming attack origin or item.");
  if (
    !Array.isArray(targetIds) ||
    !targetIds.length ||
    targetIds.length > 32 ||
    targetIds.some(id => typeof id !== "string") ||
    new Set(targetIds).size !== targetIds.length
  )
    throw Error("Invalid incoming attack targets.");
  const initial = stamp(combat),
    notes = [];
  // Called between steps: abort if the turn changed during the (possibly long) GM decision.
  /**
   * Abort if the combat moved on during the Ward window.
   *
   * @returns {void}
   * @throws {Error} If the combat turn changed.
   */
  const check = () => {
    if (game.combat !== combat || !combat.started || stamp(combat) !== initial)
      throw Error("Combat advanced during the reaction window.");
  };
  for (const id of targetIds) {
    check();
    const target = scene.tokens.get(id);
    if (!target?.actor) throw Error("Attack target disappeared.");
    const choices = wardChoices(combat, scene, origin, target);
    if (!choices.length) continue;
    if (game.user.viewedScene !== sceneId)
      throw Error("GM must view the combat scene to resolve Ward.");
    const selected = await choose({origin, target, choices, item});
    check();
    if (selected === null) continue;
    const old = choices[selected];
    if (!old) throw Error("Invalid Ward selection.");
    const liveTarget = scene.tokens.get(id);
    if (!liveTarget?.actor) throw Error("Attack target disappeared.");
    const live = wardChoices(combat, scene, origin, liveTarget).find(
      c => c.token.id === old.token.id && c.item.id === old.item.id,
    );
    if (!live) throw Error("Ward eligibility changed; GM must reconcile the attack.");
    await spend(live.actor, live.item, liveTarget, check);
    check();
    notes.push(`${live.token.name}: Ward on ${liveTarget.name}`);
  }
  return {defenses: targetIds.map(id => ({id, defense: defense(scene.tokens.get(id))})), notes};
}
