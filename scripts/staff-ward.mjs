// Ward is a named power, not a generic user-supplied modifier.
export const isWard = item => item?.type==='power' && item.name==='Precursor Staff: Ward';
export const wardEffects = actor => Array.from(actor.effects??[]).filter(e=>e.getFlag('eco-age','staffWard')===true);
export function wardTarget(actor,user,tokenUuid){
 if(!tokenUuid)return actor;
 const token=foundry.utils.fromUuidSync(tokenUuid);
 if(token?.documentName!=='Token'||!token.actor||token.parent?.id!==user.viewedScene||token.actor.type==='vehicle')throw Error('Ward target must be a character in your current scene.');
 return token.actor;
}
export function wardData(combat){
 const active=Boolean(combat?.started);
 const now=Number(globalThis.game?.time?.worldTime??0);
 const seconds=Number(globalThis.CONFIG?.time?.roundTime)||6;
 return {type:'base',name:'Precursor Staff: Ward',img:'icons/svg/shield.svg',disabled:false,transfer:false,
 changes:[{key:'system.defenseBonus',type:'add',phase:'initial',value:'4',priority:20}],
 start:{time:now,combat:active?combat.id:null,round:active?combat.round:null,turn:active?combat.turn:null,combatant:active?combat.combatant?.id??null:null,initiative:active?combat.combatant?.initiative??null:null},
 duration:{units:active?'rounds':'seconds',value:active?1:seconds,expiry:null,expired:false},
 flags:{'eco-age':{staffWard:true,wardCombat:active?combat.id:null,wardRound:active?combat.round:null,wardTurn:active?combat.turn:null,wardWorldExpiry:active?null:now+seconds}}};
}
export async function applyWard(actor,combat){
 const existing=wardEffects(actor),data=wardData(combat);
 if(existing.length){await existing[0].update(data);if(existing.length>1)await actor.deleteEmbeddedDocuments('ActiveEffect',existing.slice(1).map(e=>e.id));}
 else await actor.createEmbeddedDocuments('ActiveEffect',[data]);
}
export function wardExpired(effect,combat,ended=false){
 if(effect.getFlag('eco-age','wardCombat')!==combat.id)return false;
 const round=effect.getFlag('eco-age','wardRound'),turn=effect.getFlag('eco-age','wardTurn');
 return ended||combat.round>round+1||(combat.round===round+1&&combat.turn>=turn);
}
export async function clearOutsideWard(actor){
 const ids=wardEffects(actor).filter(e=>!e.getFlag('eco-age','wardCombat')).map(e=>e.id);
 if(ids.length)await actor.deleteEmbeddedDocuments('ActiveEffect',ids);
}
export function worldWardExpired(effect,now){
 const end=effect.getFlag('eco-age','wardWorldExpiry');
 return !effect.getFlag('eco-age','wardCombat')&&Number.isFinite(end)&&now>=end;
}
async function expireWorld(){
 if(!game.user?.isGM||game.users.activeGM?.id!==game.user.id)return;
 const actors=new Map();for(const a of game.actors)actors.set(a.uuid,a);
 for(const scene of game.scenes??[])for(const t of scene.tokens??[])if(t.actor)actors.set(t.actor.uuid,t.actor);
 for(const a of actors.values()){
  const ids=wardEffects(a).filter(e=>worldWardExpired(e,game.time.worldTime)).map(e=>e.id);
  if(ids.length)await a.deleteEmbeddedDocuments('ActiveEffect',ids);
 }
}
async function expire(combat,ended=false){
 if(!game.user?.isGM||game.users.activeGM?.id!==game.user.id)return;
 const actors=new Map();for(const a of game.actors)actors.set(a.uuid,a);
 for(const t of combat.scene?.tokens??[]){if(t.actor)actors.set(t.actor.uuid,t.actor);}
 for(const a of actors.values()){
  const ids=wardEffects(a).filter(e=>wardExpired(e,combat,ended)).map(e=>e.id);
  if(ids.length)await a.deleteEmbeddedDocuments('ActiveEffect',ids);
 }
}
export function registerWardHooks(){
 Hooks.on('updateCombat',(combat,change)=>{if('round' in change||'turn' in change)expire(combat,!combat.started).catch(console.error);
  if(change.round===1&&combat.started&&game.user?.isGM&&game.users.activeGM?.id===game.user.id){
   const actors=new Map();for(const c of combat.combatants??[]){const a=c.token?.actor??c.actor;if(a)actors.set(a.uuid,a);}
   for(const a of actors.values())clearOutsideWard(a).catch(console.error);
  }
 });
 Hooks.on('updateWorldTime',()=>expireWorld().catch(console.error));
 Hooks.on('deleteCombat',combat=>expire(combat,true).catch(console.error));
 Hooks.once('ready',()=>{if(game.combat?.started)expire(game.combat).catch(console.error);expireWorld().catch(console.error);});
}
