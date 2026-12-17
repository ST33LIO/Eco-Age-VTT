// Eco Age condition helpers. These functions use existing Actor notes and
// combatant-specific GM condition flags, without modifying game rules.

/**
 * Is the named condition in effect?
 *   - `notes` is the actor's free-text conditions field. A line counts if it is the condition
 *     name, optionally followed by " (duration)" or " — note".
 *   - `tracked` is the GM's per-combatant list of {label, expiresAt}; an entry counts until the
 *     given combat `round` reaches its expiresAt (or forever when it has none).
 *
 * @param {string} notes - The actor's free-text conditions field.
 * @param {{label?: string, expiresAt?: number}[]} tracked - The GM's tracked conditions for this combatant.
 * @param {string} label - The condition to look for.
 * @param {number | null} [round] - The current combat round, used to expire tracked entries.
 * @returns {boolean} True if the condition is in effect.
 */
export function conditionIsActive(notes, tracked, label, round = null) {
  const target = String(label ?? "")
    .trim()
    .toLowerCase();
  if (!target) return false;
  const lines = String(notes ?? "")
    .split(/[\r\n;]+/)
    .map(s => s.trim());
  const inNotes = lines.some(
    s =>
      s.toLowerCase() === target ||
      s.toLowerCase().startsWith(target + " (") ||
      s.toLowerCase().startsWith(target + " —"),
  );
  if (inNotes) return true;
  return (
    Array.isArray(tracked) &&
    tracked.some(
      entry =>
        entry &&
        String(entry.label ?? "")
          .trim()
          .toLowerCase() === target &&
        (round === null || !Number.isInteger(entry.expiresAt) || round < entry.expiresAt),
    )
  );
}
/**
 * Total modifier conditions apply to attack rolls (currently only Choked: -2).
 *
 * @param {string} notes - The actor's free-text conditions field.
 * @param {{label?: string, expiresAt?: number}[]} tracked - The GM's tracked conditions.
 * @param {number | null} [round] - The current combat round.
 * @returns {number} The total modifier to attack rolls.
 */
export function attackConditionModifier(notes, tracked, round = null) {
  // Revised Eco Age rules, "Status Effects Added in This Edition":
  // Choked: -2 to attack rolls; speech-restricted abilities remain GM-adjudicated.
  return conditionIsActive(notes, tracked, "Choked", round) ? -2 : 0;
}
