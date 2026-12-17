/* Metal Head token forms: "Human Guise" (paid for with Eco, time-limited) and the true "dragon"
 * form. The active form decides which image the actor's token(s) use, and this file keeps all of
 * them in sync, including expiry of the guise.
 */
import {crystalCompatible} from "./eco-consumables.mjs";
import {requestResources, HUMAN_GUISE} from "./resource-authority.mjs";

/** Default token art for each form (used until a custom image is configured). */
export const FORM_ART = {
  human: "icons/svg/cowled.svg",
  dragon: "icons/creatures/reptiles/dragon-horned-blue.webp",
};
/**
 * Only non-vehicle Metal Heads have token forms.
 *
 * @param {EcoActorDoc} a - Any actor (or nullish).
 * @returns {boolean} True for non-vehicle Metal Heads.
 */
const isMetalHead = a => a?.type !== "vehicle" && a?.system?.race === "Metal Head";
/**
 * Is this a form the system knows about?
 *
 * @param {string} form - A form name.
 * @returns {boolean} True if it is "human" or "dragon".
 */
const known = form => Object.hasOwn(FORM_ART, form);
/**
 * Name for the "true form" button: the Felduviing is specifically a dragon.
 *
 * @param {EcoActorDoc} a - A Metal Head actor.
 * @returns {string} "Dragon Metal Head" for Felduviing, otherwise "True form".
 */
const trueLabel = a =>
  [a.name, a.getFlag("eco-age", "importedName")].some(n => n?.trim().toLowerCase() === "felduviing")
    ? "Dragon Metal Head"
    : "True form";
/**
 * Data the sheet's token-form panel shows, or null for actors without forms.
 *
 * @param {EcoActorDoc} actor - The actor shown on the sheet.
 * @returns {{human: boolean, configured: boolean, trueLabel: string, current: string, hours: number | null} | null} Panel data, or null if the actor has no forms.
 */
export function formView(actor) {
  if (!isMetalHead(actor)) return null;
  const f = actor.system.tokenForms;
  const human = f.active === "human";
  return {
    human,
    configured: known(f.active),
    trueLabel: trueLabel(actor),
    current: human
      ? "Human Guise"
      : f.active === "dragon"
        ? trueLabel(actor)
        : "Choose current form",
    hours:
      human && f.until > 0 ? Math.max(0, Math.ceil((f.until - game.time.worldTime) / 3600)) : null,
  };
}

/**
 * Actor update that ends Human Guise and returns to the true form.
 *
 * @returns {Record<string, any>} The actor update that ends Human Guise.
 */
export function endingGuise() {
  return {"system.tokenForms.active": "dragon", "system.tokenForms.until": 0};
}
/**
 * Switch an actor to "human" (paying for Human Guise through the GM) or back to "dragon".
 * Returns true when the guise was assumed, false when it failed or was cancelled.
 *
 * @param {EcoActorDoc} actor - The Metal Head changing form.
 * @param {"human" | "dragon"} target - The form to change to.
 * @returns {Promise<boolean | undefined | void>} True if Human Guise was assumed, false if it failed or was cancelled.
 */
export async function changeForm(actor, target) {
  if (!isMetalHead(actor) || !actor.isOwner || !known(target)) return;
  if (actor.system.tokenForms.active === target) return;
  if (target === "dragon") return actor.update(endingGuise());
  if (actor.system.health.value === 0)
    return ui.notifications.warn("A Downed Metal Head cannot maintain Human Guise.");
  const power = HUMAN_GUISE,
    crystals = Array.from(actor.items).filter(i => crystalCompatible(power, i, power.system.cost));
  // If the actor carries a usable Eco crystal, let the player choose it over personal Eco.
  let crystalId = "";
  if (crystals.length) {
    const result = await new Promise(resolve =>
      new foundry.appv1.api.Dialog({
        title: "Human Guise · Eco source",
        content:
          "<p>Use " +
          power.system.cost +
          (actor.system.ecoPoolsEnabled ? " Dark Eco" : " personal Eco") +
          " or one compatible crystal.</p>",
        buttons: {
          pool: {label: "Personal Eco", callback: () => resolve("")},
          ...Object.fromEntries(
            crystals.map(i => [
              i.id,
              {label: i.name + " ×" + i.system.quantity, callback: () => resolve(i.id)},
            ]),
          ),
          cancel: {label: "Cancel", callback: () => resolve(null)},
        },
        close: () => resolve(null),
      }).render(true),
    );
    if (result === null) return false;
    crystalId = result;
  }
  try {
    await requestResources(actor, {
      type: "guise",
      amount: 0,
      shots: 0,
      unitCost: 0,
      limit: 0,
      crystalId,
    });
    return true;
  } catch (e) {
    ui.notifications.warn(e.message);
    return false;
  }
}

/**
 * Dialog to pick the current form and the token image used for each form.
 *
 * @param {EcoActorDoc} actor - The Metal Head to configure.
 * @returns {Promise<void>}
 */
