import {capacityPlan} from "./capacity-progression.mjs";
import {derive} from './rules.mjs';
import {colored,poolRows,totalPools} from './eco-pools.mjs';
// The legacy formula is evidence, not a rule for distributing six colors.
export function capacityReview(actor){
 const s=actor.system,d=derive(s,Array.from(actor.items??[]),actor.type);
 return {name:actor.name,uuid:actor.uuid,level:s.level,race:s.race,career:s.career,affinity:s.affinity,scores:d.scores,legacyFormulaReference:d.eco,legacyOrdinaryCap:s.career==='Eco Channeler'?14:12,configured:colored(s),pools:poolRows(s),allocatedTotal:totalPools(s),status:capacityPlan(actor).status,remaining:capacityPlan(actor).remaining};
}
