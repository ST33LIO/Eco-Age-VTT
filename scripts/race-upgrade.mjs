import {RACES,veyraliUpdate} from "./rules.mjs";

const pendingFlag="pendingVeyraliUpdate";

export async function upgradeVeyrali() {
 if(!game.user.isGM||(game.users.activeGM && !game.users.activeGM.isSelf))return;
 const tokenUpdates=[];
 // Unlinked tokens can override individual scores while inheriting their race.
 // Capture their intended values before the world actor changes its stored bases.
 for(const scene of game.scenes){
  for(const token of scene.tokens){
   if(token.actorLink||!token.delta||!token.baseActor)continue;
   const pending=token.getFlag("eco-age",pendingFlag);
   if(pending){tokenUpdates.push({token,desired:pending});continue;}
   const overrides=token.delta.toObject().system;
   if(!overrides||!(overrides.race||overrides.customRace||overrides.base))continue;
   const actor=token.actor;
   if(!actor)continue;
   const source=actor.system.toObject(),renamed=veyraliUpdate(source);
   if(!renamed&&!veyraliUpdate(token.baseActor.system))continue;
   const desired={system:{race:source.race,customRace:source.customRace,base:{}}};
   for(const key of Object.keys(RACES.Veyrali))desired.system.base[key]=source.base[key];
   for(const [path,value] of Object.entries(renamed??{}))foundry.utils.setProperty(desired,path,value);
   // Retain the intended token values across a GM disconnect during the upgrade.
   await token.setFlag("eco-age",pendingFlag,desired);
   tokenUpdates.push({token,desired});
  }
 }
 for(const actor of game.actors){
  const update=veyraliUpdate(actor.system.toObject());
  if(update)await actor.update(update);
 }
 for(const {token,desired} of tokenUpdates){
  const actor=token.actor;
  const source=actor.toObject();
  const changes=Object.fromEntries(Object.entries(foundry.utils.flattenObject(desired)).filter(([path,value])=>
   foundry.utils.getProperty(source,path)!==value));
  if(Object.keys(changes).length)await actor.update(changes);
  await token.unsetFlag("eco-age",pendingFlag);
 }
}

Hooks.once("ready",()=>upgradeVeyrali().catch(error=>{
 console.error("Eco Age | Veyrali character update",error);
 ui.notifications.error("The Veyrali character update could not finish. Reopen the world as GM to retry.");
}));
