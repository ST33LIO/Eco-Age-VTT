import {colored,coloredRest} from "./eco-pools.mjs";
export const CORE = {mgt:"Might",grt:"Grit",agi:"Agility",int:"Intellect",ins:"Instinct",pre:"Presence"};
export const SECONDARY = {pcp:"Perception",att:"Attractiveness"};
export const STATS = {...CORE,...SECONDARY};
export const SAVES = {fort:["Fortitude","grt"],devices:["Devices","int"],trans:["Transformation","grt"],reflex:["Reflex","agi"],will:["Will","ins"]};
// Class Health, weapon slots, non-weapon slots and five revised level-one targets.
export const CLASSES = {
 "Eco Channeler":[4,3,3,22,20,18,24,20],"Wastelander":[6,4,2,18,24,20,22,22],
 "Operative":[2,3,4,24,20,22,18,20],"Tech Specialist":[2,2,5,24,18,22,22,20],
 "Racer/Pilot":[3,3,3,22,20,24,18,22],"Sky Pirate":[4,4,3,20,22,24,18,22],
 "Exterminator":[3,3,4,20,18,22,24,22],"Brood Warden":[5,3,3,18,20,18,24,22],
 "Precursor Monk":[4,3,4,20,22,20,18,18]
};
export const RACES = {Human:{},Ottsel:{agi:2,pre:1,mgt:-1,att:2},Babak:{mgt:2,grt:1,att:-1},"Yeti Babak":{mgt:2,grt:1,att:-1},Moncaw:{int:2,agi:1,mgt:-1,pcp:1},"Metal Head":{grt:2,ins:1,pre:-1,pcp:1},Android:{int:2,grt:1,pre:-1,pcp:1},Veyrali:{agi:2,ins:1,mgt:-1,pcp:1}};
export const FREE = {Ottsel:["Eco Lore"],Babak:["Tribal Grappling"],"Yeti Babak":["Frost Tracking"],Moncaw:["Persuasion","Mimicry"],"Metal Head":["Metal Head Lore"],Android:["Self-Diagnostics"],Veyrali:["Springbound"]};
export function canonicalRace(name) {
 const label=String(name??"").trim();
 return /^(?:veyrali|(?:(?:human|humanoid)\s+)?jackalopes?)$/i.test(label)?"Veyrali":label;
}

