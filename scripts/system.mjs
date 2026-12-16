import {reactionView} from "./reactions.mjs";
import {requestResources} from "./resource-authority.mjs";
import {registerSurgeMigration} from "./surge-migration.mjs";
registerSurgeMigration();
import {surgePending} from "./staff-surge.mjs";
import {registerWardHooks} from "./staff-ward.mjs";
registerWardHooks();
import {capacityPlan} from "./capacity-progression.mjs";
import "./hotbar.mjs";
import {colored,poolRows} from "./eco-pools.mjs";
import {ecoConsumable,consumableDescription} from "./eco-consumables.mjs";
import {configureEcoPools,resetClusterAllowance,allocateProgression} from "./eco-pool-ui.mjs";
import "./combat.mjs";
import {SAVE_USES,savePreview,rollSave} from "./saves.mjs";
import {recordView,wireRecords} from "./records.mjs";
import "./party-import.mjs";
import "./race-upgrade.mjs";
import {formView,changeForm,configureForms} from "./forms.mjs";
import {installPartyArt} from "./party-art.mjs";
Hooks.once("ready",()=>installPartyArt().catch(error=>{
 console.error("Eco Age | Party token art",error);
 ui.notifications.error("Reopen the world as GM to finish assigning the party token artwork.");
}));
import {CORE,SECONDARY,STATS,SAVES,RACES,CLASSES,derive,slotCost,n,canonicalRace} from "./rules.mjs";
import {PersonData,ItemData,EcoActor,ensureEcoDerived} from "./models.mjs";
import {characterReadiness} from "./readiness.mjs";
import {ask,test,generate,useItem,recover,esc,changeHealth,reloadItem} from "./actions.mjs";
const ROOT="systems/eco-age/";
const map=list=>Object.fromEntries(list.map(k=>[k,k]));
const busy=new Set();
function fields(root,rows,obj){return rows.map(([key,label])=>({path:root+"."+key,label,value:obj[key]}));}
const itypes={weapon:"Weapon",power:"Power",gear:"Gear",feature:"Feature",proficiency:"Proficiency"};
class EcoActorSheet extends foundry.appv1.sheets.ActorSheet {
 static get defaultOptions(){return foundry.utils.mergeObject(super.defaultOptions,{classes:["eco-age","sheet","actor"],template:ROOT+"templates/actor.hbs",width:760,height:720,tabs:[{navSelector:".ea-tabs",contentSelector:".ea-body",initial:"play"}],scrollY:[".ea-body"]});}
 async getData(options){
  const a=this.actor;
  ensureEcoDerived(a);
  const ctx=await super.getData(options),s=a.system,d=ensureEcoDerived(a);
  const stats=obj=>Object.entries(obj).map(([key,label])=>({key,label,base:s.base[key],value:d.scores[key]}));
  const saves=Object.entries(SAVES).map(([key,[label,stat]])=>({key,label,stat:stat.toUpperCase(),needed:savePreview(a,key)?.needed,usage:SAVE_USES[key],target:d.saves[key]||"Set DN",modifier:s.saveMods[key],offset:s.saveAdjust[key]}));
  const items=Array.from(a.items).sort((x,y)=>x.name.localeCompare(y.name));
  // Presentation-only groups: never change item types, IDs or resource data.
  const ammoReserveIds=new Set(items.filter(i=>i.type==="weapon"&&i.system.ammoItemId).map(i=>i.system.ammoItemId));
  const classify=i=>{
   if(i.type==="weapon")return "weapons";
   if(i.type==="power"||i.type==="feature")return "abilities";
   if(i.type!=="gear")return "other";
   if(ammoReserveIds.has(i.id))return "ammunition";
   if(Number(i.system.armor)||Number(i.system.speedAdjust))return "armor";
   // Do not guess item categories from names; unknown gear remains in Supplies.
   return "supplies";
  };
  const inventory=items.filter(i=>i.type!=="proficiency").map(i=>({id:i.id,name:i.name,img:i.img,type:i.type,label:itypes[i.type],description:consumableDescription(i)||i.system.description,
   category:classify(i),equipped:i.type==="weapon"&&Boolean(i.system.platform)&&s.modes[i.system.platform]===i.id,
   switchable:i.type==="weapon"&&Boolean(i.system.platform),reloadable:i.type==="weapon"&&i.system.resource==="stock"&&i.system.capacity>0,usable:Boolean(ecoConsumable(i))||i.type==="weapon"||i.type==="power"||i.type==="feature"||i.system.resource!=="none"||Boolean(i.system.damage),
   detail:[i.system.range,i.type==="gear"?"×"+i.system.quantity:"",i.system.damage,i.system.resource==="stock"?"Stock "+i.system.stock+(i.system.capacity?" / "+i.system.capacity:""):i.system.resource==="fuel"?"Sprayer Fuel":i.system.resource==="eco"?i.system.cost+" Eco":"",i.system.limit?i.system.used+"/"+i.system.limit+" used":"",i.system.platform?(s.modes[i.system.platform]===i.id?"Equipped mode":"Switch to equip"):""].filter(Boolean).join(" · ")}));
  const inventoryGroups=[
   {key:"weapons",label:"Weapons & modes"},{key:"abilities",label:"Powers & features"},
   {key:"armor",label:"Armor"},{key:"ammunition",label:"Ammunition reserves"},
   {key:"supplies",label:"Supplies & gear"},{key:"other",label:"Other"}
  ].map(g=>({...g,items:inventory.filter(i=>i.category===g.key)})).filter(g=>g.items.length);
  // Read-only advancement overview. Requirements are read from owned items; no automatic unlocks,
  // earned-XP assumptions, or changes to underlying Eco Age mechanics.
  const normalized=value=>String(value??"").trim().toLowerCase();
  const progression=items.filter(i=>i.type==="power"||i.type==="feature").map(i=>{
   const p=i.system,missing=[];
   if(Number(p.minLevel||1)>Number(s.level||1))missing.push("Level "+p.minLevel);
   if(p.requireRace&&normalized(p.requireRace)!==normalized(s.race)&&normalized(p.requireRace)!==normalized(s.customRace))missing.push("Race: "+p.requireRace);
   if(p.requireClass&&normalized(p.requireClass)!==normalized(s.career))missing.push("Class: "+p.requireClass);
   if(p.requireAffinity&&normalized(p.requireAffinity)!==normalized(s.affinity))missing.push("Affinity: "+p.requireAffinity);
   return {id:i.id,name:i.name,img:i.img,type:i.type,minLevel:p.minLevel||1,
    eligible:missing.length===0,requirements:missing.join(" · "),
    detail:[p.period?"Use: "+p.period:"",p.limit?"Uses: "+p.used+" / "+p.limit:""].filter(Boolean).join(" · ")};
  });
  const progressionReady=progression.filter(i=>i.eligible);
  const progressionLocked=progression.filter(i=>!i.eligible);
  const training=items.filter(i=>i.type==="proficiency").map(i=>({id:i.id,name:i.name,label:i.system.group==="weapon"?"Weapon":"Non-weapon",group:i.system.group,cost:slotCost(i,s)}));
  const spent=key=>training.filter(i=>i.group===key).reduce((sum,i)=>sum+i.cost,0);
  const pool=d.slots,overspend=Math.max(0,spent("weapon")-pool.weapon)+Math.max(0,spent("skill")-pool.skill)>pool.flex;
  const readiness=characterReadiness(s,items,d,{weapon:spent("weapon"),skill:spent("skill"),overBudget:overspend},progressionLocked.length);
  const effects=Array.from(a.effects??[]).map(e=>{
   const combatId=e.getFlag('eco-age','wardCombat'),end=e.getFlag('eco-age','wardWorldExpiry');
   const combat=combatId?game.combats?.get(combatId):null;const ward=e.getFlag('eco-age','staffWard');
   const remaining=ward?(combatId?(combat?.started?'Until round '+(Number(e.getFlag('eco-age','wardRound'))+1)+', turn '+(Number(e.getFlag('eco-age','wardTurn'))+1):'Combat ended / GM review'):Number.isFinite(end)?Math.max(0,end-Number(game.time.worldTime))+' world-time seconds / next tracked encounter':'GM removal / next GM turn'):e.duration?.label||'GM-managed';
   return {id:e.id,name:e.name,img:e.img,disabled:e.disabled,remaining};
  });
  const adjustments=fields("system",[["hpBonus","Extra Health"],["hpOverride","Fixed maximum Health (0 = formula)"],["ecoBonus","Legacy Eco formula adjustment (before pool setup)"],["ecoOverride","Legacy fixed maximum Eco (−1 = formula)"],["defenseBonus","Defense modifier"],["initBonus","Initiative modifier"],["baseSpeed","Base speed (ft)"]],s);
  adjustments.find(f=>f.path==='system.defenseBonus').value=a._source?.system?.defenseBonus??s.defenseBonus;
  return {...ctx,effects,reaction:reactionView(a),surgePending:surgePending(a),ecoCapacity:a.type==="character"?capacityPlan(a):null,ecoSplit:colored(s),ecoRows:poolRows(s),ecoGM:game.user.isGM,readiness,tokenForm:formView(a),...recordView(s.record),system:s,d,vehicle:a.type==="vehicle",npc:a.type==="npc",human:s.race==="Human",veyrali:s.race==="Veyrali",android:s.race==="Android",
   raceOptions:map([...Object.keys(RACES),"Custom"]),classOptions:map(Object.keys(CLASSES)),coreOptions:CORE,secondaryOptions:SECONDARY,
   armorOptions:Object.fromEntries(items.filter(i=>i.type==="gear"&&(i.system.armor||i.system.speedAdjust)).map(i=>[i.id,i.name])),
   augments:map(["Reinforced Frame","Powered Legs","Sensor Array","Interface Hand"]),affinities:map(["Green","Yellow","Red","Blue"]),
   core:stats(CORE),secondary:stats(SECONDARY),saves,inventory,inventoryGroups,progressionReady,progressionLocked,training,free:d.free.filter(name=>!training.some(i=>i.name===name)),slotText:"Weapon "+spent("weapon")+" / "+pool.weapon+" · Non-weapon "+spent("skill")+" / "+pool.skill+" · Flexible "+pool.flex,overspend,
   manualTargets:!s.career,unknownRace:s.race==="Custom",down:s.health.value===0&&d.hp>0,
   finance:fields("system.credits",[["orbs","Precursor Orbs"],["cells","Power Cells"],["gems","Skull Gems"],["rations","Rations"],["water","Water supplies"]],s.credits),
   adjustment:adjustments};
 }
 activateListeners(html){
  super.activateListeners(html);wireRecords(this,html);
  // Sheet-only UI helpers; no actor updates and no changes to Foundry's tab controller.
  const tabs=html.find('.ea-tabs [role="tab"]');
  tabs.on('keydown', event=>{
   const key=event.key;
   if(!['ArrowLeft','ArrowRight','Home','End'].includes(key))return;
   event.preventDefault();
   const entries=tabs.toArray(),current=entries.indexOf(event.currentTarget);
   if(current<0)return;
   const next=key==='Home'?0:key==='End'?entries.length-1:(current+(key==='ArrowRight'?1:-1)+entries.length)%entries.length;
   entries[next]?.focus();entries[next]?.click();
  });
  const filter=html.find('.ea-inventory-filter');
  filter.on('input',event=>{
   const query=String(event.currentTarget.value||'').trim().toLocaleLowerCase();
   let shown=0;
   html.find('.ea-inventory-group').each((_index,group)=>{
    let count=0;
    group.querySelectorAll('.ea-item-row').forEach(row=>{
     const matches=!query||String(row.dataset.search||'').toLocaleLowerCase().includes(query);
     row.hidden=!matches;
     if(matches){count++;shown++;}
    });
    group.hidden=Boolean(query)&&count===0;
    const empty=group.querySelector('.ea-group-no-matches');
    if(empty)empty.hidden=count!==0;
   });
   const result=html.find('.ea-inventory-search-count')[0];
   if(result)result.textContent=query?(shown===1?'1 matching item':shown+' matching items'):'';
  });
  html.find("[data-ea]").on("click",async event=>{
   event.preventDefault();const el=event.currentTarget,a=this.actor,id=el.dataset.id,item=a.items.get(id),action=el.dataset.ea;
   if(action==="edit"){item?.sheet.render(true);return;}
   if(action==="books"){const p=game.packs.get("eco-age-library.books");if(p)p.render(true);else ui.notifications.info("The GM can enable Eco Age • Rules and Equipment in Manage Modules.");return;}
   if(!this.isEditable||busy.has(a.uuid))return;
   busy.add(a.uuid);
   try{
    if(action==='effect-toggle'||action==='effect-remove'){
     if(!game.user.isGM)return ui.notifications.warn('Only the GM manages active effects.');
     const effect=a.effects.get(id);if(!effect)return;
     if(action==='effect-toggle')await effect.update({disabled:!effect.disabled});
     else if(await foundry.appv1.api.Dialog.confirm({title:'Remove effect',content:'<p>Remove '+esc(effect.name)+'?</p>',defaultYes:false}))await effect.delete();
    }
    else if(action==='reaction-restore'){
     if(!game.user.isGM)return ui.notifications.warn('Only the GM may restore a tracked Reaction.');
     if(await foundry.appv1.api.Dialog.confirm({title:'Restore reaction',content:'<p>Clear the tracked reaction for this combatant? Limited-use ability counters and Eco will not be restored.</p>',defaultYes:false}))await requestResources(a,{type:'reactionOverride',amount:0,shots:0,unitCost:0,limit:0});
    }
    else if(action==="save"||action==="save-options")await rollSave(a,el.dataset.key,action==="save-options");
    else if(action==="eco-progress")await allocateProgression(a);
    else if(action==="eco-config")await configureEcoPools(a);
    else if(action==="eco-reset-clusters")await resetClusterAllowance(a);
    else if(action==="form-config")await configureForms(a);
    else if(action==="form-human")await changeForm(a,"human");
    else if(action==="form-dragon")await changeForm(a,"dragon");
    else if(action==="roll")await test(a,el.dataset.key,action);
    else if(action==="training"&&item)await test(a,item.system.stat,"skill",item);
    else if(action==="free")await test(a,"ins","skill",{name:el.dataset.key});
    else if(action==="generate")await generate(a);
    else if(action==="health")await changeHealth(a);
    else if(action==="use"&&item)await useItem(a,item);
    else if(action==="reload"&&item)await reloadItem(a,item);
    else if(action==="hotbar"&&item)await game.ecoAgeHotbar.assign(a,item);
    else if(action==="hotbar-switch"&&item)await game.ecoAgeHotbar.assign(a,item,null,"switch");
    else if(action==="period")await recover(a,el.dataset.key);
    else if(action==="initiative")await a.rollInitiative({createCombatants:true});
    else if(action==="new"){const result=await ask("Add item",'<label>Name <input name="title" required></label><label>Type <select name="type">'+Object.entries(itypes).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join("")+'</select></label>',"Create");if(result?.title?.trim()){const [doc]=await a.createEmbeddedDocuments("Item",[{name:result.title.trim(),type:result.type}]);doc.sheet.render(true);}}
    else if(action==="remove"&&item){if(await foundry.appv1.api.Dialog.confirm({title:"Remove item",content:"<p>Remove "+esc(item.name)+" from this actor?</p>",defaultYes:false}))await item.delete();}
   }catch(e){console.error("Eco Age",e);ui.notifications.error(e.message);}finally{busy.delete(a.uuid);}
  });
 }
}
class EcoItemSheet extends foundry.appv1.sheets.ItemSheet {
 static get defaultOptions(){return foundry.utils.mergeObject(super.defaultOptions,{classes:["eco-age","sheet","item"],template:ROOT+"templates/item.hbs",width:570,height:620,scrollY:[".ea-item-fields"]});}
 async getData(options){
  const ctx=await super.getData(options),i=this.item,s=i.system;
  return {...ctx,system:s,pro:i.type==="proficiency",gear:i.type==="gear",stats:STATS,races:map(Object.keys(RACES)),requiredRace:canonicalRace(s.requireRace),careers:map(Object.keys(CLASSES)),affinities:map(["Green","Yellow","Red","Blue"]),groups:{skill:"Non-weapon",weapon:"Weapon"},effects:{effect:"Effect or damage",healing:"Healing"},
  resources:{none:"None",stock:"Item stock / ammunition / charges",eco:"Personal Eco (matching color after allocation)",fuel:"Shared Sprayer Fuel",boost:"Vehicle Boost"},shapes:{single:"Separate attack",area:"One roll against all targets"},platforms:{morph:"Morph Gun",gunstaff:"Gunstaff",sprayer:"Sprayer"},
  periods:{encounter:"Encounter",short:"Short rest",full:"Full rest",session:"Session",turn:"Turn",day:"Day"},
  numbers:fields("system",[["shots","Shots or uses per Action"],["cost","Cost per use"],["variableCost","Maximum selectable cost (0 = fixed)"],["stock","Current item stock"],["capacity","Listed capacity (0 = unspecified)"],["limit","Uses per period (0 = unlimited)"],["used","Uses spent"],["minLevel","Minimum level"]],s)};
 }
}
Hooks.once("init",()=>{
 CONFIG.Actor.documentClass=EcoActor;
 for(const type of ["character","npc","vehicle"])CONFIG.Actor.dataModels[type]=PersonData;
 for(const type of Object.keys(itypes))CONFIG.Item.dataModels[type]=ItemData;
 foundry.applications.apps.DocumentSheetConfig.registerSheet(foundry.documents.Actor,"eco-age",EcoActorSheet,{makeDefault:true,label:"Eco Age"});
 foundry.applications.apps.DocumentSheetConfig.registerSheet(foundry.documents.Item,"eco-age",EcoItemSheet,{makeDefault:true,label:"Eco Age"});
 CONFIG.Combat.initiative={formula:"1d20 + @initiative",decimals:0};
});

function refreshReactionSheets(){for(const app of Object.values(ui.windows??{}))if(app instanceof EcoActorSheet&&app.rendered&&reactionView(app.actor))app.render(false);}
Hooks.on("updateCombat",(_c,change)=>{if("round" in change||"turn" in change||"active" in change)refreshReactionSheets();});
Hooks.on("deleteCombat",refreshReactionSheets);
Hooks.on("createCombatant",refreshReactionSheets);
Hooks.on("deleteCombatant",refreshReactionSheets);
