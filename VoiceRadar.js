// @description VoiceRadar • Недавние собеседники, избранное и журнал голосовых каналов. Alt+2
// @author VoiceRadar for Sunbird
// @platform windows
// @permissions gateway gateway-send discord-read discord-write http
// @license GPL-3.0-or-later
"use strict";
(() => {
  const p = phoenix, ui = p.ui;
  const states = new Map(), channels = new Map(), guilds = new Map(), active = new Map();
  // Extend only the client's own bulk subscription requests for this account.
  const subscribed=new Map(),excludedGuilds=new Set();
  let stopSubscriptions,bulkSeen=0,addedGuilds=0;
  function extendSubscriptions(frame){
    const entries=frame?.subscriptions;
    if(!db || !me || stopped || db.disableBackground || !entries || typeof entries!=="object" ||
       Array.isArray(entries) || p.here?.()?.userId!==me)return;
    const now=Date.now(),known=Object.keys(entries);
    if(!known.length || known.some(id=>!valid(id)))return;
    bulkSeen++;
    for(const [id,t] of subscribed)if(now<t || now-t>=900000)subscribed.delete(id);
    for(const id of known)if(entries[id]?.threads===true)subscribed.set(id,now);
    const wanted=new Set(),limit=Math.min(200,Math.max(10,Number(db.watchLimit)||100));
    function add(id){if(valid(id)&&!excludedGuilds.has(id)&&wanted.size<limit)wanted.add(id)}
    for(const id of [following?.id,db.focus,...Object.keys(db.people)]){
      add(states.get(id)?.guild);
      add(voiceRooms.get(db.people[id]?.channel)?.guild);
      for(const g of memberships.get(id)?.keys()||[])add(g);
    }
    for(const room of voiceRooms.values()){add(room.guild);if(wanted.size===limit)break}
    for(const id of guilds.keys()){add(id);if(wanted.size===limit)break}
    const more={};
    let count=0;
    for(const id of wanted){
      if(Object.hasOwn(entries,id)||subscribed.has(id))continue;
      more[id]={threads:true,activities:true,typing:true};
      if(++count===10)break;
    }
    if(!count)return;
    const result={...frame,subscriptions:{...entries,...more}};
    if(JSON.stringify(result).length>14000)return;
    for(const id of Object.keys(more))subscribed.set(id,now);
    addedGuilds+=count;
    return result;
  }
  let cacheStatus="не загружен";
  let lastVoice=0, cacheRequest=0;
  const stats={single:0,batch:0,passive:0,initial:0,guild:0};
  function countVoice(kind) {
    stats[kind]++;
    received++;
    lastVoice=Date.now();
  }
  const hooks = [], errors = new Set();
  let me = "", db, stopped = false, pending = false;
  let tab = 0, search = "", onlyVoice = false, selected = "", confirm = false;
  let roomPreview=null,travel=false;
  const past=[],future=[];
  function pageState(){return {tab,search,onlyVoice,selected,webProfile,roomPreview,focusChannel}}
  function navigate(from,to){
    if(!from.length||plan||confirm)return;
    const dest=from.pop();
    if((dest.selected&&!db.people[dest.selected]))return;
    travel=true;to.push(pageState());selectTab(dest.tab);
    ({search,onlyVoice,selected,webProfile,roomPreview,focusChannel}=dest);
  }
  let permissionProbe=null;
  function roomAccess(target){
    const now=Date.now();
    if(permissionProbe?.guild===target.guild && now<permissionProbe.until)return permissionProbe;
    const probe=permissionProbe={guild:target.guild,until:now+15000,pending:true};
    bounded(rights(target.guild,me)).then(fn=>{probe.allowed=fn},()=>{}).finally(()=>{
      probe.pending=false;
      if(permissionProbe===probe&&roomPreview?.guild===probe.guild)redraw();
    });
    return probe;
  }
  function blockReason(t,probe){
    if(sameRoom(me,t))return "here";
    if(probe.pending)return "pending";
    if(probe.allowed&&!probe.allowed(t.channel,CONNECT))return "denied";
    const limit=capacities.get(t.channel);
    return limit&&occupied(t.channel)>=limit?"full":"";
  }
  let focusChannel="", eventFilter="all";
  let received = 0, generation = 0;
  const blank = () => ({people:{},log:[],details:true,byVisit:true,lookupSite:"https://discord-sensor.com/members/{id}"});
  const valid = x => typeof x === "string" && /^\d{1,22}$/.test(x);
  const two = n => String(n).padStart(2, "0");
  function stamp(t) {
    const d = new Date(t);
    return two(d.getDate())+"."+two(d.getMonth()+1)+" "+two(d.getHours())+":"+two(d.getMinutes())+":"+two(d.getSeconds());
  }
  function duration(ms) {
    const n = Math.floor(ms/1000);
    return Math.floor(n/3600)+":"+two(Math.floor(n/60)%60)+":"+two(n%60);
  }
  function location(s) {
    const g = guilds.get(s.guild) || s.guild;
    return (g ? g+" / " : "") + (channels.get(s.channel) || s.channel);
  }
  // The v1 summary stays readable by the previous plugin. Extended data
  // is stored separately so a single update never rewrites every journal.
  const journals = new Map(), changed = new Set(), streams = new Map();
  const names = new Map(), dismissed = new Set();
  let dirty = false, readOnly = false, menu, removeId = "", pinnedOnly = false;
  const journalKey = id => "history_"+me+"_"+id;
  function history(id) {
    if (!journals.has(id)) {
      let entries;
      try { entries = p.storage.get(journalKey(id)); }
      catch { readOnly=true; errors.add("Ошибка чтения журнала. Запись отключена"); }
      journals.set(id, Array.isArray(entries) ? entries : db.log.filter(e=>e.id===id));
    }
    return journals.get(id);
  }
  function save() {
    if (!db || !me || readOnly) return;
    try {
      for (const id of changed) {
        if (db.people[id]) p.storage.set(journalKey(id),history(id));
        else p.storage.delete(journalKey(id));
      }
      changed.clear();
      // Keep only the Discord hash, scoped to existing contacts and account.
      for(const [id,person] of Object.entries(db.people)){
        if(!avatars.has(id))continue;
        const hash=avatars.get(id)?.split('/').pop()?.split('.')[0];
        if(hash)person.avatarHash=hash;
        else delete person.avatarHash;
      }
      p.storage.set("radar_"+me,db);
      dirty = false;
      errors.delete("Не удалось сохранить данные");
    } catch { dirty=true; errors.add("Не удалось сохранить данные"); }
  }
  function eventDetail(e) {
    const extra=e.snapshot;
    if(!extra) return e.text;
    return [e.text,extra.device,extra.count+" чел. · "+extra.names.join(", ")+(extra.count>extra.names.length?" …":"")].filter(Boolean).join("\n");
  }
  let snapshotCache;
  function eventSnapshot(id,channel) {
    if(!snapshotCache) {
      snapshotCache=new Map();
      for(const [peer,s] of states) {
        if(!snapshotCache.has(s.channel)) snapshotCache.set(s.channel,{count:0,names:[],ids:[]});
        const group=snapshotCache.get(s.channel);
        group.count++;
        if(group.names.length<48){
          group.names.push((peer===me?"Вы":displayName(peer)).slice(0,32));
          group.ids.push(peer);
        }
      }
    }
    const device=db.showStatus===false?"":presence.get(id)?.devices?.join(" · ");
    return {...(snapshotCache.get(channel)||{count:0,names:[]}),device};
  }
  // Only a change of our own channel can produce a shared move.
  function log(id,text,time,kind="meeting",metadata={}) {
    const entry = {id,text,time,kind,name:db.people[id].name,visit:visits.get(id),...metadata};
    if(recordOwn && before.has(me) && entry.visit && !uncertain.has(me)){
      const from=before.get(me)?.channel,to=states.get(me)?.channel;
      if(from!==to && ((kind==="meeting" && to===entry.visit.channel)||(kind==="end" && from===entry.visit.channel)))
        entry.ownChannel=entry.visit.channel;
    }
    if(db.details && kind!=="gap" && entry.visit?.channel) entry.snapshot=eventSnapshot(id,entry.visit.channel);
    for (const list of [history(id), db.log]) {
      list.unshift(entry);
      if (list.length>200) list.length=200;
    }
    changed.add(id);
    dirty=true;
  }
  function forget(id,explicit=false) {
    observedLeaves.delete(id);
    if(explicit && popId===id)popId="";
    if(explicit && (autoMove?.target===id || plan?.target===id)) resetMoves();
    visits.delete(id);meetingVisit.delete(id);
    marks.delete(id);
    uncertain.delete(id);
    if (selected===id) {selected=removeId="";}
    if(db.focus===id) setFocus("");
    delete db.people[id];
    if(lastProfile===id) refreshProfile(id);
    active.delete(id); streams.delete(id); journals.delete(id);
    changed.add(id);
    if (explicit) {
      db.log=db.log.filter(e=>e.id!==id);
      dismissed.add(id);
    }
    dirty=true;
  }
  function setRecentLimit(value){
    const limit=Number(value);
    if(!db || readOnly || !Number.isInteger(limit) || limit<5 || limit>200)return;
    delete db.legacyCapacity;
    db.limit=limit;
    trim();save();resetResults();
  }
  function canEvict(id) {
    const r=db.people[id];
    return !r.manual && !r.pin && !r.bell && id!==db.focus && id!==autoMove?.target && !active.has(id);
  }
  function trim() {
    const ids=Object.keys(db.people);
    const limit=db.legacyCapacity || db.limit || 15;
    if(ids.length<=limit)return;
    const others=ids.filter(canEvict).sort((a,b)=>(db.people[b].last||0)-(db.people[a].last||0));
    const protectedCount=ids.length-others.length;
    for (const id of others.slice(Math.max(0,limit-protectedCount))) forget(id);
  }
  function finish(id,now) {
    const elapsed=Math.max(0,now-active.get(id));
    const r=db.people[id];
    active.delete(id);
    r.total+=elapsed;
    r.last=now;
    log(id,"Вместе "+duration(elapsed)+" · "+r.place,now,"end",{elapsed,visit:meetingVisit.get(id)});
    meetingVisit.delete(id);
  }
  function notify(title,body,extra={}) {
    const at=Date.now(),last=notifications[0];
    const merge=last && at>=last.at && at-last.at<4000 && extra.onPress && last.open && last.title===title && last.body===body;
    if(merge)notifications.shift();
    webNotice={title,body,avatar:extra.image,at,key:++noticeSerial,count:merge?last.count+1:1,open:extra.onPress?{onPress:extra.onPress}:undefined};
    notifications.unshift(webNotice);notifications.length=Math.min(30,notifications.length);
    try { if(!desk?.ready)ui.notify({title,body,durationMs:6000,...extra}); }
    catch { errors.add("Уведомления недоступны"); }
  }
  const pendingJoins=new Map(),joinBatch=new Map();
  let joinedIds=[],joinedSerial=0,batchTimer=null;
  function notifyOne(id,prev,next,text){
    const r=db.people[id];
    if(desk) signal(!next?2:prev?4:1);
    const image=next?.avatar || prev?.avatar;
    notify(r.name,text,{
      ...(image?{image,imageShape:"circle"}:{}),
      onPress:guard(()=>{
        if(!db?.people[id]) return;
        selectTab(0);openHistory(id);
        showRadar();
      })
    });
    if(desk?.bridge && next && valid(next.guild) && !sameRoom(me,next))webNotice.join=button("Войти",()=>{
      if(sameStay(id,next))void voiceOrder(id,next,"join");
      else reportVoice("Участник уже сменил канал");
    });
    if(next && ui.openUrl && valid(next.guild))webNotice.channel=button("Открыть канал",()=>{
      if(sameRoom(id,next))openChannel(next);
      else notify("VoiceRadar","Участник уже сменил канал");
    });
  }
  function canAnnounce(id,s){
    return db?.alerts!==false && db?.people[id]?.bell && sameStay(id,s) && !sameRoom(me,s);
  }
  async function scheduleJoin(id,prev,next,text){
    const token={},epoch=generation;
    pendingJoins.set(id,token);joinBatch.delete(id);
    await p.sleep(2500);
    if(stopped||epoch!==generation||pendingJoins.get(id)!==token)return;
    pendingJoins.delete(id);
    if(!canAnnounce(id,next))return;
    joinBatch.set(id,{prev,next,text});
    if(batchTimer)return;
    batchTimer=token;
    await p.sleep(1200);
    if(stopped||epoch!==generation||batchTimer!==token)return;
    batchTimer=null;
    const entries=[...joinBatch].filter(([peer,info])=>canAnnounce(peer,info.next));
    joinBatch.clear();
    if(!entries.length)return;
    if(entries.length===1){
      const [peer,item]=entries[0];
      notifyOne(peer,item.prev,item.next,item.text);
    }else{
      const ids=entries.map(([peer])=>peer);
      const names=ids.slice(0,3).map(displayName).join(", ")+(ids.length>3?" и ещё "+(ids.length-3):"");
      if(desk)signal(1);
      const n=ids.length,one=n%10===1&&n%100!==11;
      notify(n+" "+(!one&&n%10>=2&&n%10<=4&&(n%100<12||n%100>14)?"человека":"человек")+(one?" зашёл":" зашли")+" в голосовые",names,{onPress:guard(()=>{
        joinedIds=ids;joinedSerial++;showRadar();
      })});
      webNotice.batch=true;
    }
    redraw();
  }
  function joinedPanel(){
    if(!joinedIds.length)return null;
    const rows=[];
    for(const id of joinedIds){
      if(!db.people[id])continue;
      const s=states.get(id);
      const [person,...buttons]=personCard(id,db.people[id],s,s?occupied(s.channel):0);
      const card=person.webCard();
      delete card.onDrop;
      rows.push({card,buttons:buttons.flatMap(b=>b.buttons)});
    }
    return {serial:joinedSerial,rows};
  }
  // Both ends of a measured absence must belong to uninterrupted observation.
  const observedLeaves=new Map();
  function rememberState(id,s,at){
    if(!db?.details || !db.people[id])return;
    const r=db.people[id];
    if(s)r.observed={channel:s.channel,guild:s.guild,place:location(s),at,visit:visits.get(id)};
    else delete r.observed;
    dirty=true;
  }
  // Only an explicit, available guild snapshot can establish an offline departure.
  function reconcileGuild(g) {
    const guild=g?.guild_id || g?.id;
    if(!db?.details || !valid(guild) || g.unavailable || !Array.isArray(g.voice_states))return;
    const now=Date.now();
    for(const [id,r] of Object.entries(db.people)){
      const old=r.observed;
      if(old?.guild!==guild || states.has(id) || !(old.at<=now) || g.voice_states.some(v=>(v?.user_id||v?.member?.user?.id)===id))continue;
      log(id,"Выход между наблюдениями · "+old.place+" · ? "+stamp(old.at)+" — "+stamp(now),now,"gap",
        {visit:old.visit,after:old.at,before:now});
      delete r.observed;
      visits.delete(id);
    }
  }
  function observe(id,prev,next,now,snapshot) {
    const r=db?.people[id];
    if (!r) return;
    if (next?.name && r.name!==next.name) { r.name=next.name; dirty=true; }
    if(next?.aliases && next.aliases!==r.aliases){r.aliases=next.aliases;dirty=true;}
    const moved=prev?.channel!==next?.channel;
    const prior=visits.get(id);
    if (snapshot) {
      observedLeaves.delete(id);
      if(moved) visits.delete(id);
      const old=r.observed;
      if(db.details && next && moved){
        const text=old && old.channel!==next.channel && old.at<now?
          "Переход между наблюдениями · "+old.place+" → "+location(next)+" · ? "+stamp(old.at)+" — "+stamp(now):
          "Уже в канале при синхронизации · "+location(next);
        if(!visits.has(id))beginVisit(id,next,now,false);
        log(id,text,now,"gap",old && old.at<now?{after:old.at,before:now}:{});
        rememberState(id,next,now);
      }
      if(next && !visits.has(id)) beginVisit(id,next,now,false);
      if (moved || !next?.live) streams.delete(id);
      return;
    }
    if (prev?.live && (!next?.live || moved)) {
      const t=streams.get(id);
      log(id,"Эфир завершён"+(t===undefined?"":" · "+duration(Math.max(0,now-t)))+" · "+location(prev),now,"stream");
      streams.delete(id);
    }
    if (moved) {
      const left=observedLeaves.get(id);
      observedLeaves.delete(id);
      if(!next && prior)observedLeaves.set(id,{key:prior.key,time:now,guild:prev.guild});
      if (!next) r.left=now;
      if(next) beginVisit(id,next,now,true);
      rememberState(id,next,now);
      const text=!next?"Выход · "+location(prev):prev?location(prev)+" → "+location(next):"Вход · "+location(next);
      const absence=left && left.time<=now?{returnFrom:left.key,absent:now-left.time}:{};
      log(id,text,now,!next?"leave":prev?"move":"join",!next?{endAt:now}:prev?{priorKey:prior?.key}:absence);
      if(!next) visits.delete(id);
      if (r.bell && (next || db.exitAlerts) && db.alerts!==false) {
        if(next)scheduleJoin(id,prev,next,text);
        else{pendingJoins.delete(id);joinBatch.delete(id);notifyOne(id,prev,next,text);}

      }
    }
    if (next && !visits.has(id)) beginVisit(id,next,now,false);
    if (r.bell && db.alerts!==false && db.mediaAlerts && !moved &&
        ((next?.live && !prev?.live) || (next?.video && !prev?.video))) {
      if(desk) signal(3);
      notify(r.name,[(next.live && !prev?.live)?"Начало эфира":"",
        (next.video && !prev?.video)?"Камера включена":"",location(next)].filter(Boolean).join(" · "));
    }
    if (next?.live && (!prev?.live || moved)) {
      streams.set(id,now);
      log(id,"Начало эфира · "+location(next),now,"stream");
    }
    if (next && (!!prev?.video!==!!next.video))
      log(id,(next.video?"Камера включена":"Камера выключена")+" · "+location(next),now,"camera");
  }
  const marks=new Map();
  function sync(snapshot=false) {
    if (!me || !db) return;
    const now=Date.now(), mine=states.get(me)?.channel;
    if(mine && callSince==null) callSince=now;
    for (const id of active.keys()) {
      if (!mine || states.get(id)?.channel!==mine || db.people[id].channel!==mine) {
        finish(id,now);
        if (!snapshot) marks.set(id,{at:now,join:false});
      }
    }
    for (const id of dismissed) if (!mine || states.get(id)?.channel!==mine) dismissed.delete(id);
    if (mine) for (const [id,s] of states) {
      if (id===me || s.channel!==mine || s.bot || dismissed.has(id)) continue;
      if (db.auto===false && !db.people[id]) continue;
      const r=db.people[id] ||= {name:s.name || names.get(id) || id,total:0,pin:false};
      if(s.aliases && r.aliases!==s.aliases){r.aliases=s.aliases;dirty=true;}
      if (s.name && s.name!==r.name) {r.name=s.name;dirty=true;}
      if (!active.has(id)) {
        active.set(id,now);
        const visit=visits.get(id);
        meetingVisit.set(id,visit?.channel===mine?visit:beginVisit(id,s,now,false));
        rememberState(id,s,now);
        if(!snapshot) marks.set(id,{at:now,join:true});
        r.last=now; r.channel=mine; r.place=location(s);
        log(id,"В одном канале · "+r.place,now);
      }
    }
    if (dirty) {trim();save();}
    redraw();
  }
  // A stalled host cannot tell us when someone left during the pause.
  // Stop at the last heartbeat and wait for fresh states from both parties.
  let heartbeat=Date.now(), gaps=0;
  const uncertain=new Set();
  function checkClock() {
    const now=Date.now(), last=heartbeat;
    heartbeat=now;
    if (now>=last && now-last<=60000) return;
    if (!db) return;
    following=undefined;resetMoves();gaps++;observedLeaves.clear();
    marks.clear();
    cancelWatch();
    for(const [id,s] of states)rememberState(id,s,last);
    for (const id of active.keys()) {
      finish(id,last);
      log(id,"Перерыв в наблюдении · "+stamp(last)+" → "+stamp(now),now,"gap",{after:last,before:now,endAt:last});
    }
    for (const id of Object.keys(db.people)) uncertain.add(id);
    resetCall();presence.clear();visits.clear();meetingVisit.clear();
    streams.clear();
    snapshotCache=undefined;states.clear();clearFrame();expireFrames();if(lastProfile) refreshProfile(lastProfile);
    if (dirty) save();
    redraw();
  }
  function disconnect() {
    observedLeaves.clear();
    checkClock();
    subscribed.clear();excludedGuilds.clear();bulkSeen=addedGuilds=0;
    contacts.clear();memberships.clear();sources.clear();discordLocale=voiceStatus="";localVoiceBusy=false;
    pendingJoins.clear();joinBatch.clear();batchTimer=null;joinedIds=[];shownDays=3;activityDepth=60;
    notifications=[];detachedRoom=null;popId="";wake=0;webProfile="";webNotice=webFrame=null;unlinkWindow();resetMoves();expireFrames(true);clearFrame(); previewBusy=undefined; cooldown=0; mediaFilter="";
    resetCall();presence.clear();
    eventFilter="all";
    gaps=0;
    marks.clear();returnToList=undefined;
    cancelWatch();
    snapshotCache=undefined;voiceRooms.clear();capacities.clear();liveChannels.clear();
    uncertain.clear();
    if (db) {
      const now=Date.now();
      if(db.details)for(const id of Object.keys(db.people))if(states.has(id))rememberState(id,states.get(id),now);
      for (const id of active.keys()) finish(id,now);
      if (dirty) save();
    }
    for(const cache of [active,states,channels,guilds,names,avatars,streams,journals,changed,dismissed,visits,meetingVisit]) cache.clear();
    past.length=future.length=0;permissionProbe=roomPreview=null;me=selected=search=removeId=focusChannel="";
    dirty=readOnly=confirm=onlyVoice=pinnedOnly=false;
    db=undefined; tab=received=lastVoice=0;
    for(const kind in stats) stats[kind]=0;
    cacheStatus="не загружен";
    cacheRequest++;
    for(const msg of ["Не удалось прочитать профиль","Кэш названий недоступен",
      "Ошибка чтения. Запись отключена","Ошибка чтения журнала. Запись отключена",
      "Не удалось сохранить данные"]) errors.delete(msg);

  }
  async function loadChannels(epoch) {
    if (!p.stores?.sql) {cacheStatus="нет API";return;}
    const request=++cacheRequest;
    cacheStatus="загрузка";
    try {
      const rows = await p.stores.sql("SELECT k, json_extract(CAST(v AS TEXT), '$.name') AS name, json_extract(CAST(v AS TEXT), '$.type') AS type, json_extract(CAST(v AS TEXT), '$.user_limit') AS user_limit FROM channels WHERE json_extract(CAST(v AS TEXT), '$.type') IN (2,13)");
      if (epoch!==generation || stopped || cacheRequest!==request) return;
      cacheStatus="прочитан";
      errors.delete("Кэш названий недоступен");
      for (const r of rows) {
        const id = String(r.k).split(":").pop().replace(/^0+/,"");
        channelInfo({...r,id,guild_id:String(r.k).split(":")[0].replace(/^0+/,"")},true);
      }
      redraw();
    } catch {
      if(epoch!==generation || stopped || cacheRequest!==request) return;
      cacheStatus="ошибка";errors.add("Кэш названий недоступен");redraw();
    }
  }
  function identify(id) {
    if (!valid(id) || stopped) return;
    me=id;
    errors.delete("Не удалось прочитать профиль");
    p.discord?.voiceState?.();
    void loadChannels(generation);
    try {
      db=p.storage.get("radar_"+me) || blank();
      if (!db.people || !Array.isArray(db.log)) throw Error();
      for(const [id,person] of Object.entries(db.people)){
        if(person?.avatarHash && !avatars.has(id))rememberAvatar({id,avatar:person.avatarHash});
      }
      // Migrate before new events can push a quiet contact out of the v1 feed.
      if (!db.version) {
        for (const owner of new Set(db.log.map(e=>e.id))) {
          if (db.people[owner] && valid(owner)) {history(owner);changed.add(owner);}
        }
        db.version=2;
        if (changed.size) dirty=true;
      }
      // Older limits excluded pins and protected rows. Do not evict them on upgrade.
      if(!db.totalLimit){
        const capacity=Math.max(5,Number(db.limit)||15,Object.keys(db.people).length);
        db.limit=Math.min(200,capacity);
        if(capacity>200)db.legacyCapacity=capacity;
        db.totalLimit=true;
      }
    } catch {readOnly=true; db=blank(); errors.add("Ошибка чтения. Запись отключена");}
  
    syncPanel();sync(true);
  }
  let recordOwn=false;
  const before=new Map();
  // Voice events often carry only user_id. Keep partial updates from
  // erasing an avatar learned from READY or a previous membership.
  const avatars = new Map();
  function rememberAvatar(user,id=user?.id) {
    if(!valid(id) || user?.avatar===undefined || (user.id && user.id!==id)) return;
    let url;
    if(user.avatar===null) url=null;
    else if(typeof user.avatar==="string" && /^(a_)?[a-f0-9]{32}$/i.test(user.avatar))
      url="https://cdn.discordapp.com/avatars/"+id+"/"+user.avatar+".png?size=128";
    else return;
    if(db?.people?.[id] && (user.avatar??undefined)!==db.people[id].avatarHash)dirty=true;
    avatars.delete(id);
    avatars.set(id,url);
    if(avatars.size>4096) avatars.delete(avatars.keys().next().value);
    const current=states.get(id);
    if(current) current.avatar=url;
  }
  function state(v,guild) {
    const id=v?.user_id || v?.member?.user?.id;
    if (!valid(id)) return;
    snapshotCache=undefined;
    const prev=states.get(id);
    if (!before.has(id)) before.set(id,prev);
    if (v.channel_id===null) {
      if (!guild || !prev?.guild || prev.guild===guild) states.delete(id);
      return;
    }
    if (!valid(v.channel_id)) return;
    const u=v.member?.user || v.user;
    rememberAvatar(u,id);
    const name=v.member?.nick || u?.global_name || u?.username || prev?.name || names.get(id);
    if (name) names.set(id,name);
    const live=v.self_stream ?? (v.channel_id===prev?.channel && prev.live);
    const server=v.guild_id || guild || prev?.guild;
    noteMember(server,id,v.member);
    if(valid(server))sources.set(server,Date.now());
    const key=valid(server)?"guild:"+server+":"+v.channel_id+":"+id:"call:"+v.channel_id+":"+id;
    const broadcast=live ? (prev?.broadcast?.key===key ? prev.broadcast : {key}) : undefined;
    states.set(id,{
      broadcast,stay:prev?.channel===v.channel_id && prev.guild===server ? prev.stay : {},
      channel:v.channel_id,guild:v.guild_id || guild || prev?.guild,name,
      avatar:avatars.has(id)?avatars.get(id):prev?.avatar,
      aliases:[u?.username,u?.global_name].filter(Boolean).join(" ")||prev?.aliases,
      bot:u?.bot ?? prev?.bot,
      selfMute:v.self_mute ?? prev?.selfMute,selfDeaf:v.self_deaf ?? prev?.selfDeaf,
      serverMute:v.mute ?? prev?.serverMute,serverDeaf:v.deaf ?? prev?.serverDeaf,
      mute:(v.self_mute ?? prev?.selfMute) || (v.mute ?? prev?.serverMute),
      deaf:(v.self_deaf ?? prev?.selfDeaf) || (v.deaf ?? prev?.serverDeaf),
      video:v.self_video ?? prev?.video, live
    });
  }
  function seed(g,parent) {
    if (!g) return;
    if (Array.isArray(g)) { for (const item of g) seed(item,parent); return; }
    const id=g.guild_id || g.id || parent;
    if (id && (g.name || g.properties?.name)) guilds.set(id,g.name || g.properties.name);
    for (const c of g.channels || []) channelInfo({...c,guild_id:c.guild_id || id});
    for (const u of g.users || []) if (valid(u.id)) {
      names.set(u.id,u.global_name || u.username);
      rememberAvatar(u);
    }
    for(const member of g.members || []) rememberAvatar(member?.user);
    for(const group of g.merged_members || []) if(Array.isArray(group))
      for(const member of group) rememberAvatar(member?.user);
    readPresence(g.presences);
    readPresence(g.merged_presences?.friends);
    readPresence(g.merged_presences?.guilds);
    if (g.user_id) state(g,id);
    if (g.voice_states) seed(g.voice_states,id);
    if (g.guilds) seed(g.guilds);
  }
  function listen(key,fn,snapshot=false) {
    try {
      const sig=p.gateway[key];
      if (!sig) return;
      p.on(sig,data=>{
        if (stopped) return;
        before.clear();
        try {
          checkClock();
          fn(data);
          if(key==="presenceUpdate"){
            const id=data?.user?.id||data?.user_id;
            if(desk && !desk.hidden && (!id || states.has(id) || db?.people[id] || id===popId || id===webProfile))redraw();
            return;
          }
          updateUndo();checkWatch();
          const now=Date.now();
          for (const [id,old] of before) {
            if(id===me) {
              const current=states.get(id);
              trackCall(old,current);
              if(watch?.auto && !sameStay(me,watch.auto.own)) delete watch.auto;
              if(db?.myMoves && !snapshot && old?.channel!==current?.channel && !uncertain.has(id)) {
                const kind=old?(current?"move":"leave"):"join";
                const text=old?(current?location(old)+" → "+location(current):"Выход · "+location(old)):"Вход · "+location(current);
                db.log.unshift({time:now,id:me,name:"Вы",kind,text,from:old?.channel,to:current?.channel});
                db.log.length=Math.min(db.log.length,200);dirty=true;
              }
            }
            const resuming=uncertain.delete(id);
            observe(id,old,states.get(id),now,snapshot || resuming);
          }
          recordOwn=!snapshot;
          try{sync(snapshot);}finally{recordOwn=false;}
          if(!snapshot){checkAuto();checkTarget();}
        } catch {errors.add(key);redraw();}
        finally {if(lastProfile && before.has(lastProfile)) refreshProfile(lastProfile);before.clear();}
      });
      hooks.push(key);
    } catch {errors.add(key);}
  }
  // Guard callbacks from a view that was open during an account switch.
  function guard(fn) {
    const epoch=generation;
    return (...args)=>{if (!stopped && epoch===generation) fn(...args);};
  }
  const button=(label,fn,primary=false)=>({label,onPress:guard(fn),primary});
  const row=(...buttons)=>({type:"buttons",buttons});
  const note=(title,text)=>({type:"text",title,text});
  const check=(title,value,fn)=>({type:"switch",title,value:!!value,onToggle:guard(fn)});
  let directoryDepth=40,activityDepth=60,shownDays=3;
  function calendarAge(from,now){
    const first=new Date(from),last=new Date(now);
    let months=(last.getFullYear()-first.getFullYear())*12+last.getMonth()-first.getMonth();
    const anniversary=n=>{
      const d=new Date(first);
      d.setDate(1);d.setMonth(d.getMonth()+n+1);d.setDate(0);
      d.setDate(Math.min(first.getDate(),d.getDate()));
      return d;
    };
    if(anniversary(months)>last)months--;
    const cursor=anniversary(months);
    let days=0;
    while(cursor.setDate(cursor.getDate()+1)<=now)days++;
    return {years:Math.floor(months/12),months:months%12,days};
  }
  function ageLabel({years,months,days}){
    const unit=(n,one,few,many)=>n?n+" "+(n%100>=11&&n%100<=14?many:n%10===1?one:n%10>=2&&n%10<=4?few:many):"";
    const y=unit(years,"год","года","лет"),m=unit(months,"месяц","месяца","месяцев"),d=unit(days,"день","дня","дней");
    return (years?[y,m]:[m,d]).filter(Boolean).join(" ")||"меньше дня";
  }
  function resetResults() {directoryDepth=40;activityDepth=60;shownDays=3; confirm=false;removeId="";redraw();}
  function selectTab(i) {roomPreview=null;mediaFilter="";leaveUntil=0;eventFilter="all";tab=i;selected=search=focusChannel="";resetResults();}
  function diagnostics() {
    const servers=new Set([...states.values()].map(s=>s.guild).filter(Boolean));
    const voice=hooks.includes("voiceStateUpdate");
    const summary=!me?"Жду аккаунт":readOnly || errors.size?"Проверьте предупреждения":
      !voice?"Нет основного голосового события":!received?"Жду голосовые события":"Голосовые события поступают";
    return [
      "VoiceRadar · Windows",
      "Подписки · "+(db?.disableBackground?"отключены":!stopSubscriptions?"нет API":"пакетов "+bulkSeen+" · добавлено запросов "+addedGuilds),
      "Sunbird · микрофон, звук и выход: "+(p.discord?.voice?"есть":"недоступны"),
      "Состояние звонка · "+(p.discord?.voiceState?(p.discord.voiceState()?.connected===true?"подключён":p.discord.voiceState()?.connected===false?"вне звонка":"жду событие"):"по событиям плагина"),
      summary,me?"Аккаунт определён":"Ожидаю данные аккаунта",
      "Голосовых обновлений: "+received+" · Со мной: "+companions(),
      "Последнее обновление: "+(lastVoice?stamp(lastVoice):"нет"),
      "События · одиночные "+stats.single+" · пакетные "+stats.batch+" · фоновые "+stats.passive,
      "Radar Voice · "+(voiceStatus||"нет команд"),
      "Серверов с обновлениями за 5 минут · "+[...sources.values()].filter(t=>Date.now()-t<300000).length,
      "Снимки · серверы "+stats.guild+" · дополнительные "+stats.initial,
      "Пауз более минуты или изменений часов: "+gaps,
      "В кэше: "+states.size+" участников · Серверов с голосом: "+servers.size,
      "Каналов с лимитом: "+[...capacities.values()].filter(Boolean).length,
      "Кэш каналов: "+cacheStatus+" · Названий: "+channels.size,
      "Каналы назначения · "+voiceRooms.size+" · Профиль · "+(profileTab?"есть":"нет"),
      "Запросы к Discord · "+(p.discord?.patch?"есть":"нет")+" · Модерация · "+(moderator?"вкл.":"выкл."),
      "Связь с окном · "+deskStatus,
      "Хранилище: "+(readOnly?"только чтение":dirty?"есть несохранённые изменения":"нет ожидающих изменений"),
      "Подписки: "+(hooks.join(", ") || "нет"),
      "Alt+2 · Окно WebView2",
      "Меню пользователя: "+(menu?"подключено":"нет")+" · канала: "+(channelMenu?"подключено":"нет"),
      "Ошибки: "+(Array.from(errors).join(" · ") || "нет")
    ];
  }
  function copyReport() {
    try {
      ui.copy(diagnostics().join("\n"));
      ui.toast?.("Отчёт скопирован");
    } catch {notify("VoiceRadar","Не удалось скопировать отчёт. Можно отправить снимок диагностики.");}
  }
  // Moderation is session-only. The server is always authoritative.
  let moderator=false, plan, job, autoMove, undoMoves=[], moveStatus="", blockedUntil=0;
  const VIEW=1024n, CONNECT=1n<<20n, MUTE=1n<<22n, DEAF=1n<<23n, MOVE=1n<<24n;
  const padId=id=>id.padStart(20,"0");
  function resetMoves() {
    if(watch) delete watch.auto;
    moderator=false;plan=job=autoMove=undefined;undoMoves=[];moveStatus="";
  }
  async function rights(guild,user) {
    const key=padId(guild);
    const sql=(q,k)=>p.stores.sql(q,k);
    const [g,m,rows]=await Promise.all([
      sql("SELECT CAST(v AS TEXT) AS v FROM guilds WHERE k = ? LIMIT 1",key),
      sql("SELECT CAST(v AS TEXT) AS v FROM members WHERE k = ? LIMIT 1",key+":"+padId(user)),
      sql("SELECT k, CAST(v AS TEXT) AS v FROM channel_overwrites WHERE k LIKE ?",key+":%")
    ]);
    const server=JSON.parse(g[0].v);
    if((server.properties?.owner_id || server.owner_id)===user) return ()=>true;
    const member=JSON.parse(m[0].v);
    if(Date.parse(member.communication_disabled_until)>Date.now()) return ()=>false;
    const ids=new Set([guild,...member.roles]);
    const roles=Object.values(server.roles || {});
    let base=0n;
    for(const id of ids) base|=BigInt(roles.find(r=>r.id===id).permissions);
    if(base&8n) return ()=>true;
    const rules=new Map();
    for(const r of rows) rules.set(r.k.split(":")[1].replace(/^0+/,""),JSON.parse(r.v));
    return (channel,needed)=>{
      const all=rules.get(channel)||[];
      let value=base;
      for(const matches of [r=>r.id===guild,r=>r.id!==guild && ids.has(r.id),r=>r.id===user]) {
        let allow=0n, deny=0n;
        for(const r of all) if(matches(r)) {allow|=BigInt(r.allow);deny|=BigInt(r.deny);}
        value=(value & ~deny)|allow;
      }
      return (value & (VIEW|needed))===(VIEW|needed);
    };
  }
  function sameRoom(id,s) {
    const now=states.get(id);
    return !!now && !now.bot && now.guild===s.guild && now.channel===s.channel;
  }
  function sameStay(id,s) {
    return sameRoom(id,s) && states.get(id).stay===s.stay;
  }
  function requestMove(ids,to,title,mode="",target="",fromMenu=false) {
    if(!moderator || autoMove || job || plan || !webAction || !ids.length) return;
    if(!p.discord?.patch || !p.stores?.sql || !p.here) {notify("VoiceRadar","Sunbird не предоставляет все функции для модерации");return;}
    const list=ids.map(id=>({id,from:states.get(id)}));
    if(list.some(x=>!valid(x.from?.guild) || !valid(x.from.channel) || x.from.bot)) return;
    const guild=list[0].from.guild;
    if(list.some(x=>x.from.guild!==guild) || (to && (!valid(to.channel)||to.guild!==guild))) return;
    if(list.length>99) {notify("VoiceRadar","За один раз можно выбрать до 99 участников.");return;}
    if(watch) delete watch.auto;
    const operation={list,to,title,mode,target,guild,own:states.get(me),expires:Date.now()+30000};
    if(fromMenu && list.length<=8){void runMoves(operation);return;}
    plan=operation;
    autoMove=undefined;moveStatus="";redraw();
  }
  // Desktop shortcuts authorize only this session and its single target.
  function moveAuthorized(x){
    return x.link ? x.link===desk && desk?.ready && (x.session||x)===autoMove : moderator;
  }
  function directMove(mode,id,s,own){
    if(!webAction||!desk?.ready||!s||!own||!sameStay(me,own)||!sameStay(id,s)||
       id===me||s.bot||!valid(s.guild)||own.guild!==s.guild||!p.discord?.patch||!p.stores?.sql||!p.here)return;
    if(job||plan||autoMove||following||watch?.ticket||watch?.auto){
      notify("VoiceRadar","Сначала завершите очередь или перемещение.");return;
    }
    const follow=mode==="follow";
    const a=autoMove={mode,target:id,guild:s.guild,origin:own.channel,times:[],last:0,
      link:desk,title:follow?"Следование":"Магнит",until:Date.now()+1800000,checking:true};
    bounded(rights(a.guild,me)).then(allowed=>{
      if(autoMove!==a)return;
      if(!sameStay(me,own)||!sameStay(id,s)||p.here()?.userId!==me)throw Error();
      if(!allowed(follow?own.channel:s.channel,MOVE)||!allowed(follow?s.channel:own.channel,MOVE|CONNECT)){
        autoMove=undefined;notify("VoiceRadar","Нужно право «Перемещать участников» и доступ к каналу");redraw();return;
      }
      a.checking=false;checkAuto();redraw();
    }).catch(()=>{
      if(autoMove===a){autoMove=undefined;notify("VoiceRadar","Не удалось проверить права или состав комнаты изменился");redraw();}
    });
    redraw();
  }
  function canRun(x,item) {
    if(!moveAuthorized(x) || stopped || job!==x || x.cancel || !sameStay(item.id,item.from)) return false;
    const current=p.here?.()?.userId;
    if(!current || current!==me) throw Error("account");
    if(Date.now()<blockedUntil) return false;
    if(x.own && !sameStay(me,x.own)) return false;
    if(x.mode==="follow" && !sameStay(x.target,x.to)) return false;
    if(x.mode==="magnet" && !sameStay(me,x.to)) return false;
    if(x.to && (x.to.channel===item.from.channel ||
        (capacities.get(x.to.channel)>0 && occupied(x.to.channel)>=capacities.get(x.to.channel)))) return false;
    if(x.mode==="slot" && !capacities.get(x.to.channel)) return false;
    if(x.field && states.get(item.id)[x.field]!==item.from[x.field]) return false;
    return true;
  }
  const bounded=promise=>Promise.race([promise,p.sleep(12000).then(()=>{throw Error("Время ожидания истекло");})]);
  async function runMoves(x) {
    if(job || !moveAuthorized(x) || !x.list.length) return;
    job=x;x.progress=0;redraw();let done=0,skip=0,reason="";
    const moved=[];
    try {
      let allowed=await bounded(rights(x.guild,me)), checked=Date.now();
      if(Date.now()<blockedUntil) reason="Действует пауза Discord";
      const bit=x.field==="serverMute"?MUTE:x.field==="serverDeaf"?DEAF:MOVE;
      if(!x.list.every(i=>allowed(i.from.channel,bit)) || (x.to && !allowed(x.to.channel,MOVE|CONNECT)))
        reason="Недостаточно прав в канале";
      const remaining=x.to && capacities.get(x.to.channel)>0 ? Math.max(0,capacities.get(x.to.channel)-occupied(x.to.channel)) : Infinity;
      if(remaining<x.list.length) reason="В канале не хватает мест";
      const batch=x.mode || x.field || !x.to ? 1 : db.moveBatch===8?8:db.moveBatch===1?1:4;
      const delay=batch===1?600:batch===8?0:150;
      async function moveOne(item){
        if(job!==x || x.cancel || reason)return;
        if(!canRun(x,item)) {skip++;return;}
        if(item.id===me && skip) {skip++;return;}
        if(item.id===me && db.muteOnMove && ["follow","slot"].includes(x.mode)){
          if(!await muteBeforeMove(x,item)){reason="Нет подтверждения выключения микрофона. Переход отменён";return;}
          if(!canRun(x,item)){skip++;return;}
        }
        const body=x.field ? {[x.field==="serverMute"?"mute":"deaf"]:!item.from[x.field]} : {channel_id:x.to?.channel || null};
        const reply=await bounded(p.discord.patch("/guilds/"+x.guild+"/members/"+item.id,body));
        if(job!==x) return;
        if(reply.status===429) {
          let seconds=60;
          try {seconds=Math.max(1,Number(reply.json().retry_after)||60);} catch {}
          blockedUntil=Math.max(blockedUntil,Date.now()+seconds*1000);
          reason="Лимит Discord, пауза "+Math.ceil(seconds)+" с";return;
        }
        if(!reply.ok) {reason="Discord отклонил запрос ("+reply.status+")";return;}
        done++;x.progress=done;
        if(x.to && (!x.mode || x.mode==="magnet")) moved.push({id:item.id,from:x.to,to:item.from,
          stay:sameRoom(item.id,x.to)?states.get(item.id).stay:null,until:Date.now()+300000});
        redraw();
      }
      // Keep the current account last. Never start another batch after a failed request.
      for(let at=0;at<x.list.length;) {
        if(reason || job!==x || x.cancel)break;
        const group=[x.list[at++]];
        if(group[0].id!==me)while(group.length<batch && at<x.list.length && x.list[at].id!==me)group.push(x.list[at++]);
        if(Date.now()-checked>10000){
          allowed=await bounded(rights(x.guild,me));checked=Date.now();
          if(!group.every(item=>allowed(item.from.channel,bit)) || (x.to && !allowed(x.to.channel,MOVE|CONNECT))){
            reason="Права изменились";break;
          }
        }
        const results=await Promise.allSettled(group.map(moveOne));
        const failure=results.find(r=>r.status==="rejected");
        if(failure)throw failure.reason;
         if(delay && !reason && !x.cancel && at<x.list.length && job===x)await p.sleep(delay);
      }
    } catch(error) {
      reason=error?.message==="account"?"Активный аккаунт не подтверждён":
        "Не удалось проверить права или получить ответ. Проверьте канал.";
    }
    finally {
      if(job===x) {
        job=undefined;
        if(moved.length) {
          undoMoves=moved;
          updateUndo();
        }
        if(x.cancel || reason || skip) autoMove=undefined;
        moveStatus=[x.title,"Discord принял "+done+" из "+x.list.length,skip?"Пропущено "+skip:"",x.cancel?"Остановлено":"",reason].filter(Boolean).join(" · ");
        if(reason || skip) notify("VoiceRadar",moveStatus);
        redraw();
      }
    }
  }
  function updateUndo() {
    undoMoves=undoMoves.filter(i=>{
      if(Date.now()>=i.until) return false;
      if(i.stay) return sameRoom(i.id,i.from) && i.stay===states.get(i.id).stay;
      if(sameRoom(i.id,i.from)) i.stay=states.get(i.id).stay;
      else if(!sameStay(i.id,i.to) || Date.now()>=i.until-285000) return false;
      return true;
    });
  }
  function checkAuto() {
    const a=autoMove;
    if(!a || a.checking || !moveAuthorized(a) || plan) return;
    // The gateway can acknowledge a move before the REST request completes.
    if(job){
      const movedId=a.mode==="follow"?me:a.target;
      if(a.expected && states.get(movedId)?.channel===a.expected){
        a.origin=a.expected;a.expected="";
      }
      return;
    }
    const own=states.get(me), other=states.get(a.target);
    if(!own || !other || own.guild!==a.guild || other.guild!==a.guild || other.bot || Date.now()>=a.until) {
      autoMove=undefined;moveStatus="Автопереход выключен";redraw();return;
    }
    const follow=a.mode==="follow", id=follow?me:a.target, to=follow?other:own, from=follow?own:other;
    if(a.expected) {
      if(from.channel===a.expected) {a.expected="";a.origin=from.channel;}
      else if(Date.now()-a.last>10000) {autoMove=undefined;moveStatus="Перемещение не подтверждено";redraw();}
      return;
    }
    if(follow && a.origin!==own.channel) {autoMove=undefined;moveStatus="Следование остановлено после смены канала";redraw();return;}
    if(from.channel===to.channel || a.last && Date.now()-a.last<(follow?Math.max(3000,(db.followDelay||0)*1000):1000)) return;
    if(capacities.get(to.channel)>0 && occupied(to.channel)>=capacities.get(to.channel)){
      if(follow && db.queueOff){autoMove=undefined;moveStatus="Канал заполнен. Следование остановлено.";redraw();}
      return;
    }
    a.times=a.times.filter(t=>Date.now()-t<60000);
    if(a.times.length>=3) {autoMove=undefined;moveStatus="Слишком частые переходы. Автоматика выключена.";redraw();return;}
    a.last=Date.now();a.times.push(a.last);a.expected=to.channel;
    void runMoves({...a,session:a,list:[{id,from}],to,own});
  }
  function approve(x) {
    if(plan!==x || !webAction || !moderator || job) return;
    plan=undefined;
    if(Date.now()>=x.expires || x.own && !sameStay(me,x.own) || x.target && !sameStay(x.target,x.other)) {
      if(x.optIn)moderator=false;
      moveStatus="Состав изменился или подтверждение устарело";redraw();return;
    }
    if(x.mode==="follow" || x.mode==="magnet") {
      autoMove={...x,origin:x.own.channel,times:[],last:0,until:Date.now()+1800000};
      checkAuto();
    } else {
      if(x.mode==="undo") undoMoves=[];
      void runMoves(x);
    }
    redraw();
  }
  function modStatus(sections) {
    if(!moderator) return;
    const a=autoMove, x=plan;
    if(x) {
      const count=x.list.length;
      const who=x.list.slice(0,8).map(i=>displayName(i.id)).join(", ")+(count>8?" …":"");
      sections.push(note(x.title+" · "+count,who+"\n"+location(x.list[0].from)+(x.to?" → "+location(x.to):"")+
        (x.target?"\n"+displayName(x.target)+" · до 30 мин, максимум 3 перемещения в минуту":"")),
        row(button("Подтвердить действие",()=>approve(x),true),button("Отмена",()=>{if(plan===x){plan=undefined;if(x.optIn)moderator=false;}redraw();})));
      if(count>1) sections.push(...x.list.map(i=>check(displayName(i.id)+" · "+i.id,true,enabled=>{
        if(!enabled && plan===x) {plan={...x,list:x.list.filter(v=>v!==i)};if(!plan.list.length) plan=undefined;redraw();}
      })));
    }
    if(job || a) sections.push(note(job?(job.cancel?"Остановка":"Выполняется · "+job.progress+" / "+job.list.length):"Автоматика",
      (job || a).title+(a?" · "+displayName(a.target)+" · до "+stamp(a.until).slice(6):"")),
      row(button("Остановить",()=>{if(job) job.cancel=true;autoMove=undefined;redraw();})));
    if(moveStatus && !job) sections.push(row(button("Скрыть итог",()=>{moveStatus="";redraw();})),note("Результат",moveStatus));
    if(undoMoves.length && !job && !plan && !a) sections.push(row(button("Вернуть перемещённых",()=>{
      updateUndo();
      const available=undoMoves.filter(i=>i.stay && sameRoom(i.id,i.from));
      if(!available.length) {moveStatus="Нет подтверждённых перемещений для возврата";redraw();return;}
      requestMove(available.map(i=>i.id),available[0].to,"Возврат","undo");
    })));
  }
  function moderationRows(id,s) {
    if(!moderator || !valid(s.guild) || job || plan || autoMove || id===me || s.bot) return [];
    const own=states.get(me), rows=[];
    const member=(title,field)=>button(title,()=>{
      if(!sameRoom(id,s) || plan) return;
      requestMove([id],null,title);
      if(plan && field) plan.field=field;
    });
    if(own && s.guild===own.guild) {
      const start=(mode,title)=>button(title,()=>{
        if(plan || !sameRoom(me,own) || !sameRoom(id,s)) return;
        if(desk?.ready)return directMove(mode,id,s,own);
        requestMove([mode==="follow"?me:id],mode==="follow"?s:own,title,mode,id);
        if(plan) plan.other=s;
      });
      const actions=[start("magnet","Магнит"),start("follow","Следовать")];
      if(own.channel!==s.channel) actions.push(button("Ко мне",()=>{if(sameRoom(me,own)&&sameRoom(id,s)) requestMove([id],own,"Ко мне");}));
      rows.push(row(...actions));
    }
    rows.push(row(member(s.serverMute?"Снять мут":"Мут сервера","serverMute"),
      member(s.serverDeaf?"Вернуть звук":"Откл. звук","serverDeaf"),member("Отключить от звонка")));
    return rows;
  }
  function groupActions(s) {
    const own=states.get(me);
    if(!moderator || !own || !valid(own.guild) || own.guild!==s.guild || own.channel===s.channel || plan || job || autoMove) return [];
    const group=(from,to,label,includeMe)=>button(label,()=>{
      if(!sameRoom(me,own)) return;
      const ids=[...states.keys()].filter(id=>id!==me && sameRoom(id,from));
      if(includeMe) ids.push(me);
      requestMove(ids,to,label);
    });
    return [row(group(s,own,"Всех ко мне",false),group(own,s,"Мой канал сюда",true),
      button("Перейти сюда",()=>{if(sameRoom(me,own)) requestMove([me],s,"Перейти сюда");}))];
  }
  // The local UI returns only a revision, a control index and a typed value.
  const localWindow="http://127.0.0.1:41827/";
  const windowKey="__LOCAL_WINDOW_KEY__";
  // Keep the integer bridge field compatible with previous desktop builds.
  // The final digit tells the new window which local sound to play.
  function signal(kind){
    cue=((Math.floor(cue/10)+1)%100000000)*10+kind;
  }
  let desk, deskStatus="Ожидание окна", cue=0, retryAt=0;
  function autoWindow() {
    if (!db || !me || stopped || !p.fetch || db.windowOff || Date.now()<retryAt) return;
    if (!/^[A-F0-9]{64}$/.test(windowKey)) return;
    if (!desk) desk={code:windowKey,last:0};
    void sendWindow(desk);
  }
  function unlinkWindow(message="Окно отключено") {
    if(autoMove?.link){if(job?.session===autoMove)job.cancel=true;autoMove=undefined;}
    following=undefined;
    if(watch)delete watch.ticket;
    if(desk) desk.closed=true;
    desk=undefined;retryAt=0;deskStatus=message;cue=0;
  }
  const deskText=v=>String(v ?? "").replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").slice(0,104);
  let webAction=false, webProfile="", webNotice=null, webFrame=null;
  function lookupSite(url){
    return typeof url==="string" && url.length<=240 && /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[^\s\\#]*\{id\}[^\s\\#]*$/i.test(url);
  }
  let localVoiceBusy=false,voiceStatus="",discordLocale="",contacts=new Map(),memberships=new Map(),sources=new Map();
  function noteMember(g,id,v){
    if(!valid(g)||!valid(id)||!v)return;
    const date=typeof v.joined_at==="string"?v.joined_at.slice(0,10):"";
    if(!/^\d{4}-\d\d-\d\d$/.test(date))return;
    if(!memberships.has(id))memberships.set(id,new Map());
    memberships.get(id).set(g,date);
  }
  async function loadMemberFacts(id){
    if(!valid(id)||!p.stores?.sql)return;
    const epoch=generation;
    try{
      const rows=await p.stores.sql("SELECT k,json_extract(CAST(v AS TEXT),'$.joined_at') AS joined_at FROM members WHERE k LIKE ? LIMIT 200","%:"+padId(id));
      if(epoch!==generation||stopped)return;
      for(const row of rows){
        const [g,u]=String(row.k).split(":");
        if(u===padId(id))noteMember(g.replace(/^0+/,""),id,row);
      }
      redraw();
    }catch{}
  }
  function reportVoice(message){voiceStatus=message;notify("VoiceRadar",message);redraw()}
  async function voiceOrder(id,s,op,value=0,direct=false,ticket=null){
    const isTarget=ticket && ticket===following && ticket.link===desk && ticket.account===me &&
      ticket.id===id && ticket.seen===s.stay && !direct && op==="join" && sameStay(id,s);
    const queued=()=>ticket && watch===s && s.available && direct && op==="join" &&
      ticket.link===desk && Date.now()<ticket.end && ticket.stay===states.get(me)?.stay && !db?.muteOnMove;
    const authorized=isTarget || webAction||(ticket===s.ticket && queued());
    if(ticket && !isTarget)delete s.ticket;
    const targetValid=()=>direct ? op==="join" && id===s.channel && id!==s.guild : sameStay(id,s);
    if(!desk?.bridge||!authorized||localVoiceBusy||!desk?.ready||!targetValid()||!valid(s.guild)||!valid(s.channel)||!valid(id)||id===me)return;
    const epoch=generation,link=desk,account=me;
    const fresh=()=>!stopped&&epoch===generation&&desk===link&&account===me&&(!p.here?.()?.userId||p.here().userId===account);
    const post=async data=>{
      const response=await bounded(p.fetch(localWindow+"order",{method:"POST",body:account+" "+data,headers:{"X-VoiceRadar":link.code},redirectHosts:[]}));
      if(!response.ok)throw Error();
      return response.text()
    };
    localVoiceBusy=true;
    try{
      if(!fresh()||!targetValid())return;
      if(op!=="join"&&!sameRoom(me,s))return;
      if(op==="join"&&sameRoom(me,s)){reportVoice("Вы уже в этом канале");return}
      const command=[op,s.guild,s.channel,id,value].join(" ");
      let ack=await post(command);
      // Busy means the bridge rejected the command before enqueueing it.
      for(let attempt=1;ack==="busy" && queued() && attempt<8;attempt++){
        await p.sleep(2000);
        if(!fresh() || !queued() || !targetValid() || sameRoom(me,s))return;
        ack=await post(command);
      }
      if(!fresh())return;
      if(ack!=="queued"){reportVoice(ack==="busy"?"Дождитесь предыдущей команды":"Sunbird не предоставил расширенные голосовые команды. Откройте диагностику.");return}
      for(let i=0;i<8;i++){
        await p.sleep(650);
        if(!fresh())return;
        if(op==="join"&&sameRoom(me,s)){reportVoice("Подключено · "+location(s));return}
        const status=await post("status");
        if(!fresh())return;
        const failures={offline:"Потеряна связь с модулем Radar Voice",error:"Старый модуль не передал причину отказа",unsupported:"Клиент не предоставил доступ к голосовым командам",engine:"Голосовой движок не выполнил команду",disconnected:"Нет подключения к голосовому каналу",account:"Сменился аккаунт",changed:"Изменился канал или аккаунт",invalid:"Недопустимые параметры команды"};
        if(Object.hasOwn(failures,status)){reportVoice(op+" · "+failures[status]);return}
        if(status==="ok"&&op!=="join"){reportVoice("Локальная настройка принята");return}
      }
      reportVoice("Нет подтверждения от Phoenix. Проверьте голосовое подключение.");
    }catch{if(generation===epoch&&!stopped)reportVoice("Нет связи с модулем Radar Voice")}
    finally{if(generation===epoch)localVoiceBusy=false}
  }
  function localActions(id,s){
    if(!desk?.bridge||!s||s.bot||id===me||!valid(s.guild)||!valid(s.channel))return [];
    if(!sameRoom(me,s))return [button("Войти в голосовой канал",()=>void voiceOrder(id,s,"join"))];
    return [["Локальный мут","mute",1],["Снять локальный мут","mute",0],["Скрыть камеру","video",1],["Показать камеру","video",0],
      ...[0,25,50,75,100,125,150,175,200].map(n=>["Громкость "+n+"%","volume",n])].map(([label,op,v])=>button(label,()=>void voiceOrder(id,s,op,v)));
  }
  function relationship(r,deleted=false){
    const id=r?.id||r?.user?.id;
    rememberAvatar(r?.user,id);
    if(valid(id))contacts.set(id,!deleted&&r.type===1);
  }

  function personMenu(id,s){
    const r=db.people[id];
    const actions=[button("Карточка",()=>{webProfile=id;}),button("В отдельном окне",()=>showPersonWindow(id)),...profileActions(id).buttons];
    if(ui.openUrl && lookupSite(db.lookupSite) && valid(id)){
      const target=db.lookupSite;
      actions.push(button("Во встроенном браузере",()=>{if(db.lookupSite===target)showPersonWindow(id,"browser");}));
      actions.push(button("Открыть "+target.split("/")[2],()=>{
        if(db?.lookupSite!==target)return;
        try{ui.openUrl(target.split("{id}").join(id));}
        catch{notify("VoiceRadar","Не удалось открыть сайт");}
      }));
    }
    if(r)actions.push(button("История",()=>{webProfile="";selectTab(0);openHistory(id);}));
    if(!r)actions.push(button("Добавить в радар",()=>track(id,"manual")));
    actions.push(button(r?.pin?"Открепить":"Закрепить",r?.pin?()=>unpin(id):()=>pin(id),!!r?.pin));
    if(desk?.bridge && r && id!==me && !autoMove)actions.push(button(following?.id===id?"Остановить следование":"Следовать за участником",()=>toggleTarget(id),following?.id===id));
    if(r)actions.push(button(r.bell?"Уведомления ✓":"Уведомлять",()=>{
      if(db.people[id]!==r)return;
      r.bell=!r.bell;trim();save();redraw();
    },!!r.bell),button(db.focus===id?"Снять фокус":"В фокус",()=>{
      if(db.people[id]===r){setFocus(db.focus===id?"":id);trim();save();redraw();}
    },db.focus===id));
    if(s){
      actions.push(...localActions(id,s),...channelActions(s,id));
      const shot=previewButton(id,s);if(shot)actions.push(shot);
      if(moderator && !plan && !job && !autoMove && states.get(me)?.guild===s.guild && states.get(me)?.channel!==s.channel){
        actions.push(button("Перейти сюда",()=>{
          if(sameStay(id,s))requestMove([me],s,"Перейти сюда");
        }));
      }
      actions.push(button("Состав в отдельном окне",()=>detachRoom(s)));
      actions.push(button("Mod View",()=>showPersonWindow(id,"mod")));
      const own=states.get(me);
      if(autoMove?.target===id){
        const running=autoMove;
        actions.push(button(running.mode==="magnet"?"Отключить магнит":"Остановить следование",()=>{
          if(autoMove!==running)return;
          if(job?.session===running)job.cancel=true;
          autoMove=undefined;moveStatus="";redraw();
        },true));
      }else if(!autoMove&&!following&&!plan&&!job&&own&&valid(s.guild)&&own.guild===s.guild&&id!==me&&!s.bot&&p.discord?.patch&&p.stores?.sql&&p.here){
        actions.push(button("Магнит",()=>directMove("magnet",id,s,own)));
        if(!desk?.bridge)actions.push(button("Следовать за участником",()=>directMove("follow",id,s,own)));
      }
      for(const row of moderationRows(id,s))actions.push(...row.buttons.filter(b=>!["Магнит","Следовать"].includes(b.label)));
    }
    return actions;
  }
  function personMeta(id,s){
    const stream=s?.broadcast, frame=cachedFrame(stream);
    return {id,href:lookupSite(db.lookupSite)?db.lookupSite.split("{id}").join(id):"",menu:personMenu(id,s),devices:db.showStatus===false?[]:presence.get(id)?.devices||[],
      thumbnail:frame?.url,hover:db.hoverPreview!==false?previewButton(id,s,false):null};
  }
  let roomCache;
  function story(e){
    const channel=e.visit?.channel;
    if(!roomCache){
      roomCache=new Map();
      for(const [id,s] of states){
        if(s.bot)continue;
        if(!roomCache.has(s.channel))roomCache.set(s.channel,[]);
        const group=roomCache.get(s.channel);
        if(group.length<48)group.push({name:id===me?"Вы":displayName(id),onPress:id===me?undefined:guard(()=>{webProfile=id;})});
      }
    }
    const together=roomCache.get(channel)||[];
    return {at:stamp(e.time),kind:e.kind,detail:e.text,place:e.visit?.place,
      then:e.snapshot?.names||[],pastProfiles:e.snapshot?.ids?.map(id=>
        valid(id)&&ui.openUrl?{onPress:guard(()=>ui.openUrl("discord://-/users/"+id))}:null),count:e.snapshot?.count,device:e.snapshot?.device,now:together};
  }
  async function muteBeforeMove(x,item){
    if(!db.muteOnMove || item.id!==me || !["slot","follow"].includes(x.mode))return true;
    const own=states.get(me);
    if(own?.selfMute===true)return true;
    if(own?.selfMute!==false || !p.discord?.voice || pendingVoice || !canRun(x,item))return false;
    const token={field:"selfMute",value:false,start:Date.now()};
    pendingVoice=token;
    try{
      await bounded(p.discord.setSelfMute ? p.discord.setSelfMute(true,own.channel) : p.discord.voice("toggleMute"));
      for(let i=0;i<12 && job===x && !x.cancel && states.get(me)?.selfMute!==true;i++)await p.sleep(150);
      return states.get(me)?.selfMute===true && canRun(x,item);
    }finally{if(pendingVoice===token)pendingVoice=undefined;}
  }
  let detachedRoom=null,roomSerial=0;
  let popKind="profile",popId="",popSerial=0,notifications=[],noticeSerial=0;
  function showPersonWindow(id,kind="profile"){
    if(!valid(id)||id===me||!db||(!states.has(id)&&!db.people[id]))return;
    void loadMemberFacts(id);popKind=kind;popId=id;popSerial++;redraw();
  }
  function detachRoom(s){
    if(!s?.channel)return;
    detachedRoom={channel:s.channel,guild:s.guild,title:location(s)};
    roomSerial++;redraw();
  }
  function roomPanel(){
    if(!detachedRoom)return null;
    const people=[];
    for(const [id,s] of states){
      if(s.channel!==detachedRoom.channel||s.guild!==detachedRoom.guild)continue;
      people.push({id,name:id===me?"Вы":displayName(id),avatar:s.avatar,info:flags(s).join(" · "),
        open:id===me?null:button("Профиль",()=>showPersonWindow(id))});
    }
    return {title:detachedRoom.title,people,serial:roomSerial};
  }
  function weekCounts(events,now=Date.now()){
    const from=new Date(now);
    from.setHours(0,0,0,0);from.setDate(from.getDate()-6);
    const counts={join:0,move:0,meeting:0};
    for(const e of events){
      const at=e.after??e.time;
      if(at>=from.getTime() && at<=now && typeof counts[e.kind]==="number")counts[e.kind]++;
    }
    return counts;
  }
  function personFacts(id){
    if(!valid(id)||id===me)return null;
    const r=db.people[id],s=states.get(id);
    if(!r&&!s)return null;
    const now=Date.now(),events=r?history(id):[];
    const week=weekCounts(events,now);
    const created=id.length>=15?Number((BigInt(id)>>22n)+1420070400000n):0;
    const ageParts=created&&created<=now?calendarAge(created,now):null;
    const peers=[];
    if(s)for(const [peer,state] of states){
      if(state.channel!==s.channel||peer===id||state.bot||peers.length>=32)continue;
      peers.push({name:peer===me?"Вы":displayName(peer),onPress:peer===me?undefined:guard(()=>showPersonWindow(peer))});
    }
    const href=lookupSite(db.lookupSite)?db.lookupSite.split("{id}").join(id):"";
    return {id,name:displayName(id),avatar:s?.avatar??avatars.get(id),href,peers,left:r?.left?stamp(r.left):"",
      currentGuild:s?.guild,shared:[...(memberships.get(id)||[])].filter(([g])=>guilds.has(g)).slice(0,200)
        .map(([g,date])=>({id:g,name:guilds.get(g),date})),
      friend:contacts.get(id),joined:memberships.get(id)?.get(s?.guild),
      servers:Array.from(memberships.get(id)?.keys()||[]).filter(g=>guilds.has(g)).map(g=>guilds.get(g)).slice(0,200),
      places:[...new Set(events.filter(e=>e.kind==="meeting"&&e.visit?.place?.includes(" / ")).map(e=>e.visit.place.split(" / ")[0]))].slice(0,12),
      menu:personMenu(id,s),channel:s?location(s):"",capacity:s?capacities.get(s.channel):0,
      status:presenceText(id),flags:s?flags(s).join(" · "):"",total:r?duration(r.total+(active.has(id)?Math.max(0,now-active.get(id)):0)):"",
      seen:r?.last?stamp(r.last):"",age:ageParts?ageLabel(ageParts):null,ageParts,created:created && created<now?new Date(created).toISOString().slice(0,10):"",
      withMe:active.has(id),joins:week.join,moves:week.move,meetings:week.meeting,
      lines:events.slice(0,12).map(story),size:events.length};
  }
  function groupedAlerts(){
    const now=Date.now();
    notifications=notifications.filter(n=>now>=n.at && now-n.at<600000).slice(0,30);
    return notifications.map(n=>({key:n.key,at:n.at,avatar:n.avatar,title:n.title,body:n.body,count:n.count,
      batch:n.batch,open:n.open,join:n.join,channel:n.channel}));
  }
  let roomCounts;
  function webSnapshot(link) {
    roomCounts=new Map();
    for(const s of states.values())roomCounts.set(s.channel,1+(roomCounts.get(s.channel)||0));
    try{return buildSnapshot(link);}
    finally{roomCounts=null;roomCache=null;}
  }
  function buildSnapshot(link) {
    const ids=Object.keys(db.people), current=states.get(me);
    let sections=view(true).sections;
    const nav=sections.splice(0,2).flatMap(r=>r.buttons);
    if(webProfile){
      const old=lastProfile;
      sections=[row(button("← К списку",()=>{webProfile="";})),...profileView({userId:webProfile})];
      if(sections[1])Object.assign(sections[1],personMeta(webProfile,states.get(webProfile)));
      lastProfile=old;
    }
    const users=[];
    if(current) for(const [id,s] of states){
      if(users.length>=40)break;
      if(id!==me && !s.bot && s.channel===current.channel)
        users.push({...personMeta(id,s),name:displayName(id),avatar:s.avatar,live:s.live,info:[...flags(s),presenceText(id)].filter(Boolean).join(" · "),onPress:guard(()=>{webProfile=id;})});
    }
    let preview=null;
    if(roomPreview && !webProfile && !selected && !plan && tab<2){
      const target=roomPreview;
      const members=[];
      for(const [id,s] of states){
        if(s.channel!==target.channel || s.guild!==target.guild)continue;
        members.push({id,name:displayName(id),avatar:s.avatar,live:s.live,info:flags(s).join(" · "),target:id===target.id});
      }
      members.sort((a,b)=>Number(b.target)-Number(a.target)||a.name.localeCompare(b.name));
      const probe=roomAccess(target);
      preview={title:location(target),members,limit:capacities.get(target.channel),blocked:blockReason(target,probe),
        join:button("Войти",()=>{
          if(roomPreview===target&&!blockReason(target,roomAccess(target)))void voiceOrder(target.channel,target,"join",0,true);
        }),back:button("Назад",()=>{roomPreview=null;redraw();})};
      sections=[];
    }
    const handlers=[];
    roomCache=null;
    const peeks={};
    if(tab<2&&!preview&&!selected&&!webProfile){
      for(const id of ids){const c=states.get(id)?.channel;if(valid(c))peeks[c]??={total:occupied(c),members:[]}}
      for(const [id,s] of states){
        const list=peeks[s.channel]?.members;
        if(list&&list.length<6)list.push({id,name:displayName(id),avatar:s.avatar,live:!!s.live,muted:!!(s.serverMute||s.mute)});
      }
    }
    const model={peeks,previous:button("Назад",()=>navigate(past,future)),nextPage:button("Вперёд",()=>navigate(future,past)),selfVoice:!!p.discord?.voice,nativeVoiceState:!!p.discord?.voiceState,
      subscriptionHook:!!stopSubscriptions,bulkSeen,addedGuilds,tab,nav,sections,users,discordLocale,moderator,
      radarVersion:"3.2.0",joined:joinedPanel(),roomPanel:roomPanel(),preview,recentLimit:{onInput:guard(setRecentLimit)},capacity:db.limit||15,used:ids.length,
      muteAuto:check("Выключать микрофон перед автопереходом",db.muteOnMove,v=>{db.muteOnMove=v;save();redraw();}),pop:personFacts(popId),popSerial,popKind,accountEpoch:generation,
      facts:personFacts(webProfile||selected),health:diagnostics(),
      healthActions:[button("Скопировать отчёт",copyReport),button("Обновить кэш каналов",()=>void loadChannels(generation))],
      notices:groupedAlerts(),clearAlerts:button("Очистить уведомления",()=>{notifications=[];webNotice=null;}),
      clearRadar:button("Очистить историю",()=>{selectTab(3);confirm=true;webProfile="";redraw();}),
      wide:button("Поиск во всех каналах",()=>{
        const q=search;webProfile="";selectTab(5);search=q;redraw();
      }),confirming:!!plan,profile:!!webProfile,history:!!selected,clearing:confirm,hotkey:"Alt+2",wake,
      channel:current?location(current):"Вне звонка",count:ids.length,pins:ids.filter(id=>db.people[id].pin).length,
      pinsOnline:ids.filter(id=>db.people[id].pin && states.has(id)).length,online:ids.filter(id=>states.has(id)).length,notice:webNotice,frame:webFrame};
    roomCache=null;
    const json=JSON.stringify(model,function(k,v){
      if(v?.webCard)return v.webCard();
      if(typeof v!=="function")return v;
      const item=this;
      return handlers.push(value=>{
        if(k==="onDrop" && typeof value==="string" && valid(value))v(value);
        if(k==="onInput" && typeof value==="string" && value.length<=256)v(value);
        if(k==="onToggle" && typeof value==="boolean")v(value);
        if(k==="onChange" && item.options.some(x=>(typeof x==="string"?x:x.value)===value))v(value);
        if(k==="onPress"){
          if(nav.includes(item) || item.label==="Вся история")webProfile="";
          v();
          if(plan)webProfile="";
        }
      })-1;
    });
    roomCache=null;
    if(link.json!==json){
      link.prior={rev:link.rev,handlers:link.handlers,at:Date.now()};link.json=json;link.rev=(link.rev||Date.now())+1;
    }
    link.handlers=handlers;
    return '{"rev":'+link.rev+',"model":'+json+'}';
  }
  function webCommand(link,text){
    if(text==="OK")return;
    if(!text.startsWith("OK "))throw Error();
    const c=JSON.parse(decodeURIComponent(text.slice(3)));
    const handlers=c.rev===link.rev?link.handlers:link.prior && Date.now()-link.prior.at<2000 && c.rev===link.prior.rev?link.prior.handlers:null;
    if(!handlers || !Number.isInteger(c.id) || !handlers[c.id] || stopped || link!==desk)return;
    const current=p.here?.()?.userId;
    if(current && current!==me)return;
    const handler=handlers[c.id];
    link.rev++;link.json=null;link.prior=null;link.handlers=[];link.changed=true;
    const before=pageState();travel=false;webAction=true;
    try {handler(c.value);} finally {
      webAction=false;
      if(!travel&&!plan&&!confirm&&before.tab<3&&tab<3&&
         (before.tab!==tab||before.selected!==selected||before.webProfile!==webProfile||before.roomPreview!==roomPreview)){
        past.push(before);if(past.length>48)past.shift();future.length=0;
      }
      redraw();
    }
  }
  async function webLoop(){
    while(!stopped){
      await p.sleep(desk?.ready&&!desk.hidden?300:1000);
      if(stopped)return;
      if(desk?.ready && !desk.busy)void sendWindow(desk,true);
    }
  }
  function windowBody(link) {
    if(link.delta)return "VR1\t"+cue+"\nS\tV2\tB\nW\t"+webSnapshot(link);
    const lines=["VR1\t"+cue];
    const own=states.get(me);
    const label=id=>states.get(id)?.name || db.people[id]?.name || names.get(id) || "Участник";
    const place=s=>[guilds.get(s.guild),channels.get(s.channel)].filter(Boolean).join(" / ") || "Голосовой канал";
    const push=(...args)=>lines.push(args.map(deskText).join("\t"));
    push("S","V2",own?place(own):"Вне звонка");
    if(own) for(const [id,s] of states) {
      if(lines.length>=42) break;
      if(id!==me && !s.bot && s.channel===own.channel) push("C",label(id),[...flags(s),presenceText(id)].filter(Boolean).join(" · ") || "В звонке");
    }
    const people=Object.entries(db.people).sort(([a,r],[b,t])=>
      Number(b===db.focus)-Number(a===db.focus)||Number(!!t.pin)-Number(!!r.pin)||Number(states.has(b))-Number(states.has(a))||(t.last||0)-(r.last||0));
    for(const [id,r] of people.slice(0,40)) {
      const s=states.get(id);
      push("R",(r.pin?"★ ":"")+label(id),s?[place(s),...flags(s)].join(" · "):"Нет активного канала");
    }
    for(const e of db.log.slice(0,20)) push("L",stamp(e.time)+" · "+(e.id===me?"Вы":label(e.id)),e.text);
    lines.push("W\t"+webSnapshot(link));
    return lines.join("\n");
  }
  async function sendWindow(link,poll=false) {
    if(!link || link!==desk || link.busy || stopped || !db) return;
    link.busy=true;
    try {
      const options={headers:{"X-VoiceRadar":link.code},redirectHosts:[]};
      const hello=await bounded(p.fetch(localWindow+"pair",{headers:{"X-VoiceRadar":link.code.slice(0,32)},redirectHosts:[]}));
      if(link!==desk) return;
      const token="VR1 "+link.code.slice(32),answer=hello.ok&&hello.text();
      if(answer!==token&&answer!==token+" VOICE")throw Error();
      const bridge=answer!==token;
      if(link.bridge!==bridge){
        link.bridge=bridge;link.force=true;
        if(!bridge){following=undefined;if(watch)delete watch.ticket;}
      }
      const foreground=p.here?.()?.userId;
      if(foreground && foreground!==me) throw Error();
      const now=Date.now();
      const idle=poll && link.delta && !link.force && link.json && link.cue===cue && link.wake===wake &&
        (link.hidden || (now>=link.renderAt && now-link.renderAt<4000));
      let body;
      if(idle) body="VR1\t"+cue+"\nS\tV2\tB\nW\t=";
      else{
        const prev=link.rev;
        body=windowBody(link);
        if(poll && link.delta && prev===link.rev && link.cue===cue && !link.force && now-link.fullAt<5000)body="VR1\t"+cue+"\nS\tV2\tB\nW\t=";
        else link.fullAt=now;
        link.force=false;link.wake=wake;link.cue=cue;link.renderAt=now;
      }
      const reply=await bounded(p.fetch(localWindow+"view",{...options,method:"POST",body}));
      if(link!==desk) return;
      if(!reply.ok) throw Error();
      const response=reply.text();
      if(response==="HIDDEN"){link.delta=true;link.hidden=true;}
      else if(response==="OK2"){link.delta=true;if(link.hidden)link.force=true;link.hidden=false;}
      else if(response==="FULL"){link.hidden=false;link.force=true;}
      else webCommand(link,response);
      if(link!==desk)return;
      if(!link.ready) {link.ready=true;deskStatus="Окно подключено";redraw();}
      link.last=Date.now();
    } catch {
      if(link===desk) {unlinkWindow("Ожидание окна");retryAt=Date.now()+5000;redraw();}
    } finally {
      link.busy=false;
      if(link.changed && link===desk){link.changed=false;void sendWindow(link);}
    }
  }
  function windowControls(sections) {
    const off=!!db?.windowOff;
    const status=off?"Отключено":!p.fetch?"Нет доступа HTTP":windowKey.length!==64?"Запустите Install.ps1":deskStatus;
    sections.push(note("Окно Windows · "+status,
      "После отключения верните связь через настройки Sunbird → VoiceRadar."));
    if(!db || !p.fetch) return;
    sections.push(row(button(off?"Включить окно":"Отключить окно",guard(()=>{
      db.windowOff=!off;save();unlinkWindow("Ожидание окна");autoWindow();redraw();
    })),button("Проверить звук",guard(()=>{
      if(!desk?.ready) return notify("VoiceRadar","Окно не подключено");
      signal(5);void sendWindow(desk);
    }))));
  }
  function service(sections) {
    const [title,status,...lines]=diagnostics();
    sections.push(note(title,status+"\n"+lines.join("\n")),
      row(button("Скопировать отчёт",copyReport),button("Обновить кэш каналов",()=>{
        if(me) void loadChannels(generation);
        else void start();
        redraw();
      })),
      note("Первый запуск","Войдите в голосовой канал и переключите микрофон. Проверьте счётчик обновлений. Отчёт содержит только технические сведения и счётчики."));
    if(!db) return;
    sections.push(check("Запоминать новых собеседников",db.auto!==false,v=>{db.auto=v;save();sync(true);}));
    windowControls(sections);
    sections.push(check("Модерация на эту сессию",moderator,v=>{
      resetMoves();moderator=v;redraw();
    }),note("Права сервера","Действия в разделе «В голосе». Нужны права, кэш ролей и активный аккаунт. Перемещение возможно только внутри сервера."));
    sections.push(
      check("Кнопки управления моим звонком",db.controls,v=>{db.controls=v;leaveUntil=0;save();redraw();}),
      check("Записывать состав и устройства в историю",db.details,v=>{
        db.details=v;
        for(const [id,r] of Object.entries(db.people)){
          if(!v)delete r.observed;
          else rememberState(id,states.get(id),Date.now());
        }
        save();redraw();
      }),
      check("Мои переходы в общей ленте",db.myMoves,v=>{db.myMoves=v;save();redraw();}),
      check("Показывать статус, устройства и игру",db.showStatus!==false,v=>{db.showStatus=v;save();redraw();}),
      check("Уведомлять о входах и переходах отмеченных людей",db.alerts!==false,v=>{db.alerts=v;save();redraw();}),
      check("Также уведомлять о выходах",db.exitAlerts,v=>{db.exitAlerts=v;save();redraw();}),
      check("Также уведомлять о начале эфира и камеры",db.mediaAlerts,v=>{db.mediaAlerts=v;save();redraw();}),
      note("Alt+2","Область действия основной клавиши меняется в разделе «Окно и звук»."),
      {type:"select",title:"Лимит списка",value:String(db.limit || 15),
        options:["5","10","15","25","50","100","150","200"],onChange:guard(v=>{
          setRecentLimit(v);
        })},
      note("Хранение","Уменьшение лимита удаляет старые карточки и их личные журналы. Лента объединяет личные журналы и последние сохранённые события удалённых из-за лимита карточек."),
      row(button("Тест уведомления",()=>{
        if(desk) {signal(5);void sendWindow(desk);}
        notify("VoiceRadar","Уведомления внутри Discord работают");
      })),
      row(button(confirm?"Подтвердить очистку":"Очистить историю и закрепления",()=>{
        if (!confirm) {confirm=true;redraw();return;}
        cancelWatch();resetMoves();
        for(const id of Object.keys(db.people)) forget(id,true);
        db.log=[];confirm=false;save();redraw();
      })));
  }
  function searchBox(title) {
    return {type:"field",title,value:search,onInput:guard(v=>{search=v;resetResults();})};
  }
  // Attach new entries to an observed stay. A snapshot is not proof of a join.
  const visits=new Map(),meetingVisit=new Map();
  let visitCounter=0;
  function beginVisit(id,s,now,exact) {
    const visit={key:now+"-"+(++visitCounter),start:now,exact,place:location(s),channel:s.channel};
    visits.set(id,visit);
    return visit;
  }
  function dayKey(time){
    const d=new Date(time);
    return new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
  }
  function journalPage(rows,time,render){
    const days=new Set();
    let end=0;
    for(const entry of rows){
      days.add(dayKey(time(entry)));
      if(days.size>shownDays)break;
      end++;
    }
    const items=rows.slice(0,end).map(render);
    if(end<rows.length){
      const epoch=selected,limit=shownDays;
      const hidden=rows.slice(end).reduce((n,r)=>n+(r.events?.length||1),0);
      items.push([{type:"older",hidden,onPress:guard(()=>{
        if(selected===epoch&&shownDays===limit){shownDays+=3;redraw();}
      })}]);
    }
    return items;
  }
  // Match activityFeed.ts: newest first, then coalesce adjacent copies of our own move.
  function activityRows(){
    const all=[],ownTimes=new Map();
    for(const id of Object.keys(db.people)){
      for(const e of history(id)){
        all.push(e);
        if(e.ownChannel){
          const key=e.kind+":"+e.ownChannel;
          if(!ownTimes.has(key))ownTimes.set(key,[]);
          ownTimes.get(key).push(e.time);
        }
      }
    }
    for(const e of db.log){
      if(db.people[e.id])continue;
      if(e.id===me && (ownTimes.get("meeting:"+e.to)?.some(t=>Math.abs(t-e.time)<1000)
        ||ownTimes.get("end:"+e.from)?.some(t=>Math.abs(t-e.time)<1000)))continue;
      all.push(e);
    }
    all.sort((a,b)=>b.time-a.time);
    const rows=[];
    for(const e of all){
      const prev=rows.at(-1);
      if(e.ownChannel && prev?.ownChannel===e.ownChannel && prev.kind===e.kind && prev.time-e.time<1000){
        if(!prev.people.some(p=>p.id===e.id))prev.people.push(e);
      }else rows.push({...e,people:[e]});
    }
    return rows;
  }
  function visitsView(id,q,accept) {
    const groups=new Map();
    const current=visits.get(id);
    const ends=new Map();
    let legacy=0;
    for (const e of history(id)) {
      if(e.priorKey) ends.set(e.priorKey,e.time);
      if(e.endAt!=null && e.visit)ends.set(e.visit.key,e.endAt);
      if(!accept(e))continue;
      if(!e.visit){
        groups.set("legacy:"+legacy++,{legacy:true,place:e.name,events:[e],lines:[eventDetail(e)]});
        continue;
      }
      const key=e.visit.key+"@"+dayKey(e.time);
      if(!groups.has(key)) groups.set(key,{...e.visit,events:[],lines:[],end:e.endAt,elapsed:0});
      const group=groups.get(key);
      if(e.endAt!=null) group.end=e.endAt;
      if(e.kind==="end") group.elapsed+=e.elapsed || 0;
      group.events.push(e);group.lines.push(stamp(e.time).slice(6)+"  "+eventDetail(e));
    }
    // The old meeting ends in the same dispatch as the move. Show the destination first.
    const ordered=[...groups.values()].filter(g=>[g.place,...g.lines].join(" ").toLowerCase().includes(q))
      .sort((a,b)=>b.events[0].time-a.events[0].time ||
        (b.start??b.events[0].time)-(a.start??a.events[0].time) ||
        Number(b.events.some(e=>e.priorKey===a.key && !!a.key))-Number(a.events.some(e=>e.priorKey===b.key && !!b.key)));
    const shown=new Set();
    return journalPage(ordered,g=>g.events[0].time,(g,i,list)=>{
      const time=g.events[0].time,eventDate=stamp(time).slice(0,5)+"."+new Date(time).getFullYear();
      if(g.legacy){
        const block=note(eventDate+" · "+g.place,g.lines[0]);
        Object.defineProperty(block,"webCard",{value:()=>({...block,eventDate,timeline:g.events.map(story)})});
        return [block];
      }
      const continuation=shown.has(g.key);
      const live=g.key===current?.key && !continuation;
      shown.add(g.key);
      const end=live?Date.now():(g.end ?? ends.get(g.key));
      const label=continuation?"Продолжение посещения":(g.exact?"Вход ":"Наблюдение с ")+stamp(g.start)+(live?" · сейчас":end!=null?" — "+stamp(end):" · конец неизвестен");
      const together=g.elapsed+(live && active.has(id)?Math.max(0,Date.now()-active.get(id)):0);
      const summary=[label];
      if(end!=null && !continuation) summary.push("По наблюдениям "+duration(Math.max(0,end-g.start)));
      if(together) summary.push("Вместе "+duration(together));
      const previous=list[i+1];
      const linked=previous && !previous.legacy && g.events.some(e=>e.priorKey===previous.key);
      const returned=previous && !previous.legacy && g.events.find(e=>e.returnFrom===previous.key);
      const block=note(eventDate+" · "+g.place,summary.join("\n")+"\n"+g.lines.join("\n"));
      Object.defineProperty(block,"webCard",{value:()=>({...block,eventDate,text:summary.join("\n"),timeline:g.events.map(story),
        fromPlace:linked?previous.place:undefined,absence:returned?duration(returned.absent):undefined,uncertain:!g.exact})});
      return [block];
    });
  }
  function identity(id) {
    const r=db.people[id],s=states.get(id);
    const info=[presenceText(id)];
    if(valid(id) && id.length>=15) {
      const created=new Date(Number((BigInt(id)>>22n)+1420070400000n));
      if(created.getTime()<=Date.now()){
        const age=calendarAge(created.getTime(),Date.now());
        info.push("Аккаунт с "+stamp(created.getTime()).slice(0,5)+"."+created.getFullYear()+" · "+ageLabel(age));
      }
    }
    info.push("Всего вместе "+duration(r.total+(active.has(id)?Math.max(0,Date.now()-active.get(id)):0)));
    if(s) {
      const others=[];
      for(const [other,peer] of states) if(other!==id && peer.channel===s.channel)
        others.push(other===me?"Вы":displayName(other));
      info.push("Сейчас · "+location(s));
      if(others.length) info.push("В канале также · "+others.slice(0,12).join(", ")+(others.length>12?" …":""));
    }
    return info.filter(Boolean).join("\n");
  }
  function journal(sections) {
    const r=db.people[selected];
    if (r) {
      const week=weekCounts(history(selected));
      const stats="За 7 дней по журналу · встреч "+week.meeting+" · входов "+week.join+" · переходов "+week.move;
      sections.push(row(button("Назад",closeHistory)),
        note(r.name,"ID "+selected+"\n"+stats+"\n"+(active.has(selected)?"Сейчас с вами":r.last?"Последняя встреча · "+stamp(r.last):"Нет совместных встреч")+
          (r.left?"\nПоследний выход · "+stamp(r.left):"")),
        profileActions(selected),
        check("Показывать в фокусе над списком",db.focus===selected,on=>{
          if(!db.people[selected]) return;
          setFocus(on?selected:"");
          trim();save();redraw();
        }),
        row(button(removeId===selected?"Подтвердить удаление":"Удалить из радара",()=>{
          if(removeId!==selected){removeId=selected;redraw();return;}
          forget(selected,true);save();selectTab(0);
        })));
    } else sections.push(check("Только закреплённые",pinnedOnly,v=>{pinnedOnly=v;resetResults();}));
    if(r) {
      sections.push(note("О собеседнике",identity(selected)),
        check("Группировать по посещениям",db.byVisit,v=>{db.byVisit=v;save();resetResults();}));
    }
    const kinds={all:[],meet:["meeting","end"],voice:["join","move","leave"],media:["camera","stream"],gap:["gap"]};
    sections.push(searchBox("Поиск по событиям"),{
      type:"select",title:"События",value:eventFilter,
      options:[["all","Все"],["meet","Совместные звонки"],["voice","Входы, выходы, переходы"],
        ["media","Эфиры и камера"],["gap","Перерывы в наблюдении"]].map(([value,label])=>({value,label})),
      onChange:guard(v=>{eventFilter=v;resetResults();})
    });
    const q=search.trim().toLowerCase();
    if(!r)sections.push(check("Только в голосовых каналах",!!db.activityVoice,v=>{db.activityVoice=v;save();resetResults();}));
    const accept=e=>eventFilter==="all" || kinds[eventFilter]?.includes(e.kind || "meeting");
    if(r && db.byVisit)return visitsView(selected,q,accept);
    const matches=e=>[e.name,e.id,db.people[e.id]?.aliases,states.get(e.id)?.aliases,r?eventDetail(e):e.text,stamp(e.time)].join(" ").toLowerCase().includes(q);
    const lines=(r?history(selected):activityRows())
      .filter(accept)
      .flatMap(e=>{
        if(r)return matches(e)?[e]:[];
        const people=e.people.filter(p=>(!db.activityVoice||states.has(p.id))&&(!pinnedOnly||db.people[p.id]?.pin)&&matches(p));
        if(!people.length)return [];
        return [{...people[0],people,name:people.map(p=>p.name).join(", ")}];
      });
    const render=(e,i,list)=>{
        const date=t=>stamp(t).slice(0,5)+"."+new Date(t).getFullYear();
        const day=i===0 || date(list[i-1].time)!==date(e.time)?date(e.time)+" · ":"";
        const point=note(day+e.name+" · "+stamp(e.time).slice(6),eventDetail(e));
        Object.defineProperty(point,"webCard",{value:()=>{
          const mine=!r && !!e.ownChannel;
          const owner=mine?me:e.id;
          const peers=mine?e.people.map(p=>p.id):(e.snapshot?.ids||[]).filter(id=>id!==owner);
          const participants=r?undefined:peers.slice(0,6).map(id=>({
            name:displayName(id),avatar:states.get(id)?.avatar??avatars.get(id),
            onPress:valid(id)&&ui.openUrl?guard(()=>ui.openUrl("discord://-/users/"+id)):undefined
          }));
          return {...point,participants,extraCount:Math.max(0,peers.length-6),eventName:mine?"Вы":e.name,
            eventDate:date(e.time),avatar:states.get(owner)?.avatar??avatars.get(owner),timeline:[story(e)],
            menu:!mine&&db.people[owner]?personMenu(owner,states.get(owner)):undefined,id:owner};
        }});
        const result=[point];
        if(!r && !e.ownChannel && db.people[e.id]) result.push(row(button("История · "+displayName(e.id).slice(0,18),()=>openHistory(e.id))));
        return result;
    };
    return r?journalPage(lines,e=>e.time,render):lines.map((e,i)=>()=>render(e,i,lines));
  }
  function track(id,field) {
    if (!db || readOnly || !valid(id) || id===me || states.get(id)?.bot) return;
    dismissed.delete(id);
    const r=db.people[id] ||= {name:states.get(id)?.name || names.get(id) || id,total:0,last:0};
    if(field==="pin" && !r.pin)r.order=Date.now();
    r[field]=true;
    if(states.get(id)?.aliases)r.aliases=states.get(id).aliases;
    if(states.has(id) && !visits.has(id)) beginVisit(id,states.get(id),Date.now(),false);
    if(states.has(id))rememberState(id,states.get(id),Date.now());
    trim();
    save();
    sync(true);
  }
  function pin(id){track(id,"pin");}
  function unpin(id){
    if(readOnly || !db.people[id]?.pin)return;
    db.people[id].pin=false;trim();save();redraw();
  }
  function setBell(id,on){
    if(on)return track(id,"bell");
    if(readOnly || !db.people[id]?.bell)return;
    db.people[id].bell=false;trim();save();redraw();
  }
  function confirmRemoval(id){
    if(readOnly || !db.people[id])return;
    selectTab(0);openHistory(id);removeId=id;showRadar();
  }
  function displayName(id) {
    return states.get(id)?.name || names.get(id) || db.people[id]?.name || id;
  }
  function flags(s) {
    return [s.serverMute?"микрофон отключён сервером":s.mute && "микрофон выкл.",s.serverDeaf?"звук отключён сервером":s.deaf && "звук выкл.",s.live && "эфир",s.video && "камера"].filter(Boolean);
  }
  function companions() {
    const mine=states.get(me)?.channel;
    let count=0;
    if (mine) for(const [id,s] of states) if (s.channel===mine && id!==me && !s.bot) count++;
    return count;
  }
  // Session-only capacity watch. Never reserve a slot or issue a voice action.
  const voiceRooms=new Map(), capacities=new Map(), liveChannels=new Set();
  let watch, channelMenu, following;
  function toggleTarget(id){
    if(!webAction || !desk?.ready || !desk.bridge || !db.people[id] || id===me)return;
    if(following?.id===id){setFocus("");save();redraw();return}
    if(autoMove || job || watch || plan){
      reportVoice("Сначала завершите очередь или перемещение.");return;
    }
    setFocus(id);
    following={id,link:desk,account:me,times:[]};
    save();checkTarget();redraw();
  }
  function checkTarget(){
    const f=following;
    if(!f)return;
    if(!db?.people[f.id] || db.focus!==f.id || desk!==f.link || me!==f.account ||
        !desk?.ready || autoMove || watch){following=undefined;redraw();return}
    const s=states.get(f.id),now=Date.now();
    if(!s || s.bot || !valid(s.guild) || !valid(s.channel))return;
    if(sameRoom(me,s)){f.seen=s.stay;return}
    if(db.idleOnly && states.has(me))return;
    if(s.stay===f.seen || job || plan || localVoiceBusy)return;
    if(s.stay!==f.next){f.next=s.stay;f.after=now}
    if(now<f.after || now<(f.times.at(-1)||0)+1000*(db.followDelay||0))return;
    const limit=capacities.get(s.channel);
    if(limit>0 && occupied(s.channel)>=limit){
      if(db.queueOff){f.seen=s.stay;reportVoice("Канал заполнен, ожидание отключено")}
      return;
    }
    f.times=f.times.filter(t=>now-t<60000);
    if(f.times.length>=6)return;
    if(db.muteOnMove && states.get(me)?.selfMute!==true){
      if(!f.warned){f.warned=true;reportVoice("Автовход приостановлен до подтверждения выключенного микрофона");}
      return;
    }
    f.warned=false;
    f.times.push(now);f.seen=s.stay;
    void voiceOrder(f.id,s,"join",0,false,f);
  }
  function channelInfo(c,cached=false) {
    if (!valid(c?.id)) return;
    if(!cached) liveChannels.add(c.id);
    if(!cached || !liveChannels.has(c.id)) {
      if(Number(c.type)===2 && valid(c.guild_id)) voiceRooms.set(c.id,{guild:c.guild_id,channel:c.id});
      else if(c.type!=null && Number(c.type)!==2) voiceRooms.delete(c.id);
    }
    const live=cached && liveChannels.has(c.id);
    if (c.name && (!live || !channels.has(c.id))) channels.set(c.id,c.name);
    if (live && capacities.has(c.id)) return;
    if (c.type!=null && Number(c.type)!==2) {
      capacities.set(c.id,0);
    } else if (Number.isInteger(c.user_limit) && c.user_limit>=0) {
      capacities.set(c.id,c.user_limit);
    }
  }
  function occupied(channel) {
    if(roomCounts)return roomCounts.get(channel)||0;
    let count=0;
    for(const s of states.values()) if(s.channel===channel) count++;
    return count;
  }
  function cancelWatch() {
    const old=watch;
    watch=undefined;
    if(typeof old?.dismiss==="function") {
      try { old.dismiss(); } catch {}
    }
  }
  function beginWatch(s) {
    checkClock();
    const limit=capacities.get(s.channel);
    if (!db || !valid(s.guild) || !limit || watch || states.get(me)?.channel===s.channel ||
        occupied(s.channel)<limit) return;
    watch={channel:s.channel,guild:s.guild,available:false};
    redraw();
  }
  function setFocus(id) {
    following=undefined;
    if(watch?.target) cancelWatch();
    if(id) db.focus=id; else delete db.focus;
  }
  function waitForPerson(id) {
    checkClock();
    if(watch || !db || !db.people[id]) return;
    const s=states.get(id);
    if(!s || !valid(s.guild) || s.channel===states.get(me)?.channel) return;
    beginWatch(s);
    if(watch){setFocus(id);watch.target=id;save();}
  }
  function checkWatch() {
    if(watch?.target) {
      const target=watch.target;
      const next=states.get(target);
      if(!next || !valid(next.guild) || db?.focus!==target ||
          next.channel===states.get(me)?.channel) {cancelWatch();return;}
      if(watch.channel!==next.channel) {
        cancelWatch();
        const capacity=capacities.get(next.channel);
        if(!capacity) {
          notify("VoiceRadar · Смена канала",displayName(target)+" · "+location(next)+" · ожидание снято");
          return;
        }
        watch={channel:next.channel,guild:next.guild,available:false,target};
      }
    }
    const w=watch;
    if (!w) return;
    if(w.ticket && (w.ticket.stay!==states.get(me)?.stay || Date.now()>=w.ticket.end || w.ticket.link!==desk || db?.muteOnMove))delete w.ticket;
    const limit=capacities.get(w.channel);
    if (!limit || states.get(me)?.channel===w.channel) {cancelWatch();return;}
    const count=occupied(w.channel);
    const available=count<limit;
    if (available===w.available) return;
    const old=w.dismiss;
    w.available=available;
    w.dismiss=undefined;
    const revision=w.revision=(w.revision || 0)+1;
    if (typeof old==="function") {try {old();} catch {}}
    if (!available) return;
    if(desk) signal(5);
    if(w.ticket && !plan && !job && !autoMove && !localVoiceBusy){
      void voiceOrder(w.channel,w,"join",0,true,w.ticket);
      redraw();return;
    }
    if(w.auto && !plan && !job && !autoMove && moderator && Date.now()<w.auto.until && sameStay(me,w.auto.own)) {
      const own=w.auto.own;
      cancelWatch();
      void runMoves({list:[{id:me,from:own}],to:w,own,guild:w.guild,title:"Переход по очереди",mode:"slot"});
      return;
    }
    try {
      webNotice={title:"VoiceRadar",body:"Появилось место · "+location(w),at:Date.now(),
        channel:ui.openUrl?button("Открыть канал",()=>{if(w===watch && w.available && w.revision===revision)openChannel(w);}):undefined};
      notifications.unshift(Object.assign(webNotice,{key:++noticeSerial,count:1}));
      if(!desk?.ready)w.dismiss=ui.notify({
        title:"VoiceRadar · Возможно, есть место",
        body:location(w)+" · "+count+" из "+limit+" по данным Phoenix",
        durationMs:12000,
        onPress:guard(()=>{
          checkClock();
          if(w!==watch || !w.available || w.revision!==revision) return;
          if(ui.openUrl) openChannel(w);
          else {selectTab(5);focusChannel=w.channel;showRadar();}
        })
      });
    } catch {errors.add("Баннер ожидания недоступен");}
  }
  function focusStatus(sections) {
    const id=db?.focus;
    if(!id || !db.people[id]) return;
    const s=states.get(id);
    const name=displayName(id);
    const actions=[button("История",()=>{selectTab(0);openHistory(id);}),
      button(following?.id===id?"Остановить следование":"Снять фокус",()=>{setFocus("");trim();save();redraw();})];
    sections.push(note((following?.id===id?"Следование · ":"Фокус · ")+name,s?location(s)+" · "+occupied(s.channel)+" чел.":"Нет свежих данных о голосовом канале"),row(...actions));
    if(s && s.channel!==states.get(me)?.channel) {
      const links=[...localActions(id,s),...channelActions(s,id)];
      if(links.length) sections.push(row(...links));
    }
  }
  function watchStatus(sections) {
    const w=watch;
    if(!w) return;
    const count=occupied(w.channel), limit=capacities.get(w.channel);
    const own=states.get(me);
    if(w.auto && (!sameStay(me,w.auto.own) || Date.now()>=w.auto.until)) delete w.auto;
    if(w.ticket && (Date.now()>=w.ticket.end || db.muteOnMove || w.ticket.stay!==own?.stay))delete w.ticket;
    if(desk?.bridge && desk.ready && !w.available && !w.auto && !job && !plan && !autoMove && !db.muteOnMove){
      sections.push(row(button(w.ticket?"Отключить автовход":"Войти, когда будет место",()=>{
        if(!webAction || watch!==w || w.available || w.auto || !desk?.ready || own?.stay!==states.get(me)?.stay)return;
        if(w.ticket)delete w.ticket;
        else w.ticket={link:desk,end:Date.now()+1800000,stay:own?.stay};
        redraw();
      })));
    }
    if(moderator && !w.ticket && !w.target && !w.available && own?.guild===w.guild && !autoMove && !job && !plan)
      sections.push(row(button(w.auto?"Отключить автопереход":"Перейти при освобождении",()=>{
        if(watch!==w || w.ticket || !moderator || !sameRoom(me,own)) return;
        if(w.auto) delete w.auto;
        else w.auto={own,until:Date.now()+1800000};
        redraw();
      })));
    sections.push(note((w.available?"Возможно, есть место":"Жду место")+" · "+location(w),
      (w.target?"По каналу "+displayName(w.target)+" · ":"")+count+" из "+limit+(w.ticket?" · один автовход в течение 30 минут":w.auto?" · автопереход до 30 мин":" по данным Phoenix. Подключение вручную.")),
      row(...(w.available?channelActions(w):[]),button("Отменить ожидание",()=>{
        if (w===watch) {cancelWatch();redraw();}
      })));
  }
  function openChannel(s) {
    try {ui.openUrl("discord://channels/"+s.guild+"/"+s.channel);}
    catch {notify("VoiceRadar","Канал не открылся. Скопируйте ссылку.");}
  }
  function channelActions(s,target) {
    if (!valid(s.guild) || !valid(s.channel)) return [];
    const path="channels/"+s.guild+"/"+s.channel;
    const actions=[button("Копировать ссылку",()=>{
      try {ui.copy("https://discord.com/"+path);ui.toast?.("Ссылка скопирована");}
      catch {notify("VoiceRadar","Не удалось скопировать ссылку");}
    })];
    if (ui.openUrl) actions.unshift(button("Открыть канал",()=>openChannel(s)));
    if (desk?.bridge && !target && !sameRoom(me,s))actions.unshift(button("Войти в голосовой канал",()=>{
      if(s===watch && !watch.available)return;
      if(s.revision && watch!==s)return;
      void voiceOrder(s.channel,s,"join",0,true);
    }));
    const limit=capacities.get(s.channel);
    if (!watch && limit && states.get(me)?.channel!==s.channel && occupied(s.channel)>=limit)
      actions.push(target && db.people[target]?button("Ждать с "+displayName(target).slice(0,14),()=>waitForPerson(target),true):button("Ждать место",()=>beginWatch(s),true));
    return actions;
  }
  // Only act on the currently displayed call. Never retry a toggle automatically.
  let callSince, pendingVoice, leaveUntil=0, voiceMessage="", callRevision=0;
  function resetCall() {
    callRevision++;
    pendingVoice=undefined;leaveUntil=0;callSince=undefined;voiceMessage="";
  }
  function trackCall(old,next) {
    if(old?.channel!==next?.channel) {
      resetCall();
      if(next) callSince=Date.now();
    }
    if(pendingVoice && next && pendingVoice.field &&
       next[pendingVoice.field]!==pendingVoice.value) {
      pendingVoice=undefined;
      voiceMessage="";
    }
  }
  async function runVoice(action,revision) {
    checkClock();
    const own=states.get(me);
    if(!own || revision!==callRevision || pendingVoice || !db?.controls || stopped || !webAction || tab!==4 || selected) return;
    try {
      const foreground=p.here?.()?.userId;
      if(foreground && foreground!==me) {notify("VoiceRadar","Аккаунт изменился. Откройте панель заново.");return;}
    } catch {return;}
    if(!["toggleMute","toggleDeafen","leave"].includes(action)) return;
    if(action==="leave" && Date.now()>=leaveUntil) {
      leaveUntil=Date.now()+8000;redraw();return;
    }
    leaveUntil=0;
    const field=action==="toggleMute"?"selfMute":action==="toggleDeafen"?"selfDeaf":null;
    const token={field,value:own[field],start:Date.now()};
    pendingVoice=token;
    voiceMessage="Ожидание подтверждения от Phoenix";
    redraw();
    try {
      if(action==="toggleMute" && p.discord.setSelfMute && typeof own.selfMute==="boolean")
        await p.discord.setSelfMute(!own.selfMute,own.channel);
      else if(action==="toggleDeafen" && p.discord.setSelfDeaf && typeof own.selfDeaf==="boolean")
        await p.discord.setSelfDeaf(!own.selfDeaf,own.channel);
      else await p.discord.voice(action);
    } catch {
      if(token!==pendingVoice) return;
      pendingVoice=undefined;
      voiceMessage="Команда недоступна или отклонена. Проверьте управление в Discord.";
      redraw();
    }
  }
  function myCall(sections) {
    const s=states.get(me);
    if(!s) return;
    const rev=callRevision;
    const info=[location(s),occupied(s.channel)+" чел."];
    if(callSince!=null) info.push("Наблюдаю "+duration(Math.max(0,Date.now()-callSince)));
    sections.push(note("Мой звонок",info.join(" · ")+"\n"+(flags(s).join(" · ") || "Нет отмеченных ограничений")));
    if(!db.controls) return;
    if(!p.discord?.voice) {
      sections.push(note("Управление недоступно","Эта сборка Sunbird не предоставляет discord.voice."));
      return;
    }
    if(voiceMessage) sections.push(note("Управление",voiceMessage));
    if(pendingVoice) return;
    if(leaveUntil>Date.now()) {
      sections.push(row({...button("Выйти из звонка",()=>runVoice("leave",rev)),danger:true},
        button("Остаться",()=>{leaveUntil=0;redraw();})));
      return;
    }
    sections.push(row(button(s.selfMute?"Вкл. микрофон":s.selfMute===false?"Выкл. микрофон":"Микрофон",()=>runVoice("toggleMute",rev),!!s.selfMute),
      button(s.selfDeaf?"Вкл. звук":s.selfDeaf===false?"Выкл. звук":"Звук",()=>runVoice("toggleDeafen",rev),!!s.selfDeaf),
      button("Выйти…",()=>runVoice("leave",rev))));
  }
  const presence=new Map();
  function readPresence(v) {
    if(!v) return;
    if(Array.isArray(v)) {for(const x of v) readPresence(x);return;}
    const id=v.user?.id || v.user_id;
    if(!valid(id)) return;
    rememberAvatar(v.user,id);
    if(v.status==="offline" || v.status==="invisible") {presence.delete(id);return;}
    const old=presence.get(id);
    const deviceLabels={desktop:"ПК",mobile:"Телефон",web:"Браузер",embedded:"Консоль",vr:"VR"};
    const statusLabels={online:"В сети",idle:"Отошёл",dnd:"Не беспокоить"};
    const devices=v.client_status?Object.entries(deviceLabels)
      .filter(([k])=>Object.prototype.hasOwnProperty.call(statusLabels,v.client_status[k])).map(([,label])=>label):old?.devices || [];
    const game=Array.isArray(v.activities)?v.activities.find(a=>a?.type===0 && typeof a.name==="string")?.name:old?.game;
    const status=Object.prototype.hasOwnProperty.call(statusLabels,v.status)?statusLabels[v.status]:old?.status;
    if(!status && !devices.length && !game) return;
    if(presence.size>=10000 && !presence.has(id)) presence.delete(presence.keys().next().value);
    presence.set(id,{devices,status,game:game?.slice(0,80)});
  }
  function presenceText(id) {
    const info=presence.get(id);
    if(!info || db?.showStatus===false) return "";
    return [info.status,...info.devices,info.game].filter(Boolean).join(" · ");
  }
  function profileActions(id) {
    const actions=[button("Копировать ID",()=>{try{ui.copy(id);ui.toast?.("ID скопирован");}catch{notify("VoiceRadar","Не удалось скопировать ID");}})];
    if(ui.openUrl && valid(id)) actions.unshift(button("Профиль",()=>{
      try {ui.openUrl("discord://-/users/"+id);} catch {notify("VoiceRadar","Не удалось открыть профиль");}
    }));
    const s=states.get(id);
    if(s && valid(s.guild)) actions.push(button("Канал",()=>{webProfile="";selectTab(5);focusChannel=s.channel;}));
    return row(...actions);
  }
  // Keep preview URLs only on the live stream object. A new broadcast gets a new object.
  let profileTab, lastProfile="", previewBusy, cooldown=0, hideFrame, mediaFilter="";
  const frameOwners=new Set();
  function expireFrames(all=false) {
    for(const id of frameOwners) {
      const stream=states.get(id)?.broadcast;
      if(!all && cachedFrame(stream)) continue;
      if(stream) delete stream.frame;
      frameOwners.delete(id);
      if(!all) refreshProfile(id);
    }
  }
  function refreshProfile(id) {
    try { profileTab?.update?.(id); } catch { errors.add("Обновление профиля недоступно"); }
  }
  function clearFrame() {
    webFrame=null;
    try { hideFrame?.(); } catch {}
    hideFrame=undefined;
  }
  function showFrame(id,frame) {
    clearFrame();
    try {
      webFrame={url:frame.url,at:Date.now()};
      hideFrame=ui.notify({title:displayName(id)+" · LIVE",body:location(states.get(id)),
        durationMs:8000,image:frame.url,imageShape:"square"});
    } catch {notify("VoiceRadar","Не удалось показать кадр");}
  }
  function cachedFrame(stream) {
    const frame=stream?.frame;
    return frame && Date.now()>=frame.at && Date.now()-frame.at<60000 ? frame : null;
  }
  async function preview(id,stream,banner) {
    if(!stream || states.get(id)?.broadcast!==stream) return;
    const cached=cachedFrame(stream);
    if(cached) {
      if(banner) showFrame(id,cached);
      refreshProfile(id);
      return;
    }
    if(previewBusy || Date.now()<cooldown || Date.now()<stream.retry) {
      notify("VoiceRadar","Подождите перед повторной загрузкой кадра.");
      return;
    }
    const epoch=generation;
    const current=()=>!stopped && epoch===generation && states.get(id)?.broadcast===stream;
    previewBusy=stream;
    cooldown=Date.now()+2000;
    let message="Кадр сейчас недоступен", delay=30000;
    try {
      const result=await Promise.race([
        p.discord.get("/streams/"+encodeURIComponent(stream.key)+"/preview"),
        p.sleep(12000).then(()=>({status:408}))
      ]);
      if(!current()) return;
      if(result.status===429) {
        delay=60000;
        try { delay=Math.max(delay,Math.ceil(Number(result.json().retry_after)||0)*1000); } catch {}
        cooldown=Date.now()+delay;
        message="Discord ограничил запросы. Повторите позже.";
      } else if(result.status===403) message="Нет доступа к кадру трансляции";
      else if(result.ok) {
        const url=result.json()?.url;
        if(typeof url==="string" && /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\/[^\s\\]+$/i.test(url)) {
          frameOwners.add(id);
          stream.frame={url,at:Date.now()};
          if(banner) showFrame(id,stream.frame);
          return;
        }
      }
    } catch {}
    finally {
      if(previewBusy===stream) previewBusy=undefined;
      if(current()) {
        if(!cachedFrame(stream)) {
          stream.retry=Date.now()+delay;
          notify("VoiceRadar",message);
        }
        refreshProfile(id);
      }
    }
  }
  function previewButton(id,s,banner=true) {
    const stream=s?.broadcast;
    return stream && p.discord?.get ? button("Кадр эфира",()=>void preview(id,stream,banner)) : null;
  }
  function profileView(ctx) {
    const id=ctx.userId;
    if(!db || !valid(id) || id===me || (ctx.currentUserId && ctx.currentUserId!==me)) return [];
    lastProfile=id;
    const r=db.people[id], s=states.get(id), frame=cachedFrame(s?.broadcast);
    const blocks=[{type:"entry",title:displayName(id),avatar:s?.avatar??avatars.get(id),
      subtitle:presenceText(id) || undefined,
      text:s?[location(s),...flags(s)].join(" · "):"Нет данных об активном звонке",
      images:frame?[frame.url]:[]}];
    const action=(label,fn)=>blocks.push({type:"button",label,onPress:guard(fn)});
    const shot=previewButton(id,s,false);
    if(shot) action(frame?"Показать сохранённый кадр":shot.label,frame?()=>void preview(id,s.broadcast,true):shot.onPress);
    if(s && valid(s.guild) && ui.openUrl) action("Открыть канал",()=>{
      const now=states.get(id);
      if(now?.channel===s.channel && now.guild===s.guild) openChannel(now);
      else refreshProfile(id);
    });
    if(!s?.bot && !readOnly){
      const edit=fn=>()=>{fn();refreshProfile(id);};
      if(!r)action("Добавить в радар",edit(()=>track(id,"manual")));
      const pinned=!!r?.pin, bell=!!r?.bell;
      action(pinned?"Открепить":"Закрепить",edit(()=>pinned?unpin(id):pin(id)));
      action(bell?"Отключить уведомления":"Уведомлять",edit(()=>setBell(id,!bell)));
      if(r)action("Удалить из радара",()=>confirmRemoval(id));
    }
    if(r) {
      const total=r.total+(active.has(id)?Math.max(0,Date.now()-active.get(id)):0);
      blocks.push(note("Вместе · "+duration(total),history(id).slice(0,5).map(e=>stamp(e.time)+" · "+e.text).join("\n") || "Нет событий"));
      action("Вся история",()=>{selectTab(0);openHistory(id);if(!webAction) showRadar();});
    }
    action("Обновить",()=>refreshProfile(id));
    return blocks;
  }
  function directory(sections) {
    const mine=states.get(me)?.channel;
    const scoped=tab===4 ? mine : focusChannel;
    if(tab===4) myCall(sections);
    if(tab===5 && moderator && mine && !job && !plan && !autoMove) {
      const own=states.get(me);
      const destinations=[...voiceRooms.values()].filter(r=>r.guild===own.guild && r.channel!==mine).sort((a,b)=>location(a).localeCompare(location(b)));
      if(destinations.length) sections.push({type:"select",title:"Перенести мой канал, включая меня",value:"",
        options:[{label:"Выберите канал назначения",value:""},...destinations.map(r=>({value:r.channel,label:location(r)+" · "+occupied(r.channel)+" чел."}))],
        onChange:guard(id=>{
          const dest=voiceRooms.get(id);
          if(!dest || dest.guild!==own.guild || !sameRoom(me,own) || id===mine) return;
          const ids=[...states.keys()].filter(i=>i!==me && sameRoom(i,own));
          requestMove([...ids,me],dest,"Мой канал сюда");
        })});
    }
    if (tab===4 && !mine) {
      sections.push(note("Со мной","Пока нет данных о вашем звонке. Войдите в голосовой канал."));
      return [];
    }
    if (focusChannel) sections.push(row(button("Все каналы",()=>{focusChannel=search="";resetResults();})));
    sections.push(searchBox("Имя, никнейм, ID, сервер или канал"));
    sections.push(row(...[["","Все"],["live","Эфиры"],["video","Камеры"]].map(([key,label])=>
      button(label,()=>{mediaFilter=key;resetResults();},mediaFilter===key))));
    const q=search.toLowerCase().trim();
    const groups=new Map();
    for(const [id,s] of states) {
      if(id===me || s.bot || (scoped && scoped!==s.channel)) continue;
      if(!groups.has(s.channel)) groups.set(s.channel,[]);
      groups.get(s.channel).push(id);
    }
    const items=[];
    for(const [channel,ids] of groups) {
      const first=states.get(ids[0]), place=location(first);
      const count=ids.length+(channel===mine?1:0);
      for(const id of ids) {
        const s=states.get(id), name=displayName(id);
        if(mediaFilter && !s[mediaFilter]) continue;
        if(![name,s.aliases,id,channel,place].join(" ").toLowerCase().includes(q)) continue;
        items.push({id,s,name,place,count});
      }
    }
    items.sort((a,b)=>Number(b.s.channel===mine)-Number(a.s.channel===mine) ||
      a.place.localeCompare(b.place) || a.s.channel.localeCompare(b.s.channel) || a.name.localeCompare(b.name));
    sections.push(note("Найдено · "+items.length,"По последним данным Phoenix, без ботов. Список может быть неполным."));
    // Build controls lazily as the directory is expanded.
    return items.map(({id,s,name,place,count},i)=>()=>{
      const rows=[];
      if(i===0 || items[i-1].s.channel!==s.channel) {
        const limit=capacities.get(s.channel);
        rows.push(note(place,limit?occupied(s.channel)+" из "+limit+" мест по данным Phoenix":count+" чел. по данным клиента"));
        const actions=channelActions(s);
        if (actions.length) rows.push(row(...actions));
        rows.push(...groupActions(s));
      }
      const actions=[];
      const shot=previewButton(id,s);if(shot) actions.push(shot);
      if(!db.people[id]) actions.push(button("Добавить в радар",()=>track(id,"manual")));
      if(!db.people[id]?.pin) actions.push(button("Закрепить",()=>pin(id)));
      if(db.people[id]) actions.push(button("История",()=>openHistory(id)));
      if(!scoped) actions.push(button("Состав",()=>{focusChannel=s.channel;search="";resetResults();}));
      const item=note((db.people[id]?.pin?"★ ":"")+name,[...flags(s),presenceText(id)].filter(Boolean).join(" · ") || "В голосовом канале");
      Object.defineProperty(item,"webCard",{value:()=>({...item,...personMeta(id,s),live:s.live,avatar:s.avatar})});
      rows.push(item);
      if(actions.length) rows.push(row(...actions));
      rows.push(...moderationRows(id,s));
      return rows;
    });
  }
  function appearance(sections) {
    const choice=(title,key,values,defaultValue)=>({
      type:"select",title,value:String(db[key]??defaultValue),
      options:values.map(([value,label])=>({value:String(value),label})),
      onChange:guard(value=>{
        if(!values.some(([n])=>String(n)===value)) return;
        db[key]=Number(value);save();resetResults();
      })
    });
    sections.push(note("Оформление","Изменения применяются сразу и сохраняются для этого аккаунта."),
      check("Кнопка на панели аккаунта",!db.panelOff,on=>{
        db.panelOff=!on;save();syncPanel();redraw();
      }),
      check("Компактные карточки",db.compact,v=>{db.compact=v;save();redraw();}),
      check("Сначала в голосе · Недавние",db.voiceFirst,v=>{db.voiceFirst=v;save();redraw();}),
      {type:"lookup",title:"Сайт профиля",value:db.lookupSite||"",onInput:guard(value=>{
        const url=value.trim();
        if(url && !lookupSite(url)){notify("VoiceRadar","Нужна HTTPS-ссылка с {id} в пути или параметрах.");return;}
        db.lookupSite=url;save();redraw();notify("VoiceRadar",url?"Сайт добавлен в меню карточки":"Сайт отключён");
      })},
      check("Кадр при наведении на LIVE",db.hoverPreview!==false,v=>{db.hoverPreview=v;save();redraw();}),
      check("Выключать микрофон перед автопереходом",db.muteOnMove,v=>{db.muteOnMove=v;save();redraw();}),
      check("Ждать свободное место при следовании",!db.queueOff,v=>{db.queueOff=!v;save();redraw();}),
      check("Фоновые подписки на серверы",!db.disableBackground,v=>{db.disableBackground=!v;save();redraw();}),
      choice("Лимит серверов","watchLimit",Array.from({length:20},(_,i)=>[(i+1)*10,String((i+1)*10)]),100),
      check("Следовать только вне звонка",db.idleOnly,v=>{db.idleOnly=v;save();redraw();}),
      {type:"cooldown",title:"Интервал следования",value:db.followDelay??0,onInput:guard(raw=>{
        if(typeof raw!=="string"||!/^\d{1,3}(?:[.,]\d+)?$/.test(raw))return;
        const seconds=Number(raw.replace(",","."));
        if(!Number.isFinite(seconds)||seconds>300)return;
        db.followDelay=Math.floor(seconds*1000)/1000;save();redraw();
      })},
       choice("Участников за один шаг","moveBatch",[[1,"Осторожно · 1"],[4,"Быстро · 4"],[8,"Мгновенно · 8"]],4),
      choice("Отмечать вход и выход из общего звонка","highlight",[1,2,3,4,5].map(n=>[n,n+" мин"]),1),
      row(button("Сбросить оформление",()=>{
        for (const k of ["compact","rows","width","highlight","voiceFirst","pos"]) delete db[k];
        save();resetResults();
      })));
  }
  function arrange(id,offset) {
    const pins=Object.entries(db.people).filter(([,r])=>r.pin).sort(pinOrder);
    const index=pins.findIndex(([key])=>key===id);
    if(index<0) return;
    const dest=Math.max(0,Math.min(pins.length-1,index+offset));
    pins.splice(dest,0,pins.splice(index,1)[0]);
    const now=Date.now();
    pins.forEach(([,r],i)=>{r.order=now-i;});
    save();redraw();
  }
  function pinOrder(a,b) {
    return (b[1].order || 0)-(a[1].order || 0) || b[1].last-a[1].last;
  }
  function personCard(id,r,s,count) {
    const now=Date.now(), elapsed=active.has(id)?Math.max(0,now-active.get(id)):0;
    const title=[(r.pin?"★ ":"")+displayName(id)];
    if(active.has(id)) title.push("с вами");
    if(s?.live) title.push("LIVE");
    const mark=marks.get(id);
    if(mark && now-mark.at<(db.highlight??1)*60000) title.push(mark.join?"↗ вход":"↘ выход");
    const place=s?location(s):r.place;
    const limit=s && capacities.get(s.channel);
    const details=[s?"● "+place+" · "+count+(limit?"/"+limit:"")+" чел.":
      place?"Последний общий канал · "+place:"Нет общего звонка"];
    if(!db.compact) {
      if(presenceText(id)) details.push(presenceText(id));
      const times=["Вместе "+duration(r.total+elapsed)];
      if(active.has(id)) times.push("Сейчас "+duration(elapsed));
      else if(r.last) times.push("Встреча "+stamp(r.last));
      if(!s && r.left) times.push("Выход "+stamp(r.left));
      details.push(times.join(" · "));
    } else title.push(duration(r.total+elapsed));
    if(s) {
      const labels=flags(s).filter(label=>label!=="эфир");
      if(s.live && streams.has(id)) labels.push("Эфир "+duration(Math.max(0,now-streams.get(id))));
      if(labels.length) details.push(labels.join(" · "));
    }
    const controls=[
      button(r.pin?"Открепить":"Закрепить",()=>{r.pin=!r.pin;r.order=Date.now();trim();save();redraw();},r.pin),
      button("История",()=>openHistory(id)),
      button(r.bell?"Уведомления ✓":"Уведомлять",()=>{r.bell=!r.bell;trim();save();redraw();},!!r.bell)
    ];
    const extra=[];
    const shot=previewButton(id,s);if(shot) extra.push(shot);
    if(s) extra.push(button("Состав",()=>{selectTab(5);focusChannel=s.channel;}));
    if(tab===1 && !search && !onlyVoice) extra.push(
      button("↑",()=>arrange(id,-1)),button("↓",()=>arrange(id,1)),button("Наверх",()=>arrange(id,-Infinity)));
    const card=note(title.join(" · "),details.join("\n"));
    Object.defineProperty(card,"webCard",{value:()=>({type:"person",title:displayName(id),text:card.text,
      minutes:active.has(id)?0:r.last?Math.max(0,Math.floor((now-(r.left||r.last))/60000)):null,
      remove:button("Удалить из радара",()=>{if(db.people[id]===r){openHistory(id);removeId=id;redraw();}}),...personMeta(id,s),
      mark:title.find(x=>typeof x==="string" && (x==="↗ вход" || x==="↘ выход")),avatar:s?.avatar??avatars.get(id),live:!!s?.live,withMe:active.has(id),online:!!s,pinned:!!r.pin,
      roomKey:s?.channel,room:s?button("Состав",()=>{
        if(!sameStay(id,s))return;
        roomPreview={id,channel:s.channel,guild:s.guild};
        redraw();
      }):undefined,
      profile:{onPress:guard(()=>{webProfile=id;})},
      onDrop:tab===1 && !search && !onlyVoice?guard(source=>{
        const order=Object.entries(db.people).filter(([,x])=>x.pin).sort(pinOrder).map(([key])=>key);
        if(source!==id && order.includes(source) && order.includes(id))arrange(source,order.indexOf(id)-order.indexOf(source));
      }):undefined,
      actions:[...(s?channelActions(s,id):[]),button(db.focus===id?"Снять фокус":"В фокус",()=>{
        if(db.people[id]){setFocus(db.focus===id?"":id);trim();save();redraw();}
      },db.focus===id)]})});
    return [card,row(...controls),...(extra.length?[row(...extra)]:[])];
  }
  let returnToList;
  function openHistory(id) {
    webProfile="";
    if(!db.people[id]) return;
    void loadMemberFacts(id);returnToList={search};
    selected=id;search="";eventFilter="all";resetResults();
  }
  function closeHistory() {
    selected="";
    search=returnToList?.search || "";
    returnToList=undefined;
    removeId="";eventFilter="all";redraw();
  }
  function people(sections) {
    sections.push(searchBox("Поиск по имени, ID или каналу"),
      check("Только в голосовых каналах",onlyVoice,v=>{onlyVoice=v;resetResults();}));
    const q=search.trim().toLowerCase(),counts=new Map();
    const link=/^https:\/\/(?:www\.)?discord\.com\/channels\/([1-9]\d{15,19})\/([1-9]\d{15,19})\/?$/.exec(q);
    if(desk?.bridge && link && link[1]!==link[2] && [link[1],link[2]].every(n=>BigInt(n)<(1n<<64n))){
      const dest={guild:link[1],channel:link[2]};
      sections.push(note("Голосовой канал",location(dest)),
        row(button("Войти по ссылке",()=>{
          if(search.trim().toLowerCase()===q)void voiceOrder(dest.channel,dest,"join",0,true);
        },true)));
    }
    for(const s of states.values()) counts.set(s.channel,(counts.get(s.channel)||0)+1);
    if(/^[1-9][0-9]{15,19}$/.test(q) && q!==me && !db.people[q]?.pin && !states.get(q)?.bot)
      sections.push(row(button("Закрепить по ID",()=>{pin(q);selectTab(1);})));
    if(desk?.bridge&&q.length>=2&&!link){
      const matches=[];
      for(const room of voiceRooms.values()){
        if(!valid(room.guild)||!valid(room.channel)||sameRoom(me,room))continue;
        if(q===room.channel||location(room).toLowerCase().includes(q))matches.push(room);
        if(matches.length>=5)break;
      }
      if(matches.length)sections.push(note("Голосовые каналы","Выберите канал для входа."),
        ...matches.map(room=>row(button("Войти · "+location(room),()=>{
          if(voiceRooms.get(room.channel)===room && search.trim().toLowerCase()===q)void voiceOrder(room.channel,room,"join",0,true);
        }))));
    }
    const entries=Object.entries(db.people).filter(([,r])=>tab!==1 || r.pin)
      .sort((a,b)=>tab===1?pinOrder(a,b):
        (db.voiceFirst && Number(states.has(b[0]))-Number(states.has(a[0]))) || b[1].last-a[1].last);
    return entries.flatMap(([id,r])=>{
      const s=states.get(id), place=s?location(s):r.place;
      if((onlyVoice && !s) || ![displayName(id),s?.aliases,r.aliases,id,place].join(" ").toLowerCase().includes(q)) return [];
      return [()=>personCard(id,r,s,counts.get(s?.channel))];
    });
  }
  function view(windowView=false) {
    const sections=[row(...["Недавние","Закреплённые","Лента","Сервис"].map((t,i)=>button(t,()=>selectTab(i),i===tab)))];
    sections.push(row(button("Со мной",()=>selectTab(4),tab===4),button("В голосе",()=>selectTab(5),tab===5)));
    if (readOnly || errors.has("Не удалось сохранить данные"))
      sections.push({type:"notice",variant:"danger",title:"Проблема с хранилищем",text:"Изменения могут не сохраниться. Подробности в разделе «Сервис»."});
    if (gaps && !states.has(me)) sections.push(note("Была пауза в работе клиента","Для возобновления учёта нужна свежая информация о звонке."));
    if((tab<2 || following) && !selected) focusStatus(sections);
    watchStatus(sections);
    modStatus(sections);
    if(tab===3) {service(sections);if(db) appearance(sections);}
    else if(!db) sections.push(note("Ожидание","Откройте Discord через Sunbird и войдите в аккаунт."));
    else {
      const items=tab===2 || selected?journal(sections):tab>=4?directory(sections):people(sections);
      if(!items.length && tab!==4)
        sections.push(note("Нет записей",tab>=4?"Нет подходящих участников по данным клиента. Проверьте поиск.":"Войдите в голосовой канал с другими участниками или измените фильтр."));
      const feed=windowView===true && tab===2 && !selected;
      const end=feed?activityDepth:windowView===true && tab>=4 && !selected?directoryDepth:items.length;
      for(const item of items.slice(0,end))sections.push(...(typeof item==="function"?item():item));
      if(feed && end<items.length)sections.push({type:"older",hidden:items.length-end,onPress:guard(()=>{
        if(activityDepth===end){activityDepth+=60;redraw();}
      })});
      else if(end<items.length)sections.push({type:"more",onPress:guard(()=>{
        if(directoryDepth===end){directoryDepth+=40;redraw();}
      })});
    }
    return {sections};
  }
  let wake=0;
  function showRadar(profile=""){
    if(!db)return;
    if(db.windowOff){db.windowOff=false;save();}
    webProfile=profile;
    wake=Date.now();
    retryAt=0;autoWindow();redraw();
  }
  function redraw() {
    if (pending || stopped) return;
    pending=true;
    p.sleep(150).then(()=>{
      pending=false;
      if (stopped) return;
      refreshCounter();
      if(desk){desk.renderAt=0;if((!desk.hidden || desk.wake!==wake) && Date.now()-desk.last>=800)void sendWindow(desk);}
    });
  }
  async function tick() {
    while (!stopped) {
      await p.sleep(5000);
      if (stopped) return;
      checkClock();
      if(undoMoves.length) {updateUndo();if(!undoMoves.length) redraw();}
      if(plan && Date.now()>=plan.expires){
        if(plan.optIn)moderator=false;
        plan=undefined;redraw();
      }
      expireFrames();checkAuto();checkTarget();autoWindow();
      if(pendingVoice && Date.now()-pendingVoice.start>=10000) {
        pendingVoice=undefined;
        voiceMessage="Нет подтверждения. Проверьте состояние в Discord перед повтором.";
        redraw();
      }
      const hadMarks=marks.size>0;
      for(const [id,m] of marks) if(Date.now()-m.at>=(db?.highlight??1)*60000) marks.delete(id);
      if (desk && (active.size || streams.size || hadMarks || tab===4)) redraw();
    }
  }
  void tick();void webLoop();
  let settingsEntry;
  try {profileTab=ui.addProfileTab?.({title:"VoiceRadar",render:profileView});}
  catch {errors.add("Вкладка профиля недоступна");}
  try {
    settingsEntry=ui.addSettingsEntry?.({label:"VoiceRadar",onPress:()=>{
      selectTab(3);
      showRadar();
    }});
  } catch {errors.add("Раздел настроек недоступен");}
  p.onAccountSwitch?.(id=>{
    generation++;
    disconnect();
    identify(id);
    refreshProfile();lastProfile="";

    redraw();
  });
  const extraMenus=[];
  let panelButton,previousCount=-1;
  function refreshCounter(){
    if(!panelButton?.update)return;
    let count=0;
    for(const id of Object.keys(db?.people||{}))if(id!==me&&states.has(id)&&!states.get(id).bot)count++;
    if(count===previousCount)return;
    try{
      const badge=count?`<text x="23" y="23" text-anchor="end" font-family="sans-serif" font-size="9" fill="currentColor" stroke="none">${count>99?"99+":count}</text>`:"";
      const icon=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="10" cy="10" r="8"/><circle cx="10" cy="10" r="4"/><path d="M10 10l6-6"/>${badge}</svg>`;
      panelButton.update({icon,label:"VoiceRadar · В голосе: "+count,tint:count?0xff61dca4:null});
      previousCount=count;
    }catch{errors.add("Не удалось обновить счётчик");}
  }
  function syncPanel(){
    if(!db||db.panelOff){
      if(panelButton)try{panelButton();}catch{}
      panelButton=undefined;previousCount=-1;return;
    }
    if(panelButton)return;
    try{
      panelButton=ui.addAccountButton?.({icon:"res://ic_mana_puzzle_piece_plus",label:"VoiceRadar",onPress:()=>{
        if(stopped||!db||db.panelOff)return;
        if(!desk?.ready){showRadar();return;}
        wake=-Math.max(Date.now(),Math.abs(wake)+1);desk.force=true;redraw();
      }});
      refreshCounter();
    }catch{errors.add("Кнопка VoiceRadar недоступна");}
  }
  extraMenus.push(()=>panelButton?.());
  try{
    extraMenus.push(ui.addMenuAction?.({target:"status",label:"VoiceRadar",children:[
      {label:"Открыть радар",onPress:()=>showRadar()},
      {label:"Закреплённые",onPress:()=>{selectTab(1);showRadar();}},
      {label:"Настройки",onPress:()=>{selectTab(3);showRadar();}}
    ]}));
  }catch{errors.add("Меню статуса недоступно");}
  const userRows=[
    ["Закрепить",id=>!db.people[id]?.pin,id=>{pin(id);selectTab(1);showRadar();}],
    ["Открепить",id=>!!db.people[id]?.pin,unpin],
    ["Добавить в радар",id=>!db.people[id],id=>track(id,"manual")],
    ["Удалить из радара",id=>!!db.people[id],confirmRemoval],
    ["Уведомлять",id=>!db.people[id]?.bell,id=>setBell(id,true)],
    ["Отключить уведомления",id=>!!db.people[id]?.bell,id=>setBell(id,false)],
    ["Ждать место",id=>{
      const s=states.get(id),limit=capacities.get(s?.channel);
      return !watch && !following && !autoMove && !!s && valid(s.guild) && !sameRoom(me,s) && limit>0 && occupied(s.channel)>=limit;
    },id=>{beginWatch(states.get(id));showRadar();}],
    ["Отменить очередь",id=>!!watch && watch.channel===states.get(id)?.channel,()=>{cancelWatch();redraw();}],
    ["Войти в голосовой канал",id=>{
      const s=states.get(id);
      return desk?.ready && desk.bridge && valid(s?.guild) && !sameRoom(me,s) &&
        (!capacities.get(s.channel) || occupied(s.channel)<capacities.get(s.channel));
    },id=>void voiceOrder(id,states.get(id),"join")],
    ["Следовать за участником",id=>!!db.people[id] && desk?.ready && desk.bridge && !following && !autoMove && !watch && !job && !plan,toggleTarget],
    ["Остановить следование",id=>following?.id===id,toggleTarget],
    ["Ко мне",id=>{
      const s=states.get(id),own=states.get(me);
      return moderator && !job && !plan && !autoMove && !!own && s?.guild===own.guild && !sameRoom(id,own);
    },id=>requestMove([id],states.get(me),"Ко мне","","",true)],
    ["Карточка",id=>!!db.people[id]||states.has(id),id=>showRadar(id)],
    ["История",id=>!!db.people[id],id=>{selectTab(0);openHistory(id);showRadar();}],
    ["Канал",id=>!!states.get(id)?.guild,id=>{selectTab(5);focusChannel=states.get(id).channel;showRadar();}],
    ["Mod View",id=>!!states.get(id)?.guild,id=>{showRadar();showPersonWindow(id,"mod");}]
  ].map(([label,available,open])=>{
    const visible=ctx=>{
      const id=ctx.userId||ctx.id;
      return !stopped && !!db && valid(id) && id!==me && !ctx.user?.bot && !ctx.bot && !states.get(id)?.bot && (!ctx.currentUserId||ctx.currentUserId===me) && available(id);
    };
    return {label,visible,onPress:ctx=>{
      if(!visible(ctx))return;
      const previous=webAction;webAction=true;
      try{open(ctx.userId||ctx.id);}finally{webAction=previous;}
    }};
  });
  try{
    menu=ui.addMenuAction?.({target:"user",label:"VoiceRadar",visible:ctx=>userRows.some(row=>row.visible(ctx)),children:userRows});
  }catch{errors.add("Меню пользователя недоступно");}
  function canMoveToRoom(id){
    const own=states.get(me),to=voiceRooms.get(id);
    return moderator && !job && !plan && !autoMove && !!own && !!to && own.guild===to.guild && own.channel!==id;
  }
  try {
    channelMenu=ui.addMenuAction?.({
      target:"channel",label:"VoiceRadar · Состав канала",
      visible:ctx=>!!db && occupied(ctx.channelId || ctx.id)>0,
      onPress:ctx=>{
        const id=ctx.channelId || ctx.id;
        if(!db || !valid(id) || (ctx.currentUserId && ctx.currentUserId!==me)) return;
        selectTab(5);focusChannel=id;
        showRadar();
      }
    });
    extraMenus.push(ui.addMenuAction?.({
      target:"channel",label:"VoiceRadar · Мой канал сюда",
      visible:ctx=>!stopped && (!ctx.currentUserId||ctx.currentUserId===me) && canMoveToRoom(ctx.channelId||ctx.id),
      onPress:ctx=>{
        const id=ctx.channelId||ctx.id;
        if(stopped || (ctx.currentUserId&&ctx.currentUserId!==me) || !canMoveToRoom(id))return;
        const own=states.get(me),ids=[...states.keys()].filter(id=>id!==me && sameRoom(id,own));
        const previous=webAction;webAction=true;
        try{requestMove([...ids,me],voiceRooms.get(id),"Мой канал сюда","","",true);}
        finally{webAction=previous;}
        if(plan)showRadar();
      }
    }));
  } catch {errors.add("Меню канала недоступно");}
  listen("ready",d=>{
    if(!valid(d.user?.id) || (me && me!==d.user.id)) return;
    generation++;
    disconnect();
    discordLocale=d.user.locale||"";
    for(const r of d.relationships||[])relationship(r);
    seed(d);
    identify(d.user.id);
    if(Array.isArray(d.guilds))for(const g of d.guilds)reconcileGuild(g);
    refreshProfile();
  },true);
  for(const key of ["relationshipAdd","relationshipUpdate","relationshipRemove","guildMemberUpdate","userUpdate"]){
    try{
      if(p.gateway[key])p.on(p.gateway[key],v=>{
        if(stopped||!me||!v)return;
        rememberAvatar(key==="userUpdate"?v:v.user);
        if(key==="guildMemberUpdate")noteMember(v.guild_id,v.user?.id,v);
        else if(key==="userUpdate"){if(v.id===me&&v.locale)discordLocale=v.locale}
        else relationship(v,key==="relationshipRemove");
        redraw();
      })
    }catch{}
  }
  listen("guildCreate",g=>{excludedGuilds.delete(g.id);stats.guild++;seed(g);reconcileGuild(g);},true);
  listen("readySupplemental",d=>{
    observedLeaves.clear();
    subscribed.clear();excludedGuilds.clear();
    stats.initial++;
    if(Array.isArray(d.guilds)) {
      cancelWatch();
      for(const [id,s] of states) if(s.guild) state({user_id:id,channel_id:null},s.guild);
    }
    seed(d);
    if(Array.isArray(d.guilds))for(const g of d.guilds)reconcileGuild(g);
  },true);
  listen("presenceUpdate",readPresence,true);
  listen("voiceStateUpdate",v=>{countVoice("single");state(v,v.guild_id);});
  listen("voiceStateUpdateBatch",d=>{countVoice("batch");seed(d);});
  listen("passiveUpdateV2",d=>{
    if(!valid(d.guild_id)) return;
    const updated=d.updated_voice_states || [], removed=d.removed_voice_states || [];
    if(updated.length || removed.length) countVoice("passive");
    for(const v of updated) state(v,d.guild_id);
    for(const item of removed) {
      const id=item?.user_id || item;
      if(states.get(id)?.guild===d.guild_id) state({user_id:id,channel_id:null},d.guild_id);
    }
  });
  listen("guildDelete",g=>{
    for(const [id,left] of observedLeaves)if(left.guild===g.id)observedLeaves.delete(id);
    for(const [id,s] of states) if(s.guild===g.id) state({user_id:id,channel_id:null},g.id);
    if(watch?.guild===g.id) cancelWatch();
    for(const [key,room] of voiceRooms) if(room.guild===g.id) voiceRooms.delete(key);
    excludedGuilds.add(g.id);subscribed.delete(g.id);
    guilds.delete(g.id);sources.delete(g.id);for(const data of memberships.values())data.delete(g.id);
  },true);
  for (const key of ["channelUpdate","channelCreate"]) listen(key,c=>channelInfo(c),true);
  listen("channelDelete",c=>{
    if(!valid(c.id)) return;
    if(watch?.channel===c.id) cancelWatch();
    voiceRooms.delete(c.id);
    if(plan?.to?.channel===c.id){if(plan.optIn)moderator=false;plan=undefined;}
    if(job?.to?.channel===c.id) job.cancel=true;
    capacities.set(c.id,0);
    liveChannels.add(c.id);
    channels.delete(c.id);
    for(const [id,s] of states) if(s.channel===c.id) state({user_id:id,channel_id:null},s.guild);
  },true);
  if (!hooks.includes("voiceStateUpdate")) errors.add("Нет voiceStateUpdate. Проверьте сборку Phoenix.");
  async function start() {
    const epoch=generation;
    for (let i=0; i<10 && !stopped && epoch===generation; i++) {
      if (me) return;
      try {
        const current=p.here?.()?.userId;
        if(valid(current)) {identify(current);return;}
      } catch {}
      try {
        const user=await p.discord.me();
        if (epoch!==generation || stopped || me) return;
        if (user?.id) {discordLocale=user.locale||"";identify(user.id); return;}
      } catch {
        if(epoch!==generation || stopped || me) return;
        errors.add("Не удалось прочитать профиль");redraw();
      }
      await p.sleep(2000);
    }
  }
  try{
    if(typeof p.gateway?.onSend==="function")stopSubscriptions=p.gateway.onSend(37,extendSubscriptions);
  }catch{errors.add("Нет доступа к пакетам подписок")}
  p.onUnload(()=>{
    stopped=true;
    // A stale native registration must not prevent the remaining teardown.
    for(const release of [stopSubscriptions,profileTab,disconnect,settingsEntry,...extraMenus,menu,channelMenu]){
      if(typeof release==="function")try{release();}catch{}
    }
    directoryDepth=40;
  });
  void start();
})();
