// @description VoiceRadar • Недавние собеседники, избранное и журнал голосовых каналов. Alt+2
// @author VoiceRadar for Sunbird
// @platform windows
// @permissions gateway discord-read discord-write global-shortcuts http
// @license GPL-3.0-or-later
"use strict";
(() => {
  const p = phoenix, ui = p.ui;
  const states = new Map(), channels = new Map(), guilds = new Map(), active = new Map();
  let shortcutRevision=0, keyHits=0, keyMode="недоступно", cacheStatus="не загружен";
  let lastVoice=0, cacheRequest=0;
  const stats={single:0,batch:0,passive:0,initial:0,guild:0};
  function countVoice(kind) {
    stats[kind]++;
    received++;
    lastVoice=Date.now();
  }
  const hooks = [], errors = new Set();
  let me = "", db, panel, bar, shortcut, stopped = false, pending = false;
  let tab = 0, search = "", onlyVoice = false, page = 0, selected = "", confirm = false;
  let focusChannel="", eventFilter="all";
  let received = 0, generation = 0;
  const blank = () => ({people: {}, log: []});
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
        if(!snapshotCache.has(s.channel)) snapshotCache.set(s.channel,{count:0,names:[]});
        const group=snapshotCache.get(s.channel);
        group.count++;
        if(group.names.length<8) group.names.push((peer===me?"Вы":displayName(peer)).slice(0,32));
      }
    }
    const device=db.showStatus===false?"":presence.get(id)?.devices?.join(" · ");
    return {...(snapshotCache.get(channel)||{count:0,names:[]}),device};
  }
  function log(id,text,time,kind="meeting",metadata={}) {
    const entry = {id,text,time,kind,name:db.people[id].name,visit:visits.get(id),...metadata};
    if(db.details && kind!=="gap" && entry.visit?.channel) entry.snapshot=eventSnapshot(id,entry.visit.channel);
    for (const list of [history(id), db.log]) {
      list.unshift(entry);
      if (list.length>200) list.length=200;
    }
    changed.add(id);
    dirty=true;
  }
  function forget(id,explicit=false) {
    if(explicit && (autoMove?.target===id || plan?.target===id)) resetMoves();
    visits.delete(id);meetingVisit.delete(id);
    marks.delete(id);
    uncertain.delete(id);
    if (selected===id) {selected=removeId="";page=0;}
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
  function trim() {
    const others=Object.keys(db.people).filter(id=>db.focus!==id && !active.has(id) && !db.people[id].pin && !db.people[id].bell)
      .sort((a,b)=>db.people[b].last-db.people[a].last);
    for (const id of others.slice(db.limit || 15)) forget(id);
  }
  function finish(id,now) {
    const elapsed=Math.max(0,now-active.get(id));
    const r=db.people[id];
    active.delete(id);
    r.total+=elapsed;
    log(id,"Вместе "+duration(elapsed)+" · "+r.place,now,"end",{elapsed,visit:meetingVisit.get(id)});
    meetingVisit.delete(id);
  }
  function notify(title,body,extra={}) {
    try { ui.notify({title,body,durationMs:6000,...extra}); }
    catch { errors.add("Уведомления недоступны"); }
  }
  // Diff the final state of a batch, never its intermediate records.
  function observe(id,prev,next,now,snapshot) {
    const r=db?.people[id];
    if (!r) return;
    if (next?.name && r.name!==next.name) { r.name=next.name; dirty=true; }
    const moved=prev?.channel!==next?.channel;
    const prior=visits.get(id);
    if (snapshot) {
      if(moved) visits.delete(id);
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
      if (!next) r.left=now;
      if(next) beginVisit(id,next,now,true);
      const text=!next?"Выход · "+location(prev):prev?location(prev)+" → "+location(next):"Вход · "+location(next);
      log(id,text,now,!next?"leave":prev?"move":"join",!next?{endAt:now}:prev?{priorKey:prior?.key}:{});
      if(!next) visits.delete(id);
      if (r.bell && (next || db.exitAlerts) && db.alerts!==false) {
        if(desk) cue++;
        const image=next?.avatar || prev?.avatar;
        notify(r.name,text,{
          ...(image?{image,imageShape:"circle"}:{}),
          onPress:guard(()=>{
            if(!db?.people[id]) return;
            selectTab(0);openHistory(id);
            if(!panel) toggle();
          })
        });
      }
    }
    if (next && !visits.has(id)) beginVisit(id,next,now,false);
    if (r.bell && db.alerts!==false && db.mediaAlerts && !moved &&
        ((next?.live && !prev?.live) || (next?.video && !prev?.video))) {
      if(desk) cue++;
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
      if (s.name && s.name!==r.name) {r.name=s.name;dirty=true;}
      if (!active.has(id)) {
        active.set(id,now);
        const visit=visits.get(id);
        meetingVisit.set(id,visit?.channel===mine?visit:beginVisit(id,s,now,false));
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
    resetMoves();gaps++;
    marks.clear();
    cancelWatch();
    for (const id of active.keys()) {
      finish(id,last);
      log(id,"Перерыв в наблюдении · "+stamp(last)+" → "+stamp(now),now,"gap");
    }
    for (const id of Object.keys(db.people)) uncertain.add(id);
    resetCall();presence.clear();visits.clear();meetingVisit.clear();
    streams.clear();
    snapshotCache=undefined;states.clear();clearFrame();expireFrames();if(lastProfile) refreshProfile(lastProfile);
    if (dirty) save();
    redraw();
  }
  function disconnect() {
    checkClock();
    unlinkWindow();resetMoves();expireFrames(true);clearFrame(); previewBusy=undefined; cooldown=0; mediaFilter="";
    resetCall();presence.clear();
    eventFilter="all";
    gaps=0;
    marks.clear();returnToList=undefined;
    cancelWatch();
    snapshotCache=undefined;voiceRooms.clear();capacities.clear();liveChannels.clear();
    uncertain.clear();
    if (db) {
      const now=Date.now();
      for (const id of active.keys()) finish(id,now);
      if (dirty) save();
    }
    for(const cache of [active,states,channels,guilds,names,streams,journals,changed,dismissed,visits,meetingVisit]) cache.clear();
    me=selected=search=removeId=focusChannel="";
    dirty=readOnly=confirm=onlyVoice=pinnedOnly=false;
    db=undefined; tab=page=received=keyHits=lastVoice=0;
    for(const kind in stats) stats[kind]=0;
    cacheStatus="не загружен";
    cacheRequest++;
    for(const msg of ["Не удалось прочитать профиль","Кэш названий недоступен",
      "Ошибка чтения. Запись отключена","Ошибка чтения журнала. Запись отключена",
      "Не удалось сохранить данные"]) errors.delete(msg);
    unbindKey();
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
    void loadChannels(generation);
    try {
      db=p.storage.get("radar_"+me) || blank();
      if (!db.people || !Array.isArray(db.log)) throw Error();
      // Migrate before new events can push a quiet contact out of the v1 feed.
      if (!db.version) {
        for (const owner of new Set(db.log.map(e=>e.id))) {
          if (db.people[owner] && valid(owner)) {history(owner);changed.add(owner);}
        }
        db.version=2;
        if (changed.size) dirty=true;
      }
    } catch {readOnly=true; db=blank(); errors.add("Ошибка чтения. Запись отключена");}
    bindKey();
    sync(true);
  }
  const before=new Map();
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
    const name=v.member?.nick || u?.global_name || u?.username || prev?.name || names.get(id);
    if (name) names.set(id,name);
    const live=v.self_stream ?? (v.channel_id===prev?.channel && prev.live);
    const server=v.guild_id || guild || prev?.guild;
    const key=valid(server)?"guild:"+server+":"+v.channel_id+":"+id:"call:"+v.channel_id+":"+id;
    const broadcast=live ? (prev?.broadcast?.key===key ? prev.broadcast : {key}) : undefined;
    states.set(id,{
      broadcast,stay:prev?.channel===v.channel_id && prev.guild===server ? prev.stay : {},
      channel:v.channel_id,guild:v.guild_id || guild || prev?.guild,name,
      avatar:typeof u?.avatar==="string" && /^(a_)?[a-f0-9]{32}$/i.test(u.avatar)
        ?"https://cdn.discordapp.com/avatars/"+id+"/"+u.avatar+".png?size=64"
        :u?.avatar===undefined?prev?.avatar:undefined,
      aliases:u?[u.username,u.global_name].filter(Boolean).join(" "):prev?.aliases,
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
    for (const u of g.users || []) if (valid(u.id)) names.set(u.id,u.global_name || u.username);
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
          if(key==="presenceUpdate"){if(panel) redraw();return;}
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
                db.log.unshift({time:now,id:me,name:"Вы",kind,text});
                db.log.length=Math.min(db.log.length,200);dirty=true;
              }
            }
            const resuming=uncertain.delete(id);
            observe(id,old,states.get(id),now,snapshot || resuming);
          }
          sync(snapshot);
          if(!snapshot) checkAuto();
        } catch {errors.add(key);redraw();}
        finally {if(lastProfile && before.has(lastProfile)) refreshProfile(lastProfile);before.clear();}
      });
      hooks.push(key);
    } catch {errors.add(key);}
  }
  // Guard callbacks from a panel that was open during an account switch.
  function guard(fn) {
    const epoch=generation;
    return (...args)=>{if (!stopped && epoch===generation) fn(...args);};
  }
  const button=(label,fn,primary=false)=>({label,onPress:guard(fn),primary});
  const row=(...buttons)=>({type:"buttons",buttons});
  const note=(title,text)=>({type:"text",title,text});
  const check=(title,value,fn)=>({type:"switch",title,value:!!value,onToggle:guard(fn)});
  function resetPage() {page=0; confirm=false;removeId="";redraw();}
  function selectTab(i) {mediaFilter="";leaveUntil=0;eventFilter="all";tab=i;selected=search=focusChannel="";resetPage();}
  function diagnostics() {
    const servers=new Set([...states.values()].map(s=>s.guild).filter(Boolean));
    const voice=hooks.includes("voiceStateUpdate");
    const summary=!me?"Жду аккаунт":readOnly || errors.size?"Проверьте предупреждения":
      !voice?"Нет основного голосового события":!received?"Жду голосовые события":"Голосовые события поступают";
    return [
      "VoiceRadar · Windows",
      "Голосовое API: "+(p.discord?.voice?"есть":"недоступно")+" · Данных статуса: "+presence.size,
      summary,me?"Аккаунт определён":"Ожидаю данные аккаунта",
      "Голосовых обновлений: "+received+" · Со мной: "+companions(),
      "Последнее обновление: "+(lastVoice?stamp(lastVoice):"нет"),
      "События · одиночные "+stats.single+" · пакетные "+stats.batch+" · фоновые "+stats.passive,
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
      keyLabel()+" · "+keyMode+" · Срабатываний: "+keyHits,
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
  function requestMove(ids,to,title,mode="",target="") {
    if(!moderator || autoMove || job || plan || !panel || !ids.length) return;
    if(!p.discord?.patch || !p.stores?.sql || !p.here) {notify("VoiceRadar","Sunbird не предоставляет все функции для модерации");return;}
    const list=ids.map(id=>({id,from:states.get(id)}));
    if(list.some(x=>!valid(x.from?.guild) || !valid(x.from.channel) || x.from.bot)) return;
    const guild=list[0].from.guild;
    if(list.some(x=>x.from.guild!==guild) || (to && (!valid(to.channel)||to.guild!==guild))) return;
    if(list.length>99) {notify("VoiceRadar","За один раз можно выбрать до 99 участников.");return;}
    if(watch) delete watch.auto;
    plan={list,to,title,mode,target,guild,own:states.get(me),expires:Date.now()+30000};
    autoMove=undefined;moveStatus="";redraw();
  }
  function canRun(x,item) {
    if(!moderator || stopped || job!==x || x.cancel || !sameStay(item.id,item.from)) return false;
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
    if(job || !moderator || !x.list.length) return;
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
      for(const item of x.list) {
        if(reason || job!==x || x.cancel) break;
        if(Date.now()-checked>10000) {
          allowed=await bounded(rights(x.guild,me));checked=Date.now();
          if(!allowed(item.from.channel,bit) || (x.to && !allowed(x.to.channel,MOVE|CONNECT))) {
            reason="Права изменились";break;
          }
        }
        if(!canRun(x,item)) {skip++;continue;}
        if(item.id===me && skip) {skip++;break;}
        const body=x.field ? {[x.field==="serverMute"?"mute":"deaf"]:!item.from[x.field]} : {channel_id:x.to?.channel || null};
        const reply=await bounded(p.discord.patch("/guilds/"+x.guild+"/members/"+item.id,body));
        if(job!==x) return;
        if(reply.status===429) {
          let seconds=60;
          try {seconds=Math.max(1,Number(reply.json().retry_after)||60);} catch {}
          blockedUntil=Date.now()+seconds*1000;
          reason="Лимит Discord, пауза "+Math.ceil(seconds)+" с";break;
        }
        if(!reply.ok) {reason="Discord отклонил запрос ("+reply.status+")";break;}
        done++;x.progress=done;
        if(x.to && !x.mode) moved.push({id:item.id,from:x.to,to:item.from,
          stay:sameRoom(item.id,x.to)?states.get(item.id).stay:null,until:Date.now()+300000});
        redraw();
        if(!x.cancel && done+skip<x.list.length) await p.sleep(650);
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
    if(!moderator || !a || job || plan) return;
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
    if(from.channel===to.channel || Date.now()-a.last<3000) return;
    if(capacities.get(to.channel)>0 && occupied(to.channel)>=capacities.get(to.channel)) return;
    a.times=a.times.filter(t=>Date.now()-t<60000);
    if(a.times.length>=3) {autoMove=undefined;moveStatus="Слишком частые переходы. Автоматика выключена.";redraw();return;}
    a.last=Date.now();a.times.push(a.last);a.expected=to.channel;
    void runMoves({...a,list:[{id,from}],to,own});
  }
  function approve(x) {
    if(plan!==x || !panel || !moderator || job) return;
    plan=undefined;
    if(Date.now()>=x.expires || x.own && !sameStay(me,x.own) || x.target && !sameStay(x.target,x.other)) {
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
        row(button("Подтвердить действие",()=>approve(x),true),button("Отмена",()=>{if(plan===x) plan=undefined;redraw();})));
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
    if(!moderator || !valid(s.guild) || job || plan || autoMove) return [];
    const own=states.get(me), rows=[];
    const member=(title,field)=>button(title,()=>{
      if(!sameRoom(id,s) || plan) return;
      requestMove([id],null,title);
      if(plan && field) plan.field=field;
    });
    if(own && s.guild===own.guild) {
      const start=(mode,title)=>button(title,()=>{
        if(plan || !sameRoom(me,own) || !sameRoom(id,s)) return;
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
  // One-way local display. No account credentials, preview URLs or full journals.
  const localWindow="http://127.0.0.1:41827/";
  let pairing="", desk, deskStatus="Окно отключено", cue=0;
  function unlinkWindow(message="Окно отключено") {
    if(desk) desk.closed=true;
    desk=undefined;pairing="";deskStatus=message;cue=0;
  }
  const deskText=v=>String(v ?? "").replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").slice(0,104);
  function windowBody() {
    const lines=["VR1\t"+cue];
    const own=states.get(me);
    const label=id=>states.get(id)?.name || db.people[id]?.name || names.get(id) || "Участник";
    const place=s=>[guilds.get(s.guild),channels.get(s.channel)].filter(Boolean).join(" / ") || "Голосовой канал";
    const push=(...args)=>lines.push(args.map(deskText).join("\t"));
    push("S",own?place(own):"Вне звонка",own?companions()+" со мной":"");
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
    return lines.join("\n");
  }
  async function sendWindow(link) {
    if(!link || link!==desk || link.busy || stopped || !db) return;
    link.busy=true;
    try {
      const options={headers:{"X-VoiceRadar":link.code},redirectHosts:[]};
      const hello=await bounded(p.fetch(localWindow+"pair",{headers:{"X-VoiceRadar":link.code.slice(0,6)},redirectHosts:[]}));
      if(link!==desk) return;
      if(!hello.ok || hello.text()!=="VR1 "+link.code.slice(6)) throw Error();
      const foreground=p.here?.()?.userId;
      if(foreground && foreground!==me) throw Error();
      const reply=await bounded(p.fetch(localWindow+"view",{...options,method:"POST",body:windowBody()}));
      if(link!==desk) return;
      if(!reply.ok || reply.text()!=="OK") throw Error();
      if(!link.ready) {link.ready=true;deskStatus="Окно подключено";redraw();}
      link.last=Date.now();
    } catch {
      if(link===desk) {unlinkWindow("Нет связи. Проверьте код и запустите окно заново.");redraw();}
    } finally {link.busy=false;}
  }
  function windowControls(sections) {
    sections.push(note("Окно Windows · "+deskStatus,
      "Запустите VoiceRadarWindow.exe. Имена, каналы, статусы и 20 последних событий будут видны в локальном окне. Код нужен только на эту сессию."));
    if(!p.fetch) return;
    if(!desk) sections.push({type:"field",title:"Код из окна Windows",value:pairing,onInput:guard(v=>{pairing=v.trim().toUpperCase();})},
      row(button("Подключить окно",()=>{
        if(desk || !/^[A-F0-9]{12}$/.test(pairing)) {notify("VoiceRadar","Вставьте 12 символов из окна Windows");return;}
        desk={code:pairing,last:0};pairing="";deskStatus="Проверка связи";redraw();void sendWindow(desk);
      })));
    else sections.push(row(button("Отключить окно",()=>{unlinkWindow();redraw();}),
      button("Проверить звук",()=>{cue++;void sendWindow(desk);})));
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
      check("Панель над аккаунтом",db.accountPanel!==false,v=>{
        if(!v && !shortcut && !settingsEntry) {notify("VoiceRadar","Без горячей клавиши или меню настроек панель нужна для запуска.");return;}
        db.accountPanel=v;save();redraw();
      }),
      check("Кнопки управления моим звонком",db.controls,v=>{db.controls=v;leaveUntil=0;save();redraw();}),
      check("Записывать состав и устройства в историю",db.details,v=>{db.details=v;save();redraw();}),
      check("Мои переходы в общей ленте",db.myMoves,v=>{db.myMoves=v;save();redraw();}),
      check("Показывать статус, устройства и игру",db.showStatus!==false,v=>{db.showStatus=v;save();redraw();}),
      check("Уведомлять о входах и переходах отмеченных людей",db.alerts!==false,v=>{db.alerts=v;save();redraw();}),
      check("Также уведомлять о выходах",db.exitAlerts,v=>{db.exitAlerts=v;save();redraw();}),
      check("Также уведомлять о начале эфира и камеры",db.mediaAlerts,v=>{db.mediaAlerts=v;save();redraw();}),
      {type:"select",title:"Клавиша радара",value:db.key || "2",
        options:[..."1234567890abcdefghijklmnopqrstuvwxyz"].map(value=>({value,label:(db.ctrlShift?"Ctrl+Shift+":"Alt+")+value.toUpperCase()})),
        onChange:guard(v=>{db.key=v;bindKey();save();redraw();})},
      check("Использовать Ctrl+Shift вместо Alt",db.ctrlShift,v=>{db.ctrlShift=v;bindKey();save();redraw();}),
      ...[
        check("Глобальная клавиша Windows",db.globalKey,v=>{db.globalKey=v;bindKey();save();redraw();}),
        note("В фоне","Сочетание получит и активное приложение. Панель открывается внутри Discord, даже если окно свёрнуто.")
      ],
      {type:"select",title:"Недавние без закрепления и уведомлений",value:String(db.limit || 15),
        options:["5","10","15","25","50","100","150","200"],onChange:guard(v=>{
          db.limit=Number(v);trim();save();redraw();
        })},
      note("Хранение","Уменьшение лимита удаляет старые карточки и их личные журналы. В общей ленте остаются последние 200 событий."),
      row(button("Тест уведомления",()=>{
        if(desk) {cue++;void sendWindow(desk);}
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
    return {type:"field",title,value:search,onInput:guard(v=>{search=v;resetPage();})};
  }
  // Attach new entries to an observed stay. A snapshot is not proof of a join.
  const visits=new Map(),meetingVisit=new Map();
  let visitCounter=0;
  function beginVisit(id,s,now,exact) {
    const visit={key:now+"-"+(++visitCounter),start:now,exact,place:location(s),channel:s.channel};
    visits.set(id,visit);
    return visit;
  }
  function visitsView(id,q) {
    const groups=new Map();
    const current=visits.get(id);
    const ends=new Map();
    for (const e of history(id)) {
      if(e.priorKey) ends.set(e.priorKey,e.time);
      if(!e.visit) continue;
      const key=e.visit.key;
      if(!groups.has(key)) groups.set(key,{...e.visit,lines:[],end:e.endAt,elapsed:0});
      const group=groups.get(key);
      if(e.endAt!=null) group.end=e.endAt;
      if(e.kind==="end") group.elapsed+=e.elapsed || 0;
      group.lines.push(stamp(e.time).slice(6)+"  "+eventDetail(e));
    }
    return [...groups.values()].filter(g=>[g.place,...g.lines].join(" ").toLowerCase().includes(q)).map(g=>{
      const live=g.key===current?.key;
      const end=live?Date.now():(g.end ?? ends.get(g.key));
      const label=(g.exact?"Вход ":"Наблюдение с ")+stamp(g.start)+(live?" · сейчас":end!=null?" — "+stamp(end):" · конец неизвестен");
      const together=g.elapsed+(live && active.has(id)?Math.max(0,Date.now()-active.get(id)):0);
      const summary=[label];
      if(end!=null) summary.push("По наблюдениям "+duration(Math.max(0,end-g.start)));
      if(together) summary.push("Вместе "+duration(together));
      return [note(g.place,summary.join("\n")+"\n"+g.lines.slice(0,10).join("\n")+
        (g.lines.length>10?"\nОстальные события в журнале":""))];
    });
  }
  function identity(id) {
    const r=db.people[id],s=states.get(id);
    const info=[presenceText(id)];
    if(id.length>=16 && id.length<=19) {
      const created=new Date(1420070400000+Math.floor(Number(id)/4194304));
      if(created.getTime()<=Date.now()) info.push("Аккаунт с "+stamp(created.getTime()).slice(0,5)+"."+created.getFullYear());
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
      const week=history(selected).filter(e=>e.time>=Date.now()-604800000);
      const n=k=>week.filter(e=>e.kind===k).length;
      const stats="За 7 дней по журналу · встреч "+n("meeting")+" · входов "+n("join")+" · переходов "+n("move");
      sections.push(row(button("Назад",closeHistory)),
        note(r.name,"ID "+selected+"\n"+stats+"\n"+(r.last?"Последняя встреча · "+stamp(r.last):"Нет совместных встреч")+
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
    } else sections.push(check("Только закреплённые",pinnedOnly,v=>{pinnedOnly=v;resetPage();}));
    if(r) {
      sections.push(note("О собеседнике",identity(selected)),
        check("Группировать по посещениям",db.byVisit,v=>{db.byVisit=v;save();resetPage();}));
      if(db.byVisit) {
        sections.push(searchBox("Поиск по посещениям"),note("Посещения","Только новые записи с данными канала. Полный журнал доступен при отключении группировки."));
        return visitsView(selected,search.trim().toLowerCase());
      }
    }
    const kinds={all:[],meet:["meeting","end"],voice:["join","move","leave"],media:["camera","stream"],gap:["gap"]};
    sections.push(searchBox("Поиск по событиям"),{
      type:"select",title:"События",value:eventFilter,
      options:[["all","Все"],["meet","Совместные звонки"],["voice","Входы, выходы, переходы"],
        ["media","Эфиры и камера"],["gap","Перерывы в наблюдении"]].map(([value,label])=>({value,label})),
      onChange:guard(v=>{eventFilter=v;resetPage();})
    });
    const q=search.trim().toLowerCase();
    return (r?history(selected):db.log)
      .filter(e=>eventFilter==="all" || kinds[eventFilter]?.includes(e.kind || "meeting"))
      .filter(e=>(r || !pinnedOnly || db.people[e.id]?.pin) && (e.name+" "+eventDetail(e)+" "+stamp(e.time)).toLowerCase().includes(q))
      .map((e,i,list)=>{
        const date=t=>stamp(t).slice(0,5)+"."+new Date(t).getFullYear();
        const day=i%pageSize()===0 || date(list[i-1].time)!==date(e.time)?date(e.time)+" · ":"";
        const result=[note(day+e.name+" · "+stamp(e.time).slice(6),eventDetail(e))];
        if(!r && db.people[e.id]) result.push(row(button("История · "+displayName(e.id).slice(0,18),()=>openHistory(e.id))));
        return result;
      });
  }
  function pin(id) {
    if (!db || !valid(id) || id===me || states.get(id)?.bot) return;
    dismissed.delete(id);
    const r=db.people[id] ||= {name:states.get(id)?.name || names.get(id) || id,total:0,last:0};
    r.pin=true;
    if(states.has(id) && !visits.has(id)) beginVisit(id,states.get(id),Date.now(),false);
    r.order=Date.now();
    save();
    sync(true);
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
  let watch, channelMenu;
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
    if(watch?.target) cancelWatch();
    if(id) db.focus=id; else delete db.focus;
  }
  function waitForPerson(id) {
    checkClock();
    if(watch || !db || db.focus!==id) return;
    const s=states.get(id);
    if(!s || !valid(s.guild) || s.channel===states.get(me)?.channel) return;
    beginWatch(s);
    if(watch) watch.target=id;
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
    if(desk) cue++;
    if(w.auto && !plan && !job && !autoMove && moderator && Date.now()<w.auto.until && sameStay(me,w.auto.own)) {
      const own=w.auto.own;
      cancelWatch();
      void runMoves({list:[{id:me,from:own}],to:w,own,guild:w.guild,title:"Переход по очереди",mode:"slot"});
      return;
    }
    try {
      w.dismiss=ui.notify({
        title:"VoiceRadar · Возможно, есть место",
        body:location(w)+" · "+count+" из "+limit+" по данным Phoenix",
        durationMs:12000,
        onPress:guard(()=>{
          checkClock();
          if(w!==watch || !w.available || w.revision!==revision) return;
          if(ui.openUrl) openChannel(w);
          else {selectTab(5);focusChannel=w.channel;if(!panel) toggle();}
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
      button("Снять фокус",()=>{setFocus("");trim();save();redraw();})];
    sections.push(note("Фокус · "+name,s?location(s)+" · "+occupied(s.channel)+" чел.":"Нет свежих данных о голосовом канале"),row(...actions));
    if(s && s.channel!==states.get(me)?.channel) {
      const links=channelActions(s,id);
      if(links.length) sections.push(row(...links));
    }
  }
  function watchStatus(sections) {
    const w=watch;
    if(!w) return;
    const count=occupied(w.channel), limit=capacities.get(w.channel);
    const own=states.get(me);
    if(w.auto && (!sameStay(me,w.auto.own) || Date.now()>=w.auto.until)) delete w.auto;
    if(moderator && !w.target && !w.available && own?.guild===w.guild && !autoMove && !job && !plan)
      sections.push(row(button(w.auto?"Отключить автопереход":"Перейти при освобождении",()=>{
        if(watch!==w || !moderator || !sameRoom(me,own)) return;
        if(w.auto) delete w.auto;
        else w.auto={own,until:Date.now()+1800000};
        redraw();
      })));
    sections.push(note((w.available?"Возможно, есть место":"Жду место")+" · "+location(w),
      (w.target?"По каналу "+displayName(w.target)+" · ":"")+count+" из "+limit+(w.auto?" · автопереход до 30 мин":" по данным Phoenix. Подключение вручную.")),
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
    const limit=capacities.get(s.channel);
    if (!watch && limit && states.get(me)?.channel!==s.channel && occupied(s.channel)>=limit)
      actions.push(target?button("Ждать с "+displayName(target).slice(0,14),()=>waitForPerson(target),true):button("Ждать место",()=>beginWatch(s),true));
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
    if(!own || revision!==callRevision || pendingVoice || !db?.controls || stopped || !panel || tab!==4 || selected) return;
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
      await p.discord.voice(action);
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
    if(s && valid(s.guild)) actions.push(button("Канал",()=>{selectTab(5);focusChannel=s.channel;}));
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
    try { hideFrame?.(); } catch {}
    hideFrame=undefined;
  }
  function showFrame(id,frame) {
    clearFrame();
    try {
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
    const blocks=[{type:"entry",title:displayName(id),avatar:s?.avatar,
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
    if(!r?.pin && !s?.bot) action("Закрепить",()=>{pin(id);refreshProfile(id);});
    if(r) {
      const total=r.total+(active.has(id)?Math.max(0,Date.now()-active.get(id)):0);
      blocks.push(note("Вместе · "+duration(total),history(id).slice(0,5).map(e=>stamp(e.time)+" · "+e.text).join("\n") || "Нет событий"));
      action("Вся история",()=>{selectTab(0);openHistory(id);if(!panel) toggle();});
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
    if (focusChannel) sections.push(row(button("Все каналы",()=>{focusChannel=search="";resetPage();})));
    sections.push(searchBox("Имя, никнейм, ID, сервер или канал"));
    sections.push(row(...[["","Все"],["live","Эфиры"],["video","Камеры"]].map(([key,label])=>
      button(label,()=>{mediaFilter=key;resetPage();},mediaFilter===key))));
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
    // Construct controls only for the current page, even on large servers.
    return items.map(({id,s,name,place,count},i)=>()=>{
      const rows=[];
      if(i%pageSize()===0 || items[i-1].s.channel!==s.channel) {
        const limit=capacities.get(s.channel);
        rows.push(note(place,limit?occupied(s.channel)+" из "+limit+" мест по данным Phoenix":count+" чел. по данным клиента"));
        const actions=channelActions(s);
        if (actions.length) rows.push(row(...actions));
        rows.push(...groupActions(s));
      }
      const actions=[];
      const shot=previewButton(id,s);if(shot) actions.push(shot);
      if(!db.people[id]?.pin) actions.push(button("Закрепить",()=>pin(id)));
      if(db.people[id]) actions.push(button("История",()=>openHistory(id)));
      if(!scoped) actions.push(button("Состав",()=>{focusChannel=s.channel;search="";resetPage();}));
      rows.push(note((db.people[id]?.pin?"★ ":"")+name,[...flags(s),presenceText(id)].filter(Boolean).join(" · ") || "В голосовом канале"));
      if(actions.length) rows.push(row(...actions));
      rows.push(...moderationRows(id,s));
      return rows;
    });
  }
  function pageSize() {
    return [4,6,10,15].includes(db?.rows)?db.rows:6;
  }
  function appearance(sections) {
    const choice=(title,key,values,defaultValue)=>({
      type:"select",title,value:String(db[key]??defaultValue),
      options:values.map(([value,label])=>({value:String(value),label})),
      onChange:guard(value=>{
        if(!values.some(([n])=>String(n)===value)) return;
        db[key]=Number(value);save();resetPage();
      })
    });
    sections.push(note("Оформление","Изменения применяются сразу и сохраняются для этого аккаунта."),
      check("Компактные карточки",db.compact,v=>{db.compact=v;save();redraw();}),
      check("Сначала в голосе · Недавние",db.voiceFirst,v=>{db.voiceFirst=v;save();redraw();}),
      choice("Карточек на странице","rows",[4,6,10,15].map(n=>[n,String(n)]),6),
      choice("Ширина панели","width",[[480,"Обычная · 480"],[560,"Широкая · 560"],[680,"Большая · 680"]],480),
      choice("Отмечать вход и выход из общего звонка","highlight",[[0,"Выкл."],[1,"1 мин"],[3,"3 мин"],[5,"5 мин"]],1),
      row(button("Сбросить оформление",()=>{
        for (const k of ["compact","rows","width","highlight","voiceFirst","pos"]) delete db[k];
        save();resetPage();panel?.move?.(24,24);
      })));
  }
  function header() {
    const ids=Object.keys(db?.people || {});
    const pins=ids.filter(id=>db.people[id].pin);
    const inVoice=ids.filter(id=>states.has(id)).length;
    return [
      {type:"badge",text:"★ "+pins.length,color:0x7065ed},
      {type:"badge",text:"В голосе "+inVoice+"/"+ids.length,color:0x268558},
      {type:"button",label:"⚙",onPress:guard(()=>selectTab(3))}
    ];
  }
  function panelWidth() {
    let width=[480,560,680].includes(db?.width)?db.width:480;
    try {
      const w=ui.windowSize?.()?.width;
      if(Number.isFinite(w) && w>0) width=Math.min(width,Math.max(300,w-24));
    } catch {}
    return width;
  }
  function arrange(id,offset) {
    const pins=Object.entries(db.people).filter(([,r])=>r.pin).sort(pinOrder);
    const index=pins.findIndex(([key])=>key===id);
    if(index<0) return;
    const dest=Math.max(0,Math.min(pins.length-1,index+offset));
    pins.splice(dest,0,pins.splice(index,1)[0]);
    const now=Date.now();
    pins.forEach(([,r],i)=>{r.order=now-i;});
    if(!search && !onlyVoice) page=Math.floor(dest/pageSize());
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
    return [note(title.join(" · "),details.join("\n")),row(...controls),...(extra.length?[row(...extra)]:[])];
  }
  let returnToList;
  function openHistory(id) {
    if(!db.people[id]) return;
    returnToList={search,page};
    selected=id;search="";eventFilter="all";resetPage();
  }
  function closeHistory() {
    selected="";
    search=returnToList?.search || "";
    page=returnToList?.page || 0;
    returnToList=undefined;
    removeId="";eventFilter="all";redraw();
  }
  function people(sections) {
    sections.push(searchBox("Поиск по имени, ID или каналу"),
      check("Только в голосовых каналах",onlyVoice,v=>{onlyVoice=v;resetPage();}));
    const q=search.trim().toLowerCase(),counts=new Map();
    for(const s of states.values()) counts.set(s.channel,(counts.get(s.channel)||0)+1);
    if(/^[1-9][0-9]{15,19}$/.test(q) && q!==me && !db.people[q]?.pin && !states.get(q)?.bot)
      sections.push(row(button("Закрепить по ID",()=>{pin(q);selectTab(1);})));
    const entries=Object.entries(db.people).filter(([,r])=>tab!==1 || r.pin)
      .sort((a,b)=>tab===1?pinOrder(a,b):
        (db.voiceFirst && Number(states.has(b[0]))-Number(states.has(a[0]))) || b[1].last-a[1].last);
    return entries.flatMap(([id,r])=>{
      const s=states.get(id), place=s?location(s):r.place;
      if((onlyVoice && !s) || ![displayName(id),s?.aliases,id,place].join(" ").toLowerCase().includes(q)) return [];
      return [()=>personCard(id,r,s,counts.get(s?.channel))];
    });
  }
  function view() {
    const sections=[row(...["Недавние","Закреплённые","Лента","Сервис"].map((t,i)=>button(t,()=>selectTab(i),i===tab)))];
    sections.push(row(button("Со мной",()=>selectTab(4),tab===4),button("В голосе",()=>selectTab(5),tab===5)));
    if (readOnly || errors.has("Не удалось сохранить данные"))
      sections.push({type:"notice",variant:"danger",title:"Проблема с хранилищем",text:"Изменения могут не сохраниться. Подробности в разделе «Сервис»."});
    if (gaps && !states.has(me)) sections.push(note("Была пауза в работе клиента","Для возобновления учёта нужна свежая информация о звонке."));
    if(tab<2 && !selected) focusStatus(sections);
    watchStatus(sections);
    modStatus(sections);
    if(tab===3) {service(sections);if(db) appearance(sections);}
    else if(!db) sections.push(note("Ожидание","Откройте Discord через Sunbird и войдите в аккаунт."));
    else {
      const items=tab===2 || selected?journal(sections):tab>=4?directory(sections):people(sections);
      const last=Math.max(0,Math.ceil(items.length/pageSize())-1);
      page=Math.min(page,last);
      if(!items.length && tab!==4)
        sections.push(note("Нет записей",tab>=4?"Нет подходящих участников по данным клиента. Проверьте поиск.":"Войдите в голосовой канал с другими участниками или измените фильтр."));
      for(const item of items.slice(page*pageSize(),(page+1)*pageSize())) sections.push(...(typeof item==="function"?item():item));
      if(last) sections.push(row(button("←",()=>{page=Math.max(0,page-1);redraw();}),
        button((page+1)+" / "+(last+1),resetPage),button("→",()=>{page=Math.min(last,page+1);redraw();})));
    }
    const title=selected?"История":tab===4?"Со мной · "+companions():tab===5?"В голосе":"";
    return {title:"VoiceRadar"+(title?" · "+title:""),width:panelWidth(),maxHeight:580,sections};
  }
  function account() {
    return {title:"VoiceRadar",subtitle:"Со мной · "+companions(),buttons:[{label:"Радар  "+keyLabel(),onPress:toggle}]};
  }
  function redraw() {
    if (pending || stopped) return;
    pending=true;
    p.sleep(150).then(()=>{
      pending=false;
      if (stopped) return;
      if(desk && Date.now()-desk.last>=800) void sendWindow(desk);
      bar?.update(db?.accountPanel===false && (shortcut || settingsEntry)?null:account());
      panel?.update(view());
      panel?.setHeader?.(header());
    });
  }
  const keyLabel=()=> (db?.ctrlShift?"Ctrl+Shift+":"Alt+")+(db?.key || "2");
  function unbindKey() {
    shortcutRevision++;
    const old=shortcut;
    shortcut=undefined;
    try {old?.();} catch {errors.add("Не удалось снять прежнее сочетание");}
  }
  function bindKey() {
    unbindKey();
    errors.delete("Горячая клавиша недоступна");
    errors.delete("Глобальное сочетание недоступно. Выбрано локальное");
    keyMode="недоступно";
    const revision=shortcutRevision;
    const options={key:db?.key || "2",alt:!db?.ctrlShift,ctrl:!!db?.ctrlShift,shift:!!db?.ctrlShift};
    function install(global) {
      const run=()=>{
        if(stopped || revision!==shortcutRevision || !shortcut) return;
        keyHits++;
        toggle();
      };
      const remove=global?ui.addGlobalShortcut?.({...options,run}):ui.addShortcut?.({...options,run});
      if(typeof remove!=="function") return false;
      shortcut=remove;
      keyMode=global?"глобально в Windows":"в Discord";
      return true;
    }
    if(db?.globalKey && p.platform==="windows") {
      try {if(install(true)) return;} catch {}
      errors.add("Глобальное сочетание недоступно. Выбрано локальное");
      db.globalKey=false;
    }
    try {if(install(false)) return;} catch {}
    errors.add("Горячая клавиша недоступна");
  }
  function toggle() {
    checkClock();
    leaveUntil=0;
    if (panel) { plan=undefined;panel.close(); panel=undefined; return; }
    const pos=persistedPosition();
    panel=ui.showFloatingPanel({...view(),header:header(),...pos,onMove:(x,y)=>{
      if (db && Number.isFinite(x) && Number.isFinite(y)) {db.pos={x,y};save();}
    },onClose:()=>{plan=undefined;leaveUntil=0;panel=undefined;}});
  }
  function persistedPosition() {
    const pos=db?.pos;
    return Number.isFinite(pos?.x) && Number.isFinite(pos?.y)?{x:pos.x,y:pos.y}:{};
  }
  async function tick() {
    while (!stopped) {
      await p.sleep(5000);
      if (stopped) return;
      checkClock();
      if(undoMoves.length) {updateUndo();if(!undoMoves.length) redraw();}
      expireFrames();checkAuto();void sendWindow(desk);
      if(pendingVoice && Date.now()-pendingVoice.start>=10000) {
        pendingVoice=undefined;
        voiceMessage="Нет подтверждения. Проверьте состояние в Discord перед повтором.";
        redraw();
      }
      const hadMarks=marks.size>0;
      for(const [id,m] of marks) if(Date.now()-m.at>=(db?.highlight??1)*60000) marks.delete(id);
      if (panel && (active.size || streams.size || hadMarks || tab===4)) redraw();
    }
  }
  void tick();
  let settingsEntry;
  try {profileTab=ui.addProfileTab?.({title:"VoiceRadar",render:profileView});}
  catch {errors.add("Вкладка профиля недоступна");}
  try {
    settingsEntry=ui.addSettingsEntry?.({label:"VoiceRadar",onPress:()=>{
      selectTab(3);
      if(!panel) toggle();
    }});
  } catch {errors.add("Раздел настроек недоступен");}
  try {bar=ui.addUserPanel(account());} catch {errors.add("Панель аккаунта недоступна");}
  bindKey();
  p.onAccountSwitch?.(id=>{
    generation++;
    disconnect();
    identify(id);
    refreshProfile();lastProfile="";
    if(!me) bindKey();
    redraw();
  });
  try {
    menu=ui.addMenuAction?.({
      target:"user",label:"VoiceRadar · Закрепить",
      visible:ctx=>!!db && ctx.id!==me && !db.people[ctx.id]?.pin,
      onPress:ctx=>{
        const id=ctx.userId || ctx.id;
        if(!db || !valid(id) || id===me || (ctx.currentUserId && ctx.currentUserId!==me)) return;
        pin(id);selectTab(1);
        if(!panel) toggle();
      }
    });
  } catch {errors.add("Меню пользователя недоступно");}
  try {
    channelMenu=ui.addMenuAction?.({
      target:"channel",label:"VoiceRadar · Состав канала",
      visible:ctx=>!!db && occupied(ctx.channelId || ctx.id)>0,
      onPress:ctx=>{
        const id=ctx.channelId || ctx.id;
        if(!db || !valid(id) || (ctx.currentUserId && ctx.currentUserId!==me)) return;
        selectTab(5);focusChannel=id;
        if(!panel) toggle();
      }
    });
  } catch {errors.add("Меню канала недоступно");}
  listen("ready",d=>{
    if(!valid(d.user?.id) || (me && me!==d.user.id)) return;
    generation++;
    disconnect();
    seed(d);
    identify(d.user.id);
    refreshProfile();
  },true);
  listen("guildCreate",g=>{stats.guild++;seed(g);},true);
  listen("readySupplemental",d=>{
    stats.initial++;
    if(Array.isArray(d.guilds)) {
      cancelWatch();
      for(const [id,s] of states) if(s.guild) state({user_id:id,channel_id:null},s.guild);
    }
    seed(d);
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
    for(const [id,s] of states) if(s.guild===g.id) state({user_id:id,channel_id:null},g.id);
    if(watch?.guild===g.id) cancelWatch();
    for(const [key,room] of voiceRooms) if(room.guild===g.id) voiceRooms.delete(key);
    guilds.delete(g.id);
  },true);
  for (const key of ["channelUpdate","channelCreate"]) listen(key,c=>channelInfo(c),true);
  listen("channelDelete",c=>{
    if(!valid(c.id)) return;
    if(watch?.channel===c.id) cancelWatch();
    voiceRooms.delete(c.id);
    if(plan?.to?.channel===c.id) plan=undefined;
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
        if (user?.id) {identify(user.id); return;}
      } catch {
        if(epoch!==generation || stopped || me) return;
        errors.add("Не удалось прочитать профиль");redraw();
      }
      await p.sleep(2000);
    }
  }
  p.onUnload(()=>{stopped=true; profileTab?.(); disconnect(); panel?.close(); settingsEntry?.(); bar?.(); menu?.(); channelMenu?.();});
  void start();
})();
