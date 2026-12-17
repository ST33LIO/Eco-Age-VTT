// Step 34: advisory checks only. Never change Actor or Item documents.
// Accepts ordinary objects so it can be regression-tested without Foundry globals.
/**
 * Check a character for common set-up mistakes and return a list of warnings plus the training
 * slot totals the sheet displays.
 *   s               the actor's system data
 *   items           the actor's items
 *   derived         result of derive() (for slot limits)
 *   slotsSpent      {weapon, skill, overBudget} proficiency slots used
 *   restrictedCount number of powers/features whose requirements are not met
 *
 * @param {EcoSystem} s - The actor's system data.
 * @param {EcoItemDoc[]} items - The actor's items.
 * @param {EcoDerived} derived - Result of derive().
 * @param {{weapon: number, skill: number, overBudget?: boolean}} slotsSpent - Proficiency slots used.
 * @param {number} restrictedCount - Powers/features whose requirements are unmet.
 * @returns {{complete: boolean, warnings: string[], level: number, trainedWeapon: number, trainedSkill: number, allowedWeapon: number, allowedSkill: number, flexible: number}} The warnings and slot totals.
 */
export function characterReadiness(s, items, derived, slotsSpent, restrictedCount) {
  const warnings = [];
  /**
   * Record a warning.
   *
   * @param {string} text - The warning.
   * @returns {void}
   */
  const add = text => warnings.push(text);
  const name = String(s.race || "").trim();
  if (!name) add("Choose a race in Profile.");
  if (name === "Custom" && !String(s.customRace || "").trim()) add("Enter the custom race name.");
  if (!String(s.career || "").trim()) add("Choose a class in Profile.");
  if (name === "Human") {
    if (!s.humanCore) add("Choose the Human core +1 trait.");
    if (!s.humanSecondary) add("Choose the Human secondary +1 field.");
    if (!String(s.humanSkill || "").trim()) add("Choose the Human Versatility proficiency.");
  }
  if (slotsSpent?.overBudget) add("Trained proficiencies exceed the available slots.");
  if (restrictedCount > 0)
    add(`${restrictedCount} owned power(s) or feature(s) have unmet requirements.`);
  const ids = new Set(items.map(i => i.id));
  if (s.armorId && !ids.has(s.armorId))
    add("Worn armor refers to an item that is no longer owned.");
  for (const [platform, id] of Object.entries(s.modes || {})) {
    if (id && !ids.has(id)) add(`The selected ${platform} weapon mode is no longer owned.`);
  }
  for (const i of items) {
    if (i.type !== "weapon") continue;
    if (i.system?.ammoItemId && !ids.has(i.system.ammoItemId))
      add(`${i.name}: linked ammunition reserve is missing.`);
  }
  return {
    complete: warnings.length === 0,
    warnings,
    level: Math.max(1, Number(s.level) || 1),
    trainedWeapon: slotsSpent?.weapon || 0,
    trainedSkill: slotsSpent?.skill || 0,
    allowedWeapon: derived?.slots?.weapon || 0,
    allowedSkill: derived?.slots?.skill || 0,
    flexible: derived?.slots?.flex || 0,
  };
}
