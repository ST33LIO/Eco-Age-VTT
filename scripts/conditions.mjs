// Eco Age condition helpers. These functions use existing Actor notes and
// combatant-specific GM condition flags, without modifying game rules.
export function conditionIsActive(notes, tracked, label, round = null) {
  const target=String(label??"").trim().toLowerCase();
  if(!target) return false;
  const lines=String(notes??"").split(/[\r\n;]+/).map(s=>s.trim());
  const inNotes=lines.some(s=>s.toLowerCase()===target ||
    s.toLowerCase().startsWith(target+" (") || s.toLowerCase().startsWith(target+" —"));
  if(inNotes)return true;
  return Array.isArray(tracked) && tracked.some(entry=>
    entry && String(entry.label??"").trim().toLowerCase()===target &&
    (round===null || !Number.isInteger(entry.expiresAt) || round < entry.expiresAt));
}
export function attackConditionModifier(notes, tracked, round = null) {
  // Revised Eco Age rules, "Status Effects Added in This Edition":
  // Choked: -2 to attack rolls; speech-restricted abilities remain GM-adjudicated.
  return conditionIsActive(notes,tracked,"Choked",round)?-2:0;
}
