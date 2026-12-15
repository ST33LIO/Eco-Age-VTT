export const isSurge = item => item?.type==='power' && item.name==='Precursor Staff: Surge';
export const surgePending = actor => actor.getFlag('eco-age','surgePending')===true;
export function surgeRecovery(system,rolled){
 const pool=system.ecoPoolsEnabled?system.ecoPools?.light:system.eco;
 if(!pool||!Number.isSafeInteger(pool.value)||!Number.isSafeInteger(pool.max)||pool.value<0||pool.max<pool.value||!Number.isSafeInteger(rolled)||rolled<1||rolled>6)throw Error('Invalid Surge recovery data.');
 if(system.ecoPoolsEnabled&&pool.max===0)throw Error('Surge requires an allocated Light Eco pool.');
 const restored=Math.min(rolled,pool.max-pool.value);
 return {restored,remaining:pool.value+restored,key:system.ecoPoolsEnabled?'system.ecoPools.light.value':'system.eco.value'};
}
