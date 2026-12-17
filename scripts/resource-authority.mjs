import {incomingWard} from "./incoming-ward.mjs";
import {reactionKind,planReaction,reactionOverride} from "./reactions.mjs";
import {isSurge,surgePending,surgeRecovery} from "./staff-surge.mjs";
import {isWard,wardTarget,applyWard,clearOutsideWard} from "./staff-ward.mjs";
import {validateProgression} from "./capacity-progression.mjs";
import {colored,ecoKey,validateAllocation,itemEcoColor} from "./eco-pools.mjs";
import {ecoConsumable,crystalCompatible,sceneForActor,applyCluster,planActorCluster,counterPath} from "./eco-consumables.mjs";
import {rest,canonicalRace} from "./rules.mjs";
import {morphPool,stockFor,stockWrites} from "./shared-ammo.mjs";
// Eco Age: a single active GM handles resource mutations from all clients.
// This protects against simultaneous player/GM spending *while a GM is online*.
// Recovery and Beam Reflexor bonus spend now use the same per-actor queue.
// Resource requests use SocketLib to obtain the authenticated sender ID from
// Foundry's socket callback, rather than accepting an untrusted payload ID.
// Human Guise is an innate Metal Head racial ability, not an owned Item.
// Shared immutable metadata is used for the button/crystal picker and GM validation.
// Dark Eco is the assigned color in the split-pool rules; legacy unsplit actors
// still spend from their original general Eco pool.
export const HUMAN_GUISE=Object.freeze({
 name:'Human Guise',type:'power',
 system:Object.freeze({color:'dark',resource:'eco',cost:2,requireRace:'Metal Head',shots:1})
});
const perActor = new Map();
const valid = v => Number.isSafeInteger(v) && v >= 0;
const senderCanOwn = (actor,userId) => {
 const u=game.users.get(userId);
 return Boolean(u?.active && actor?.testUserPermission(u,'OWNER'));
};
// The GM independently derives restrictions from current Actor / Combat data.
// Client-provided limit, modeId, stamp and superNova are never authorization.
function currentTurnStamp(actor){
 const combat=game.combat;
 if(!combat?.started||!combat.combatant)return null;
 const owner=combat.combatant.token?.actor ?? combat.combatant.actor;
 if(!owner || (owner.uuid!==actor.uuid && owner.id!==actor.id))return null;
 return `${combat.id}:${combat.round}:${combat.turn}`;
}
function serverLimit(actor,item){
 const s=item.system;
 const listed=Number(s.limit ?? 0);
 if(!Number.isSafeInteger(listed)||listed<0)throw Error('Invalid ability limit.');
 if(s.mechanic==='superNova')return Math.max(1,listed);
 if(s.mechanic==='guardian'&&Number(actor.system.level)>=6)return Math.max(2,listed);
 return listed;
}
function actorFor(uuid){
 // Foundry V12 fromUuidSync supports embedded token actor UUIDs, including unlinked tokens.
 try { const a=foundry.utils.fromUuidSync(uuid);return a?.documentName === 'Actor' ? a : null; } catch {return null;}
}
async function transact({actorUuid,userId,type,itemId,ammoId,amount,shots,unitCost,limit,modeId,stamp,superNova,period,crystalId,sceneId,pools,wardTokenUuid,reactionMode}){
 const a=actorFor(actorUuid);
 if(!senderCanOwn(a,userId))throw Error('Character ownership or actor unavailable.');
 if(!valid(amount)||!valid(shots)||!valid(unitCost)||!valid(limit))throw Error('Invalid resource request.');
 const noItem=['recover','resetClusters','configurePools','progressPools','guise','surgeCheck','reactionOverride'];
 const item=noItem.includes(type)?null:a.items.get(itemId);
 if(!noItem.includes(type)&&!item)throw Error('Weapon or ability is no longer owned.');
 if(type==='reactionOverride'){
  if(!game.users.get(userId)?.isGM)throw Error('Only the GM may restore a tracked Reaction.');
  await a.update({'flags.eco-age.reactionState':reactionOverride(a)});return {restored:true};
 }
 if(type==='surgeCheck'){
  if(!surgePending(a))return {bonus:0};
  await a.update({'flags.eco-age.surgePending':false});return {bonus:2};
 }
 if(type==='configurePools'||type==='progressPools'){
  if(!game.users.get(userId)?.isGM||a.type==='vehicle'||a.getFlag('eco-age-loot','helper'))throw Error('Only the GM may allocate personal Eco pools.');
  const allocation=type==='progressPools'?validateProgression(a,pools):validateAllocation(a.system,pools);
  const changes={'system.ecoPoolsEnabled':true,'system.ecoPools':allocation};
  if(!colored(a.system))changes['flags.eco-age.preSplitEco']={value:a.system.eco.value,max:a.system.eco.max};
  await a.update(changes);return {pools:allocation};
 }
 if(type==='guise'){
  if(a.system.race!=='Metal Head'||a.system.health.value===0||a.system.tokenForms.active==='human')throw Error('Human Guise unavailable.');
  // Resolve the innate ability on the authority; never accept a client color or cost.
  const power=HUMAN_GUISE,cost=power.system.cost;
  const key=colored(a.system)?'ecoPools.'+power.system.color+'.value':'eco.value';
  const current=Number(foundry.utils.getProperty(a.system,key)),crystal=crystalId?a.items.get(crystalId):null;
  if(crystalId&&!crystalCompatible(power,crystal,cost))throw Error('Human Guise crystal incompatible.');
  if(!valid(current)||(!crystal&&current<cost))throw Error('Human Guise requires '+cost+(colored(a.system)?' Dark Eco.':' compatible Eco.'));
  const oldQuantity=crystal?Number(crystal.system.quantity):0;
  if(crystal)await a.updateEmbeddedDocuments('Item',[{_id:crystal.id,'system.quantity':oldQuantity-1}]);
  try{await a.update({...(!crystal?{['system.'+key]:current-cost}:{}),'system.tokenForms.active':'human','system.tokenForms.until':game.time.worldTime+3600*Math.max(1,a.system.derived.scores.ins)});}
  catch(error){if(crystal&&a.system.tokenForms.active!=='human')try{await a.updateEmbeddedDocuments('Item',[{_id:crystal.id,'system.quantity':oldQuantity}]);}catch(e){console.error('Eco Age | Guise rollback failed',e);}throw error;}
  return {remaining:crystal?current:current-cost,crystalUsed:crystal?.name??null};
 }
 if(type==='resetClusters'){
  if(!game.users.get(userId)?.isGM)throw Error('Only the GM may reset a narrative scene allowance.');
  sceneForActor(a,game.users.get(userId),sceneId);
  await a.update({[`${counterPath}.${sceneId}`]:0});return {count:0};
 }
 if(type==='cluster'){
  const d=ecoConsumable(item),quantity=Number(item.system.quantity);
  if(d?.kind!=='cluster'||!valid(quantity)||quantity<1)throw Error('No approved cluster remains.');
  sceneForActor(a,game.users.get(userId),sceneId);
  if(a.type==='vehicle'||a.getFlag('eco-age-loot','helper'))throw Error('Only characters and NPCs collect personal Eco.');
  planActorCluster(a,sceneId,d);
  await a.updateEmbeddedDocuments('Item',[{_id:item.id,'system.quantity':quantity-1}]);
  try{return await applyCluster(a,sceneId,d);}
  catch(error){try{await a.updateEmbeddedDocuments('Item',[{_id:item.id,'system.quantity':quantity}]);}catch(e){console.error('Eco Age | Cluster rollback failed',a.uuid,e);}throw error;}
 }
 if(type==='reload'){
  const s=item.system,ammo=a.items.get(ammoId);
  if(item.type!=='weapon'||s.resource!=='stock'||s.ammoItemId!==ammoId||ammo?.type!=='gear')throw Error('Invalid reload link.');
  const pool=morphPool(a,item);
  const stock=stockFor(a,item),cap=pool?Math.min(...pool.members.map(i=>Number(i.system.capacity))):Number(s.capacity),reserve=Number(ammo.system.quantity);
  if(!valid(stock)||!valid(cap)||!valid(reserve)||stock>cap||amount<1||amount>reserve||stock+amount>cap)throw Error('Reload quantities changed.');
  await a.updateEmbeddedDocuments('Item',[...(pool?stockWrites(pool,stock+amount):[{_id:item.id,'system.stock':stock+amount}]),{_id:ammo.id,'system.quantity':reserve-amount}]);
  return {stock:stock+amount,reserve:reserve-amount};
 }
 if(type==='bonusSpend'){
  const s=item.system;
  if(s.resource!=='stock'||!(s.mechanic==='beamReflexor'||/beam reflexor/i.test(item.name))||amount!==1||shots!==0||unitCost!==0)
   throw Error('Invalid Beam Reflexor bonus charge.');
  const pool=morphPool(a,item),stock=stockFor(a,item);
  if(!valid(stock)||stock<1)throw Error('No charge remains for ricochet.');
  if(s.platform && a.system.modes?.[s.platform]!==item.id)throw Error('Equipped mode changed.');
  await a.updateEmbeddedDocuments('Item',pool?stockWrites(pool,stock-1):[{_id:item.id,'system.stock':stock-1}]);
  return {remaining:stock-1};
 }
 if(type==='recover'){
  if(!['short','full','encounter','session','turn','day'].includes(period))throw Error('Invalid recovery period.');
  const values=(period==='short'||period==='full')?rest(a.system,period):null;
  if((period==='short'||period==='full')&&!values)throw Error('Short-rest allowances exhausted.');
  const periods={short:['short'],full:['short','full'],encounter:['encounter','turn'],session:['session'],turn:['turn'],day:['day']}[period];
  const changes=a.items.filter(i=>i.system.used&&((!isSurge(i)&&reactionKind(i)!=='monk')||game.users.get(userId)?.isGM)&&(periods.includes(i.system.period)||(period==='day'&&i.system.mechanic==='superNova'))).map(i=>({_id:i.id,'system.used':0}));
  // A recovery updates two Foundry document scopes; retain a snapshot for
  // best-effort compensation if the second write fails.
  const oldUsed=changes.map(c=>({_id:c._id,'system.used':Number(a.items.get(c._id).system.used)}));
  if(changes.length)await a.updateEmbeddedDocuments('Item',changes);
  try { if(values)await a.update(values); }
  catch(error){
   if(oldUsed.length){
    try {await a.updateEmbeddedDocuments('Item',oldUsed);}
    catch(rollbackError){console.error('Eco Age | CRITICAL: recovery rollback failed; GM must reconcile actor',a.uuid,rollbackError);}
   }
   throw Error('Rest recovery failed; verify resources before retrying: '+error.message);
  }
  if(game.users.get(userId)?.isGM&&['turn','encounter','short','full'].includes(period))await clearOutsideWard(a);
  return {eco:a.system.eco.value,rest:a.system.rests,refreshed:changes.length};
 }
 if(type!=='spend')throw Error('Unsupported resource operation.');
 const s=item.system;
 if(s.resource==='eco'&&(s.requireRace&&canonicalRace(a.system.race)!==canonicalRace(s.requireRace)||s.requireClass&&a.system.career!==s.requireClass||s.requireAffinity&&a.system.affinity!==s.requireAffinity||Number(a.system.level)<Number(s.minLevel??1)))throw Error('This actor does not meet the power prerequisites.');
 if(shots<1||shots>Number(s.shots)||amount!==shots*unitCost||unitCost<Number(s.cost)||
    (s.variableCost?unitCost>Number(s.variableCost):unitCost!==Number(s.cost)))throw Error('Attack costs changed.');
 // A malicious client could previously omit modeId/stamp, set limit=0 or
 // set superNova=true to bypass the normal costs. Check authoritative state.
 if((modeId || '') !== (s.platform || ''))throw Error('Weapon platform changed.');
 if(s.platform && a.system.modes?.[s.platform]!==item.id)throw Error('Equipped mode changed.');
 const reaction=planReaction(a,item,reactionMode);
 if(reactionKind(item)&&reactionKind(item)!=='ward'&&(s.requireRace&&canonicalRace(a.system.race)!==canonicalRace(s.requireRace)||s.requireClass&&a.system.career!==s.requireClass||s.requireAffinity&&a.system.affinity!==s.requireAffinity||Number(a.system.level)<Number(s.minLevel??1)))throw Error('This actor does not meet the reaction prerequisites.');
 const turn=currentTurnStamp(a);
 if(!reaction&&turn && a.getFlag('eco-age','modeSwitchTurn')===turn)throw Error('Mode switching spent this turn.');
 const actualLimit=serverLimit(a,item);
 if(limit!==actualLimit)throw Error('Ability limit changed.');
 if(actualLimit && Number(s.used)>=actualLimit)throw Error('Ability usage limit reached.');
 if(Boolean(superNova)!==(s.mechanic==='superNova'))throw Error('Special charge mode changed.');
 const key=s.resource==='eco'?ecoKey(a.system,item):{fuel:'fuel',boost:'boost'}[s.resource];
 if(s.resource==='eco'&&!key)throw Error('GM: assign this ability an unambiguous Eco color.');
 const pool=s.resource==='stock'?morphPool(a,item):null;
 const crystal=crystalId?a.items.get(crystalId):null;
 if(crystalId&&(!crystalCompatible(item,crystal,amount,shots)||superNova))throw Error('Crystal incompatible, exhausted, or power exceeds 4 Eco.');
 const available=Number(key?foundry.utils.getProperty(a.system,key):stockFor(a,item));
 if(s.resource!=='none' && !valid(available))throw Error('Current resource quantity is invalid.');
 if(item.type==='weapon'&&s.resource==='stock'&&amount<1&&!superNova)throw Error('Weapons require an ammunition cost.');
 if(s.resource!=='none' && !superNova && !crystal && available<amount)throw Error('Insufficient resources.');
 if(isSurge(item)){
  if(s.resource!=='none'||Number(s.cost)!==0||actualLimit!==1||s.period!=='encounter'||shots!==1||crystalId)throw Error('Surge configuration is invalid; GM must review the owned power.');
  // Roll on the authoritative GM, not from a client-supplied recovery amount.
  const rolled=(await new foundry.dice.Roll('1d6').evaluate()).total;
  const plan=surgeRecovery(a.system,rolled);
  await a.updateEmbeddedDocuments('Item',[{_id:item.id,'system.used':Number(s.used)+1}]);
  try{await a.update({[plan.key]:plan.remaining,'flags.eco-age.surgePending':true});}
  catch(error){console.error('Eco Age | Surge update failed; GM must reconcile usage and pool',a.uuid,error);throw Error('Surge usage recorded but recovery failed; GM must reconcile before retrying.');}
  return {surge:true,rolled,restored:plan.restored,remaining:plan.remaining};
 }
 const target=isWard(item)?wardTarget(a,game.users.get(userId),wardTokenUuid):null;
 if(target && (s.resource!=='eco'||Number(s.cost)!==2||shots!==1||itemEcoColor(item)!=='light'))throw Error('Ward configuration is invalid.');
 const changes=[];
 if(crystal)changes.push({_id:crystal.id,'system.quantity':Number(crystal.system.quantity)-1});
 const itemChanges={_id:item.id};
 if(limit)itemChanges['system.used']=Number(s.used)+1;
 if(s.resource==='stock'&&!pool)itemChanges['system.stock']=superNova?0:available-amount;
 if(Object.keys(itemChanges).length>1)changes.push(itemChanges);
 if(pool)changes.push(...stockWrites(pool,superNova?0:available-amount));
 if(superNova){
  const dark=a.items.filter(i=>i.id!==item.id&&i.system.platform==='morph'&&/dark/i.test(i.system.color)&&i.system.resource==='stock'&&Number(i.system.stock)>0);
  const darkOther=dark.filter(i=>!changes.some(c=>c._id===i.id));
  if(!dark.length&&!(s.resource==='stock'&&available>0))throw Error('Super Nova requires Dark charges.');
  changes.push(...darkOther.map(i=>({_id:i.id,'system.stock':0})));
 }
 // Foundry actor and embedded Item changes are separate document updates. An
 // unexpected DB error between them is surfaced, not silently labeled atomic.
 const previous=changes.map(c=>{
  const current=a.items.get(c._id);
  const before={_id:c._id};
  for(const field of Object.keys(c).filter(f=>f!=='_id')){
   const old=foundry.utils.getProperty(current,field);
   if(old===undefined)throw Error('Cannot snapshot resource field '+field);
   before[field]=old;
  }
  return before;
 });
 if(changes.length)await a.updateEmbeddedDocuments('Item',changes);
 try { const actorChanges={...(key&&amount&&!crystal?{['system.'+key]:available-amount}:{}),...(reaction?{'flags.eco-age.reactionState':reaction}:{})};if(Object.keys(actorChanges).length)await a.update(actorChanges); }
 catch(error){
  // Compensation is best-effort, not an atomic transaction across Foundry docs.
  if(previous.length){
   try {await a.updateEmbeddedDocuments('Item',previous);}
   catch(rollbackError){console.error('Eco Age | CRITICAL: attack rollback failed; GM must reconcile actor',a.uuid,rollbackError);}
  }
  throw Error('Resource update failed; GM must inspect actor before retrying: '+error.message);
 }
 if(target){
  try{await applyWard(target,game.combat?.scene?.id===game.users.get(userId)?.viewedScene?game.combat:null);}
  catch(error){throw Error('Ward resource spent but effect update failed; GM must reconcile before retrying: '+error.message);}
 }
 return {...(reaction?{reaction:true}:{}),wardTarget:target?.name??null,wardTimed:!!(target&&game.combat?.started&&game.combat?.scene?.id===game.users.get(userId)?.viewedScene),crystalUsed:crystal?.name??null,remaining:key?(crystal?available:available-amount):(s.resource==='stock'?(superNova?0:available-amount):null)};
}
// All map restoration and inventory/power consumption share this same active-GM queue.
export async function withResourceLock(actorUuid,operation){
 if(!game.user?.isGM||game.users.activeGM?.id!==game.user.id)throw Error('Only the active GM can mutate Eco resources.');
 const before=perActor.get(actorUuid)??Promise.resolve();
 const task=before.catch(()=>{}).then(operation);perActor.set(actorUuid,task);
 try{return await task;}finally{if(perActor.get(actorUuid)===task)perActor.delete(actorUuid);}
}
// Registered on every client during socketlib.ready; only the GM performs writes.
// SocketLib exposes the *server-relayed* sender ID through this.socketdata.userId.
// Never trust a userId or GM ID supplied inside request arguments.
let resourceSocket;
Hooks.on('socketlib.ready', () => {
  resourceSocket = socketlib.registerSystem('eco-age');
  if (!resourceSocket) return;
  resourceSocket.register('ecoAgeResourceTransaction', async function(details) {
    if (!game.user?.isGM || game.users.activeGM?.id !== game.user.id)
      throw new Error('Only the active GM may apply Eco Age resource requests.');
    const userId = this?.socketdata?.userId;
    if (typeof userId !== 'string' || !game.users.get(userId)?.active)
      throw new Error('Authenticated sender unavailable.');
    if (!details || typeof details !== 'object' || Array.isArray(details))
      throw new Error('Malformed resource request.');
    const {actorUuid, type, itemId, ammoId, amount, shots, unitCost, limit, modeId, stamp, superNova, period, crystalId, sceneId, pools, wardTokenUuid, reactionMode} = details;
    if (typeof actorUuid !== 'string' || actorUuid.length > 350)
      throw new Error('Invalid actor identifier.');
    if(type==='incomingWard'){
      if(!game.settings.get('eco-age','incomingWardWindow'))throw Error('The GM disabled incoming Ward windows.');
      const actor=actorFor(actorUuid),user=game.users.get(userId);
      if(!senderCanOwn(actor,userId))throw Error('Character ownership or actor unavailable.');
      const item=actor.items.get(itemId);
      // Serialize windows but do not hold the attacker or defender resource lock
      // while the GM makes a decision. Ward uses its existing global write lock.
      return withResourceLock('incoming-ward-window',()=>incomingWard({actor,item,user,sceneId,originId:details.originId,targetIds:details.targetIds,
        spend:(a,i,t,check)=>withResourceLock('staff-ward-global',()=>withResourceLock(a.uuid,()=>{check();return transact({actorUuid:a.uuid,userId:game.user.id,type:'spend',itemId:i.id,amount:2,shots:1,unitCost:2,limit:serverLimit(a,i),modeId:i.system.platform||'',superNova:false,wardTokenUuid:t.uuid,reactionMode:'reaction'});}))}));
    }
    // Serialize requests for the same actor to protect simultaneous resource spends.
    const run=()=>withResourceLock(actorUuid,()=>transact({actorUuid,userId,type,itemId,ammoId,amount,shots,unitCost,limit,modeId,stamp,superNova,period,crystalId,sceneId,pools,wardTokenUuid,reactionMode}));
    return isWard(actorFor(actorUuid)?.items.get(itemId))?withResourceLock("staff-ward-global",run):run();
  });
});
export async function requestResources(actor, details) {
  if (!actor?.uuid) throw new Error('Invalid character for Eco Age resource request.');
  if (!resourceSocket || !game.modules.get('socketlib')?.active)
    throw new Error('SocketLib is required for authenticated Eco Age resource updates. Enable SocketLib and reload Foundry.');
  const activeGM = game.users.activeGM;
  if (!activeGM) throw new Error('An active GM is required for synchronized resources.');
  // Do not allow callers to override actor identity with crafted details.
  const {userId: _ignoredUserId, actorUuid: _ignoredActorUuid, ...safe} = details || {};
  const payload = {...safe, actorUuid:actor.uuid};
  try {
    // SocketLib 1.1.4 executeAsGM runs locally for ANY GM caller, even
    // when that caller is not Foundry's elected active GM. Route secondary
    // GMs explicitly to the same authority used by players and the primary GM.
    // Retain the receiver's active-GM and authenticated-sender checks.
    if (game.user.isGM && game.user.id !== activeGM.id)
      return await resourceSocket.executeAsUser('ecoAgeResourceTransaction', activeGM.id, payload);
    return await resourceSocket.executeAsGM('ecoAgeResourceTransaction', payload);
  }
  catch (error) {
    throw new Error(`Resource transaction failed or status unknown: ${error.message}. Verify resources before retrying.`);
  }
}

Hooks.on('updateCombat',(combat,change)=>{
 if(change.round!==1||!combat.started||!game.user?.isGM||game.users.activeGM?.id!==game.user.id)return;
 const actors=new Map();for(const c of combat.combatants??[]){const a=c.token?.actor??c.actor;if(a)actors.set(a.uuid,a);}
 for(const a of actors.values())void withResourceLock(a.uuid,async()=>{
  const items=Array.from(a.items).filter(isSurge);
  if(items.length&&a.getFlag('eco-age','surgeEncounter')!==combat.id){
   await a.updateEmbeddedDocuments('Item',items.map(i=>({_id:i.id,'system.used':0})));
   await a.update({'flags.eco-age.surgeEncounter':combat.id});
  }
  const monk=Array.from(a.items).filter(i=>reactionKind(i)==='monk'&&i.system.period==='encounter');
  if(monk.length&&a.getFlag('eco-age','monkReactionEncounter')!==combat.id){
   await a.updateEmbeddedDocuments('Item',monk.map(i=>({_id:i.id,'system.used':0})));
   await a.update({'flags.eco-age.monkReactionEncounter':combat.id});
  }
 }).catch(console.error);
});
