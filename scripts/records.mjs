/* The "Campaign record" tab: free-form tracking fields that mirror the paper character sheet.
 * Values live in `system.record` as a flat object (single fields) plus arrays of row objects
 * (tables). Field keys are fixed here so only known keys can be written from the sheet.
 */

// The paper export stores trackers as editable columns with campaign-defined meanings.
// Each section is [title, space-separated field keys].
export const sections = [
  ["Identity and background", "player campaign sessions origin_clan"],
  [
    "Combat and survival",
    "combat_notes dark_eco light_eco heat_resist cold_resist resist_penalty ammo_charges_fuel installed_mod clusters_vents eco_restored hungry dehydrated extreme_heat days_no_rations days_no_water scarcity_grt_notes",
  ],
  [
    "Conditions",
    "cond_choked cond_downed cond_tagged cond_stunned cond_dark_form cond_overheated cond_instability cond_zero_gravity",
  ],
  [
    "Class and advancement",
    "base_class_feature class_features_upgrades feature_level_3 feature_level_6 feature_level_9 encounter_uses session_uses short_rest_uses full_rest_uses feature_short_rest_uses class_notes",
  ],
  [
    "Training record",
    "weapon_slots_total weapon_slots_used nonweapon_slots_total nonweapon_slots_used",
  ],
  [
    "Race and species",
    "race_tracker racial_traits rt_traits_benefits rt_weaknesses_exceptions rt_duration_conditions_notes rt_notes rt_state_active rt_state_guard rt_state_stabilized rt_state_encounter_use rt_state_session_use rt_state_repair_used",
  ],
  [
    "Cyborg augmentation",
    "cyborg cy_traits_benefits cy_weaknesses_exceptions cy_duration_conditions_notes cy_notes cy_state_active cy_state_guard cy_state_stabilized cy_state_encounter_use cy_state_session_use cy_state_repair_used",
  ],
  [
    "Vessel and crew",
    "vehicle_vessel vehicle_type vehicle_hull vehicle_armor vehicle_speed vehicle_handling role_pilot role_gunner role_engineer role_navigator role_boarder",
  ],
];
/** Row tables: key -> [title, column key prefix, space-separated column names]. */
export const tables = {
  class_tracker_rows: ["Class tracker", "tracker", "name col_a col_b col_c col_d notes"],
  rt_tracker_rows: ["Racial tracker", "rt_tracker", "name col_a col_b col_c col_d notes"],
  cy_tracker_rows: ["Cyborg tracker", "cy_tracker", "name col_a col_b col_c col_d notes"],
  class_resources_list: ["Class resources", "resource", "name current maximum notes"],
  advancement: ["Advancement", "adv", "level attribute slot_feature"],
  mounted_weapons: ["Mounted weapons", "mounted", "weapon attack damage shots cur_max notes"],
};
/** Display labels for keys whose automatic label (see pretty) would read badly. */
const labels = {
  race_tracker: "Race tracker enabled",
  cyborg: "Cyborg status",
  rt_traits_benefits: "Traits and benefits",
  cy_traits_benefits: "Traits and benefits",
  rt_weaknesses_exceptions: "Weaknesses and exceptions",
  cy_weaknesses_exceptions: "Weaknesses and exceptions",
  def_bonus: "Defense bonus",
  vehicle_vessel: "Vessel name",
  eco_restored: "Eco restored",
  resist_penalty: "Resistance penalty",
  rt_notes: "Racial notes",
  cy_notes: "Cyborg notes",
};
/** Fields shown as checkboxes (others are added by prefix in field()). */
const checks = new Set(
  "hungry dehydrated extreme_heat role_pilot role_gunner role_engineer role_navigator role_boarder".split(
    " ",
  ),
);
/**
 * "rt_state_active" -> "Active": drop known prefixes, replace underscores, capitalise.
 *
 * @param {string} key - A record field key such as "rt_state_active".
 * @returns {string} A readable label such as "Active".
 */
const pretty = key =>
  key
    .replace(/^(?:rt_|cy_)(?:state_)?|^cond_/, "")
    .replaceAll("_", " ")
    .replace(/^./, c => c.toUpperCase());
/**
 * Describe one record field (label, value and how to render it) for the template.
 *
 * @param {Record<string, any>} r - The saved record data.
 * @param {string} key - The field key.
 * @param {string} [label] - Overrides the automatic label.
 * @returns {{key: string, label: string, value: any, checked: boolean, toggle: boolean, long: boolean}} The field as the template renders it.
 */
