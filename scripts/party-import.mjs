/* Adds an "Import Eco Age sheets" button to the Actors sidebar (GM only). It can create the five
 * included party characters from the module's compendium, or convert a JSON export of paper
 * sheets. Characters that already exist (same sheet ID or name) are skipped, never overwritten.
 */
import {convertSheet} from "./convert.mjs";

/** True while an import runs, so a double click cannot create duplicates. */
let importing = false;

/**
 * Create actors from the included party (`raw` = null) or from an export's `sheets` array.
 * Returns the names created and skipped.
 *
 * @param {{sheets: object[]} | null} [raw] - A parsed export, or null for the included party.
 * @returns {Promise<{created: string[], skipped: string[]}>} Names created and skipped.
 * @throws {Error} If the user is not a GM or the data is invalid.
 */
export async function importParty(raw = null) {
  if (!game.user.isGM) throw Error("Only a GM can import campaign Actors.");
  if (importing) throw Error("An import is already running.");
  importing = true;
  try {
    let docs;
    if (raw === null) {
      const pack = game.packs.get("eco-age-library.party");
      if (!pack)
        throw Error(
          "Enable Eco Age • Rules and Equipment in Manage Modules to use the included party.",
        );
      docs = (await pack.getDocuments()).map(d => d.toObject());
    } else {
      if (!Array.isArray(raw?.sheets) || !raw.sheets.length)
        throw Error("Select an Eco Age JSON export containing a sheets array.");
      const catalogs = await Promise.all(
        ["equipment", "training", "powers"].map(async k =>
          ((await game.packs.get("eco-age-library." + k)?.getDocuments()) ?? []).map(d =>
            d.toObject(),
          ),
        ),
      );
      docs = raw.sheets.map(rec => convertSheet(rec, catalogs.flat()));
    }
    const created = [],
      skipped = [];
    for (const data of docs) {
      const id = data.flags?.["eco-age"]?.sheetId;
      /**
       * Find an actor that already represents this character.
       *
       * @returns {EcoActorDoc | undefined} An existing actor with the same sheet ID or name.
       */
      const match = () =>
        game.actors.find(
          a =>
            (id && a.getFlag("eco-age", "sheetId") === id) ||
            a.name.trim().toLowerCase() === data.name.trim().toLowerCase(),
        );
      if (match()) {
        skipped.push(data.name);
        continue;
      }
      delete data._id;
      delete data.folder;
      delete data._stats;
      const actor = await foundry.documents.Actor.create(data, {keepEmbeddedIds: true});
      if (!actor) throw Error("Could not create " + data.name);
      created.push(actor.name);
    }
    return {created, skipped};
  } finally {
    importing = false;
  }
}
/**
 * Tell the user what was created and what already existed.
 *
 * @param {{created: string[], skipped: string[]}} result - The import result.
 * @returns {void}
 */
function report(result) {
  const names = result.created.length ? "Created " + result.created.join(", ") + ". " : "";
  const skip = result.skipped.length ? "Already present: " + result.skipped.join(", ") + "." : "";
  ui.notifications.info(names + skip);
}
/**
 * Run an import from the dialog, turning any failure into a notification.
 *
 * @param {File | undefined} file - The chosen JSON file.
 * @param {boolean} fromFile - True to import the file, false for the included party.
 * @returns {Promise<void>}
 */
async function perform(file, fromFile) {
  try {
    if (fromFile && !file) throw Error("Choose your Eco Age JSON export first.");
    const data = fromFile ? JSON.parse(await file.text()) : null;
    report(await importParty(data));
  } catch (e) {
    console.error("Eco Age sheet import", e);
    ui.notifications.error(e.message);
  }
}
// Add the import button to the Actors directory footer (once per render).
Hooks.on("renderActorDirectory", (_app, html) => {
  html = $(html);
  if (!game.user.isGM || html.find("[data-party-import]").length) return;
  const button = $(
    '<button type="button" data-party-import><i class="fas fa-file-import"></i> Import Eco Age sheets</button>',
  );
  const footer = html.find(".directory-footer");
  (footer.length ? footer : html).append(button);
  button.on("click", () =>
    new foundry.appv1.api.Dialog({
      title: "Import Eco Age character sheets",
      content:
        '<p>Add the five included characters or select an Eco Age sheet export. Matching names and previously imported sheet IDs are skipped.</p><label>Sheet export <input type="file" accept=".json,application/json"></label>',
      buttons: {
        party: {label: "Import included party", callback: () => perform(null, false)},
        file: {
          label: "Import selected JSON",
          callback: html => perform(html.find("input[type=file]")[0]?.files[0], true),
        },
        cancel: {label: "Cancel"},
      },
      default: "party",
    }).render(true),
  );
});
