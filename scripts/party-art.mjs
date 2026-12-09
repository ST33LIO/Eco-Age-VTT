const root="systems/eco-age/assets/party/";
const names={astra:"Astra",captainyuriblacktail:"CaptainYuriBlacktail",cero:"CER0",cer0:"CER0",cannix786:"Cannix",felduviing:"FelduviingHuman"};
export const felduviingArt={human:root+"FelduviingHuman.webp",dragon:root+"FelduviingMetalHead.webp"};
const key=s=>String(s??"").toLowerCase().replaceAll("ø","o").replace(/[^a-z0-9]/g,"");
export function partyTokenData(data){
 if(data.type!=="character")return null;
 const flags=data.flags?.["eco-age"];
 const file=names[key(flags?.importedName)]??names[key(data.name)];
 if(!file)return null;
 const path=root+file+".webp";
 const result={"prototypeToken.texture.src":path};
 if(file==="FelduviingHuman"&&data.system?.race==="Metal Head"){
  const old=data.system.tokenForms??{};
  result["system.tokenForms.human"]=old.human||felduviingArt.human;
  result["system.tokenForms.dragon"]=old.dragon||felduviingArt.dragon;
  result["system.tokenForms.active"]=old.active||"human";
  result["prototypeToken.texture.src"]=result["system.tokenForms."+result["system.tokenForms.active"]];
 }
 if(data.prototypeToken?.ring?.enabled)result["prototypeToken.ring.subject.texture"]=result["prototypeToken.texture.src"];
 return result;
}

export async function installPartyArt(){
 if(!game.user.isGM||(game.users.activeGM&&!game.users.activeGM.isSelf))return;
 for(const actor of game.actors){
  if(actor.getFlag("eco-age","partyPucks"))continue;
  const changes=partyTokenData(actor);
  if(!changes)continue;
  const src=changes["prototypeToken.texture.src"];
  for(const scene of game.scenes){
   const updates=scene.tokens.filter(t=>t.actorLink&&t.actorId===actor.id).map(t=>{
    const update={_id:t.id,"texture.src":src};
    if(t.ring.enabled)update["ring.subject.texture"]=src;
    return update;
   });
   if(updates.length)await scene.updateEmbeddedDocuments("Token",updates);
  }
  await actor.update({...changes,"flags.eco-age.partyPucks":1});
 }
}

