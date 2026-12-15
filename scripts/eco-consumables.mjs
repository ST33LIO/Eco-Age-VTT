import {colored,itemEcoColor,ecoLabel,ECO_COLORS} from "./eco-pools.mjs";
// Step67: exact approved natural consumables, not rare encased relics or ammunition.
const COLORS=['Red','Blue','Green','Yellow','Dark','Light'];
const definitions=new Map(COLORS.flatMap(color=>[
 [`${color} Eco Cluster — Small`,{kind:'cluster',color:color.toLowerCase(),amount:1}],
 [`${color} Eco Cluster — Large`,{kind:'cluster',color:color.toLowerCase(),amount:2}],
 [`${color} Eco Crystal`,{kind:'crystal',color:color.toLowerCase(),amount:4}]
]));
export const clusterLimit=3;
export function ecoConsumable(item){return item?.type==='gear'?definitions.get(item.name)??null:null;}
export function consumableDescription(item){const d=ecoConsumable(item);if(!d)return '';
 return d.kind==='cluster'?`Restore up to ${d.amount} ${ecoLabel(d.color)} Eco. Maximum three clusters per character per scene, across all colors and sizes.`:`Consume to fuel one compatible ${d.color} Eco power costing 1–4 Eco; does not restore a personal Eco pool.`;
}
export function powerColor(item){return item?.type==='power'?itemEcoColor(item):null;}
export function crystalCompatible(power,crystal,cost,shots=1){const d=ecoConsumable(crystal);return d?.kind==='crystal'&&powerColor(power)===d.color&&Number.isSafeInteger(cost)&&cost>=1&&cost<=4&&shots===1&&Number.isSafeInteger(Number(crystal.system?.quantity))&&Number(crystal.system.quantity)>0;}
export function clusterPlan({value,max,count,amount}){
 if(![value,max,count,amount].every(Number.isSafeInteger)||value<0||max<0||value>max||count<0||![1,2].includes(amount))throw Error('Invalid Eco pool or scene counter.');
 if(count>=clusterLimit)throw Error('Three Eco Clusters already used by this character in this scene.');
 if(value===max)throw Error('Eco is already full; cluster was not consumed.');
 const restored=Math.min(amount,max-value);return {value:value+restored,count:count+1,restored};
}
export function sceneForActor(actor,user,sceneId){
 const scene=game.scenes?.get(sceneId);if(!scene)throw Error('A valid campaign scene is required.');
 if(actor.token){if(actor.token.parent?.id!==sceneId)throw Error('Character token is on a different scene.');}
 else if(!Array.from(scene.tokens??[]).some(t=>t.actorLink&&t.actorId===actor.id&&!t.getFlag?.('eco-age-loot','helper')))throw Error('Character must have a linked token in this scene.');
 if(!user.isGM && user.viewedScene!==sceneId)throw Error('Use clusters in your currently viewed scene.');
 return scene;
}
export const counterPath='flags.eco-age.clusterSceneUses';
export function clusterCount(actor,sceneId){return Number(actor.getFlag('eco-age','clusterSceneUses')?.[sceneId]??0);}
export function planActorCluster(actor,sceneId,d){
 if(!colored(actor.system))throw Error("Ask the GM to configure the six Eco pools first.");
 if(!ECO_COLORS.includes(d.color))throw Error("Invalid Eco color.");
 const pool=actor.system.ecoPools[d.color];return clusterPlan({value:Number(pool.value),max:Number(pool.max),count:clusterCount(actor,sceneId),amount:d.amount});
}
export async function applyCluster(actor,sceneId,d){
 if(actor.type==='vehicle'||actor.getFlag('eco-age-loot','helper'))throw Error('Only characters and NPCs collect personal Eco.');
 const result=planActorCluster(actor,sceneId,d);
 await actor.update({[`system.ecoPools.${d.color}.value`]:result.value,[`${counterPath}.${sceneId}`]:result.count});return {...result,color:d.color};
}
