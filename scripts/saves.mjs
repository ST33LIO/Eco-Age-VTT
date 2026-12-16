import {SAVES,STATS,n} from "./rules.mjs";
export const SAVE_USES = {
 fort:"Poison, stun, shock or exposure",devices:"Resisting a device or technological trap",
 trans:"Corruption, mutation or forced transformation",reflex:"Dodging a blast, cave-in or sudden hazard",will:"Fear, compulsion or mental influence"
};
const modes={normal:"1d20",adv:"2d20kh1",dis:"2d20kl1"};
const escapeText=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const signed=v=>v>=0?"+"+v:String(v);
export function savePreview(actor,key,{printed=null,situation=0,mode="normal"}={}){
 const [label,stat]=SAVES[key],s=actor.system;
 const storedTarget=s.derived.saves[key];
 const target=printed??storedTarget,score=s.derived.scores[stat],saved=n(s.saveMods?.[key]);
 if(!Number.isSafeInteger(target)||target<1)return null;
 const bonus=score+saved+n(situation);
 const needed=Math.min(20,Math.max(2,target-bonus));
 const p=(21-needed)/20;
 const chance=mode==="adv"?1-(1-p)**2:mode==="dis"?p*p:p;
 return {label,key,stat,score,saved,situation:n(situation),target,source:printed===null?(s.career?"Class target":"Actor target"):"Printed save DN",bonus,needed,mode,chance:Math.round(chance*10000)/100};
}
export function resultFor(p,face){
 const outcome=face===1?"Automatic failure":face===20?"Automatic success · bonus effect":face>=p.needed?"Success":"Failure";
 return {face,total:face+p.bonus,outcome,success:face!==1&&(face===20||face>=p.needed)};
}
export function saveChoices(actor,key){
 const normal=savePreview(actor,key),sourceLabel=actor.system.career?"Class target":"Actor target";
 const form='<form class="ea-save-form"><p>'+escapeText(SAVE_USES[key])+'. The affected character rolls.</p>'+
 '<label>Difficulty source<select name="source">'+(normal?'<option value="actor">'+sourceLabel+' ('+normal.target+')</option>':'')+'<option value="printed">Effect or GM supplies the DN</option></select></label>'+
 '<label data-explicit>Effect / GM difficulty number<input type="number" min="1" step="1" name="dn" placeholder="Enter the listed DN"></label>'+
 '<label>This roll only <input type="number" name="situation" step="1" value="0"></label>'+
 '<label>Dice<select name="mode"><option value="normal">Normal</option><option value="adv">Advantage</option><option value="dis">Disadvantage</option></select></label>'+
 '<div data-preview aria-live="polite"></div></form>';
 return new Promise(resolve=>{
  const dialog=new foundry.appv1.api.Dialog({title:actor.name+" · "+SAVES[key][0]+" save",content:form,buttons:{
   go:{label:"Roll save",callback:html=>resolve(read(html))},cancel:{label:"Cancel",callback:()=>resolve(null)}
  },default:"go",render:html=>{
   const update=()=>{
    const isPrinted=html.find("[name=source]").val()==="printed";
    html.find("[data-explicit]").toggle(isPrinted);
    html.find("[name=dn]").prop("disabled",!isPrinted).prop("required",isPrinted);
    const p=read(html);
    html.find("[data-preview]").text(p?"Roll "+p.needed+"+ on the kept d20 · "+p.chance+"% success. "+STATS[p.stat]+" "+p.score+", saved modifier "+signed(p.saved)+", this roll "+signed(p.situation)+".":"Enter a positive whole-number DN to roll.");
    html.find('[data-button="go"]').prop("disabled",!p);
    dialog.setPosition({height:"auto"});
   };
   html.find("input,select").on("input change",update);update();
  },close:()=>resolve(null)});
  function read(html){
   const form=html.find("form")[0],usePrinted=form.elements.source.value==="printed",val=form.elements.dn.valueAsNumber;
   if(usePrinted&&(!Number.isSafeInteger(val)||val<1)||!form.elements.situation.validity.valid)return null;
   return savePreview(actor,key,{printed:usePrinted?val:null,situation:n(form.elements.situation.value),mode:form.elements.mode.value});
  }
  dialog.render(true);
 });
}
export async function rollSave(actor,key,options=false){
 const base=savePreview(actor,key);
 const p=options||!base?await saveChoices(actor,key):base;
 if(!p)return;
 const roll=await new foundry.dice.Roll(modes[p.mode]).evaluate();
 const result=resultFor(p,roll.total);
 const flavor='<div class="ea-save-card"><strong>'+escapeText(p.label)+' save · '+result.outcome+'</strong>'+
 '<p>Needed <b>'+p.needed+'+</b> on the die. Rolled <b>'+result.face+'</b>.</p>'+
 '<details><summary>How this save was resolved</summary><p>'+p.source+' '+p.target+'. '+STATS[p.stat]+' '+p.score+
 '. Saved modifier '+signed(p.saved)+'. This roll '+signed(p.situation)+'. Adjusted total '+result.total+'.</p></details></div>';
 return roll.toMessage({speaker:foundry.documents.ChatMessage.getSpeaker({actor,token:actor.token??undefined}),flavor,
  flags:{"eco-age":{save:{...p,...result}}}},{messageMode:game.settings.get("core","messageMode")});
}