// Custom race bases in older sheets already include every racial adjustment.
export function veyraliUpdate(system) {
 const custom=system.race==="Custom";
 if(canonicalRace(custom?system.customRace:system.race)!=="Veyrali")return null;
 const change={};
 if(system.race!=="Veyrali")change["system.race"]="Veyrali";
 if(system.customRace)change["system.customRace"]="";
 if(custom){
  for(const [key,bonus] of Object.entries(RACES.Veyrali)){
   change["system.base."+key]=n(system.base?.[key])-bonus;
  }
 }
 return Object.keys(change).length?change:null;
}
export const GENERAL = ["Athletics","Climbing","Swimming","Running/Sprinting","Balance","Haggling","Local Lore","Cooking","Riding (Zoomer)","Basic Melee","Perception","Stealth","Persuasion","Survival","First Aid","Pistols","Intimidation","Deception","Tracking","Streetwise","Navigation","Insight"];
export const LISTS = {
 "Eco Channeler":"Morph Gun|Gunstaff|Melee (Bladed)|Melee (Blunt)|Brawling|Thrown Eco Charges|Acrobatics|Eco Lore|Athletics|Intimidation|Meditation|Precursor Lore",
 "Wastelander":"Heavy Weapons|Thrown Weapons|Melee (Blunt)|Improvised Explosives|Survival|Intimidation|Animal Handling|Endurance Running|Desert Navigation",
 "Operative":"Pistols|SMGs|Melee (Knife)|Crossbow/Silent Ranged|Stealth|Streetwise|Tactics|Deception|Lockpicking|Forgery|Disguise",
 "Tech Specialist":"Pistols|Deployable Turrets|Engineering/Electronics|Precursor Lore|Research|Medicine|Chemistry|Appraisal",
 "Racer/Pilot":"Vehicle-Mounted Guns|Pistols|Ramming Tactics|Driving|Piloting|Mechanics|Fast-Reflexes|Navigation|Showmanship",
 "Sky Pirate":"Pistols|Melee (Bladed)|Gunstaff|Crossbow/Silent Ranged|Thrown Weapons|Vehicle-Mounted Guns|Ramming Tactics|Piloting|Navigation|Climbing|Balance|Tactics|Appraisal|Haggling|Mechanics|Showmanship|Streetwise|Shiphandling",
 "Exterminator":"Sprayer|Pistols|Basic Melee|Melee (Blunt)|Crossbow/Silent Ranged|Thrown Weapons|Deployable Turrets|Pest Lore|Tracking|Perception|Stealth|Chemistry|First Aid|Engineering/Electronics|Climbing|Balance|Survival|Metal Head Lore",
 "Brood Warden":"Dark Eco Blaster|Basic Melee|Melee (Blunt)|Gunstaff|Heavy Weapons|Vehicle-Mounted Guns|Sprayer|Dark Eco Attunement|Metal Head Lore|Intimidation|Survival|Tracking|Tactics|Stealth|Deception|Disguise|Eco Lore",
 "Precursor Monk":"Acrobatics|Athletics|Balance|Eco Lore|First Aid|Medicine|Meditation|Precursor Lore|Insight|Perception|Survival|Herbalism"
};
export const n = v => Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0;
export const clamp = (v,max) => Math.min(Math.max(0,n(v)),Math.max(0,max));
export function freeSkills(s) {
 const racial=[...(FREE[canonicalRace(s.race)]??[])];
 if(s.race==="Human" && s.humanSkill) racial.push(s.humanSkill);
 const kept=racial.filter(name=>!(s.augment==="Interface Hand" && s.replaced===name));
 if(s.career==="Precursor Monk") kept.push("Martial Arts");
 return kept;
}
export function slotCost(item,s) {
 if(freeSkills(s).includes(item.name)) return 0;
 if(n(item.system.slotOverride)>=0) return n(item.system.slotOverride);
 if(s.career==="Precursor Monk" && item.system.group==="weapon") return item.name==="Precursor Staff"?2:1;
 return GENERAL.includes(item.name)||LISTS[s.career]?.split("|").includes(item.name)?1:2;
}
export function derive(s,items=[],type="character") {
 let race=RACES[canonicalRace(s.race)]??{}, cls=CLASSES[s.career]??[0,0,0], scores={};
 const armor=items.find(i=>i.id===s.armorId && i.type==="gear")?.system??{};
 for(const key of Object.keys(STATS)){
  const human=s.race==="Human" && (s.humanCore===key||s.humanSecondary===key);
  scores[key]=n(s.base?.[key])+n(race[key])+(human?1:0);
 }
 const level=Math.max(1,n(s.level));
 const hp=type==="vehicle"?Math.max(0,n(s.hullMax)):Math.max(1,n(s.hpOverride)||10+3*scores.grt+cls[0]+2*(level-1)+n(s.hpBonus));
 const ecoCap=s.career==="Eco Channeler"?14:12;
 const calculatedEco=Math.max(0,Math.min(ecoCap,5+scores.ins+scores.pre+n(s.ecoBonus))-(s.augment==="Interface Hand"&&!s.replaced?1:0));
 const eco=type==="vehicle"?0:(s.ecoOverride!=null&&s.ecoOverride>=0?n(s.ecoOverride):calculatedEco);
 const speed=Math.max(0,n(s.baseSpeed)+n(armor.speedAdjust)-(s.augment==="Reinforced Frame"&&!["Babak","Yeti Babak","Metal Head"].includes(s.race)?5:0));
 const saveTargets=Object.fromEntries(Object.keys(SAVES).map((k,i)=>[k,cls.length>3?Math.max(2,cls[i+3]+n(s.saveAdjust?.[k])-Math.floor((level-1)/2)):n(s.targets?.[k])]));
 return {scores,hp,eco,speed,defense:10+scores.agi+n(armor.armor)+n(s.defenseBonus),passive:10+scores.pcp,initiative:scores.agi+n(s.initBonus),saves:saveTargets,slots:{weapon:cls[1],skill:cls[2],flex:level-1+(s.race==="Human"?1:0)},free:freeSkills(s)};
}
export function interpret(face,total,target){if(face===1)return "Automatic failure";if(face===20)return "Automatic success • bonus effect";if(!target)return "Rolled";return total>=target?"Success":"Failure";}
export function rest(s,kind){
 if(kind==="short" && s.rests>=2)return null;
 const full=kind==="full";
 return {...(colored(s)?coloredRest(s,kind):{"system.eco.value":full?s.eco.max:clamp(s.eco.value+Math.floor(s.eco.max/2),s.eco.max)}),"system.rests":full?0:s.rests+1};
}