function field(r, key, label) {
  const v = r[key] ?? "";
  return {
    key,
    label: label ?? labels[key] ?? pretty(key),
    value: v,
    checked: v === true || v === 1 || v === "yes" || v === "on",
    toggle: checks.has(key) || key.startsWith("cond_") || key.includes("_state_"),
    long:
      /notes|traits|weakness|background|feature_|features_|base_class_feature/.test(key) &&
      !key.endsWith("uses"),
  };
}
/**
 * Turn `system.record` into the section groups and table row groups the template renders.
 *
 * @param {Record<string, any>} [r] - The saved `system.record` data.
 * @returns {{groups: {title: string, fields: object[]}[], rowGroups: {key: string, title: string, rows: object[]}[]}} The groups and tables for the template.
 */
export function recordView(r = {}) {
  const groups = sections.map(([title, keys]) => ({
    title,
    fields: keys.split(" ").map(k => field(r, k)),
  }));
  // Three sets of eight user-labelled "custom label / value" pairs: class, race and cyborg.
  for (const [prefix, title] of [
    ["", "Class overview"],
    ["rt_", "Race overview"],
    ["cy_", "Cyborg overview"],
  ]) {
    const fields = [];
    for (let i = 1; i <= 8; i++) {
      const key = prefix + "custom_label_" + i;
      fields.push(
        field(r, key, "Label " + i),
        field(r, prefix + "overview_" + i, r[key] || "Value " + i),
      );
    }
    groups.push({title, fields});
  }
  const rowGroups = Object.entries(tables).map(([key, [title, prefix, columns]]) => {
    const rows = Array.isArray(r[key]) ? r[key] : [];
    // Columns: the table's standard ones first, then any extra keys found in the saved rows.
    const names = [
      ...new Set([
        ...columns.split(" ").map(k => prefix + "_" + k),
        ...rows.flatMap(row => Object.keys(row).filter(k => /^[a-z][a-z0-9_]*$/.test(k))),
      ]),
    ];
    return {
      key,
      title,
      rows: rows.map((row, index) => ({
        index,
        group: key,
        cells: names.map(k => ({
          key: k,
          label: pretty(k.startsWith(prefix + "_") ? k.slice(prefix.length + 1) : k),
          value: row[k] ?? "",
        })),
      })),
    };
  });
  return {groups, rowGroups};
}
/**
 * Every key that may be written to `system.record` (used to reject unknown keys).
 *
 * @returns {string[]} Every key that may be written to `system.record`.
 */
export function recordKeys() {
  return [
    ...sections.flatMap(s => s[1].split(" ")),
    ...["", "rt_", "cy_"].flatMap(p =>
      Array.from({length: 8}, (_, i) => [
        p + "custom_label_" + (i + 1),
        p + "overview_" + (i + 1),
      ]).flat(),
    ),
    ...Object.keys(tables),
  ];
}
/**
 * Attach the record tab's behaviour: remembered open panels, field saving, and row add/remove.
 *
 * @param {FormApplication} sheet - The actor sheet; remembers which panels are open.
 * @param {JQueryHtml} html - The sheet's rendered HTML.
 * @returns {void}
 */
export function wireRecords(sheet, html) {
  // Remember which collapsible panels are open so a re-render does not collapse them.
  const panels = html.find(".ea-paper details");
  sheet.openCampaignPanels ??= new Set([0]);
  panels.each((index, el) => {
    el.open = sheet.openCampaignPanels.has(index);
    el.addEventListener("toggle", () => {
      if (el.isConnected) {
        if (el.open) sheet.openCampaignPanels.add(index);
        else sheet.openCampaignPanels.delete(index);
      }
    });
  });
  if (!sheet.isEditable) return;
  const actor = sheet.actor;
  // Saving a single field, or one cell of a table row.
  html.find("[data-record]").on("change", async ev => {
    const el = ev.currentTarget,
      key = el.dataset.record;
    if (!recordKeys().includes(key)) return;
    if (el.dataset.column) {
      const rows = foundry.utils.deepClone(actor.system.record[key] ?? []),
        idx = Number(el.dataset.index);
      if (!rows[idx]) return;
      rows[idx][el.dataset.column] = el.value;
      await actor.update({["system.record." + key]: rows});
    } else
      await actor.update({
        ["system.record." + key]: el.type === "checkbox" ? el.checked : el.value,
      });
  });
  // Adding or removing a table row (removal asks for confirmation).
  html.find("[data-add-row],[data-drop-row]").on("click", async ev => {
    const el = ev.currentTarget,
      key = el.dataset.addRow ?? el.dataset.dropRow;
    if (!tables[key]) return;
    const rows = foundry.utils.deepClone(actor.system.record[key] ?? []);
    if (el.hasAttribute("data-add-row")) rows.push({});
    else {
      if (
        !(await foundry.appv1.api.Dialog.confirm({
          title: "Remove tracker row",
          content: "<p>Remove this row from the character sheet?</p>",
          defaultYes: false,
        }))
      )
        return;
      rows.splice(Number(el.dataset.index), 1);
    }
    await actor.update({["system.record." + key]: rows});
  });
}
