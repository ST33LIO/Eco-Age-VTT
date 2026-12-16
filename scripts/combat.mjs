/* Eco Age combat automation - Foundry VTT 12.331.
 * The GM client alone processes documented, targeted damage roll ChatMessages.
 * No target = chat-only roll; no guessed saving throw or unnamed condition.
 * Updates the placed token's synthetic actor, NEVER its NPC template.
 */
import {clamp, n} from "./rules.mjs";
import {savePreview, resultFor} from "./saves.mjs";
import {endingGuise} from "./forms.mjs";
const NS="eco-age";
const SAVE_TYPES={none:"No save",fort:"Fortitude (Grit)",devices:"Devices (Intellect)",trans:"Transformation (Grit)",reflex:"Reflex (Agility)",will:"Will (Instinct)","grt-check":"Grit check","agi-check":"Agility check","ins-check":"Instinct check","int-check":"Intellect check"};
const DMG_TYPES={untyped:"Unspecified / GM adjudication",physical:"Physical weapon",naturalHazard:"Natural hazard",darkHazard:"Dark Eco hazard",lightEco:"Hostile Light Eco",ecoHealing:"Eco-based healing",herbal:"Biological medicine / herbs",other:"Other typed damage"};
const DAMAGE_OPTIONS={full:"Full damage",half:"Half damage (round down)",none:"No damage"};
const ATTACK_CONFIG_KEY="autoSave";
const queues=new Set();
const processed=new Set();
const clean=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const number=(x,base=0)=>Number.isFinite(Number(x))?Number(x):base;
const unique=(arr)=>[...new Set(arr.filter(x=>typeof x==="string"&&x.length))];
export function autoSaveConfig(item){
 const raw=item?.getFlag?.(NS,ATTACK_CONFIG_KEY);
 if(raw?.type && SAVE_TYPES[raw.type])return raw;
 // Only one clear printed check is read automatically; do not reinterpret a GRT check as a save.
 const d=String(item?.system?.description??"");
 if(/\bRiot Baton\b/i.test(item?.name??""))return {type:"fort",dn:10,success:"full",failure:"full",condition:"Stunned",rounds:1};
 const match=d.match(/\bGRT\s+check\s+DN\s*(\d+)\s+or\s+Choked\b/i);
 if(match)return {type:"grt-check",dn:Number(match[1]),success:"full",failure:"full",condition:"Choked",rounds:0};
 return {type:"none",dn:0,success:"full",failure:"full",condition:"",rounds:0};
}
export function damageCategory(item){
 const configured=item?.getFlag?.(NS,"damageCategory");
 if(configured && Object.hasOwn(DMG_TYPES,configured))return configured;
 const bestiary=item?.getFlag?.("eco-age-tunnel-bestiary","damageType");
 if(/^(?:physical|piercing|slashing|bludgeoning)$/i.test(String(bestiary??"")))return "physical";
 return "untyped";
}
export function combatPayload({item, origin, targets, healing=false, damageType=null, shot=1, noAttack=false}){
 if(!origin?.document?.parent?.id || !Array.isArray(targets) || !targets.length)return null;
 const config=autoSaveConfig(item);
 return {
  v:1, scene:origin.document.parent.id, origin:origin.id, itemId:item.id,
  targets:unique(targets.map(t=>typeof t==="string"?t:t?.id)).slice(0,32),
  healing:Boolean(healing), category:(()=>{
   const c=damageType??damageCategory(item);
   if(!healing||c!=="untyped")return c;
   const label=(item.name+" "+(item.system.description??"")).toLowerCase();
   if(/\bherbal\b|\bherbs?\b|\btonic\b/.test(label))return "herbal";
   if(item.system.requireAffinity==="Green"||item.system.mechanic==="light"||/\b(?:green|light)\s+eco\b/i.test(label))return "ecoHealing";
   return c;
  })(),
  save:config, shot, noAttack:Boolean(noAttack)
 };
}
function responsibleGM(){
 // Deterministic single writer across clients; no duplicate damage when multiple GMs are connected.
 return game.users.activeGM??null;
}
const optionText=(value,allowed,fallback)=>allowed[value]?value:fallback;
const validTargets=(payload,source)=>{
 const scene=game.scenes.get(payload.scene);
 if(!scene || !scene.tokens.get(payload.origin))return [];
 const out=[];
 for(const id of unique(payload.targets).slice(0,32)){
  const token=scene.tokens.get(id);
  if(token?.actor)out.push(token);
 }
 return out;
};
function baseReduction(actor,category){
 const race=actor.system?.race;
 if(race==="Metal Head"){
  if(category==="physical"||category==="naturalHazard")return 1;
  if(category==="darkHazard")return 2;
  if(category==="lightEco")return -2;
 }
 if(race==="Babak"&&category==="naturalHazard")return 1;
 if(race==="Yeti Babak"&&category==="naturalHazard")return 2;
 return 0;
}
async function doCondition(actor,label,rounds){
 label=String(label??"").trim().slice(0,70);
 if(!label)return "";
 const entry=label+(rounds>0?` (${rounds} round${rounds===1?"":"s"})`:" (duration per GM)");
 const old=String(actor.system.conditions??"");
 // Preserve the original condition notes; do not duplicate identical automated entries.
 if(!old.split(/[\n;]+/).map(s=>s.trim()).includes(entry))await actor.update({"system.conditions":old?(old.trimEnd()+"\n"+entry):entry});
 // Conditions with automatic rule modifiers must still be adjudicated by the GM.
 return entry;
}
function targetSave(actor,configuration){
 const kind=configuration?.type;
 const printed=Number.isSafeInteger(Number(configuration.dn))&&Number(configuration.dn)>0?Number(configuration.dn):null;
 if(["fort","devices","trans","reflex","will"].includes(kind))return savePreview(actor,kind,{printed});
 const stat={"grt-check":"grt","agi-check":"agi","ins-check":"ins","int-check":"int"}[kind];
 if(!stat||printed===null)return null;
 return {key:kind,label:stat.toUpperCase()+" check",mode:"normal",needed:Math.max(2,Math.min(20,printed-n(actor.system.derived.scores[stat]))),bonus:n(actor.system.derived.scores[stat]),target:printed,stat,source:"Printed attribute check DN"};
}
async function makeSave(actor,config,attacker,itemName,visibility={}){
 const p=targetSave(actor,config);
 if(!p)return {ok:false,why:"No valid save target or printed check DN"};
 const roll=await new foundry.dice.Roll("1d20").evaluate();
 const outcome=resultFor(p,roll.total);
 await roll.toMessage({speaker:foundry.documents.ChatMessage.getSpeaker({actor,token:actor.token??undefined}),
   ...visibility, flavor:`<strong>Automatic ${clean(p.label)}</strong> vs ${clean(itemName)} · DN ${p.target} · ${clean(outcome.outcome)} (needs ${p.needed}+ on the d20)`,
   flags:{[NS]:{automaticSave:{source:attacker,item:itemName,sourceType:p.source,target:p.target,result:outcome}}}},
   {messageMode:visibility.blind?"blind":visibility.whisper?.length?"gm":"public"});
 return {ok:true,saved:outcome.success,outcome,p};
}
async function updateHealth(actor,raw,category,healing){
 const s=actor.system;
 let amount=Math.max(0,Math.floor(Number(raw)||0));
 if(healing){
  if(s.race==="Android" && category==="herbal")amount=0;
  else if(s.race==="Android" && category==="ecoHealing")amount=Math.floor(amount/2);
  const before=s.health.value,next=clamp(before+amount,s.health.max);
  if(next!==before)await actor.update({"system.health.value":next});
  return {before,after:next,tempBefore:n(s.tempHp),tempAfter:n(s.tempHp),applied:next-before,reduction:0};
 }
 const reduction=baseReduction(actor,category);
 amount=Math.max(0,amount-reduction);
 const tempBefore=Math.max(0,n(s.tempHp)),absorbed=Math.min(tempBefore,amount),tempAfter=tempBefore-absorbed;
 const before=n(s.health.value),after=clamp(before-(amount-absorbed),s.health.max);
 const delta={};if(tempAfter!==tempBefore)delta["system.tempHp"]=tempAfter;
 if(before!==after)delta["system.health.value"]=after;
 if(Object.keys(delta).length)await actor.update(delta);
 return {before,after,tempBefore,tempAfter,applied:before-after,reduction,absorbed};
}
function damageForSave(raw,mode){
 if(mode==="none")return 0;
 if(mode==="half")return Math.floor(Math.max(0,raw)/2);
 return Math.max(0,raw);
}
async function applyOne(source,token,payload,raw,itemName,visibility){
 const target=token.actor,conf=payload.save??{},heal=payload.healing;
 let reductionMode="full", saved=null, condition="";
 if(!heal && conf.type && conf.type!=="none"){
  const result=await makeSave(target,conf,source,itemName,visibility);
  if(!result.ok)return {name:target.name,error:result.why};
  saved=result.saved;
  reductionMode=optionText(saved?conf.success:conf.failure,DAMAGE_OPTIONS,"full");
  if(!saved)condition=await doCondition(target,conf.condition,Math.max(0,Math.min(100,n(conf.rounds))));
 }
 const amount=damageForSave(raw,reductionMode);
 const hp=await updateHealth(target,amount,payload.category,heal);
 // Per the saved Metal Head rule: hostile Light Eco damage prompts a Grit DN 12
 // check to maintain Human Guise, separate from any attack-specific saving throw.
 if(!heal && payload.category==="lightEco" && target.system.race==="Metal Head" && target.system.tokenForms?.active==="human"){
  const guiseSave=await makeSave(target,{type:"grt-check",dn:12},source,"Human Guise (Light Eco damage)",visibility);
  if(guiseSave.ok && !guiseSave.saved){await target.update(endingGuise());condition=[condition,"Human Guise ended"].filter(Boolean).join("; ");}
 }
 return {name:target.name,save:saved,mode:reductionMode,condition,applied:hp.applied,old:hp.before,hp:hp.after,temp:hp.tempAfter,absorbed:hp.absorbed??0,reduction:hp.reduction};
}
async function summarize(message,payload,results){
 const lines=results.map(r=>r.error?`${clean(r.name)}: not applied — ${clean(r.error)}`:
  `${clean(r.name)}: ${payload.healing?"healed":"damaged"} ${r.applied}, Health ${r.old} → ${r.hp}`+
  (r.absorbed?` (temporary Health absorbed ${r.absorbed})`:"")+
  (r.reduction?` (typed resistance ${r.reduction>0?"−":"+"}${Math.abs(r.reduction)})`:"")+
  (r.save===null?"":` · save ${r.save?"succeeded":"failed"}`)+
  (r.condition?` · ${clean(r.condition)}`:""));
 await foundry.documents.ChatMessage.create({whisper:Array.from(message.whisper??[]),blind:message.blind,speaker:{alias:"Eco Age • Combat"},content:`<section class="ea-chat"><strong>Applied results</strong><p>${lines.join("<br>")}</p></section>`,flags:{[NS]:{appliedFrom:message.id}}});
}
async function processCombat(message){
 const payload=message.getFlag(NS,"combat");
 if(!payload || payload.v!==1 || !Array.isArray(payload.targets) || !payload.targets.length)return;
 if(!game.user.isGM || responsibleGM()?.id!==game.user.id)return;
 if(queues.has(message.id)||processed.has(message.id)||message.getFlag(NS,"combatApplied"))return;
 queues.add(message.id);
 try{
  const scene=game.scenes.get(payload.scene),origin=scene?.tokens.get(payload.origin);
  if(!origin?.actor || !origin.actor.items.get(payload.itemId))return;
  const author=message.author;
  if(!author)return;
  if(!author.isGM && !origin.actor.testUserPermission(author,"OWNER"))return;
  // Never allow combat metadata to affect other scenes, actors, or non-targeted tokens.
  if(message.speaker?.actor && message.speaker.actor!==origin.actor.id && message.speaker.actor!==origin.actor._id && message.speaker.actor!==origin.actor.parent?.actorId) return;
  const idx=n(payload.rollIndex);
  const damageRoll=message.rolls?.[idx];
  if(!damageRoll || !Number.isFinite(Number(damageRoll.total)))return;
  const targets=validTargets(payload);
  if(!targets.length)return;
  const item=origin.actor.items.get(payload.itemId),raw=Math.max(0,Math.floor(damageRoll.total));
  const result=[];
  for(const token of targets){
   try{result.push(await applyOne(origin.actor.name,token,payload,raw,item.name,{whisper:Array.from(message.whisper??[]),blind:message.blind}));}
   catch(error){console.error("Eco Age | Auto combat",error);result.push({name:token.actor?.name??token.name,error:error.message});}
  }
  await summarize(message,payload,result);
  processed.add(message.id);
  if(processed.size>2000)processed.clear();
  // Persist an application receipt to protect against message replay after reload.
  if(typeof message.setFlag==="function")await message.setFlag(NS,"combatApplied",{by:game.user.id,targets:result.length});
 } finally{queues.delete(message.id);}
}
async function configItem(item){
 const current=autoSaveConfig(item),type=current.type??"none";
 const cat=damageCategory(item);
 const options=(entries,selected)=>Object.entries(entries).map(([k,v])=>`<option value="${clean(k)}" ${k===selected?"selected":""}>${clean(v)}</option>`).join("");
 const content=`<form class="eco-age-combat-form">
 <p>The affected creature rolls; saves use its class target unless a printed DN is entered. A Grit <em>check</em> is not a Fortitude <em>save</em>.</p>
 <label>Save / attribute check<select name="type">${options(SAVE_TYPES,type)}</select></label>
 <label>Printed difficulty (DN; blank = defender's class target)<input name="dn" type="number" min="1" step="1" value="${current.dn||""}"></label>
 <label>Damage on successful save<select name="success">${options(DAMAGE_OPTIONS,current.success??"full")}</select></label>
 <label>Damage on failed save<select name="failure">${options(DAMAGE_OPTIONS,current.failure??"full")}</select></label>
 <label>Condition on failed save<input name="condition" maxlength="70" value="${clean(current.condition??"")}"></label>
 <label>Condition duration (rounds; 0 = GM determines)<input name="rounds" type="number" min="0" max="100" value="${n(current.rounds)}"></label>
 <label>Damage category<select name="category">${options(DMG_TYPES,cat)}</select></label>
 <p>Conditions are added to the defender's notes; the GM handles their mechanical penalties and expiry. For a save against a damage attack, the save triggers only on a hit.</p>
 </form>`;
 const result=await new Promise(resolve=>{
  let done=false;const finish=x=>{if(!done){done=true;resolve(x);}};
  new foundry.appv1.api.Dialog({title:`Eco Age · Automated combat: ${item.name}`,content,buttons:{
   save:{label:"Save settings",callback:html=>{const f=html.find("form")[0];finish(Object.fromEntries(new FormData(f)));}},cancel:{label:"Cancel",callback:()=>finish(null)}
  },default:"save",close:()=>finish(null)}).render(true);
 });
 if(!result)return;
 const p={type:SAVE_TYPES[result.type]?result.type:"none",dn:Math.max(0,n(result.dn)),
  success:optionText(result.success,DAMAGE_OPTIONS,"full"),failure:optionText(result.failure,DAMAGE_OPTIONS,"full"),
  condition:String(result.condition??"").trim().slice(0,70),rounds:Math.max(0,Math.min(100,n(result.rounds)))};
 await item.setFlag(NS,ATTACK_CONFIG_KEY,p);
 await item.setFlag(NS,"damageCategory",Object.hasOwn(DMG_TYPES,result.category)?result.category:"untyped");
 ui.notifications.info(`Combat automation saved for ${item.name}`);
}
Hooks.once("init",()=>{
 game.settings.register(NS,"incomingWardWindow",{name:"GM incoming attack Ward window",hint:"Before targeted attacks in active combat, the GM may resolve eligible Ward reactions. Touch and ally requirements remain GM-adjudicated. Disable for manual reactions.",scope:"world",config:true,type:Boolean,default:true});
 game.settings.register(NS,"automaticCombat",{name:"Automatically apply targeted Health and saving throws",hint:"A GM must be online. Uses rolled damage on successful targeted attacks, selected save rules and token-specific Health. Untargeted rolls remain manual.",scope:"world",config:true,type:Boolean,default:true});
});
Hooks.on("createChatMessage",message=>{
 if(game.system?.id!==NS || !game.settings.get(NS,"automaticCombat"))return;
 void processCombat(message).catch(e=>{console.error("Eco Age | Combat resolver",e);if(game.user.isGM)ui.notifications.error("Eco Age combat: "+e.message);});
});
Hooks.on("getItemSheetHeaderButtons",(sheet,buttons)=>{
 if(game.system?.id!==NS || !sheet?.object?.isOwner || !["weapon","power","gear","feature"].includes(sheet.object.type))return;
 buttons.unshift({label:"Save & Damage",class:"eco-age-combat-item",icon:"fas fa-shield-heart",onclick:()=>configItem(sheet.object)});
});
