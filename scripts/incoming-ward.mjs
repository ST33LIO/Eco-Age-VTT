// Step 71C.4: GM-mediated pre-roll Ward window. No new reaction cap or range rule.
import {isWard,wardEffects} from './staff-ward.mjs';
import {reactionContext} from './reactions.mjs';
import {ecoKey,itemEcoColor} from './eco-pools.mjs';
import {canonicalRace} from './rules.mjs';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const actorOf=c=>c.token?.actor??c.actor;
const stamp=c=>`${c.id}:${c.round}:${c.turn}`;
const defense=t=>{const d=Number(t?.actor?.system?.derived?.defense);if(!Number.isFinite(d))throw Error('Target Defense unavailable.');return d;};
export function wardChoices(combat,scene,origin,target){
 if(!reactionContext(target.actor,combat)||wardEffects(target.actor).some(e=>!e.disabled))return [];
 const out=[];
 for(const c of combat.combatants??[]){
  const token=scene.tokens.get(c.tokenId??c.token?.id),a=actorOf(c);
  if(!token||!a||a.uuid!==token.actor?.uuid||a.uuid===origin.actor.uuid||!reactionContext(a,combat)||a.type==='vehicle'||Number(a.system.health?.value)<=0)continue;
  // Disposition is only a candidate filter, not proof of alliance or touch.
  if(a.uuid!==target.actor.uuid&&token.disposition!==target.disposition)continue;
  for(const item of a.items??[]){
   const s=item.system;
   if(!isWard(item)||s.resource!=='eco'||Number(s.cost)!==2||Number(s.shots)<1||itemEcoColor(item)!=='light'||s.limit&&Number(s.used)>=Number(s.limit))continue;
   if(s.requireRace&&canonicalRace(a.system.race)!==canonicalRace(s.requireRace)||s.requireClass&&a.system.career!==s.requireClass||s.requireAffinity&&a.system.affinity!==s.requireAffinity||Number(a.system.level)<Number(s.minLevel??1))continue;
   if(s.mechanic==='staff'&&!(a.system.derived?.free?.includes('Precursor Staff')||Array.from(a.items).some(i=>i.type==='proficiency'&&i.name==='Precursor Staff')))continue;
   const key=ecoKey(a.system,item);
   if(!key||!(Number(foundry.utils.getProperty(a.system,key))>=2))continue;
   out.push({token,item,actor:a});
  }
 }
 return out;
}
export function chooseWard({origin,target,choices,item}){
 return new Promise(resolve=>{
  let done=false;const finish=value=>{if(!done){done=true;clearTimeout(timer);resolve(value);}};
  const dlg=new foundry.appv1.api.Dialog({title:'Eco Age • Incoming attack: Ward',content:`<p>${esc(origin.name)} declares ${esc(item.name)} against ${esc(target.name)} (Defense ${defense(target)}).</p><p>Choose a willing caster only if the incoming-attack trigger and ally/touch requirements are met. Costs 2 Light Eco. Closing or waiting 60 seconds passes.</p><select name="wardCaster">${choices.map((c,i)=>`<option value="${i}">${esc(c.token.name)} — ${esc(c.item.name)}</option>`).join('')}</select>`,buttons:{ward:{label:'Resolve Ward',callback:html=>finish(Number(html.find('[name=wardCaster]').val()))},pass:{label:'Pass / resolve attack',callback:()=>finish(null)}},default:'pass',close:()=>finish(null)});
  const timer=setTimeout(()=>{finish(null);dlg.close();},60000);
  dlg.render(true);
 });
}
// Only the active GM calls this after validating the socket sender. All choices
// are derived from live documents; the attacker cannot submit a caster or cost.
export async function incomingWard({actor,item,sceneId,originId,targetIds,user,spend,choose=chooseWard}){
 const combat=game.combat,scene=game.scenes.get(sceneId);
 if(!scene||user.viewedScene!==sceneId||!combat?.started||(combat.scene?.id??combat.sceneId)!==sceneId)throw Error('Incoming attack is no longer in the active combat scene.');
 const origin=scene.tokens.get(originId);
 if(!origin?.actor||origin.actor.uuid!==actor.uuid||!item?.system?.check)throw Error('Invalid incoming attack origin or item.');
 if(!Array.isArray(targetIds)||!targetIds.length||targetIds.length>32||targetIds.some(id=>typeof id!=='string')||new Set(targetIds).size!==targetIds.length)throw Error('Invalid incoming attack targets.');
 const initial=stamp(combat),notes=[];
 const check=()=>{if(game.combat!==combat||!combat.started||stamp(combat)!==initial)throw Error('Combat advanced during the reaction window.');};
 for(const id of targetIds){
  check();const target=scene.tokens.get(id);if(!target?.actor)throw Error('Attack target disappeared.');
  const choices=wardChoices(combat,scene,origin,target);
  if(!choices.length)continue;
  if(game.user.viewedScene!==sceneId)throw Error('GM must view the combat scene to resolve Ward.');
  const selected=await choose({origin,target,choices,item});check();
  if(selected===null)continue;
  const old=choices[selected];if(!old)throw Error('Invalid Ward selection.');
  const liveTarget=scene.tokens.get(id);
  if(!liveTarget?.actor)throw Error('Attack target disappeared.');
  const live=wardChoices(combat,scene,origin,liveTarget).find(c=>c.token.id===old.token.id&&c.item.id===old.item.id);
  if(!live)throw Error('Ward eligibility changed; GM must reconcile the attack.');
  await spend(live.actor,live.item,liveTarget,check);check();
  notes.push(`${live.token.name}: Ward on ${liveTarget.name}`);
 }
 return {defenses:targetIds.map(id=>({id,defense:defense(scene.tokens.get(id))})),notes};
}
