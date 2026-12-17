/* Token artwork for the five included party characters. Matching is by (imported) name, and the
 * art is assigned once per actor (flag `partyPucks`) so later manual changes are not overwritten.
 */
const root = "systems/eco-age/assets/party/";

/** Normalised character name -> art file (without ".webp"). */
const names = {
  astra: "Astra",
  captainyuriblacktail: "CaptainYuriBlacktail",
  cero: "CER0",
  cer0: "CER0",
  cannix786: "Cannix",
  felduviing: "FelduviingHuman",
};
/** Felduviing has separate art for each Metal Head form. */
export const felduviingArt = {
  human: root + "FelduviingHuman.webp",
  dragon: root + "FelduviingMetalHead.webp",
};
/**
 * Lowercase letters and digits only (also maps "ø" to "o") so names compare loosely.
 *
 * @param {unknown} s - A name.
 * @returns {string} Lowercase letters and digits only.
 */
const key = s =>
  String(s ?? "")
    .toLowerCase()
    .replaceAll("ø", "o")
    .replace(/[^a-z0-9]/g, "");
/**
 * The actor updates that give a party character its token art (and Felduviing's forms), or null
 * if the character is not part of the party. Works on actor documents and on plain creation data.
 *
 * @param {EcoActorDoc | object} data - An actor or its creation data.
 * @returns {Record<string, any> | null} Dotted-path updates, or null if it is not a party character.
 */
export function partyTokenData(data) {
  if (data.type !== "character") return null;
  const flags = data.flags?.["eco-age"];
  const file = names[key(flags?.importedName)] ?? names[key(data.name)];
  if (!file) return null;
  const path = root + file + ".webp";
  const result = {"prototypeToken.texture.src": path};
  if (file === "FelduviingHuman" && data.system?.race === "Metal Head") {
    const old = data.system.tokenForms ?? {};
    result["system.tokenForms.human"] = old.human || felduviingArt.human;
    result["system.tokenForms.dragon"] = old.dragon || felduviingArt.dragon;
    result["system.tokenForms.active"] = old.active || "human";
    result["prototypeToken.texture.src"] =
      result["system.tokenForms." + result["system.tokenForms.active"]];
  }
  if (data.prototypeToken?.ring?.enabled)
    result["prototypeToken.ring.subject.texture"] = result["prototypeToken.texture.src"];
  return result;
}

/**
 * On world load, the GM applies the art to existing party actors and the linked tokens already in scenes.
 *
 * @returns {Promise<void>}
 */
export async function installPartyArt() {
  if (!game.user.isGM || (game.users.activeGM && !game.users.activeGM.isSelf)) return;
  for (const actor of game.actors) {
    if (actor.getFlag("eco-age", "partyPucks")) continue;
    const changes = partyTokenData(actor);
    if (!changes) continue;
    const src = changes["prototypeToken.texture.src"];
    for (const scene of game.scenes) {
      const updates = scene.tokens
        .filter(t => t.actorLink && t.actorId === actor.id)
        .map(t => {
          const update = {_id: t.id, "texture.src": src};
          if (t.ring.enabled) update["ring.subject.texture"] = src;
          return update;
        });
      if (updates.length) await scene.updateEmbeddedDocuments("Token", updates);
    }
    await actor.update({...changes, "flags.eco-age.partyPucks": 1});
  }
}
