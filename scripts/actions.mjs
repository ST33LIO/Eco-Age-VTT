import {reactionKind} from "./reactions.mjs";
import {isSurge,surgePending} from "./staff-surge.mjs";
import {isWard} from "./staff-ward.mjs";
import {colored,ecoKey,ecoLabel,itemEcoColor,poolRows} from "./eco-pools.mjs";
import {ecoConsumable,consumableDescription,crystalCompatible,clusterCount} from "./eco-consumables.mjs";
import {STATS,SAVES,interpret,n,rest,clamp,canonicalRace} from "./rules.mjs";
import {changeForm,endingGuise} from "./forms.mjs";
import {combatPayload} from "./combat.mjs";
import {attackConditionModifier} from "./conditions.mjs";
import {requestResources} from "./resource-authority.mjs";
import {morphPool,stockFor} from "./shared-ammo.mjs";
export const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const options=(entries,selected)=>Object.entries(entries).map(([k,v])=>'<option value="'+esc(k)+'" '+(k===selected?'selected':'')+'>'+esc(v)+'</option>').join("");
const field=(name,caption,input)=>'<label class="ea-question">'+caption+' '+input.replace("FIELD",name)+'</label>';
const number=(name,title,value,min="",max="")=>field(name,title,'<input name="FIELD" type="number" step="1" min="'+min+'" max="'+max+'" value="'+value+'">');
const select=(name,title,opts,value)=>field(name,title,'<select name="FIELD">'+options(opts,value)+'</select>');
export function ask(title,body,label="Roll"){
 return new Promise(resolve=>new foundry.appv1.api.Dialog({title,content:'<form class="ea-prompt">'+body+'</form>',buttons:{
 ok:{icon:'<i class="fas fa-check"></i>',label,callback:html=>{const form=html.find("form")[0];if(!form.reportValidity())return resolve(null);resolve(Object.fromEntries(new FormData(form)));}},
 cancel:{label:"Cancel",callback:()=>resolve(null)}},default:"ok",close:()=>resolve(null)}).render(true));
}
function speaker(a){return foundry.documents.ChatMessage.getSpeaker({actor:a,token:a.token??undefined});}
async function message(a,title,body){
 const data={speaker:speaker(a),content:'<section class="ea-chat"><h3>'+esc(title)+'</h3><p>'+esc(body)+'</p></section>'};
 foundry.documents.ChatMessage.applyMode(data,game.settings.get("core","messageMode"));return foundry.documents.ChatMessage.create(data);
}
async function sendRoll(a,roll,flavor,attackFX=null,combat=null){
 const data={speaker:speaker(a),flavor};
 if(attackFX) data.flags={"eco-age-attack-animations":{attack:attackFX}};
 if(combat) {
  data.flags??={};data.flags["eco-age"]={combat};
  if(!game.users.some(u=>u.active&&u.isGM))ui.notifications.warn("Eco Age: no GM online. Damage was rolled, but automatic target updates require an active GM.");
 }
 return roll.toMessage(data,{messageMode:game.settings.get("core","messageMode")});
}
// Only use a token in the active scene. An actor represented by several tokens
// must have exactly one selected token, so we never animate from the wrong copy.
function fxOrigin(a){
 if(!canvas?.ready)return null;
 if(a.token)return a.token.parent?.id===canvas.scene?.id?a.token.object:null;
 const candidates=canvas.tokens.placeables.filter(t=>t.actor?.id===a.id);
 const controlled=candidates.filter(t=>t.controlled);
 return controlled.length===1?controlled[0]:candidates.length===1?candidates[0]:null;
}
function die(mode){return mode==="adv"?"2d20kh1":mode==="dis"?"2d20kl1":"1d20";}
const rollMode=()=>select("mode","Dice",{normal:"Normal",adv:"Advantage",dis:"Disadvantage"},"normal");
function trained(a,name){return Boolean(name&&(a.system.derived.free.includes(name)||a.items.some(i=>i.type==="proficiency"&&i.name===name)));}
async function d20(a,title,stat,bonus,mode,targets,skill,fixed=null,attackFX=null,reactionNotes=[]){
 const training=skill===true?3:n(skill);
 let surge=0;
 // The active GM atomically claims the one-use modifier across clients.
 if(surgePending(a)||(game.users.activeGM&&a.items.some(isSurge))){
  try{surge=(await requestResources(a,{type:'surgeCheck',amount:0,shots:0,unitCost:0,limit:0})).bonus;}
  catch(error){ui.notifications.error('Surge check cancelled: '+error.message);throw error;}
 }
 bonus=n(bonus)+surge;
 const r=fixed===null?await new foundry.dice.Roll(die(mode)+" + @score + @training + @modifier",{score:a.system.derived.scores[stat]??0,training,modifier:n(bonus)}).evaluate():await new foundry.dice.Roll(die(mode)+" + @listed + @modifier",{listed:fixed,modifier:n(bonus)}).evaluate();
 const face=r.dice[0].results.find(v=>v.active!==false)?.result;
 const results=(targets.length?targets:[["",0]]).map(([name,dn])=>(name?esc(name)+" · ":"")+(dn?"Target "+n(dn)+" · ":"")+interpret(face,r.total,dn));
 const fx=attackFX&&{
  ...attackFX,
  hits:attackFX.targetDefenses?.filter(t=>face!==1&&(face===20||!t.defense||r.total>=t.defense)).map(t=>t.id)??[],
 };
 if(fx)delete fx.targetDefenses;
 await sendRoll(a,r,'<strong>'+esc(title)+'</strong> · '+(fixed===null?esc(STATS[stat]):"Recorded attack "+String(fixed))+(training&&fixed===null?' · trained '+(training>=0?'+':'')+training:'')+(surge?' · Surge +2':'')+(reactionNotes.length?' · '+esc(reactionNotes.join('; ')):'')+'<br>'+results.join("<br>"),fx);
 return {face,total:r.total,hits:attackFX?.targetDefenses?.filter(t=>face!==1&&(face===20||!t.defense||r.total>=t.defense)).map(t=>t.id)??[]};
}
export async function test(a,key,kind,item){
 const label=item?.name??STATS[key];
 const pick=item?select("stat","Attribute",STATS,key):"";
 const prof=item?"":field("trained","Relevant proficiency (+3)",'<input name="FIELD" type="checkbox">');
 const answer=await ask(label,pick+number("target","Difficulty",12,1)+number("bonus","Situational modifier",0)+prof+rollMode());
 if(!answer)return;
 return d20(a,label,answer.stat??key,answer.bonus,answer.mode,[["",n(answer.target)]],item?(item.system?.trainingBonus??3):answer.trained==="on");
}
export async function generate(a){
 if(!await foundry.appv1.api.Dialog.confirm({title:"Generate eight base traits",content:"<p>Replace all six core and two additional base scores? Existing racial adjustments remain. This is character creation, not level advancement.</p>",defaultYes:false}))return;
 const stats=Object.keys(STATS);
 const dice=await Promise.all(Array.from({length:stats.length},()=>new foundry.dice.Roll("4d6kh3").evaluate()));
 let selected=stats.map((_,i)=>String(i));
 const vals=Object.fromEntries(dice.map((r,i)=>[String(i),"Roll "+(i+1)+" · "+r.total+" ("+r.dice[0].results.map(d=>d.result).join(", ")+")"]));
 while(true){
  const result=await ask("Assign eight trait scores","<p>Choose each roll once. Applying replaces the eight base scores before racial adjustments.</p>"+stats.map((s,i)=>select(s,STATS[s],vals,selected[i])).join(""),"Assign scores");
  if(!result)return;selected=stats.map(s=>result[s]);if(new Set(selected).size===stats.length && selected.every(v=>Object.hasOwn(vals,v)))break;
  ui.notifications.warn("Use each roll once. Your dice have been kept.");
 }
 const update=Object.fromEntries(stats.map((s,i)=>["system.base."+s,dice[n(selected[i])].total]));
 await a.update(update);
 return message(a,"Eight trait scores assigned",stats.map((s,i)=>STATS[s]+" "+dice[n(selected[i])].total).join(" · "));
}
// A mode change consumes the full Action for the current combatant's turn.
function turnStamp(a){
 const combat=game.combat;
 if(!combat?.started||!combat.combatant)return null;
 const combatant=combat.combatant;
 const owner=combatant.token?.actor??combatant.actor;
 if(!owner||owner.uuid!==a.uuid && owner.id!==a.id)return null;
 return `${combat.id}:${combat.round}:${combat.turn}`;
}
function switchedThisTurn(a,stamp){return stamp && a.getFlag("eco-age","modeSwitchTurn")===stamp;}
// Prevent overlapping attack/reload actions on the same client from spending the
// same inventory twice. Other connected clients still need Foundry-side arbitration.
const activeActorActions = new Set();
async function exclusiveActorAction(actor, label, operation) {
 const key = actor?.uuid ?? actor?.id;
 if(!key) return ui.notifications.warn(`Eco Age: cannot ${label} without an actor.`);
 if(activeActorActions.has(key)) return ui.notifications.warn(`Eco Age: another action is already processing for this character.`);
 activeActorActions.add(key);
 try { return await operation(); }
 finally { activeActorActions.delete(key); }
}
export async function reloadItem(a,item) {
 return exclusiveActorAction(a, "reload", () => reloadItemInternal(a,item));
}
async function reloadItemInternal(a,item){
 if(!a?.isOwner||!item||item.parent?.id!==a.id)return ui.notifications.warn("You must own this weapon to reload it.");
 const s=item.system;
 if(item.type!=="weapon"||s.resource!=="stock")return ui.notifications.warn("This weapon does not use reloadable ammunition or charges.");
 const pool=morphPool(a,item);
 const capacity=pool?Math.min(...pool.members.map(i=>Number(i.system.capacity))):Number(s.capacity),stock=stockFor(a,item);
 if(!Number.isSafeInteger(capacity)||capacity<=0||!Number.isSafeInteger(stock)||stock<0||stock>capacity)
  return ui.notifications.warn("This weapon has an invalid loaded stock or capacity; correct its item data before reloading.");
 const missing=Math.max(0,capacity-stock);
 if(!missing)return ui.notifications.info(`${item.name} is already fully loaded.`);
 const reserveId=s.ammoItemId;
 if(!reserveId)return ui.notifications.warn("Link an ammunition reserve item on the weapon sheet before reloading. Ammo is never created for free.");
 const reserve=a.items.get(reserveId);
 if(!reserve||reserve.id===item.id)return ui.notifications.warn("Linked ammunition reserve not found on this character.");
 if(reserve.type!=="gear")return ui.notifications.warn("Reserve must be a gear item whose quantity tracks spare ammunition or charges.");
 const available=Number(reserve.system.quantity);
 if(!Number.isSafeInteger(available)||available<0)
  return ui.notifications.warn("This ammunition reserve has an invalid quantity.");
 if(!available)return ui.notifications.warn(`${reserve.name} has no ammunition remaining.`);
 const choice=await ask(`Reload ${item.name}`,`<p>Loaded ${stock}/${capacity} · ${esc(reserve.name)} reserve: ${available}</p>`+number("amount","Rounds / charges to load",Math.min(missing,available),1,Math.min(missing,available)),"Reload");
 if(!choice)return;
 const amount=Math.floor(n(choice.amount));
 if(amount<1||amount>Math.min(missing,available))return ui.notifications.warn("Invalid reload quantity.");
 // Re-fetch current item values after confirmation: never spend more than the current reserve.
 const now=a.items.get(item.id),ammo=a.items.get(reserveId);
 if(!now||!ammo||!Number.isSafeInteger(Number(ammo.system.quantity))||!Number.isSafeInteger(stockFor(a,now))||
    !Number.isSafeInteger((morphPool(a,now)?Math.min(...morphPool(a,now).members.map(i=>Number(i.system.capacity))):Number(now.system.capacity)))||ammo.system.quantity<amount||
    stockFor(a,now)+amount>(morphPool(a,now)?Math.min(...morphPool(a,now).members.map(i=>Number(i.system.capacity))):Number(now.system.capacity))||stockFor(a,now)<0)
  return ui.notifications.warn("Reload quantities changed; please retry.");
 try {await requestResources(a,{type:"reload",itemId:now.id,ammoId:ammo.id,amount,shots:0,unitCost:0,limit:0});}
 catch(error){return ui.notifications.warn("Reload rejected: "+error.message);}
 await message(a,"Reload",`${item.name}: +${amount} charges/rounds from ${ammo.name}.`);
}
export async function useItem(a,item) {
 return exclusiveActorAction(a, "use an item", () => useItemInternal(a,item));
}
async function useItemInternal(a,item){
 // Do not allow hotbar macros with stale or unauthorized items to spend resources.
 if(!a?.isOwner || !item?.id || a.items.get(item.id)!==item)
  return ui.notifications.warn("Eco Age: this action requires an item owned by the current character.");
 let s=item.system;
 const consumable=ecoConsumable(item);
 if(consumable?.kind==='cluster'){
  const sceneId=canvas?.scene?.id;if(!sceneId)return ui.notifications.warn('Open the character’s scene first.');
  if(!await ask(item.name,'<p>'+esc(consumableDescription(item))+'</p><p>Used here: '+clusterCount(a,sceneId)+'/3.</p>','Consume'))return;
  try{const result=await requestResources(a,{type:'cluster',itemId:item.id,sceneId,amount:0,shots:0,unitCost:0,limit:0});return message(a,item.name,'Restored '+result.restored+' '+ecoLabel(result.color)+' Eco · '+result.count+'/3 clusters used in scene.');}catch(e){return ui.notifications.warn(e.message);}
 }
 if(consumable?.kind==='crystal')return ui.notifications.info('Select this crystal as the fuel source when using a compatible Eco power.');
 if(s.requireRace&&canonicalRace(a.system.race)!==canonicalRace(s.requireRace)||s.requireClass&&a.system.career!==s.requireClass||s.requireAffinity&&a.system.affinity!==s.requireAffinity||a.system.level<s.minLevel) return ui.notifications.warn("This actor does not meet the listed prerequisites.");
 if(item.type==="power"&&item.name==="Human Guise"&&s.requireRace==="Metal Head"){
  if(a.system.tokenForms.active==="human")return ui.notifications.info("Human Guise is already active.");
  if(await changeForm(a,"human"))return message(a,"Human Guise","Assumed the fixed human identity for 2 Eco.");
  return;
 }
 const limit=s.mechanic==="superNova"?Math.max(1,s.limit):s.mechanic==="guardian"&&a.system.level>=6?Math.max(2,s.limit):s.limit;
 if(limit&&s.used>=limit)return ui.notifications.warn("This ability has used its allowance for this "+s.period+".");
 if(s.mechanic==="staff"&&!trained(a,"Precursor Staff"))return ui.notifications.warn("Add the Precursor Staff proficiency to use this relic ability.");
 const stamp=turnStamp(a);
 if(s.platform && a.system.modes[s.platform]!==item.id){
  if(switchedThisTurn(a,stamp))return ui.notifications.warn("You have already used your Action to switch modes this turn.");
  const swap=await ask("Switch equipped mode","<p>Equip "+esc(item.name)+" for one full Action. You can fire on a later Action.</p>","Switch mode");
  if(swap){
   // A mode can become invalid while the confirmation dialog is open.
   if(a.items.get(item.id)!==item || !a.isOwner)
    return ui.notifications.warn("This mode is no longer available on the character.");
   await a.update({["system.modes."+s.platform]:item.id});
   if(stamp)await a.setFlag("eco-age","modeSwitchTurn",stamp);
   // Selection is recorded only after a confirmed switch, never on a cancelled dialog.
   if(item.type==="weapon" && a.getFlag("eco-age","hudWeaponId")!==item.id)
    await a.setFlag("eco-age","hudWeaponId",item.id);
   await message(a,"Mode switched",item.name+" · one full Action.");
  }
  return;
 }
 if(!reactionKind(item)&&switchedThisTurn(a,stamp))return ui.notifications.warn("Mode switching used your full Action this turn. Fire on your next turn.");
 const multi=s.shots>1,attacks=s.check;
 const ownTraining=trained(a,s.proficiency);
 const fixed=s.attackTotal??null;
 const extra=attacks?(fixed!==null?"<p>Recorded attack: d20 "+(fixed>=0?"+ ":"− ")+Math.abs(fixed)+"</p>":select("stat","Roll with",/mgt\s*\/\s*agi/i.test(s.recordedAttack)?{mgt:"Might",agi:"Agility"}:STATS,s.stat)+field("training","Apply one +3 proficiency bonus",'<input type="checkbox" name="FIELD" '+(ownTraining?'checked':'')+'>'))+number("bonus","Situational modifier",0)+rollMode():"";
 const ts=Array.from(game.user.targets).filter(t=>t.actor && t.document?.parent?.id===canvas.scene?.id);
 const chooseTarget=attacks&&!ts.length?number("target","Defense or DN (optional)","",1):"";
 const short=esc(isSurge(item)?"Self":s.range||s.timing),costLabel=s.resource==="none"?"":' · '+esc(s.cost)+' '+esc(s.resource)+' per use';
 const light=s.mechanic==="light"?select("light","Choose effect",{heal:"Heal allies within 15 ft",shield:"+5 Defense for one round",fly:"Fly for the duration"},"heal"):"";
 const ricochet=s.mechanic==="beamReflexor"||/beam reflexor/i.test(item.name)?field("ricochet","Attempt a ricochet (additional charge only on a successful hit)",'<input type="checkbox" name="FIELD">'):"";
 const brace=s.mechanic==="vulcanCannon"?field("braced","Braced or flying straight",'<input type="checkbox" name="FIELD">'):"";
 const compatibleCrystals=Array.from(a.items).filter(i=>crystalCompatible(item,i,Math.max(1,Number(s.cost)),1));
 const fuelOptions=compatibleCrystals.length?select('crystalId','Fuel source',{'':'Personal Eco pool',...Object.fromEntries(compatibleCrystals.map(i=>[i.id,i.name+' ×'+i.system.quantity]))},''):'';
 const wardOptions=isWard(item)?select("wardTarget","Ward recipient",{"":"Self",...Object.fromEntries(ts.map(t=>[t.document.uuid,t.name]))},"")+(game.combat?.started?select("reactionMode","Activation timing",{action:"Action",reaction:"Reaction to incoming attack (GM adjudicates trigger)"},"action"):""):"";
 const form=await ask(item.name,'<p>'+short+costLabel+'</p>'+(isSurge(item)?'<p>Once per encounter. Restore 1d6 Light Eco (up to maximum); +2 on the next check.</p>':s.description?'<p>'+esc(s.description)+'</p>':'')+wardOptions+light+brace+ricochet+fuelOptions+(multi?number("shots","Shots this Action",1,1,s.shots):"")+(s.variableCost?number("cost","Charge expenditure",s.cost,s.cost,s.variableCost):"")+extra+chooseTarget+(ts.length>1&&multi?select("spread","Target allocation",{cycle:"Alternate through targeted tokens",first:"All shots at first target"},"cycle"):""),"Use");
 if(!form)return;
 // Dialogs can remain open while other clients or the GM change inventory.
 // Revalidate live stock, mode and limited-use allowances before committing.
 const currentItem=a.items.get(item.id);
 if(!currentItem || currentItem.type!==item.type) return ui.notifications.warn("This item no longer exists on the character.");
 s=currentItem.system;
 if(s.platform && a.system.modes[s.platform]!==item.id) return ui.notifications.warn("The equipped weapon mode changed while the action dialog was open. Try again.");
 if((!reactionKind(currentItem)||(isWard(currentItem)&&form.reactionMode!=="reaction"))&&switchedThisTurn(a,turnStamp(a)))return ui.notifications.warn("Mode switching used your Action this turn.");
 const latestLimit=s.mechanic==="superNova"?Math.max(1,s.limit):s.mechanic==="guardian"&&a.system.level>=6?Math.max(2,s.limit):s.limit;
 if(latestLimit && s.used>=latestLimit)return ui.notifications.warn("This ability has reached its usage limit.");
 // Verify a complete multi-shot action can be paid for BEFORE any shot rolls.
 // Invalid quantity/cost data must never turn into fractional or negative stock.
 const maxShots=Number(s.shots),baseCost=Number(s.cost);
 const chosenCost=s.variableCost?Math.max(baseCost,Math.min(Number(s.variableCost),Number(form.cost))):baseCost;
 if(!Number.isSafeInteger(maxShots)||maxShots<1||!Number.isSafeInteger(baseCost)||baseCost<0||
    !Number.isSafeInteger(chosenCost)||chosenCost<0)
  return ui.notifications.warn("This item has an invalid shots or resource cost configuration.");
 const requestedShots=Number(form.shots??1);
 if(!Number.isSafeInteger(requestedShots)||requestedShots<1||requestedShots>maxShots)
  return ui.notifications.warn("Invalid number of shots requested.");
 const shots=requestedShots,cost=shots*chosenCost;
 if(!Number.isSafeInteger(cost)||cost<0)
  return ui.notifications.warn("This attack's total resource cost is invalid.");
 let formula=s.damage;
 if(s.mechanic==="trainedStrikes"&&a.system.level>=9)formula="1d10";
 if(s.mechanic==="restoringPalm"&&a.system.level>=3)formula="2d6 + "+Math.max(0,a.system.derived.scores.ins);
 if(form.light==="heal")formula="2d6";
 if(formula&&!foundry.dice.Roll.validate(formula))return ui.notifications.error("Edit the item's damage or effect formula before rolling.");
 const resource=s.resource,actorKey=resource==='eco'?ecoKey(a.system,currentItem):{fuel:'fuel',boost:'boost'}[resource];
 if(resource==='eco'&&!actorKey)return ui.notifications.warn('GM: assign this ability an unambiguous Eco color.');
 const crystalId=form.crystalId||'',crystal=crystalId?a.items.get(crystalId):null;
 if(crystalId&&!crystalCompatible(currentItem,crystal,cost,shots))return ui.notifications.warn('This crystal cannot fuel that use.');
 if(item.type==="weapon"&&resource==="stock"&&cost<1&&s.mechanic!=="superNova")return ui.notifications.warn("Configure at least 1 ammunition/charge cost for this weapon.");
 const available=Number(actorKey?foundry.utils.getProperty(a.system,actorKey):stockFor(a,currentItem));
 if(resource!=="none" && (!Number.isSafeInteger(available)||available<0))
  return ui.notifications.warn("Invalid current resource value; correct the character or item before using it.");
 // Super Nova drains all other Dark-Morph charge pools; these do not replace its daily limit.
 const darkCharges=s.mechanic==="superNova"?a.items.filter(i=>i.id!==item.id&&i.system.platform==="morph"&&/dark/i.test(i.system.color)&&i.system.resource==="stock"&&stockFor(a,i)>0):[];
 if(s.mechanic==="superNova"&&!darkCharges.length&&!(s.resource==="stock"&&stockFor(a,currentItem)>0))return ui.notifications.warn("Super Nova requires available Dark Morph Gun charges.");
 if(resource!=="none"&&!(s.mechanic==="superNova"&&resource==="stock")&&!crystal&&available<cost)return ui.notifications.warn("Insufficient "+resource+" for this use.");
 // A confirmed, valid weapon use selects its live item for the weapon HUD.
 // Do not select on failed prerequisites, a cancelled attack, or missing ammunition.
 // The active GM serializes spending across every client before any attack rolls.
 // If it cannot confirm the mutation, we do not roll or animate the action.
 let transaction;
 try {
  transaction=await requestResources(a,{type:"spend",itemId:item.id,amount:cost,shots,unitCost:chosenCost,
   limit:latestLimit||0,modeId:s.platform||"",stamp:turnStamp(a)||"",superNova:s.mechanic==="superNova",crystalId,wardTokenUuid:form.wardTarget||"",reactionMode:form.reactionMode||""});
 } catch(error) {return ui.notifications.warn("Attack cancelled: "+error.message);}
 if(transaction.surge)return message(a,item.name,`Rolled 1d6: ${transaction.rolled}. Restored ${transaction.restored} ${colored(a.system)?"Light ":""}Eco; +2 on the next ability, skill or attack check. Once per encounter.`);
 if(isWard(currentItem))return message(a,item.name,`${transaction.reaction?"Reaction · ":"Action · "}${transaction.wardTarget??a.name}: +4 Defense. ${transaction.wardTimed?"Expires after one combat round.":"Outside combat: expires after one Foundry world-time round, at the start of the next tracked encounter for the recipient, or when the GM advances their turn."}`);
 if(reactionKind(currentItem)&&!isWard(currentItem))return message(a,item.name,(transaction.reaction?"Reaction recorded. ":"GM-managed reaction. ")+(s.description||s.timing)+" Resolve the trigger, target and effect manually with the GM.");
 if(item.name==="Apex Adaptation"&&s.requireClass==="Brood Warden"&&a.system.tokenForms.active==="human")
  await a.update(endingGuise());
 // Once spent, update the HUD weapon only after confirmed expenditure.
 if(item.type==="weapon"&&a.getFlag("eco-age","hudWeaponId")!==item.id)
  await a.setFlag("eco-age","hudWeaponId",item.id);
 for(let i=0;i<shots;i++){
  const label=item.name+(multi?" · "+(i+1)+"/"+shots:"");
  if(attacks && !(s.group==="healing"||form.light==="heal")){
   const chosen=s.shape==="area"?ts:ts.length?[ts[form.spread==="first"?0:i%ts.length]]:[];
   const adjustment=s.mechanic==="vulcanCannon"&&i===2&&!form.braced?-2:0;
   // The Choked penalty applies to attacks (not generic checks or saving
   // throws). On unlinked tokens, resolve the specific scene combatant.
   const trackedCombatant=Array.from(game.combat?.combatants??[]).find(c=>
     c.tokenId===a.token?.id && (game.combat?.scene?.id===a.token?.parent?.id ||
       game.combat?.sceneId===a.token?.parent?.id));
   const trackedConditions=trackedCombatant?.getFlag("eco-age-haven-roster","encounterConditions")??[];
   const attackPenalty=attackConditionModifier(a.system.conditions,trackedConditions,game.combat?.round??null);
   const origin=fxOrigin(a);
   let reactionNotes=[],defense=chosen.map(t=>({id:t.id,defense:t.actor.system.derived.defense}));
   // GM window is before the d20 (and therefore before damage). Use the GM's
   // returned Defense values, not a potentially stale player-side actor cache.
   if(origin&&chosen.length&&game.combat?.started&&(game.combat.scene?.id??game.combat.sceneId)===canvas.scene.id&&game.settings.get('eco-age','incomingWardWindow')){
    try{
     const result=await requestResources(a,{type:'incomingWard',itemId:item.id,sceneId:canvas.scene.id,originId:origin.id,targetIds:chosen.map(t=>t.id)});
     defense=result.defenses;reactionNotes=result.notes;
    }catch(error){return ui.notifications.error('Attack stopped before roll; resources already committed. GM reconcile before retrying: '+error.message);}
   }
   const fx=origin?{
    scene:canvas.scene.id,origin:origin.id,targets:chosen.map(t=>t.id),
    targetDefenses:defense,
    actorType:a.type,itemId:item.id,itemName:item.name,itemType:item.type,
    shape:s.shape,color:s.color,group:s.group,mechanic:s.mechanic,
    platform:s.platform,range:s.range,damage:s.damage,shot:i+1,totalShots:shots
   }:null;
   const hit=await d20(a,label,form.stat,n(form.bonus)+adjustment+attackPenalty,form.mode,chosen.length?chosen.map(t=>[t.name,defense.find(d=>d.id===t.id).defense]):[["",n(form.target)]],form.training==="on",fixed,fx??{targetDefenses:defense},reactionNotes);
   if(form.ricochet==="on"&&s.resource==="stock"&&hit.hits.length){
    const live=a.items.get(item.id);
    if(live&&stockFor(a,live)>0){
     try {
      await requestResources(a,{type:"bonusSpend",itemId:item.id,amount:1,shots:0,unitCost:0,limit:0});
      await message(a,"Beam Reflexor ricochet",`${item.name}: 1 additional charge spent on successful ricochet.`);
     }catch(error){ui.notifications.warn("Beam Reflexor ricochet charge unavailable: "+error.message);}
    }else ui.notifications.warn("Beam Reflexor hit, but no extra charge remains for the ricochet.");
   }
   if(formula){
    // Keep untargeted rolls manual, and do not roll damage on a targeted miss.
    if(chosen.length && !hit.hits.length)continue;
    const damage=await new foundry.dice.Roll(formula,a.getRollData()).evaluate();
    const payload=origin?combatPayload({item,origin,targets:hit.hits,healing:s.group==="healing"||form.light==="heal",shot:i+1}):null;
    if(payload)payload.rollIndex=0;
    await sendRoll(a,damage,'<strong>'+esc(label)+'</strong> · '+(s.group==="healing"||form.light==="heal"?"Healing":"Damage")+(payload?" (automatic on hit)":" (apply manually: no target or origin token)"),null,payload);
   }
  }else if(formula){
   const origin=fxOrigin(a);
   const healing=s.group==="healing"||form.light==="heal";
   const damage=await new foundry.dice.Roll(formula,a.getRollData()).evaluate();
   const payload=origin?combatPayload({item,origin,targets:ts.length?ts:(healing?[origin]:[]),healing,shot:i+1,noAttack:true}):null;
   if(payload)payload.rollIndex=0;
   await sendRoll(a,damage,'<strong>'+esc(label)+'</strong> · '+(healing?"Healing":"Effect")+(payload?" (automatic on selected targets)":" (apply manually: no target or origin token)"),null,payload);
  }else await message(a,label,form.light==="shield"?"+5 Defense for one round.":form.light==="fly"?"Flight for the duration.":s.description||s.timing);

 }
}
export async function changeHealth(a){
 const answer=await ask(a.type==="vehicle"?"Adjust Hull":"Adjust Health",select("kind","Operation",{damage:"Take damage",heal:"Recover / repair",eco:"Green or Light Eco healing",herbal:"Biological medicine or herbs"},"damage")+number("amount","Rolled or fixed amount",1,0)+number("reduction","Applicable damage reduction",0,0),"Apply");
 if(!answer)return;
 const s=a.system,android=s.race==="Android",raw=Math.max(0,n(answer.amount)),change={};
 let delta=raw;
 if(answer.kind==="damage"){
  const amount=Math.max(0,raw-Math.max(0,n(answer.reduction))),absorbed=Math.min(s.tempHp,amount);
  change["system.tempHp"]=s.tempHp-absorbed;delta=absorbed-amount;
 }else if(android&&answer.kind==="eco")delta=Math.floor(raw/2);
 else if(android&&answer.kind==="herbal")delta=0;
 change["system.health.value"]=clamp(s.health.value+delta,s.health.max);
 await a.update(change);await message(a,a.type==="vehicle"?"Hull":"Health",a.system.health.value+" / "+a.system.health.max);
}
export async function recover(a,kind){
 const short=kind==="short",full=kind==="full";
 let change=null;
 if(short||full){change=rest(a.system,kind);if(!change)return ui.notifications.warn("Both Eco-restoring short rests have been used.");}
 const names={short:"Short rest",full:"Full rest",encounter:"New encounter",session:"New session",turn:"New turn",day:"New day"};
 if(!await ask(names[kind],"<p>"+(full?"Restore all Eco and renew short-rest allowances.":short?"Recover half maximum Eco, rounded down separately for each configured color.":"Refresh limited uses for this period.")+"</p>","Apply"))return;
 try {
  await requestResources(a,{type:"recover",period:kind,itemId:"",amount:0,shots:0,unitCost:0,limit:0});
 } catch(error){return ui.notifications.warn("Recovery cancelled: "+error.message);}
 return message(a,names[kind],change?(colored(a.system)?poolRows(a.system).map(p=>p.label+" "+p.value+"/"+p.max).join(" · "):"Eco "+a.system.eco.value+" / "+a.system.eco.max):(!game.user.isGM&&["encounter","session"].includes(kind)&&a.items.some(i=>isSurge(i)||reactionKind(i)==="monk")?"Eligible limited uses refreshed. The GM manages protected Monk and Surge counters; a new tracked encounter resets encounter-limited powers.":"Limited uses refreshed."));
}

