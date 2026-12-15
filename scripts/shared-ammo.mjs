// Canonical Jak II / Jak 3 color-linked Morph Gun ammunition reserves.
// A pool is held in synchronized owned weapon items, not in client socket claims.
// Existing unsynchronized item values are reconciled conservatively (lowest stock).
export const MORPH_AMMO = Object.freeze({
 red:Object.freeze({base:50,upgraded:100}),
 yellow:Object.freeze({base:100,upgraded:200}),
 blue:Object.freeze({base:100,upgraded:200}),
 dark:Object.freeze({base:5,upgraded:10})
});
const normal=v=>String(v??'').toLowerCase().trim();
export function morphColor(item){
 if(item?.type!=='weapon'||item?.system?.platform!=='morph'||item.system.resource!=='stock'||item.system.mechanic==='superNova')return null;
 const s=normal(item.system.color);
 if(Object.hasOwn(MORPH_AMMO,s))return s;
 // Some older approved compendium entries store the Eco color only in the name.
 const name=normal(item.name);
 if(/scatter gun|wave concussor|plasmite rpg/.test(name))return 'red';
 if(/blaster|beam reflexor|gyro burster/.test(name))return 'yellow';
 if(/vulcan fury|arc wielder|needle lazer/.test(name))return 'blue';
 if(/peace maker|mass inverter/.test(name))return 'dark';
 return null;
}
export function morphPool(actor,item){
 const color=morphColor(item);if(!color)return null;
 const members=Array.from(actor?.items??[]).filter(i=>morphColor(i)===color);
 if(!members.some(i=>i.id===item.id))return null;
 const stocks=members.map(i=>Number(i.system.stock));
 if(stocks.some(v=>!Number.isSafeInteger(v)||v<0))throw Error('Invalid Morph Gun reserve.');
 return {color,members,stock:Math.min(...stocks),...MORPH_AMMO[color]};
}
export function stockFor(actor,item){return morphPool(actor,item)?.stock??Number(item?.system?.stock);}
export function stockWrites(pool,value){return pool.members.map(i=>({_id:i.id,'system.stock':value}));}
