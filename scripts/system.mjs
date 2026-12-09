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
import {PersonData,ItemData,EcoActor} from "./models.mjs";
import {ask,test,generate,useItem,recover,esc,changeHealth} from "./actions.mjs";
const ROOT="systems/eco-age/";
const map=list=>Object.fromEntries(list.map(k=>[k,k]));
const busy=new Set();
function fields(root,rows,obj){return rows.map(([key,label])=>({path:root+"."+key,label,value:obj[key]}));}
const itypes={weapon:"Weapon",power:"Power",gear:"Gear",feature:"Feature",proficiency:"Proficiency"};
class EcoActorSheet extends ActorSheet {
 static get defaultOptions(){return foundry.utils.mergeObject(super.defaultOptions,{classes:["eco-age","sheet","actor"],template:ROOT+"templates/actor.hbs",width:760,height:720,tabs:[{navSelector:".ea-tabs",contentSelector:".ea-body",initial:"play"}],scrollY:[".ea-body"]});}
 async getData(options){
  const ctx=await super.getData(options),a=this.actor,s=a.system,d=s.derived;
  const stats=obj=>Object.entries(obj).map(([key,label])=>({key,label,base:s.base[key],value:d.scores[key]}));
  const saves=Object.entries(SAVES).map(([key,[label,stat]])=>({key,label,stat:stat.toUpperCase(),needed:savePreview(a,key)?.needed,usage:SAVE_USES[key],target:d.saves[key]||"Set DN",modifier:s.saveMods[key],offset:s.saveAdjust[key]}));
  const items=Array.from(a.items).sort((x,y)=>x.name.localeCompare(y.name));
  const inventory=items.filter(i=>i.type!=="proficiency").map(i=>({id:i.id,name:i.name,type:i.type,label:itypes[i.type],description:i.system.description,
   usable:i.type==="weapon"||i.type==="power"||i.type==="feature"||i.system.resource!=="none"||Boolean(i.system.damage),
   detail:[i.system.range,i.type==="gear"?"×"+i.system.quantity:"",i.system.damage,i.system.resource==="stock"?"Stock "+i.system.stock:i.system.resource==="fuel"?"Sprayer Fuel":i.system.resource==="eco"?i.system.cost+" Eco":"",i.system.limit?i.system.used+"/"+i.system.limit+" used":"",i.system.platform?(s.modes[i.system.platform]===i.id?"Equipped mode":"Switch to equip"):""].filter(Boolean).join(" · ")}));
  const training=items.filter(i=>i.type==="proficiency").map(i=>({id:i.id,name:i.name,label:i.system.group==="weapon"?"Weapon":"Non-weapon",group:i.system.group,cost:slotCost(i,s)}));
  const spent=key=>training.filter(i=>i.group===key).reduce((sum,i)=>sum+i.cost,0);
  const pool=d.slots,overspend=Math.max(0,spent("weapon")-pool.weapon)+Math.max(0,spent("skill")-pool.skill)>pool.flex;
  return {...ctx,tokenForm:formView(a),...recordView(s.record),system:s,d,vehicle:a.type==="vehicle",npc:a.type==="npc",human:s.race==="Human",veyrali:s.race==="Veyrali",android:s.race==="Android",
   raceOptions:map([...Object.keys(RACES),"Custom"]),classOptions:map(Object.keys(CLASSES)),coreOptions:CORE,secondaryOptions:SECONDARY,
   armorOptions:Object.fromEntries(items.filter(i=>i.type==="gear"&&(i.system.armor||i.system.speedAdjust)).map(i=>[i.id,i.name])),
   augments:map(["Reinforced Frame","Powered Legs","Sensor Array","Interface Hand"]),affinities:map(["Green","Yellow","Red","Blue"]),
   core:stats(CORE),secondary:stats(SECONDARY),saves,inventory,training,free:d.free.filter(name=>!training.some(i=>i.name===name)),slotText:"Weapon "+spent("weapon")+" / "+pool.weapon+" · Non-weapon "+spent("skill")+" / "+pool.skill+" · Flexible "+pool.flex,overspend,
   manualTargets:!s.career,unknownRace:s.race==="Custom",down:s.health.value===0&&d.hp>0,
   finance:fields("system.credits",[["orbs","Precursor Orbs"],["cells","Power Cells"],["gems","Skull Gems"],["rations","Rations"],["water","Water supplies"]],s.credits),
   adjustment:fields("system",[["hpBonus","Extra Health"],["hpOverride","Fixed maximum Health (0 = formula)"],["ecoBonus","Eco formula adjustment"],["ecoOverride","Fixed maximum Eco (−1 = formula)"],["defenseBonus","Defense modifier"],["initBonus","Initiative modifier"],["baseSpeed","Base speed (ft)"]],s)};
 }
 activateListeners(html){
  super.activateListeners(html);wireRecords(this,html);
  html.find("[data-ea]").on("click",async event=>{
   event.preventDefault();const el=event.currentTarget,a=this.actor,id=el.dataset.id,item=a.items.get(id),action=el.dataset.ea;
   if(action==="edit"){item?.sheet.render(true);return;}
   if(action==="books"){const p=game.packs.get("eco-age-library.books");if(p)p.render(true);else ui.notifications.info("The GM can enable Eco Age • Rules and Equipment in Manage Modules.");return;}
   if(!this.isEditable||busy.has(a.uuid))return;
   busy.add(a.uuid);
   try{
    if(action==="save"||action==="save-options")await rollSave(a,el.dataset.key,action==="save-options");
    else if(action==="form-config")await configureForms(a);
    else if(action==="form-human")await changeForm(a,"human");
    else if(action==="form-dragon")await changeForm(a,"dragon");
    else if(action==="roll")await test(a,el.dataset.key,action);
    else if(action==="training"&&item)await test(a,item.system.stat,"skill",item);
    else if(action==="free")await test(a,"ins","skill",{name:el.dataset.key});
    else if(action==="generate")await generate(a);
    else if(action==="health")await changeHealth(a);
    else if(action==="use"&&item)await useItem(a,item);
    else if(action==="period")await recover(a,el.dataset.key);
    else if(action==="initiative")await a.rollInitiative({createCombatants:true});
    else if(action==="new"){const result=await ask("Add item",'<label>Name <input name="title" required></label><label>Type <select name="type">'+Object.entries(itypes).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join("")+'</select></label>',"Create");if(result?.title?.trim()){const [doc]=await a.createEmbeddedDocuments("Item",[{name:result.title.trim(),type:result.type}]);doc.sheet.render(true);}}
    else if(action==="remove"&&item){if(await Dialog.confirm({title:"Remove item",content:"<p>Remove "+esc(item.name)+" from this actor?</p>",defaultYes:false}))await item.delete();}
   }catch(e){console.error("Eco Age",e);ui.notifications.error(e.message);}finally{busy.delete(a.uuid);}
  });
 }
}
class EcoItemSheet extends ItemSheet {
 static get defaultOptions(){return foundry.utils.mergeObject(super.defaultOptions,{classes:["eco-age","sheet","item"],template:ROOT+"templates/item.hbs",width:570,height:620,scrollY:[".ea-item-fields"]});}
 async getData(options){
  const ctx=await super.getData(options),i=this.item,s=i.system;
  return {...ctx,system:s,pro:i.type==="proficiency",gear:i.type==="gear",stats:STATS,races:map(Object.keys(RACES)),requiredRace:canonicalRace(s.requireRace),careers:map(Object.keys(CLASSES)),affinities:map(["Green","Yellow","Red","Blue"]),groups:{skill:"Non-weapon",weapon:"Weapon"},effects:{effect:"Effect or damage",healing:"Healing"},
  resources:{none:"None",stock:"Item stock / ammunition / charges",eco:"Personal Eco",fuel:"Shared Sprayer Fuel",boost:"Vehicle Boost"},shapes:{single:"Separate attack",area:"One roll against all targets"},platforms:{morph:"Morph Gun",gunstaff:"Gunstaff",sprayer:"Sprayer"},
  periods:{encounter:"Encounter",short:"Short rest",full:"Full rest",session:"Session",turn:"Turn",day:"Day"},
  numbers:fields("system",[["shots","Shots or uses per Action"],["cost","Cost per use"],["variableCost","Maximum selectable cost (0 = fixed)"],["stock","Current item stock"],["capacity","Listed capacity (0 = unspecified)"],["limit","Uses per period (0 = unlimited)"],["used","Uses spent"],["minLevel","Minimum level"]],s)};
 }
}
Hooks.once("init",()=>{
 CONFIG.Actor.documentClass=EcoActor;
 for(const type of ["character","npc","vehicle"])CONFIG.Actor.dataModels[type]=PersonData;
 for(const type of Object.keys(itypes))CONFIG.Item.dataModels[type]=ItemData;
 Actors.unregisterSheet("core",ActorSheet);Actors.registerSheet("eco-age",EcoActorSheet,{makeDefault:true,label:"Eco Age"});
 Items.unregisterSheet("core",ItemSheet);Items.registerSheet("eco-age",EcoItemSheet,{makeDefault:true,label:"Eco Age"});
 CONFIG.Combat.initiative={formula:"1d20 + @initiative",decimals:0};
});
