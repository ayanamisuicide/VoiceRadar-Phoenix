"""Offline QuickJS smoke test for the Windows plugin. Requires the Python quickjs package."""
from pathlib import Path
import quickjs
ctx = quickjs.Context()
ctx.eval("""
let profile, panel, shortcut, cleanup, calls=[], handlers={}, data={};
const phoenix={
  platform:"windows", here:()=>({userId:"1"}), gateway:new Proxy({},{get:(_,x)=>x}),
  on:(sig,fn)=>handlers[sig]=fn,onUnload:fn=>cleanup=fn,
  storage:{get:k=>data[k],set:(k,v)=>data[k]=JSON.parse(JSON.stringify(v)),delete:k=>delete data[k]},
  stores:{sql:async q=>q.includes("FROM guilds")?[{v:JSON.stringify({roles:[{id:"10",permissions:"8"}]})}]:q.includes("FROM members")?[{v:JSON.stringify({roles:[]})}]:[]},
  discord:{patch:async (path,body)=>{calls.push(path+":"+body.channel_id);return {ok:true}},get:async path=>({ok:true,json:()=>({url:"https://cdn.discordapp.com/example.jpg"})}),voice:async action=>{calls.push(action)}},
  sleep:ms=>ms===150?Promise.resolve():new Promise(()=>{}),
  ui:{
    addProfileTab:o=>{profile=o.render;return Object.assign(()=>{},{update:()=>{}})},
    addUserPanel:()=>Object.assign(()=>{},{update:()=>{}}),
    addShortcut:o=>{shortcut=o.run;return ()=>{}},
    showFloatingPanel:o=>{panel=o;return {update:v=>Object.assign(panel,v),close:()=>panel=null}},
    notify:()=>()=>{}
  }
};
function button(label){
 const btn=panel.sections.flatMap(s=>s.buttons||[]).find(b=>b.label===label);
 if(!btn) throw Error(label);
 btn.onPress();
}
function expect(text){
 if(!JSON.stringify(panel).includes(text))throw Error(text+" missing");
}
""")
def run(js):
    ctx.eval(js)
    for _ in range(100):
        if not ctx.execute_pending_job():
            break
    else:
        raise AssertionError("pending callbacks")
run(Path(__file__).with_name("VoiceRadar.js").read_text(encoding="utf-8"))
run("""
handlers.guildCreate({id:"10",name:"Офис",channels:[{id:"20",name:"Зал",type:2,user_limit:3}],
  voice_states:[{user_id:"1",channel_id:"20",self_mute:false},{user_id:"2",channel_id:"20",member:{nick:"Саша"}}]});
handlers.presenceUpdate({user:{id:"2"},status:"online",client_status:{desktop:"online"}});
shortcut();
""")
run('expect("Саша");expect("ПК");button("Сервис")')
run('panel.sections.find(s=>s.title==="Кнопки управления моим звонком").onToggle(true);button("Со мной")')
run('expect("Мой звонок");button("Выкл. микрофон")')
run('if(calls.join()!=="toggleMute") throw Error("wrong command"); handlers.voiceStateUpdate({user_id:"1",channel_id:"20",self_mute:true})')
run('expect("Вкл. микрофон");button("Недавние")')
run('handlers.voiceStateUpdate({user_id:"2",guild_id:"10",channel_id:"20",self_stream:true})')
run('profile({userId:"2"}).find(o=>o.label==="Кадр эфира").onPress()')
run('if(!profile({userId:"2"})[0].images.length)throw Error("preview");button("История")')
run('expect("О собеседнике");button("Сервис")')
run('panel.sections.find(s=>s.title==="Модерация на эту сессию").onToggle(true);handlers.voiceStateUpdate({user_id:"2",guild_id:"10",channel_id:"30"});button("В голосе")')
run('button("Ко мне")')
run('button("Подтвердить действие")')
run('if(calls[1]!=="/guilds/10/members/2:20") throw Error("moderation");cleanup();if(!data.radar_1.people["2"])throw Error("storage")')
print("QuickJS smoke OK")
