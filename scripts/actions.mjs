import {STATS,SAVES,interpret,n,rest,clamp,canonicalRace} from "./rules.mjs";
import {changeForm,endingGuise} from "./forms.mjs";
export const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const options=(entries,selected)=>Object.entries(entries).map(([k,v])=>'<option value="'+esc(k)+'" '+(k===selected?'selected':'')+'>'+esc(v)+'</option>').join("");
const field=(name,caption,input)=>'<label class="ea-question">'+caption+' '+input.replace("FIELD",name)+'</label>';
const number=(name,title,value,min="",max="")=>field(name,title,'<input name="FIELD" type="number" step="1" min="'+min+'" max="'+max+'" value="'+value+'">');
const select=(name,title,opts,value)=>field(name,title,'<select name="FIELD">'+options(opts,value)+'</select>');
export function ask(title,body,label="Roll"){
 return new Promise(resolve=>new Dialog({title,content:'<form class="ea-prompt">'+body+'</form>',buttons:{
 ok:{icon:'<i class="fas fa-check"></i>',label,callback:html=>{const form=html.find("form")[0];if(!form.reportValidity())return resolve(null);resolve(Object.fromEntries(new FormData(form)));}},
 cancel:{label:"Cancel",callback:()=>resolve(null)}},default:"ok",close:()=>resolve(null)}).render(true));
}
function speaker(a){return ChatMessage.getSpeaker({actor:a,token:a.token??undefined});}
async function message(a,title,body){
 const data={speaker:speaker(a),content:'<section class="ea-chat"><h3>'+esc(title)+'</h3><p>'+esc(body)+'</p></section>'};
 ChatMessage.applyRollMode(data,game.settings.get("core","rollMode"));return ChatMessage.create(data);
}
async function sendRoll(a,roll,flavor){return roll.toMessage({speaker:speaker(a),flavor},{rollMode:game.settings.get("core","rollMode")});}
function die(mode){return mode==="adv"?"2d20kh1":mode==="dis"?"2d20kl1":"1d20";}
const rollMode=()=>select("mode","Dice",{normal:"Normal",adv:"Advantage",dis:"Disadvantage"},"normal");
function trained(a,name){return Boolean(name&&(a.system.derived.free.includes(name)||a.items.some(i=>i.type==="proficiency"&&i.name===name)));}
async function d20(a,title,stat,bonus,mode,targets,skill,fixed=null){
 const training=skill===true?3:n(skill);
 const r=fixed===null?await new Roll(die(mode)+" + @score + @training + @modifier",{score:a.system.derived.scores[stat]??0,training,modifier:n(bonus)}).evaluate():await new Roll(die(mode)+" + @listed + @modifier",{listed:fixed,modifier:n(bonus)}).evaluate();
 const face=r.dice[0].results.find(v=>v.active!==false)?.result;
 const results=(targets.length?targets:[["",0]]).map(([name,dn])=>(name?esc(name)+" · ":"")+(dn?"Target "+n(dn)+" · ":"")+interpret(face,r.total,dn));
 await sendRoll(a,r,'<strong>'+esc(title)+'</strong> · '+(fixed===null?esc(STATS[stat]):"Recorded attack "+String(fixed))+(training&&fixed===null?' · trained '+(training>=0?'+':'')+training:'')+'<br>'+results.join("<br>"));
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
 const dice=await Promise.all(Array.from({length:6},()=>new Roll("4d6kh3").evaluate()));
 const stats=Object.keys(STATS).slice(0,6);
 let selected=stats.map((_,i)=>String(i));
 const vals=Object.fromEntries(dice.map((r,i)=>[String(i),"Roll "+(i+1)+" · "+r.total+" ("+r.dice[0].results.map(d=>d.result).join(", ")+")"]));
 while(true){
  const result=await ask("Assign six core scores","<p>Choose each roll once. Applying replaces the six base scores before racial adjustments.</p>"+stats.map((s,i)=>select(s,STATS[s],vals,selected[i])).join(""),"Assign scores");
  if(!result)return;selected=stats.map(s=>result[s]);if(new Set(selected).size===6)break;
  ui.notifications.warn("Use each roll once. Your dice have been kept.");
 }
 const update=Object.fromEntries(stats.map((s,i)=>["system.base."+s,dice[n(selected[i])].total]));
 await a.update(update);
 return message(a,"Core scores assigned",stats.map((s,i)=>STATS[s]+" "+dice[n(selected[i])].total).join(" · "));
}
export async function useItem(a,item){
 const s=item.system;
 if(s.requireRace&&canonicalRace(a.system.race)!==canonicalRace(s.requireRace)||s.requireClass&&a.system.career!==s.requireClass||s.requireAffinity&&a.system.affinity!==s.requireAffinity||a.system.level<s.minLevel) return ui.notifications.warn("This actor does not meet the listed prerequisites.");
 if(item.type==="power"&&item.name==="Human Guise"&&s.requireRace==="Metal Head"){
  if(a.system.tokenForms.active==="human")return ui.notifications.info("Human Guise is already active.");
  if(await changeForm(a,"human"))return message(a,"Human Guise","Assumed the fixed human identity for 2 Eco.");
  return;
 }
 const limit=s.mechanic==="guardian"&&a.system.level>=6?Math.max(2,s.limit):s.limit;
 if(limit&&s.used>=limit)return ui.notifications.warn("This ability has used its allowance for this "+s.period+".");
 if(s.mechanic==="staff"&&!trained(a,"Precursor Staff"))return ui.notifications.warn("Add the Precursor Staff proficiency to use this relic ability.");
 if(s.platform && a.system.modes[s.platform]!==item.id){
  const swap=await ask("Switch equipped mode","<p>Equip "+esc(item.name)+" for one full Action. You can fire on a later Action.</p>","Switch mode");
  if(swap){await a.update({["system.modes."+s.platform]:item.id});await message(a,"Mode switched",item.name+" · one full Action.");}
  return;
 }
 const multi=s.shots>1,attacks=s.check;
 const ownTraining=trained(a,s.proficiency);
 const fixed=s.attackTotal??null;
 const extra=attacks?(fixed!==null?"<p>Recorded attack: d20 "+(fixed>=0?"+ ":"− ")+Math.abs(fixed)+"</p>":select("stat","Roll with",/mgt\s*\/\s*agi/i.test(s.recordedAttack)?{mgt:"Might",agi:"Agility"}:STATS,s.stat)+field("training","Apply one +3 proficiency bonus",'<input type="checkbox" name="FIELD" '+(ownTraining?'checked':'')+'>'))+number("bonus","Situational modifier",0)+rollMode():"";
 const ts=Array.from(game.user.targets).filter(t=>t.actor);
 const chooseTarget=attacks&&!ts.length?number("target","Defense or DN (optional)","",1):"";
 const short=esc(s.range||s.timing),costLabel=s.resource==="none"?"":' · '+esc(s.cost)+' '+esc(s.resource)+' per use';
 const light=s.mechanic==="light"?select("light","Choose effect",{heal:"Heal allies within 15 ft",shield:"+5 Defense for one round",fly:"Fly for the duration"},"heal"):"";
 const brace=s.mechanic==="vulcanCannon"?field("braced","Braced or flying straight",'<input type="checkbox" name="FIELD">'):"";
 const form=await ask(item.name,'<p>'+short+costLabel+'</p>'+(s.description?'<p>'+esc(s.description)+'</p>':'')+light+brace+(multi?number("shots","Shots this Action",1,1,s.shots):"")+(s.variableCost?number("cost","Charge expenditure",s.cost,s.cost,s.variableCost):"")+extra+chooseTarget+(ts.length>1&&multi?select("spread","Target allocation",{cycle:"Alternate through targeted tokens",first:"All shots at first target"},"cycle"):""),"Use");
 if(!form)return;
 const shots=Math.max(1,Math.min(s.shots,n(form.shots)||1)),cost=shots*(s.variableCost?Math.max(s.cost,Math.min(s.variableCost,n(form.cost))):s.cost);
 let formula=s.damage;
 if(s.mechanic==="trainedStrikes"&&a.system.level>=9)formula="1d10";
 if(s.mechanic==="restoringPalm"&&a.system.level>=3)formula="2d6 + "+Math.max(0,a.system.derived.scores.ins);
 if(form.light==="heal")formula="2d6";
 if(formula&&!Roll.validate(formula))return ui.notifications.error("Edit the item's damage or effect formula before rolling.");
 const resource=s.resource,actorKey={eco:"eco.value",fuel:"fuel",boost:"boost"}[resource];
 const available=actorKey?foundry.utils.getProperty(a.system,actorKey):s.stock;
 if(resource!=="none"&&available<cost)return ui.notifications.warn("Insufficient "+resource+" for this use.");
 const itemUpdate={};if(limit)itemUpdate["system.used"]=s.used+1;
 if(resource!=="none"&&!actorKey&&cost)itemUpdate["system.stock"]=available-cost;
 const updates=[];
 if(Object.keys(itemUpdate).length)updates.push({_id:item.id,...itemUpdate});
 if(s.mechanic==="superNova"){
  const dark=a.items.filter(i=>i.id!==item.id&&i.system.platform==="morph"&&i.system.color==="Dark"&&i.system.stock>0);
  if(!dark.length)return ui.notifications.warn("The Morph Gun needs Dark charges for Super Nova.");
  updates.push(...dark.map(i=>({_id:i.id,"system.stock":0})));
 }
 if(updates.length)await a.updateEmbeddedDocuments("Item",updates);
 const actorChanges=actorKey&&cost?{["system."+actorKey]:available-cost}:{};
 if(item.name==="Apex Adaptation"&&s.requireClass==="Brood Warden"&&a.system.tokenForms.active==="human")Object.assign(actorChanges,endingGuise());
 if(Object.keys(actorChanges).length)await a.update(actorChanges);
 for(let i=0;i<shots;i++){
  const label=item.name+(multi?" · "+(i+1)+"/"+shots:"");
  if(attacks){
   const chosen=s.shape==="area"?ts:ts.length?[ts[form.spread==="first"?0:i%ts.length]]:[];
   const adjustment=s.mechanic==="vulcanCannon"&&i===2&&!form.braced?-2:0;
   await d20(a,label,form.stat,n(form.bonus)+adjustment,form.mode,chosen.length?chosen.map(t=>[t.name,t.actor.system.derived.defense]):[["",n(form.target)]],form.training==="on",fixed);
  }
  if(formula)await sendRoll(a,await new Roll(formula,a.getRollData()).evaluate(),'<strong>'+esc(label)+'</strong> · '+(s.group==="healing"||form.light==="heal"?"Healing":"Effect")+(attacks?" (apply on hit)":""));
  if(!attacks&&!formula)await message(a,label,form.light==="shield"?"+5 Defense for one round.":form.light==="fly"?"Flight for the duration.":s.description||s.timing);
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
 if(!await ask(names[kind],"<p>"+(full?"Restore all Eco and renew short-rest allowances.":short?"Recover half maximum Eco, rounded down.":"Refresh limited uses for this period.")+"</p>","Apply"))return;
 const periods={short:["short"],full:["short","full"],encounter:["encounter","turn"],session:["session"],turn:["turn"],day:["day"]}[kind];
 const updates=a.items.filter(i=>i.system.used&&periods.includes(i.system.period)).map(i=>({_id:i.id,"system.used":0}));
 if(updates.length)await a.updateEmbeddedDocuments("Item",updates);
 if(change)await a.update(change);
 return message(a,names[kind],change?"Eco "+a.system.eco.value+" / "+a.system.eco.max:"Limited uses refreshed.");
}

