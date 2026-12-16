import {STATS,SAVES,derive,clamp,veyraliUpdate} from "./rules.mjs";
import {ECO_COLORS,colored,totalPools} from "./eco-pools.mjs";
import {partyTokenData} from "./party-art.mjs";
const F=foundry.data.fields;
const str=(initial="")=>new F.StringField({required:true,nullable:false,initial});
const num=(initial=0,min)=>new F.NumberField({required:true,nullable:false,integer:true,initial,...(min===undefined?{}:{min})});
const obj=fields=>new F.SchemaField(fields);
const pool=()=>obj({value:num(0,0),max:num(0,0)});
const numbers=keys=>obj(Object.fromEntries(keys.map(k=>[k,num()])));
// V14: prepare transient data in the system model's documented post-effect lifecycle.
// The existing Eco Age formulas and resource clamping are unchanged.
function prepareEcoDerived(actor,s=actor.system){
 const d=derive(s,Array.from(actor.items),actor.type);
 s.derived=d;s.health.max=d.hp;s.eco.max=d.eco;
 s.health.value=clamp(s.health.value,d.hp);
 if(colored(s)){for(const c of ECO_COLORS)s.ecoPools[c].value=clamp(s.ecoPools[c].value,s.ecoPools[c].max);const total=totalPools(s);s.eco.value=total.value;s.eco.max=total.max;d.eco=total.max;}else s.eco.value=clamp(s.eco.value,d.eco);
 return d;
}
// Last-resort recovery for an actor opened before its derived data has been
// prepared. Never fabricate a save DN, defense or trait score.
export function ensureEcoDerived(actor){
 const s=actor?.system,d=s?.derived;
 if(d?.saves&&d?.scores&&d?.slots&&Array.isArray(d?.free))return d;
 if(!s?.base||!s?.health||!s?.eco||!actor?.items)throw new Error("Eco Age: actor system data is not initialized ("+(actor?.type??"unknown")+"/"+(s?.constructor?.name??"unknown")+").");
 return prepareEcoDerived(actor,s);
}
export class PersonData extends foundry.abstract.TypeDataModel {
 static defineSchema(){return {
  // Derived values are calculated locally and excluded from database serialization.
  derived:new F.ObjectField({required:true,nullable:false,initial:()=>({}),persisted:false}),
  tokenForms:obj({active:str(),human:str(),dragon:str(),until:num(0)}),race:str(),career:str(),customRace:str(),level:num(1,1),humanCore:str(),humanSecondary:str(),humanSkill:str(),
  base:numbers(Object.keys(STATS)),targets:numbers(Object.keys(SAVES)),health:pool(),eco:pool(),ecoPoolsEnabled:new F.BooleanField({initial:false}),ecoPools:obj(Object.fromEntries(ECO_COLORS.map(c=>[c,pool()]))),
  saveAdjust:numbers(Object.keys(SAVES)),saveMods:numbers(Object.keys(SAVES)),record:new F.ObjectField(),ecoOverride:num(-1,-1),
  hpBonus:num(),ecoBonus:num(),hpOverride:num(0,0),defenseBonus:num(),initBonus:num(),baseSpeed:num(30,0),armorId:str(),
  rests:num(0,0),boost:num(0,0),fuel:num(0,0),tempHp:num(0,0),credits:numbers(["orbs","cells","gems","rations","water"]),
  modes:obj({morph:str(),gunstaff:str(),sprayer:str()}),
  hullMax:num(0,0),faction:str(),reputation:str(),callsign:str(),affinity:str(),augment:str(),replaced:str(),guise:str(),notes:str(),conditions:str(),resistances:str(),vehicleRole:str()
 };}
 prepareDerivedData(){
  super.prepareDerivedData();
  if(this.parent?.items)prepareEcoDerived(this.parent,this);
 }
}
export class ItemData extends foundry.abstract.TypeDataModel {
 static defineSchema(){return {description:str(),source:str(),price:str(),group:str("skill"),slotOverride:num(-1,-1),
  stat:str("agi"),proficiency:str(),damage:str(),range:str(),shots:num(1,1),resource:str("none"),cost:num(0,0),
  attackTotal:new F.NumberField({nullable:true,initial:null,integer:true}),trainingBonus:num(3),recordedAttack:str(),recordedCost:str(),
  stock:num(0,0),capacity:num(0,0),ammoItemId:str(),quantity:num(1,0),armor:num(),speedAdjust:num(),mechanic:str(),color:str(),check:new F.BooleanField({initial:true}),
  shape:str("single"),timing:str("Action"),platform:str(),requireRace:str(),requireClass:str(),requireAffinity:str(),minLevel:num(1,1),period:str(),limit:num(0,0),used:num(0,0),variableCost:num(0,0)};}
}
export class EcoActor extends foundry.documents.Actor {
 prepareDerivedData(){
  super.prepareDerivedData();
  // PersonData has already prepared the values in the normal V14 lifecycle.
  ensureEcoDerived(this);
 }
 getRollData(){const d=ensureEcoDerived(this);return {...super.getRollData(),initiative:d.initiative,...d.scores};}
 async _preCreate(data,options,user){
  if(await super._preCreate(data,options,user)===false)return false;
  const renamed=veyraliUpdate(this.system);
  if(renamed)this.updateSource(renamed);
  const d=derive(this.system,Array.from(this.items),this.type),change={};
  if(data.system?.health?.value==null)change["system.health.value"]=d.hp;
  if(data.system?.eco?.value==null)change["system.eco.value"]=d.eco;
  if(!data.prototypeToken){change["prototypeToken.actorLink"]=this.type==="character";change["prototypeToken.bar1.attribute"]="health";if(this.type!=="vehicle")change["prototypeToken.bar2.attribute"]="eco";}
  const tokenArt=partyTokenData(this);
  if(tokenArt&&!this.getFlag("eco-age","partyPucks"))Object.assign(change,tokenArt,{"flags.eco-age.partyPucks":1});
  this.updateSource(change);
 }
 async _preUpdate(delta,options,user){
  if(await super._preUpdate(delta,options,user)===false)return false;
  if(!delta.system)return;
  const next=foundry.utils.mergeObject(this.system.toObject(),delta.system,{inplace:false});
  if(Object.hasOwn(delta.system,"race")||Object.hasOwn(delta.system,"customRace")){
   const renamed=veyraliUpdate(next);
   if(renamed){
    for(const [path,value] of Object.entries(renamed)){
     foundry.utils.setProperty(delta,path,value);
     foundry.utils.setProperty(next,path.slice(7),value);
    }
   }
  }
  if(next.race==="Android"&&next.augment){next.augment="";next.replaced="";foundry.utils.setProperty(delta,"system.augment","");foundry.utils.setProperty(delta,"system.replaced","");}
  if(next.tokenForms.active==="human" && next.health.value===0){
   foundry.utils.setProperty(delta,"system.tokenForms.active","dragon");
   foundry.utils.setProperty(delta,"system.tokenForms.until",0);
  }
  const d=derive(next,Array.from(this.items),this.type);
  if(colored(next)){
   for(const c of ECO_COLORS){const p=next.ecoPools[c];if(Object.hasOwn(delta.system?.ecoPools??{},c))foundry.utils.setProperty(delta,"system.ecoPools."+c+".value",clamp(p.value,p.max));}
   // Aggregate Eco is display-only once split. Do not persist it as a spendable pool.
   if(delta.system.eco)delete delta.system.eco;
  }
  for(const [key,max] of (colored(next)?[["health",d.hp]]:[["health",d.hp],["eco",d.eco]])){
   const old=this.system[key];
   const explicit=Object.hasOwn(delta.system?.[key]??{},"value");
   if(explicit||max!==old.max){
    const v=explicit?next[key].value:(old.value===old.max?max:old.value);
    foundry.utils.setProperty(delta,"system."+key+".value",clamp(v,max));
   }
  }
 }
}

