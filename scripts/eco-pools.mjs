// Separate personal pools; never copy an old balance into six colors.
export const ECO_COLORS=Object.freeze(['red','blue','green','yellow','dark','light']);
export const ecoLabel=c=>c?c[0].toUpperCase()+c.slice(1):'Unassigned';
export const ecoColor=v=>{const c=String(v??'').trim().toLowerCase().replace(/ eco$/,'');return ECO_COLORS.includes(c)?c:null;};
export const colored=s=>s?.ecoPoolsEnabled===true;
export const poolRows=s=>ECO_COLORS.map(color=>({color,label:ecoLabel(color),value:Number(s?.ecoPools?.[color]?.value??0),max:Number(s?.ecoPools?.[color]?.max??0)}));
export const totalPools=s=>poolRows(s).reduce((a,p)=>({value:a.value+p.value,max:a.max+p.max}),{value:0,max:0});
const valid=n=>Number.isSafeInteger(n)&&n>=0;
export function validateAllocation(s,pools){
 if(!pools||Object.keys(pools).length!==6)throw Error('All six Eco pools are required.');
 const out={};for(const c of ECO_COLORS){const p=pools[c];if(!p||!valid(p.value)||!valid(p.max)||p.value>p.max)throw Error('Invalid '+ecoLabel(c)+' Eco allocation.');out[c]={value:p.value,max:p.max};}
 const total=totalPools({ecoPools:out});if(!valid(total.value)||!valid(total.max))throw Error('Invalid total Eco.');
 if(!colored(s)&&total.value!==Number(s.eco.value))throw Error('Allocate exactly the existing Eco balance; no current Eco is created or lost during migration.');
 return out;
}
export function itemEcoColor(item){
 if(item?.system?.resource!=='eco')return null;
 const s=item.system,explicit=ecoColor(s.color),affinity=ecoColor(s.requireAffinity);
 if(explicit&&affinity&&explicit!==affinity)return null;
 const name=/^(Red|Blue|Green|Yellow|Dark|Light) Eco(?:\b|$)/i.exec(item.name??'');
 return explicit??affinity??(name?ecoColor(name[1]):null);
}
export function ecoKey(s,item){if(!colored(s))return 'eco.value';const c=itemEcoColor(item);return c?`ecoPools.${c}.value`:null;}
export function itemPool(s,item){if(!colored(s))return s.eco;const c=itemEcoColor(item);return c?s.ecoPools[c]:null;}
export function coloredRest(s,kind){const updates={};for(const p of poolRows(s))updates[`system.ecoPools.${p.color}.value`]=kind==='full'?p.max:Math.min(p.max,p.value+Math.floor(p.max/2));return updates;}
