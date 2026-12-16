import {isWard} from './staff-ward.mjs';
// The printed one-Reaction rule applies to the Monk expansion only.
export function reactionKind(item){
 if(!['power','feature'].includes(item?.type))return null;
 if(isWard(item))return 'ward';
 if(item.name==='Guardian Palm'||item.system?.mechanic==='guardian'||item.name==='Life Keeper')return 'monk';
 if(['Dogfighter','Gem Ward'].includes(item.name))return 'other';
 return null;
}
export function reactionContext(actor,combat=globalThis.game?.combat){
 if(!combat?.started||!Number.isInteger(combat.round)||!Number.isInteger(combat.turn))return null;
 const turns=Array.from(combat.turns??[]);
 const matches=turns.map((c,i)=>({i,a:c.token?.actor??c.actor})).filter(c=>c.a?.uuid===actor.uuid);
 if(matches.length!==1)return null; // ambiguous linked duplicates are not safe to track
 const index=matches[0].i;
 return {combatId:combat.id,round:combat.round,cycle:combat.round-(combat.turn<index?1:0)};
}
export function reactionView(actor,combat=globalThis.game?.combat){
 const items=Array.from(actor.items??[]),monk=items.some(i=>reactionKind(i)==='monk'),other=items.some(i=>['ward','other'].includes(reactionKind(i)));
 if(!monk&&!other)return null;
 const ctx=reactionContext(actor,combat),old=actor.getFlag?.('eco-age','reactionState');
 if(!ctx)return {tracked:false,monk,label:'Reactions: GM-managed (no unique tracked combatant)'};
 const state=old?.combatId===ctx.combatId?old:null;
 const spent=Boolean(state?.monk&&(state.monk.round===ctx.round||state.monk.cycle>=ctx.cycle));
 const last=state?.last?.round===ctx.round?state.last.name:null;
 return {tracked:true,monk,spent,label:monk?(spent?'Monk reaction: spent':'Monk reaction: ready'):(last?'Reaction recorded: '+last:'Reactions: GM-managed'),last};
}
export function planReaction(actor,item,mode,combat=globalThis.game?.combat){
 const kind=reactionKind(item);
 if(kind==='ward'&&!['action','reaction',undefined,''].includes(mode))throw Error('Invalid Ward activation timing.');
 if(kind!=='ward'&&mode&&mode!=='reaction')throw Error('Invalid reaction timing.');
 if(!kind){if(mode)throw Error('This ability does not grant a tracked Reaction.');return null;}
 if(kind==='ward'&&mode!=='reaction')return null;
 if(!combat?.started){if(kind==='ward')throw Error('Ward as a Reaction requires a tracked combat; use Action outside combat.');return null;}
 const ctx=reactionContext(actor,combat);
 if(!ctx)throw Error('Reaction requires exactly one combatant for this character in the active combat.');
 const old=actor.getFlag?.('eco-age','reactionState');
 const state=old?.combatId===ctx.combatId?old:{monk:null,last:null};
 if(kind==='monk'&&actor.system.career!=='Precursor Monk')throw Error('This Reaction requires Precursor Monk.');
 if(kind==='monk'&&state.monk&&(state.monk.round===ctx.round||state.monk.cycle>=ctx.cycle))throw Error('Monk Reaction already spent; wait for your next turn and a new round.');
 return {...state,combatId:ctx.combatId,last:{name:item.name,round:ctx.round,cycle:ctx.cycle},...(kind==='monk'?{monk:{round:ctx.round,cycle:ctx.cycle}}:{})};
}
export function reactionOverride(actor){
 const ctx=reactionContext(actor);if(!ctx)throw Error('No unique tracked combatant for this actor.');
 const old=actor.getFlag?.('eco-age','reactionState');
 // Setting null explicitly replaces nested persisted fields under Foundry merge semantics.
 return {...(old?.combatId===ctx.combatId?old:{}),combatId:ctx.combatId,monk:null,last:null};
}