export async function configureForms(actor) {
  if (!actor.isOwner || !isMetalHead(actor)) return;
  const f = actor.system.tokenForms;
  const content = await foundry.applications.handlebars.renderTemplate(
    "systems/eco-age/templates/token-forms.hbs",
    {
      human: f.human || FORM_ART.human,
      dragon: f.dragon || FORM_ART.dragon,
      selected: f.active,
      forms: {human: "Human Guise", dragon: trueLabel(actor)},
      trueLabel: trueLabel(actor),
    },
  );
  const choice = await new Promise(resolve => {
    new foundry.appv1.api.Dialog(
      {
        title: actor.name + " · Token forms",
        content,
        buttons: {
          apply: {
            label: "Apply",
            callback: html => resolve(Object.fromEntries(new FormData(html.find("form")[0]))),
          },
          cancel: {label: "Cancel", callback: () => resolve(null)},
        },
        default: "apply",
        render: html => {
          html.find("[data-browse]").on("click", event => {
            const input = html.find('[name="' + event.currentTarget.dataset.browse + '"]')[0];
            new foundry.applications.apps.FilePicker({
              type: "image",
              current: input.value,
              callback: path => {
                input.value = path;
              },
            }).render({force: true});
          });
        },
        close: () => resolve(null),
      },
      {width: 510},
    ).render(true);
  });
  if (!choice) return;
  const human = choice.human.trim(),
    dragon = choice.dragon.trim();
  if (!known(choice.active) || !human || !dragon || human === dragon)
    return ui.notifications.warn(
      "Choose a current form and a different token image for each form.",
    );
  if (choice.active === "human" && actor.system.health.value === 0)
    return ui.notifications.warn("A Downed Metal Head cannot maintain Human Guise.");
  const update = {
    "system.tokenForms.active": choice.active,
    "system.tokenForms.human": human,
    "system.tokenForms.dragon": dragon,
  };
  if (choice.active !== "human" || actor.system.tokenForms.active !== "human")
    update["system.tokenForms.until"] = 0;
  await actor.update(update);
}

/**
 * The token image the actor's active form calls for, or "" if it has no form.
 *
 * @param {EcoActorDoc} actor - Any actor.
 * @returns {string} The image path for its active form, or "".
 */
function art(actor) {
  const f = actor?.system?.tokenForms;
  return isMetalHead(actor) && f && known(f.active) ? f[f.active] || FORM_ART[f.active] : "";
}
/**
 * Token (or prototype token) updates needed to show `src`, including the dynamic ring subject.
 *
 * @param {TokenDocument | object} token - A token or prototype token.
 * @param {string} src - The image the token should show.
 * @param {string} [prefix] - A path prefix for the update keys ("prototypeToken.").
 * @returns {Record<string, string>} The updates needed (empty if already correct).
 */
function tokenChanges(token, src, prefix = "") {
  const update = {};
  if (token.texture.src !== src) update[prefix + "texture.src"] = src;
  if (token.ring?.enabled && token.ring.subject.texture !== src)
    update[prefix + "ring.subject.texture"] = src;
  return update;
}

// Token art is updated by ONE client (the active GM when there is one) from a simple queue, so
// several clients do not all rewrite the same tokens.
const pending = new Set();
let running = false;
/**
 * Queue an actor for a token-art update, if this client is responsible for it.
 *
 * @param {EcoActorDoc} actor - An actor whose token art may need updating.
 * @returns {void}
 */
function schedule(actor) {
  if (!art(actor)) return;
  const gm = game.users.activeGM;
  if (gm ? !gm.isSelf : !actor.isOwner) return;
  pending.add(actor);
  if (!running) void drain();
}
/**
 * Process the queued actors one at a time until the queue is empty.
 *
 * @returns {Promise<void>}
 */
async function drain() {
  running = true;
  try {
    while (pending.size) {
      const actor = pending.values().next().value;
      pending.delete(actor);
      try {
        await synchronize(actor);
      } catch (error) {
        console.error("Eco Age | Token form", error);
        ui.notifications.warn(
          "Form recorded. Reopen the scene as GM to finish updating the token art.",
        );
      }
    }
  } finally {
    running = false;
  }
}
/**
 * Bring every token of `actor` in line with its active form; also expires an overdue guise.
 *
 * @param {EcoActorDoc} actor - The actor whose tokens to update.
 * @returns {Promise<void>}
 */
async function synchronize(actor) {
  const src = art(actor);
  if (!src) return;
  const f = actor.system.tokenForms;
  if (
    f.active === "human" &&
    ((f.until > 0 && f.until <= game.time.worldTime) || actor.system.health.value === 0)
  ) {
    await actor.update(endingGuise());
    return;
  }
  if (actor.isToken) {
    const update = tokenChanges(actor.token, src);
    if (Object.keys(update).length) await actor.token.update(update);
    return;
  }
  const prototype = tokenChanges(actor.prototypeToken, src, "prototypeToken.");
  if (Object.keys(prototype).length) await actor.update(prototype);
  for (const scene of game.scenes) {
    if (src !== art(actor)) return;
    const updates = [];
    for (const token of scene.tokens) {
      if (!token.actorLink || token.actorId !== actor.id) continue;
      const update = tokenChanges(token, src);
      if (Object.keys(update).length) updates.push({_id: token.id, ...update});
    }
    if (updates.length) await scene.updateEmbeddedDocuments("Token", updates);
  }
}
/**
 * Re-check every Metal Head (on load, scene change and world-time advance) for stale art.
 *
 * @returns {void}
 */
function recoverForms() {
  for (const actor of game.actors) schedule(actor);
  for (const scene of game.scenes) {
    for (const t of scene.tokens)
      if (!t.actorLink && isMetalHead(t.baseActor) && t.delta?.toObject().system?.tokenForms)
        schedule(t.actor);
  }
}
Hooks.on("updateActor", (actor, delta) => {
  if (delta.system?.tokenForms || delta.system?.race) schedule(actor);
});
Hooks.on("preCreateToken", (token, data) => {
  const f = token.actorLink ? token.baseActor : (token.actor ?? token.baseActor);
  const src = art(f);
  if (src) token.updateSource(tokenChanges(token, src));
});
Hooks.once("ready", recoverForms);
Hooks.on("canvasReady", () => {
  if (game.ready) recoverForms();
});
Hooks.on("updateWorldTime", recoverForms);
