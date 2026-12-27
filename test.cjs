const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source=require('fs').readFileSync(__dirname+'/VoiceRadar.js','utf8').replaceAll('\r\n','\n').replace('__LOCAL_WINDOW_KEY__','A'.repeat(32)+'B'.repeat(32));
async function boot(storage={}, missing=false,config={}) {
  let now=1700000000000, change, unload;
  const events={}, alerts=[],links=[],copies=[];let menu,tick,channelMenu,profileTab;
  const phoenix={
    platform:"windows",fetch:config.fetch,here:config.here,
    gateway:new Proxy({},{get:(_,k)=>k==='onSend'?config.onSend:missing && k==='voiceStateUpdate'?undefined:k}),
    storage:{delete:k=>delete storage[k],set:(k,v)=>storage[k]=structuredClone(v),get:k=>structuredClone(storage[k])},
    on:(k,fn)=>events[k]=fn,onAccountSwitch:f=>change=f,onUnload:f=>unload=f,
    sleep:n=>[2500,1200].includes(n)?(config.notifySleep?.(n)||Promise.resolve()):[600,650].includes(n)?(config.pause?.() || Promise.resolve()):[150,2000].includes(n)?Promise.resolve():new Promise(resolve=>{if(n===5000)tick=resolve;if(n===300||n===1000)config.loop?.(resolve);}),
    discord:{patch:config.patch,get:config.get,voice:config.voice,me:config.me || (async()=>({id:'1'}))},
    stores:{sql:config.sql || (async()=>[{k:'0010:0020',name:'Общий'}])},
    ui:{addAccountButton:config.addAccountButton,addProfileTab:o=>{profileTab=o;return Object.assign(()=>{}, {update:config.refresh});},openUrl:url=>links.push(url),copy:v=>copies.push(v),notify:o=>alerts.push(o),addMenuAction:o=>{config.menu?.(o);if(o.target==="channel"&&!channelMenu)channelMenu=o;else if(o.target==="user")menu=o.children[0];return ()=>{};},}
  };
  // Inspect the view model without creating a Discord panel.
  const instrumented=(config.source||source).replace("  void start();\n})();",
    "  p.readView=view; p.invoke=(fn,...args)=>{webAction=true;try{fn(...args)}finally{webAction=false}}; void start();\n})();");
  vm.runInNewContext(instrumented,{phoenix,Date:class extends Date {static now(){return now;}}});
  await new Promise(setImmediate);
  function screen(){
    const model=phoenix.readView();
    for(const section of model.sections)for(const button of section.buttons||[]){
      const fn=button.onPress;button.onPress=()=>phoenix.invoke(fn);
    }
    for(const section of model.sections)for(const key of ['onChange','onToggle','onInput']){
      const fn=section[key];if(fn)section[key]=v=>phoenix.invoke(fn,v);
    }
    return model;
  }
  const voice=(id,c='20',extra={})=>events.voiceStateUpdate({user_id:id,channel_id:c,guild_id:'10',...extra});
  return {profile:(id,currentUserId="1")=>profileTab.render({userId:id,currentUserId}),channelMenu,links,copies,tick:()=>tick(),events,alerts,menu,storage,voice,change,unload,add:t=>now+=t,
    text:()=>JSON.stringify(screen()),sections:()=>screen().sections,
    click:label=>screen().sections.flatMap(s=>s.buttons||[]).find(b=>b.label===label).onPress()};
}
const flush=()=>new Promise(setImmediate);
test('Одна версия для плагина, окна, модуля и документации',async()=>{
 const read=file=>require('fs').readFileSync(require('path').join(__dirname,file),'utf8').replaceAll('\r\n','\n');
 const version=(await webFixture()).model().radarVersion;
 assert.match(version,/^\d+\.\d+\.\d+$/);
 for(const [file,text] of [
   ['VoiceRadarWindow.cs',`const string Version="${version}"`],
   ['bridge/radar-voice/Cargo.toml',`version="${version}"`],
   ['bridge/radar-voice/src/lib.rs',`version:"${version}"`],
   ['bridge/Cargo.lock',`name = "radar-voice"\nversion = "${version}"`],
   ['README.md',`Версия **${version}**`],
   ['README.md',`## Что изменилось в версии ${version}`]
 ])assert.ok(read(file).includes(text),file);
});
test('Люди вне общего звонка не попадают в журнал. Повторы и mute не удваивают время',async()=>{
 const a=await boot();
 a.voice('2','20',{member:{nick:'Ира'}});
 a.voice('3','30'); a.voice('1'); a.add(3200); a.voice('2','20',{self_mute:true}); await flush();
 assert.match(a.text(),/Ира/); assert.match(a.text(),/Общий/); assert.match(a.text(),/микрофон/);
 a.add(700); a.voice('1',null); a.voice('1',null);
 assert.equal(a.storage.radar_1.people['2'].total,3900);
 assert.equal(a.storage.radar_1.log.length,2);
 assert.equal(a.storage.radar_1.people['3'],undefined);
});
test('Закрепление, поиск, восстановление после перезапуска, очистка',async()=>{
 const a=await boot(); a.voice('1');a.voice('2');await flush();a.click('Закрепить');await flush();
 a.sections().find(s=>s.type==='field').onInput('missing');await flush();assert.match(a.text(),/Нет записей/);
 a.add(8000);a.unload();
 const b=await boot(a.storage);b.click('Закреплённые');await flush();assert.match(b.text(),/Открепить/);
 b.click('История');await flush();assert.match(b.text(),/0:00:08/);
 b.click('Сервис');await flush();b.click('Очистить историю и закрепления');await flush();
 b.click('Подтвердить очистку');assert.deepEqual(b.storage.radar_1.log,[]);
});
test('Переключение аккаунта и запоздалый READY',async()=>{
 const a=await boot();a.voice('1');a.voice('2','20',{member:{nick:'Анна'}});a.change('9');
 a.events.ready({user:{id:'1'}});await flush();assert.doesNotMatch(a.text(),/Анна/);
 a.voice('9');a.voice('4');assert.deepEqual(Object.keys(a.storage.radar_9.people),['4']);
 a.change('1');await flush();assert.match(a.text(),/Анна/);
});
test('Начальное состояние, пакетное перемещение и исключение ботов',async()=>{
 const a=await boot();a.events.ready({user:{id:'1'},guilds:[{id:'10',voice_states:[
 {user_id:'1',channel_id:'20'},{user_id:'2',channel_id:'20'},{user_id:'3',channel_id:'20',member:{user:{bot:true}}}]}]});
 a.add(12500);a.events.voiceStateUpdateBatch({guild_id:'10',voice_states:[{user_id:'1',channel_id:'21'},{user_id:'2',channel_id:'21'}]});
 a.add(500);a.events.guildDelete({id:'10'});assert.equal(a.storage.radar_1.people['2'].total,13000);
 assert.equal(a.storage.radar_1.people['3'],undefined);
});
test('Диагностика отсутствующего события',async()=>{
 const a=await boot({},true);a.click('Сервис');await flush();assert.match(a.text(),/Нет voiceStateUpdate/);
});
test('Ограничение истории и сохранение избранного',async()=>{
 const a=await boot();a.voice('1');a.voice('2');await flush();a.click('Закрепить');a.voice('2',null);
 for(let i=3;i<110;i++){a.add(500);a.voice(String(i));a.voice(String(i),null);}
 assert.equal(a.storage.radar_1.log.length,200);assert.equal(Object.keys(a.storage.radar_1.people).length,15);
 assert.equal(a.storage.radar_1.people['2'].pin,true);
});
test('Камера, длительность эфира, перемещение и выход без повторов',async()=>{
 const a=await boot();a.voice('1');a.voice('2');a.voice('1',null);
 const flags={self_stream:true,self_video:true};
 a.voice('2','20',flags);a.voice('2','20',flags);a.add(4300);
 a.voice('2','20',{self_stream:false,self_video:false});a.voice('2','21');a.voice('2',null);
 const h=a.storage.history_1_2;
 assert.deepEqual(h.map(e=>e.kind),['leave','move','camera','stream','camera','stream','end','meeting']);
 assert.match(h[3].text,/0:00:04/);
});
test('Снимок входа не вызывает уведомлений, пассивное обновление и поздний выход',async()=>{
 const a=await boot();a.menu.onPress({id:'2',currentUserId:'1'});await flush();
 a.click('Уведомлять');await flush();
 a.events.readySupplemental({guilds:[{id:'10',voice_states:[{user_id:'2',channel_id:'20'}]}]});
 assert.equal(a.alerts.length,0);
 a.events.passiveUpdateV2({guild_id:'11',updated_voice_states:[{user_id:'2',channel_id:'32'}]});
 a.events.passiveUpdateV2({guild_id:'10',removed_voice_states:['2']});
 await flush();assert.equal(a.alerts.length,1);assert.equal(a.storage.history_1_2[0].kind,'move');
 a.events.passiveUpdateV2({guild_id:'11',removed_voice_states:['2']});
 assert.equal(a.storage.history_1_2[0].kind,'leave');
});
test('По 200 записей в каждом журнале независимо от общей ленты',async()=>{
 const a=await boot();a.menu.onPress({id:'2'});a.menu.onPress({id:'3'});
 for(const id of ['2','3']) for(let i=0;i<204;i++) a.voice(id,i%2?'20':'21');
 for(const id of ['2','3']) {
   const list=a.storage['history_1_'+id];assert.equal(list.length,200);assert.ok(list.every(e=>e.id===id));
 }
 assert.equal(a.storage.radar_1.log.length,200);
});
test('Удаление собеседника не стирает чужие записи и не добавляет его обратно в тот же звонок',async()=>{
 const a=await boot();a.voice('1');a.voice('2');a.add(10);a.voice('3');await flush();
 a.click('История');await flush();a.click('Удалить из радара');await flush();a.click('Подтвердить удаление');
 a.voice('3');assert.equal(a.storage.history_1_3,undefined);assert.equal(a.storage.radar_1.people['3'],undefined);
 assert.ok(a.storage.history_1_2.length);assert.ok(a.storage.radar_1.log.every(e=>e.id==='2'));
});
test('Настройки и ручное добавление через меню',async()=>{
 const a=await boot();a.click('Сервис');await flush();
 a.sections().find(s=>s.type==='switch').onToggle(false);a.voice('1');a.voice('2');
 assert.deepEqual(a.storage.radar_1.people,{});
 a.menu.onPress({id:'2',currentUserId:'1'});await flush();
 assert.equal(a.storage.radar_1.people['2'].pin,true);
 assert.match(a.text(),/с вами/);
});
test('Совместимость с записью 0.1.0 и сохранение её в персональном журнале',async()=>{
 const old={id:'2',name:'Аня',text:'Старая встреча',time:1680000000000};
 const a=await boot({radar_1:{people:{2:{name:'Аня',pin:true,total:7200,last:old.time}},log:[old]}});
 a.voice('2');assert.equal(a.storage.radar_1.people['2'].total,7200);
 assert.deepEqual(a.storage.history_1_2.at(-1),old);
});
test('Действие старой панели после смены аккаунта игнорируется',async()=>{
 const a=await boot();a.voice('1');a.voice('2');await flush();
 const old=a.sections().flatMap(s=>s.buttons||[]).find(b=>b.label==='Закрепить');
 a.change('9');old.onPress();assert.equal(a.storage.radar_9,undefined);
 assert.equal(a.storage.radar_1.people['2'].pin,false);
});
test('Тихий контакт сохраняет записи из ленты 0.1.0 при её переполнении',async()=>{
 const old={id:'2',name:'Аня',text:'Встреча',time:1680000000000};
 const a=await boot({radar_1:{people:{2:{name:'Аня',pin:true,total:7200,last:old.time}},log:[old]}});
 a.menu.onPress({id:'3'});
 for(let i=0;i<201;i++) a.voice('3',i%2?'20':'21');
 assert.ok(!a.storage.radar_1.log.some(e=>e.id==='2'));
 assert.deepEqual(a.storage.history_1_2,[old]);
});
test('Старое сочетание и сохранённая позиция не открывают панель Discord',async()=>{
 const a=await boot({radar_1:{key:'5',ctrlShift:true,globalKey:true,pos:{x:1,y:2},people:{},log:[]}});
 a.click('Сервис');await flush();assert.match(a.text(),/Alt\+2/);assert.doesNotMatch(a.text(),/Ctrl\+Shift|Ширина панели/);
});
test('Невалидная база не перезаписывается',async()=>{
 const a=await boot({radar_1:{people:5,log:null}});
 a.voice('1');a.voice('2');await flush();assert.match(a.text(),/хранилищем/);
 a.unload();assert.deepEqual(a.storage.radar_1,{people:5,log:null});
});
test('В голосе — поиск по логину при наличии ника, переход, ссылка и закрепление',async()=>{
 const a=await boot();
 a.voice('2','20',{member:{nick:'Анна',user:{username:'mooncat'}}});
 a.voice('3','30',{member:{nick:'Денис'}});
 a.click('В голосе');await flush();
 assert.match(a.text(),/Денис/);assert.match(a.text(),/Анна/);
 a.sections().find(s=>s.type==='field').onInput('MOONCAT');await flush();
 assert.match(a.text(),/Анна/);assert.doesNotMatch(a.text(),/Денис/);
 assert.equal(a.storage.radar_1,undefined);
 a.click('Открыть канал');a.click('Копировать ссылку');
 assert.deepEqual(a.links,['discord://channels/10/20']);
 assert.deepEqual(a.copies,['https://discord.com/channels/10/20']);
 a.click('Закрепить');await flush();assert.equal(a.storage.radar_1.people['2'].pin,true);
 assert.equal(a.storage.radar_1.people['3'],undefined);
});
test('Со мной — при выключенном запоминании исключаются боты и посторонние каналы',async()=>{
 const a=await boot();a.click('Сервис');await flush();
 a.sections().find(s=>s.type==='switch').onToggle(false);
 a.voice('1');a.voice('2','20',{member:{nick:'Оля'}});a.voice('3','30',{member:{nick:'Пётр'}});
 a.voice('4','20',{member:{nick:'Робот',user:{bot:true}}});
 a.click('Со мной');await flush();assert.match(a.text(),/Оля/);assert.doesNotMatch(a.text(),/Пётр|Робот/);
 assert.deepEqual(a.storage.radar_1.people,{});
 a.voice('1',null);await flush();assert.match(a.text(),/Пока нет данных/);
});
test('Состав канала раскрывается из недавних и фильтрует другие каналы',async()=>{
 const a=await boot();a.voice('1');a.voice('2','20',{member:{nick:'Алёна'}});a.voice('3','30',{member:{nick:'Миша'}});
 await flush();a.click('Состав');await flush();assert.match(a.text(),/Алёна/);assert.doesNotMatch(a.text(),/Миша/);
 a.click('Все каналы');await flush();assert.match(a.text(),/Миша/);
});
test('После сна исключается неизвестное время, первый снимок не вызывает баннер',async()=>{
 const a=await boot();a.voice('1');a.voice('2');await flush();a.click('Уведомлять');
 a.add(5000);a.tick();await flush();a.add(3600000);a.tick();await flush();
 assert.equal(a.storage.radar_1.people['2'].total,5000);
 assert.equal(a.storage.history_1_2[0].kind,'gap');
 a.voice('2');a.voice('1');a.add(3000);a.voice('1',null);
 assert.equal(a.storage.radar_1.people['2'].total,8000);assert.equal(a.alerts.length,0);
});
test('Переход часов назад до события не даёт отрицательное время',async()=>{
 const a=await boot();a.voice('1');a.voice('2');a.add(6000);a.voice('1');a.add(-300000);a.voice('2',null);
 assert.equal(a.storage.radar_1.people['2'].total,6000);
 assert.equal(a.storage.history_1_2[0].kind,'gap');
});
test('Большой список без разрывов и стрелок',async()=>{
 const a=await boot();a.events.guildCreate({id:'10',voice_states:Array.from({length:110},(_,i)=>({user_id:String(i+10),channel_id:'20',member:{nick:'Имя'+String(i).padStart(3,'0')}}))});
 a.click('В голосе');await flush();assert.match(a.text(),/Найдено · 110/);assert.doesNotMatch(a.text(),/из 0 сохранённых/);assert.match(a.text(),/Имя000/);assert.match(a.text(),/Имя109/);
 assert.ok(!a.sections().some(s=>s.buttons?.some(b=>b.label==='→')));
});
async function fullRoom(type=2,limit=2) {
 const a=await boot();
 a.events.guildCreate({id:'10',name:'Сервер',channels:[{id:'20',name:'Студия',type,user_limit:limit}],
   voice_states:[{user_id:'2',channel_id:'20'},{user_id:'3',channel_id:'20'}]});
 a.click('В голосе');await flush();return a;
}
test('Переход из заполненного канала даёт один баннер, открытие только вручную',async()=>{
 const a=await fullRoom();assert.match(a.text(),/2 из 2 мест/);
 a.click('Ждать место');a.voice('3','30');a.voice('3','30');
 assert.equal(a.alerts.length,1);assert.deepEqual(a.links,[]);
 a.alerts[0].onPress();assert.deepEqual(a.links,['discord://channels/10/20']);
 a.voice('1');await flush();assert.doesNotMatch(a.text(),/Отменить ожидание/);
 a.alerts[0].onPress();assert.equal(a.links.length,1);
});
test('Замена участника одним пакетом не порождает ложного свободного места',async()=>{
 const a=await fullRoom();a.click('Ждать место');
 a.events.voiceStateUpdateBatch([{user_id:'2',channel_id:null,guild_id:'10'},{user_id:'4',channel_id:'20',guild_id:'10'}]);
 assert.equal(a.alerts.length,0);
 a.voice('4',null);a.voice('5');a.alerts[0].onPress();assert.equal(a.links.length,0);
 a.voice('5',null);assert.equal(a.alerts.length,2);
});
test('Каналы без лимита, сцены и канал пользователя не предлагают ожидание',async()=>{
 for(const a of [await fullRoom(2,0),await fullRoom(13,2),await fullRoom(2,3)])
   assert.doesNotMatch(a.text(),/Ждать место/);
 const a=await fullRoom();a.voice('1');await flush();assert.doesNotMatch(a.text(),/Ждать место/);
});
test('Изменение и снятие лимита канала',async()=>{
 const a=await fullRoom();a.click('Ждать место');
 a.events.channelUpdate({id:'20',type:2,user_limit:3});assert.equal(a.alerts.length,1);
 a.events.channelUpdate({id:'20',type:2,user_limit:0});await flush();
 assert.doesNotMatch(a.text(),/Отменить ожидание/);
});
test('Отмена, смена аккаунта, пауза или удаление не дают баннер',async()=>{
 for(const action of [a=>a.click('Отменить ожидание'),a=>a.change('9'),a=>a.add(90000),
   a=>a.events.channelDelete({id:'20'}),a=>a.events.guildDelete({id:'10'})]){
  const a=await fullRoom();a.click('Ждать место');await flush();action(a);
  a.voice('3',null);await flush();assert.equal(a.alerts.length,0);assert.doesNotMatch(a.text(),/Отменить ожидание/);
 }
});
test('Контекстное меню канала и подсчёт мест с ботами',async()=>{
 const a=await fullRoom(2,3);a.voice('4','20',{member:{user:{bot:true}}});a.voice('5','40',{member:{nick:'Чужой'}});
 a.channelMenu.onPress({channelId:'20',currentUserId:'1'});await flush();
 assert.match(a.text(),/3 из 3 мест/);assert.doesNotMatch(a.text(),/Чужой/);
 assert.match(a.text(),/Ждать место/);
});
test('Повторная синхронизация не интерпретируется как освобождение места',async()=>{
 const a=await fullRoom();a.click('Ждать место');
 a.events.readySupplemental({guilds:[]});await flush();
 assert.equal(a.alerts.length,0);assert.doesNotMatch(a.text(),/Отменить ожидание/);
});
test('В ленте и личном журнале можно отделить трансляции от переходов',async()=>{
 const a=await boot();a.voice('1');a.voice('2');a.voice('2','20',{self_stream:true});a.voice('2','30');
 await flush();for (const label of ['История','Лента']) {
  a.click(label);await flush();
  const select=a.sections().find(s=>s.title==='События');
  select.onChange('media');await flush();assert.match(a.text(),/Начало эфира/);assert.doesNotMatch(a.text(),/→/);
  select.onChange('voice');await flush();assert.match(a.text(),/→/);assert.doesNotMatch(a.text(),/Начало эфира/);
 }
});
test('Карточки, значки в шапке и снятие отметки через минуту',async()=>{
 let model;
 const a=await boot({},false,{fetch:async(url,opt)=>{
   if(url.endsWith('/pair'))return {ok:true,text:()=>'VR1 '+'B'.repeat(32)};
   model=JSON.parse(opt.body.split('\n').at(-1).slice(2)).model;
   return {ok:true,text:()=>'OK'};
 }});
 a.voice('1');a.voice('2','20',{self_stream:true});await flush();
 a.click('Закрепить');await flush();a.tick();await flush();
 assert.deepEqual([model.online,model.count,model.pins],[1,1,1]);
 assert.equal(model.sections.find(x=>x.type==='person').mark,'↗ вход');
 assert.match(a.text(),/LIVE/);assert.match(a.text(),/↗ вход/);
 a.add(3200);a.voice('2',null);await flush();
 assert.match(a.text(),/↘ выход/);assert.match(a.text(),/Вместе 0:00:03/);
 for(let i=0;i<13;i++){a.add(5000);a.tick();await flush();}
 assert.doesNotMatch(a.text(),/↘ выход/);
});
test('Оформление сохраняется, сброс не стирает историю',async()=>{
 const a=await boot();a.voice('1');a.voice('2');await flush();a.click('Сервис');await flush();
 const option=name=>a.sections().find(s=>s.title===name);
 option('Лимит списка').onChange('25');
 option('Компактные карточки').onToggle(true);await flush();
 const b=await boot(a.storage);assert.equal(a.storage.radar_1.limit,25);
 assert.doesNotMatch(b.text(),/Вместе 0:/);
 b.click('Сервис');await flush();b.click('Сбросить оформление');await flush();
 b.click('Недавние');await flush();assert.equal(b.storage.radar_1.rows,undefined);assert.match(b.text(),/Вместе 0:/);
});
test('Ручной порядок закреплений при одинаковых датах сохраняется после перезапуска',async()=>{
 const a=await boot();a.menu.onPress({id:'2'});a.menu.onPress({id:'3'});await flush();
 a.click('↓');await flush();
 const b=await boot(a.storage);b.click('Закреплённые');await flush();
 assert.match(b.sections().find(s=>s.title?.startsWith('★')).title,/★ 3/);
 b.click('↓');await flush();assert.match(b.sections().find(s=>s.title?.startsWith('★')).title,/★ 2/);
});
test('История возвращает к поиску без разбивки списка',async()=>{
 const a=await boot();a.voice('1');
 for(let i=2;i<12;i++) a.voice(String(i),'20',{member:{nick:'Имя'+i}});
 await flush();a.sections().find(s=>s.type==='field').onInput('Имя');await flush();
 a.click('История');await flush();a.click('Назад');await flush();
 assert.equal(a.sections().find(s=>s.type==='field').value,'Имя');assert.match(a.text(),/Имя11/);
});
test('Уведомление с аватаром ведёт в историю при нажатии',async()=>{
 const a=await boot();a.menu.onPress({id:'2'});await flush();a.click('Уведомлять');
 a.voice('2','20',{member:{user:{username:'Маша',avatar:'a'.repeat(32)}}});await flush();
 assert.match(a.alerts[0].image,/^https:\/\/cdn\.discordapp\.com\/avatars\/2\//);
 a.alerts[0].onPress();await flush();assert.match(a.text(),/За 7 дней/);
 assert.doesNotMatch(JSON.stringify(a.storage),/cdn\.discordapp/);
});
test('Приоритет голосовых в недавних не меняет порядок закреплённых',async()=>{
 const a=await boot();a.voice('1');a.voice('2','20',{member:{nick:'Ира'}});a.add(100);
 a.voice('3','20',{member:{nick:'Ева'}});a.voice('3',null);await flush();
 assert.ok(a.text().indexOf('Ева')<a.text().indexOf('Ира'));
 a.click('Сервис');await flush();a.sections().find(s=>s.title?.startsWith('Сначала в голосе')).onToggle(true);
 a.click('Недавние');await flush();assert.ok(a.text().indexOf('Ира')<a.text().indexOf('Ева'));
});
test('Плагин не создаёт панели и не регистрирует конкурирующие клавиши',()=>{
 assert.doesNotMatch(source,/showFloatingPanel|addUserPanel|addGlobalShortcut|addShortcut|global-shortcuts/);
});
test('Открытие из контекстного меню передаёт запрос в WebView',async()=>{
 let model;
 const a=await boot({},false,{fetch:async(url,opt)=>{
   if(url.endsWith('/pair'))return {ok:true,text:()=>'VR1 '+'B'.repeat(32)};
   model=JSON.parse(opt.body.split('\n').at(-1).slice(2)).model;
   return {ok:true,text:()=>'OK'};
 }});
 a.voice('1');a.voice('2');await flush();a.tick();await flush();
 assert.equal(model.wake,0);a.menu.onPress({userId:'2'});await flush();
 assert.ok(model.wake);assert.equal(model.tab,1);
});
test('Окно отключено в настройках аккаунта до явного включения',async()=>{
 let requests=0;
 const a=await boot({radar_1:{people:{},log:[],windowOff:true}},false,{fetch:async()=>{requests++;throw Error()}});
 a.tick();await flush();assert.equal(requests,0);
 a.click('Сервис');await flush();a.click('Включить окно');await flush();assert.equal(requests,1);
});
test('Диагностика содержит агрегированные счётчики без идентификаторов и имён',async()=>{
 const a=await boot();
 a.events.guildCreate({id:'123456789',name:'SecretGuild',channels:[{id:'987654321',name:'SecretChannel'}]});
 a.voice('1');a.voice('345678901','20',{member:{nick:'SecretName'}});
 a.events.voiceStateUpdateBatch([{user_id:'345678901',channel_id:'20'}]);
 a.events.passiveUpdateV2({guild_id:'10',removed_voice_states:['345678901']});
 a.click('Сервис');await flush();a.click('Скопировать отчёт');
 const report=a.copies[0];
 assert.match(report,/одиночные 2 · пакетные 1 · фоновые 1/);
 assert.doesNotMatch(report,/Secret|123456789|987654321|345678901/);
 a.change('9');await flush();a.click('Сервис');await flush();a.click('Скопировать отчёт');
 assert.match(a.copies[1],/одиночные 0 · пакетные 0 · фоновые 0/);
});
test('Локальное определение пользователя работает без запроса профиля',async()=>{
 let calls=0;
 const a=await boot({},false,{here:()=>({userId:'7'}),me:async()=>{calls++;throw Error();}});
 a.voice('7');a.voice('2');assert.equal(calls,0);assert.ok(a.storage.radar_7.people['2']);
});
test('Ответы прежнего аккаунта не меняют диагностику нового',async()=>{
 let rejectOld;
 const a=await boot({},false,{me:()=>new Promise((_,reject)=>{rejectOld=reject;})});
 a.change('9');rejectOld(Error('late'));await flush();a.click('Сервис');await flush();
 assert.doesNotMatch(a.text(),/Не удалось прочитать профиль/);
});
test('Обновление кэша сохраняет приоритет актуальных данных от Phoenix',async()=>{
 let name='Первый';
 const a=await boot({},false,{sql:async()=>[{k:'10:20',type:2,name,user_limit:2}]});
 a.voice('1');a.voice('2');await flush();assert.match(a.text(),/Первый/);
 async function refresh(){
   a.click('Сервис');await flush();a.click('Обновить кэш каналов');await flush();a.click('Недавние');await flush();
 }
 name='Второй';await refresh();assert.match(a.text(),/Второй/);
 a.events.channelUpdate({id:'20',name:'Событие',type:2,user_limit:4});await refresh();
 assert.match(a.text(),/Событие/);assert.match(a.text(),/2\/4/);
});
async function withCall(voice) {
 const a=await boot({},false,{voice});a.voice('1','20',{self_mute:false,self_deaf:false});
 a.click('Сервис');await flush();a.sections().find(s=>s.title==='Кнопки управления моим звонком').onToggle(true);
 a.click('Со мной');await flush();return a;
}
const getButton=(a,label)=>a.sections().flatMap(s=>s.buttons||[]).find(b=>b.label===label);
test('Команды своего звонка отправляются только вручную, без повторов до подтверждения',async()=>{
 const actions=[];const a=await withCall(async v=>actions.push(v));
 const mic=getButton(a,'Выкл. микрофон');mic.onPress();mic.onPress();await flush();
 assert.deepEqual(actions,['toggleMute']);assert.match(a.text(),/Ожидание подтверждения/);
 a.voice('1','20',{self_mute:true});await flush();a.click('Выкл. звук');
 a.voice('1','20',{self_deaf:true});await flush();assert.deepEqual(actions,['toggleMute','toggleDeafen']);
 assert.match(a.text(),/Вкл. звук/);
});
test('Выход требует подтверждения в том же канале',async()=>{
 const actions=[];const a=await withCall(async v=>actions.push(v));a.click('Выйти…');await flush();
 const previous=getButton(a,'Выйти из звонка');a.voice('1','21');previous.onPress();await flush();
 assert.deepEqual(actions,[]);a.click('Выйти…');await flush();a.click('Остаться');await flush();
 assert.deepEqual(actions,[]);a.click('Выйти…');await flush();a.click('Выйти из звонка');
 assert.deepEqual(actions,['leave']);
});
test('Нет голосового API или действие отклонено',async()=>{
 const a=await withCall();assert.match(a.text(),/Управление недоступно/);
 const b=await withCall(async()=>{throw Error('unsupported');});
 b.click('Выкл. микрофон');await flush();assert.match(b.text(),/отклонена/);
});
test('По истечении тайм-аута команда не повторяется',async()=>{
 const actions=[];const a=await withCall(async v=>actions.push(v));a.click('Выкл. звук');
 a.add(11000);a.tick();await flush();assert.match(a.text(),/Нет подтверждения/);
 assert.equal(actions.length,1);
});
test('Устройства и игра обновляются в памяти и очищаются при offline',async()=>{
 const a=await boot();a.voice('1');a.voice('2');
 a.events.presenceUpdate({user:{id:'2'},status:'online',client_status:{desktop:'online',mobile:'idle'},activities:[{type:0,name:'TestGame'}]});
 await flush();assert.match(a.text(),/ПК · Телефон · TestGame/);assert.doesNotMatch(JSON.stringify(a.storage),/TestGame/);
 a.events.presenceUpdate({user_id:'2',status:'offline'});await flush();assert.doesNotMatch(a.text(),/TestGame/);
});
test('Группировка учитывает только известное время и отделяет два канала',async()=>{
 const a=await boot();a.voice('1');a.voice('2');a.add(3200);a.voice('2','21');a.add(2600);a.voice('2',null);
 await flush();a.click('История');await flush();a.sections().find(s=>s.title==='Группировать по посещениям').onToggle(true);await flush();
 assert.match(a.text(),/По наблюдениям 0:00:03/);assert.match(a.text(),/По наблюдениям 0:00:02/);
 assert.match(a.text(),/Всего вместе 0:00:03/);
});
test('Ручной фокус отражает переход, не подключая автоматически',async()=>{
 const a=await boot();a.voice('1');a.voice('2');await flush();a.click('История');await flush();
 a.sections().find(s=>s.title?.startsWith('Показывать в фокусе')).onToggle(true);a.click('Назад');
 a.voice('2','33');await flush();assert.match(a.text(),/Фокус · 2/);assert.deepEqual(a.links,[]);
 a.click('Открыть канал');assert.deepEqual(a.links,['discord://channels/10/33']);
 a.click('Снять фокус');await flush();assert.doesNotMatch(a.text(),/Фокус · 2/);
});
test('Уведомления об эфире и выходе включаются отдельно',async()=>{
 const a=await boot();a.voice('1');a.voice('2');await flush();a.click('Уведомлять');a.click('Сервис');await flush();
 for(const opt of a.sections().filter(s=>s.title?.startsWith('Также уведомлять'))) opt.onToggle(true);
 a.voice('2','20',{self_stream:true});a.voice('2','20',{self_stream:true});a.voice('2',null);
 assert.equal(a.alerts.length,2);assert.match(a.alerts[1].body,/Выход/);
});
test('Ожидание в фокусе переходит в другой заполненный канал и снимается при выходе',async()=>{
 const a=await fullRoom();
 a.menu.onPress({id:'2'});await flush();a.click('История');await flush();
 a.sections().find(s=>s.title?.startsWith('Показывать в фокусе')).onToggle(true);a.click('Назад');await flush();
 a.click('Ждать с 2');a.events.channelCreate({id:'30',type:2,name:'Второй',user_limit:2});a.voice('4','30');a.voice('2','30');await flush();
 assert.match(a.text(),/Жду место · Сервер \/ Второй/);assert.equal(a.alerts.length,0);
 a.voice('4',null);assert.equal(a.alerts.length,1);a.voice('2',null);await flush();
 assert.doesNotMatch(a.text(),/Отменить ожидание/);assert.deepEqual(a.links,[]);
});
test('При смене активного аккаунта старая кнопка не выполняет голосовую команду',async()=>{
 let owner='1',count=0;
 const a=await boot({radar_1:{people:{},log:[],controls:true}},false,{here:()=>({userId:owner}),voice:async()=>count++});
 a.voice('1','20',{self_mute:false});a.click('Со мной');await flush();owner='9';a.click('Выкл. микрофон');await flush();
 assert.equal(count,0);
});
const frameURL='https://cdn.discordapp.com/stream-previews/test.jpg?ex=123';
const frameResponse={ok:true,json:()=>({url:frameURL})};
test('Кадр по запросу, общий кэш профиля и панели, истечение через минуту',async()=>{
 const paths=[],refresh=[];
 const a=await boot({},false,{get:async path=>{paths.push(path);return frameResponse},refresh:id=>refresh.push(id)});
 a.voice('1');a.voice('2','20',{self_stream:true});await flush();
 assert.equal(a.profile('2')[0].images.length,0);assert.equal(paths.length,0);
 a.click('Кадр эфира');a.click('Кадр эфира');await flush();
 assert.deepEqual(paths,['/streams/guild%3A10%3A20%3A2/preview']);
 assert.equal(a.alerts.at(-1).image,frameURL);
 a.voice('2','20',{self_mute:true});
 assert.equal(a.profile('2')[0].images[0],frameURL);
 a.click('Кадр эфира');await flush();assert.equal(paths.length,1);
 assert.doesNotMatch(JSON.stringify(a.storage),/stream-previews/);
 refresh.length=0;a.add(60000);a.tick();await flush();
 assert.ok(refresh.includes('2'));assert.equal(a.profile('2')[0].images.length,0);
});
test('Старые кадры отбрасываются при перезапуске эфира, переходе, выгрузке и смене аккаунта',async()=>{
 for(const stop of [a=>{a.voice('2','20',{self_stream:false});a.voice('2','20',{self_stream:true})},a=>a.voice('2','30',{self_stream:true}),a=>a.change('9'),a=>a.unload()]){
  let finish;
  const a=await boot({},false,{get:()=>new Promise(resolve=>finish=resolve)});
  a.voice('1');a.voice('2','20',{self_stream:true});await flush();
  a.click('Кадр эфира');stop(a);finish(frameResponse);await flush();
  assert.ok(!a.alerts.some(x=>x.image===frameURL));
  assert.doesNotMatch(JSON.stringify(a.profile('2')),/stream-previews/);
 }
});
test('Кадр недоступен или домен посторонний — без вывода ссылки и повторов',async()=>{
 for(const result of [{status:403},{status:429,json:()=>({retry_after:80})},{ok:true,json:()=>({url:'https://cdn.discordapp.com.bad.example/test'})}]){
  let count=0;
  const a=await boot({},false,{get:async()=>{count++;return result}});
  a.voice('1');a.voice('2','20',{self_stream:true});await flush();
  a.click('Кадр эфира');await flush();a.add(5000);a.click('Кадр эфира');await flush();
  assert.equal(count,1);assert.ok(a.alerts.length);assert.ok(!a.alerts.some(x=>x.image));
 }
});
test('Профиль показывает историю и позволяет закрепить только в текущем аккаунте',async()=>{
 const a=await boot();a.voice('1');a.voice('2','20',{member:{nick:'Ира'}});await flush();
 assert.equal(a.profile('2','9').length,0);assert.equal(a.profile('1').length,0);
 const info=a.profile('2');assert.match(JSON.stringify(info),/Вместе/);
 info.find(x=>x.label==='Закрепить').onPress();assert.ok(a.storage.radar_1.people['2'].pin);
 info.find(x=>x.label==='Вся история').onPress();await flush();assert.match(a.text(),/Ира/);
 a.change('9');info.find(x=>x.label==='Закрепить').onPress();assert.ok(!a.storage.radar_9?.people['2']);
});
test('Фильтры медиа сохраняют полное число участников канала',async()=>{
 const a=await boot();a.voice('2','20',{member:{nick:'Лена'},self_stream:true});
 a.voice('3','20',{member:{nick:'Маша'},self_video:true});a.click('В голосе');await flush();
 a.click('Эфиры');await flush();assert.match(a.text(),/Лена/);assert.doesNotMatch(a.text(),/Маша/);assert.match(a.text(),/2 чел/);
 a.click('Камеры');await flush();assert.match(a.text(),/Маша/);assert.doesNotMatch(a.text(),/Лена/);
});
async function mod(config={}) {
 const calls=[];
 const sql=async q=>{
  if(q.includes("FROM guilds")) return [{v:JSON.stringify({roles:[{id:'10',permissions:String(1024+2**20+2**22+2**23+2**24)}]})}];
  if(q.includes("FROM members")) return [{v:'{"roles":[]}'}];
  if(q.includes("channel_overwrites")) return config.rules || [];
  return [];
 };
 const patch=async(path,body)=>{calls.push([path,structuredClone(body)]);return config.reply || {ok:true};};
  const a=await boot(config.storage||{},false,{here:()=>({userId:'1'}),sql,patch,...config});
 a.voice('1');a.voice('2','30',{member:{nick:'Анна'},mute:false,deaf:false});
 a.click('Сервис');await flush();
 a.sections().find(s=>s.title==='Модерация на эту сессию').onToggle(true);await flush();
 a.click('В голосе');await flush();
 return {...a,calls,async approve(label){a.click(label);await flush();a.click('Подтвердить действие');await flush();}};
}
test('Модерация: состав фиксируется до подтверждения, возврат только из назначения',async()=>{
 const a=await mod();a.voice('3','30');a.voice('4','30',{member:{user:{bot:true}}});await flush();
 a.click('Всех ко мне');await flush();assert.equal(a.calls.length,0);a.voice('5','30');a.voice('3',null);
 a.click('Подтвердить действие');await flush();
 assert.deepEqual(a.calls,[['/guilds/10/members/2',{channel_id:'20'}]]);
 a.voice('2');await flush();await a.approve('Вернуть перемещённых');
 assert.deepEqual(a.calls[1],['/guilds/10/members/2',{channel_id:'30'}]);
});
test('Модерация: запрет для участника в любом из двух каналов блокирует перенос',async()=>{
 for(const channel of ['20','30']){
 const a=await mod({rules:[{k:'10:'+channel,v:'[{"id":"1","allow":"0","deny":"16777216"}]'}]});
 await a.approve('Ко мне');assert.equal(a.calls.length,0);assert.match(a.text(),/Недостаточно прав/);
 }
});
test('Серверные действия точечные и требуют подтверждения',async()=>{
 for(const [action,body] of [['Мут сервера',{mute:true}],['Откл. звук',{deaf:true}],['Отключить от звонка',{channel_id:null}]]){
 const a=await mod();await a.approve(action);assert.deepEqual(a.calls,[['/guilds/10/members/2',body]]);
 }
});
test('Очередь прерывается после 429, следующих запросов нет',async()=>{
 const a=await mod({reply:{ok:false,status:429,json:()=>({retry_after:15})}});a.voice('3','30');await flush();
  await a.approve('Всех ко мне');assert.equal(a.calls.length,2);assert.match(a.text(),/пауза 15/);
  await a.approve('Ко мне');assert.equal(a.calls.length,2);
});
test('Автоматический переход после освобождения места однократный',async()=>{
 const a=await mod();a.events.channelUpdate({id:'30',type:2,user_limit:2});a.voice('3','30');await flush();
 a.click('Ждать место');await flush();a.click('Перейти при освобождении');await flush();
 a.voice('3',null);await flush();a.voice('2','30');await flush();
 assert.deepEqual(a.calls,[['/guilds/10/members/1',{channel_id:'30'}]]);
});
test('Следование прекращается при ручном уходе, магнит ждёт подтверждения',async()=>{
 const a=await mod();await a.approve('Следовать');a.voice('1','30');a.add(4100);a.voice('2','40');await flush();
 assert.deepEqual(a.calls.map(x=>x[1].channel_id),['30','40']);
 a.voice('1','40');a.voice('1','50');a.add(5000);a.voice('2','60');await flush();assert.equal(a.calls.length,2);
 const b=await mod();await b.approve('Магнит');b.add(4100);b.voice('2','30');await flush();assert.equal(b.calls.length,1);
 b.voice('2','20');b.voice('2','40');await flush();assert.equal(b.calls.length,2);
 b.click('Остановить');b.voice('2','20');b.add(4100);b.voice('2','30');await flush();assert.equal(b.calls.length,2);
});
test('Отмена и смена аккаунта останавливают пакет между запросами',async()=>{
 for(const stop of [a=>a.click('Остановить'),a=>a.change('9')]){
  let resume;const a=await mod({storage:{radar_1:{people:{},log:[],moveBatch:1}},pause:()=>new Promise(resolve=>resume=resolve)});
 a.voice('3','30');await flush();await a.approve('Всех ко мне');stop(a);resume();await flush();assert.equal(a.calls.length,1);
 }
});
async function connectWindow(a){
 a.click('Сервис');await flush();a.tick();await flush();
}
test('Автоподключение без ввода, отключение и повторное включение',async()=>{
 const requests=[];
 const a=await boot({},false,{fetch:async(url,options)=>{
  requests.push({url,options});
  return {ok:true,text:()=>url.endsWith('/pair')?'VR1 '+'B'.repeat(32):'OK'};
 }});
 a.voice('1');a.voice('2','20',{member:{nick:'Саша\nR\tX'}});await flush();assert.equal(requests.length,0);
 await connectWindow(a);
 assert.equal(requests.length,2);assert.equal(requests[0].options.headers['X-VoiceRadar'],'A'.repeat(32));
 assert.equal(requests[1].url,'http://127.0.0.1:41827/view');
 assert.match(requests[1].options.body,/Саша R X/);assert.equal(requests[1].options.redirectHosts.length,0);
 assert.doesNotMatch(JSON.stringify(a.storage),/A{32}/);
 a.click('Отключить окно');a.tick();await flush();assert.equal(requests.length,2);
 a.click('Включить окно');await flush();assert.equal(requests.length,4);
});
test('Ошибочный код и запоздалый ответ окна не раскрывают данные',async()=>{
 for(const change of [false,true]){
 let done;let n=0;
 const a=await boot({},false,{fetch:()=>{n++;return new Promise(r=>done=r)}});
 await connectWindow(a);if(change)a.change('9');
 done({ok:true,text:()=>change?'VR1 '+'B'.repeat(32):'WRONG'});await flush();assert.equal(n,1);
 }
});
test('Проверка с запущенным окном Windows',{skip:!process.env.VR_TEST_WINDOW},async()=>{
 const a=await boot({},false,{fetch:async(url,options)=>{
    const result=await fetch(url,{...options,redirect:'error'});
    const text=await result.text();return {ok:result.ok,text:()=>text};
 }});
 a.events.guildCreate({id:'10',name:'Студия',channels:[{id:'20',name:'Общий',type:2},{id:'30',name:'Игра',type:2}]});
 a.voice('1');
 for(const [id,name] of [['2','Аня'],['3','Дима'],['4','Тимур'],['5','Алиса'],['6','Маша']])
   a.voice(id,'20',{member:{nick:name},self_stream:id==='3',self_video:id==='4',self_mute:id==='5'});
 a.voice('6','30');await flush();
 a.click('Закрепить');await flush();
 await connectWindow(a);
 for(let i=0;i<40&&!a.text().includes('Окно подключено');i++) await new Promise(r=>setTimeout(r,50));
 assert.match(a.text(),/Окно подключено/);
});
test('Пустой канал из снимка. Выбор состава и собственный переход последним',async()=>{
 const a=await mod();a.events.guildCreate({id:'10',channels:[{id:'90',name:'Пустой',type:2},{id:'91',type:13}]});
 a.voice('3','20');a.voice('4','20');await flush();
 const picker=a.sections().find(x=>x.title?.startsWith('Перенести мой канал'));
 assert.deepEqual(Array.from(picker.options,x=>x.value),['','90']);
 picker.onChange('90');await flush();
 a.sections().find(x=>x.type==='switch'&&x.title.endsWith(' · 3')).onToggle(false);await flush();
 a.click('Подтвердить действие');await flush();
 assert.deepEqual(a.calls.map(x=>x[0]),['/guilds/10/members/4','/guilds/10/members/1']);
 assert.ok(a.calls.every(x=>x[1].channel_id==='90'));
});
test('История по выбору сохраняет снимок и собственный переход без дублей',async()=>{
 const a=await boot();a.click('Сервис');await flush();
 for(const title of ['Записывать состав и устройства в историю','Мои переходы в общей ленте'])
   a.sections().find(x=>x.title===title).onToggle(true);
 a.events.presenceUpdate({user:{id:'2'},client_status:{web:'online'}});
 a.voice('1');a.voice('3','20',{member:{nick:'Алиса'}});a.voice('2','20',{member:{nick:'Ира'}});
 a.voice('3','30');a.voice('1','40');a.voice('1','40',{self_mute:true});
 const before=a.storage.history_1_2.find(e=>e.kind==='meeting').snapshot;
 assert.deepEqual(before,{ids:['1','3','2'],names:['Вы','Алиса','Ира'],count:3,device:'Браузер'});
 assert.equal(a.storage.radar_1.log.filter(e=>e.id==='1'&&e.kind==='move').length,1);
 a.click('Лента');await flush();assert.match(a.text(),/Вы, Алиса, Ира/);
});
test('Новый профиль сохраняет состав, поиск принимает ручное закрепление по ID',async()=>{
 const a=await boot();a.voice('1');a.voice('2');await flush();
 assert.deepEqual(a.storage.history_1_2[0].snapshot.ids,['1','2']);
 a.sections().find(x=>x.type==='field').onInput('123456789012345678');await flush();
 a.click('Закрепить по ID');await flush();assert.ok(a.storage.radar_1.people['123456789012345678'].pin);
});
test('Отказ при смене активного аккаунта, отсутствии кэша и удалении назначения',async()=>{
 for(const config of [{here:()=>({userId:null})},{sql:async()=>[]}]){
 const a=await mod(config);await a.approve('Ко мне');assert.equal(a.calls.length,0);
 }
 const a=await mod();a.click('Перейти сюда');await flush();a.events.channelDelete({id:'30'});await flush();
 assert.doesNotMatch(a.text(),/Подтвердить действие/);assert.equal(a.calls.length,0);
});
test('Магнит выключается после трёх возвратов за минуту',async()=>{
 const a=await mod();await a.approve('Магнит');
 for(let i=0;i<4;i++){a.voice('2');a.add(3500);a.voice('2','30');await flush();}
 assert.equal(a.calls.length,3);assert.match(a.text(),/частые переходы/);
});
test('Повторный вход в тот же канал делает старое подтверждение недействительным',async()=>{
 const a=await mod();a.click('Ко мне');await flush();a.voice('2',null);a.voice('2','30');a.click('Подтвердить действие');await flush();
 assert.equal(a.calls.length,0);
});
test('Возврат не захватывает новую сессию в том же канале',async()=>{
 const a=await mod();await a.approve('Ко мне');a.voice('2','20');await flush();
 assert.match(a.text(),/Вернуть перемещённых/);a.voice('2',null);a.voice('2','20');await flush();
 assert.doesNotMatch(a.text(),/Вернуть перемещённых/);
});
test('WebView2: кнопки, повтор команды, фильтр, поиск и профиль',async()=>{
 let packet,command;
 const a=await boot({},false,{fetch:async(url,options)=>{
   if(url.endsWith('/pair'))return {ok:true,text:()=>'VR1 '+'B'.repeat(32)};
   packet=JSON.parse(options.body.split('\n').at(-1).slice(2));
   const reply=command?'OK '+encodeURIComponent(JSON.stringify(command)):'OK';command=null;
   return {ok:true,text:()=>reply};
 }});
 a.voice('1');a.voice('2','20',{member:{nick:'Аня'}});await flush();
 const poll=async c=>{command=c;a.tick();await flush()};
 await poll();
 const find=type=>packet.model.sections.find(s=>s.type===type);
 const click=label=>packet.model.sections.flatMap(s=>s.buttons||[]).find(b=>b.label===label).onPress;
 const pin={rev:packet.rev,id:click('Закрепить')};
 await poll(pin);await poll(pin);assert.ok(find('person').pinned);
 await poll({rev:packet.rev,id:click('Уведомлять')});assert.ok(Number.isInteger(click('Уведомления ✓')));
 await poll({rev:packet.rev,id:find('switch').onToggle,value:true});assert.ok(find('switch').value);
 await poll({rev:packet.rev,id:find('field').onInput,value:'нет совпадений'});assert.equal(find('person'),undefined);
 await poll({rev:packet.rev,id:find('field').onInput,value:''});
 await poll({rev:packet.rev,id:find('person').profile.onPress});assert.equal(find('entry').title,'Аня');
 await poll({rev:packet.rev,id:packet.model.nav[3].onPress});assert.equal(packet.model.tab,3);
 const select=find('select');await poll({rev:packet.rev,id:select.onChange,value:'25'});assert.equal(find('select').value,'25');
});
test('WebView2 управляет звонком с закрытой панелью Phoenix',async()=>{
 const calls=[];let packet,command;
 const a=await boot({},false,{voice:async v=>calls.push(v),here:()=>({userId:'1'}),fetch:async(url,options)=>{
   if(url.endsWith('/pair'))return {ok:true,text:()=>'VR1 '+'B'.repeat(32)};
   packet=JSON.parse(options.body.split('\n').at(-1).slice(2));
   const reply=command?'OK '+encodeURIComponent(JSON.stringify(command)):'OK';command=null;
   return {ok:true,text:()=>reply};
 }});
 a.voice('1','20',{self_mute:false,self_deaf:false});await flush();
 async function poll(id,value){if(id!=null)command={rev:packet.rev,id,value};a.tick();await flush()}
 await poll();await poll(packet.model.nav[3].onPress);
 await poll(packet.model.sections.find(s=>s.title==='Кнопки управления моим звонком').onToggle,true);
 await poll(packet.model.nav[4].onPress);
 await poll(packet.model.sections.flatMap(s=>s.buttons||[]).find(b=>b.label==='Выкл. микрофон').onPress);
 assert.deepEqual(calls,['toggleMute']);
});
async function webFixture(config={}){
 let packet,cmd;
 const a=await boot(config.storage||{},false,{...config,fetch:async(url,opt)=>{
   if(url.endsWith('/pair'))return {ok:true,text:()=>'VR1 '+'B'.repeat(32)+(config.bridge===false?'':' VOICE')};
   if(url.endsWith('/order')&&config.order)return {ok:true,text:()=>config.order(opt.body)};
   packet=JSON.parse(opt.body.split('\n').at(-1).slice(2));
   const reply=cmd?'OK '+encodeURIComponent(JSON.stringify(cmd)):'OK';cmd=null;
   return {ok:true,text:()=>reply};
 }});
 a.voice('1','20',{self_mute:false});a.voice('2','20',{member:{nick:'Анна'}});await flush();
 const poll=async(id,value)=>{if(id!==undefined){assert.ok(Number.isInteger(id));cmd={rev:packet.rev,id,value}}a.tick();await flush()};
 await poll();
 return {...a,poll,model:()=>packet.model,section:t=>packet.model.sections.find(v=>v.type===t)};
}
test('Меню участника и боковая колонка выполняют одинаковые действия',async()=>{
 const a=await webFixture();
 const find=label=>a.model().users[0].menu.find(b=>b.label===label);
 assert.equal(find('Мут сервера'),undefined);
 await a.poll(find('Закрепить').onPress);
 assert.equal(a.model().pins,1);
 await a.poll(find('Уведомлять').onPress);
 assert.ok(find('Уведомления ✓'));
 await a.poll(find('История').onPress);
 assert.ok(a.model().history);
 assert.ok(a.model().sections.some(v=>v.timeline?.[0].now.length===2));
});
test('Кадр по наведению кэшируется без всплывающего баннера',async()=>{
 let n=0;const a=await webFixture({get:async()=>{n++;return frameResponse}});
 a.voice('2','20',{self_stream:true});await a.poll();
 await a.poll(a.section('person').hover.onPress);await a.poll();
 assert.equal(a.section('person').thumbnail,frameURL);assert.equal(n,1);
 assert.ok(!a.alerts.some(x=>x.image===frameURL));
});
test('Расширенный поиск сохраняет введённый фильтр',async()=>{
 const a=await webFixture();
 await a.poll(a.section('field').onInput,'Анна');await a.poll(a.model().wide.onPress);
 assert.equal(a.model().tab,5);assert.equal(a.section('field').value,'Анна');
});
test('Ссылка профиля принимает HTTPS и открывается только по кнопке',async()=>{
 const a=await webFixture();
 await a.poll(a.model().nav[3].onPress);
 await a.poll(a.section('lookup').onInput,'file:///tmp/{id}');
 assert.equal(a.section('lookup').value,'https://discord-sensor.com/members/{id}');
 await a.poll(a.section('lookup').onInput,'');
 assert.equal(a.section('lookup').value,'');
 await a.poll(a.section('lookup').onInput,'https://example.org/user/{id}');
 assert.equal(a.links.length,0);
 await a.poll(a.model().users[0].menu.find(b=>b.label==='Открыть example.org').onPress);
 assert.deepEqual(a.links,['https://example.org/user/2']);
});
test('Ожидание с человеком ставит фокус и следует за его каналом',async()=>{
 const a=await webFixture();
 a.events.channelUpdate({id:'30',type:2,user_limit:1});a.events.channelUpdate({id:'40',type:2,user_limit:1});
 a.voice('2','30');await a.poll();
 const wait=a.section('person').menu.find(b=>b.label.startsWith('Ждать с'));
 await a.poll(wait.onPress);assert.equal(a.storage.radar_1.focus,'2');
 a.voice('2','40');await a.poll();assert.match(a.text(),/Жду место.*40/);
});
test('Автопереход с выключением микрофона требует подтверждения Phoenix',async()=>{
 for(const confirm of [true,false]){
  const actions=[];const a=await mod({voice:async v=>{actions.push(v);if(confirm)a.voice('1','20',{self_mute:true})}});
  a.voice('1','20',{self_mute:false});a.click('Сервис');
  a.sections().find(s=>s.title==='Выключать микрофон перед автопереходом').onToggle(true);a.click('В голосе');
  await a.approve('Следовать');await flush();
  assert.deepEqual(actions,['toggleMute']);assert.equal(a.calls.length,confirm?1:0);
 }
});
test('Меню модерации требует подтверждения и проверяет права сервера',async()=>{
 const requests=[];
 const a=await webFixture({here:()=>({userId:'1'}),sql:async q=>q.includes('FROM guilds')?[{v:JSON.stringify({owner_id:'1'})}]:[],patch:async (url,body)=>{requests.push([url,body.mute]);return {ok:true}}});
 await a.poll(a.model().nav[3].onPress);
 await a.poll(a.model().sections.find(s=>s.title==='Модерация на эту сессию').onToggle,true);
 await a.poll(a.model().users[0].menu.find(b=>b.label==='Мут сервера').onPress);
 assert.equal(requests.length,0);assert.ok(a.model().confirming);
 await a.poll(a.model().sections.flatMap(s=>s.buttons||[]).find(b=>b.label==='Подтвердить действие').onPress);
 assert.deepEqual(requests,[['/guilds/10/members/2',true]]);
});
test('Неизвестный момент смены канала помечается интервалом при синхронизации',async()=>{
 const a=await boot({radar_1:{people:{'2':{name:'Анна',total:0,observed:{channel:'11',place:'Старый',at:1699999900000}}},log:[],details:true}});
 a.events.readySupplemental({guilds:[{id:'10',voice_states:[{user_id:'2',channel_id:'20'}]}]});
 await flush();const gap=a.storage.history_1_2.find(e=>e.kind==='gap');
 assert.match(gap.text,/Старый → .* · \? /);assert.equal(a.alerts.length,0);
});
test('Следование делает паузу в соответствии с настройкой',async()=>{
 const a=await mod();a.click('Сервис');
 a.sections().find(s=>s.title==='Интервал следования').onInput('60');a.click('В голосе');
 await a.approve('Следовать');a.voice('1','30');a.add(5000);a.voice('2','40');await flush();assert.equal(a.calls.length,1);
 a.add(56000);a.tick();await flush();assert.equal(a.calls.length,2);
});
test('Профиль, история и отдельное окно сохраняют одного участника',async()=>{
 const a=await webFixture();
 await a.poll(a.model().users[0].menu.find(b=>b.label==='В отдельном окне').onPress);
 assert.equal(a.model().pop.id,'2');assert.equal(a.model().popKind,'profile');
 assert.equal(a.model().pop.meetings,1);assert.equal(a.model().pop.lines[0].kind,'meeting');
 await a.poll(a.model().pop.menu.find(b=>b.label==='История').onPress);
 assert.equal(a.model().facts.id,a.model().pop.id);
 assert.ok(a.model().health.length>=18);
 await a.poll(a.model().healthActions[0].onPress);assert.ok(a.copies.length);
 await a.poll(a.model().healthActions[1].onPress);assert.ok(a.model().health.length);
});
test('Встроенный браузер получает настроенную ссылку без внешнего открытия',async()=>{
 const a=await webFixture();
 await a.poll(a.model().nav[3].onPress);
 await a.poll(a.section('lookup').onInput,'https://radar.invalid/profile/{id}');
 await a.poll(a.model().users[0].menu.find(b=>b.label==='Во встроенном браузере').onPress);
 assert.equal(a.model().popKind,'browser');assert.equal(a.model().pop.href,'https://radar.invalid/profile/2');
 assert.equal(a.links.length,0);a.change('3');await a.poll();
 assert.equal(a.model().pop,null);assert.equal(a.model().notices.length,0);
});
test('Уведомления открывают историю и удаляются отдельно от журнала',async()=>{
 const a=await webFixture();
 await a.poll(a.model().users[0].menu.find(b=>b.label==='Уведомлять').onPress);
 a.voice('2','30');await flush();await a.poll();assert.ok(a.model().notices.length);
 await a.poll(a.model().notices[0].open.onPress);assert.equal(a.model().facts.id,'2');
 const size=a.model().facts.size;await a.poll(a.model().clearAlerts.onPress);
 assert.equal(a.model().notices.length,0);assert.equal(a.model().facts.size,size);
 await a.poll(a.model().clearRadar.onPress);assert.ok(a.model().clearing);
 assert.ok(a.model().count);await a.poll(a.model().nav[0].onPress);assert.ok(a.model().count);
});
test('Передача изменений, запрос полного состояния после потери связи',async()=>{
 const bodies=[];let next='OK2',loop;
 const a=await boot({},false,{loop:f=>loop=f,fetch:async(url,opt)=>{
   if(url.endsWith('/pair'))return {ok:true,text:()=>'VR1 '+'B'.repeat(32)};
   bodies.push(opt.body);return {ok:true,text:()=>next};
 }});
 a.voice('1');a.voice('2');a.tick();await flush();
 const pulse=async()=>{a.add(300);loop();await flush()};
 await pulse();await pulse();
 assert.ok(bodies.at(-1).endsWith('W\t='));assert.ok(bodies.at(-1).length<40);
 next='FULL';await pulse();next='OK2';await pulse();assert.match(bodies.at(-1),/sections/);
 a.voice('3');await flush();await pulse();assert.match(bodies.at(-1),/"count":2/);
});
test('Все элементы управления на шести вкладках передают типизированные команды',async()=>{
 const a=await webFixture({get:async()=>frameResponse});
 let found=0;
 function check(o){
   if(!o || typeof o!=='object')return;
   for(const [k,v] of Object.entries(o)){
     if(['onPress','onInput','onChange','onToggle','onDrop'].includes(k)){
       assert.ok(Number.isInteger(v)&&v>=0,k);found++;
     }else check(v);
   }
 }
 for(const i of [1,2,3,4,5,0]){
   await a.poll(a.model().nav[i].onPress);assert.equal(a.model().tab,i);check(a.model());
 }
 assert.ok(found>120);
});
test('Сервис: все переключатели и списки, сохранение, возврат к исходным значениям',async()=>{
 const a=await webFixture();await a.poll(a.model().nav[3].onPress);
 const original=a.model().sections.filter(s=>['switch','select'].includes(s.type));
 for(const item of original){
   const get=()=>a.model().sections.find(x=>x.title===item.title);
   const v=item.type==='switch'?!item.value:item.options.map(o=>o.value??o).find(k=>k!==item.value);
   await a.poll(get().onToggle??get().onChange,v);
   assert.equal(get().value,v,item.title);
   await a.poll(get().onToggle??get().onChange,item.value);
   assert.equal(get().value,item.value,item.title);
 }
 assert.ok(original.length>=15);
});
test('Скрытый радар отправляет только сигнал связи и обновляет список при возврате',async()=>{
 const bodies=[];let next='OK2',loop;
 const a=await boot({},false,{loop:f=>loop=f,fetch:async(url,opt)=>{
   if(url.endsWith('/pair'))return {ok:true,text:()=>'VR1 '+'B'.repeat(32)};
   bodies.push(opt.body);return {ok:true,text:()=>next};
 }});
 a.voice('1');a.voice('2');a.tick();await flush();
 const pulse=async()=>{a.add(1000);loop();await flush()};
 next='HIDDEN';await pulse();bodies.length=0;
 for(let i=0;i<15;i++){a.voice(String(i+3));await flush();await pulse()}
 assert.equal(bodies.length,15);
 assert.ok(bodies.every(b=>b.endsWith('W\t=')&&b.length<40));
 next='OK2';await pulse();await pulse();assert.match(bodies.at(-1),/"count":16/);
});
test('Вход по ссылке требует клика и передаёт сервер и канал только для адреса Discord',async()=>{
 const orders=[];
 const a=await webFixture({order:body=>{orders.push(body);return 'offline'}});
 for(const url of ['https://discord.com.example/channels/111111111111111111/222222222222222222','https://discord.com/channels/111111111111111111/222222222222222222/333333333333333333']){
  await a.poll(a.section('field').onInput,url);
  assert.ok(!JSON.stringify(a.model()).includes('Войти по ссылке'));
 }
 await a.poll(a.section('field').onInput,'https://discord.com/channels/111111111111111111/222222222222222222');
 assert.equal(orders.length,0);
 const b=a.model().sections.flatMap(s=>s.buttons||[]).find(b=>b.label==='Войти по ссылке');
 await a.poll(b.onPress);
 assert.deepEqual(orders,['1 join 111111111111111111 222222222222222222 222222222222222222 0']);
});
test('HaloCord находит пустой канал и не выполняет старую кнопку после удаления канала',async()=>{
 const orders=[];const a=await webFixture({order:b=>{orders.push(b);return 'offline'}});
 a.events.channelCreate({guild_id:'10',id:'50',name:'Кино',type:2});
 await a.poll(a.section('field').onInput,'Кино');
 const b=a.model().sections.flatMap(s=>s.buttons||[]).find(b=>b.label.startsWith('Войти · '));
 assert.ok(b);a.events.channelDelete({id:'50',guild_id:'10'});await a.poll(b.onPress);
 assert.deepEqual(orders,[]);
});
test('Очередь HaloCord действует один раз и отменяется после ручного перехода',async()=>{
 for(const mode of ['join','move','expire','cancel']){
  const orders=[];const a=await webFixture({order:b=>{orders.push(b);return 'offline'}});
  a.events.channelCreate({guild_id:'10',id:'50',type:2,user_limit:1});a.voice('3','50');
  await a.poll(a.model().nav[5].onPress);
  const click=async label=>a.poll(a.model().sections.flatMap(s=>s.buttons||[]).find(b=>b.label===label).onPress);
  await click('Ждать место');await click('Войти, когда будет место');
  if(mode==='move')a.voice('1','60');
  if(mode==='expire')a.add(1800001);
  if(mode==='cancel')await click('Отключить автовход');
  a.voice('3',null);await flush();a.voice('3','50');a.voice('3',null);await flush();
  assert.deepEqual(orders,mode==='join'?['1 join 10 50 50 0']:[]);
 }
});

test('Цель ждёт свободное место, не возвращает после выхода и снимается по клику',async()=>{
 const orders=[];const a=await webFixture({order:b=>{orders.push(b);return 'offline'}});
 const click=async label=>a.poll(a.model().users[0].menu.find(b=>b.label===label).onPress);
 await click('Следовать за участником');
 a.voice('1',null);await a.poll();assert.deepEqual(orders,[]);
 a.events.channelCreate({guild_id:'10',id:'50',type:2,user_limit:2});
 a.voice('3','50');a.voice('2','50');await a.poll();assert.deepEqual(orders,[]);
 a.voice('3',null);await a.poll();a.voice('2','50',{self_mute:true});await a.poll();
 assert.deepEqual(orders,['1 join 10 50 2 0']);
 await a.poll(a.model().sections.flatMap(s=>s.buttons||[]).find(b=>b.label==='Остановить следование').onPress);a.voice('2','60');await a.poll();assert.equal(orders.length,1);
});
test('Следование сбрасывается при перерыве и не восстанавливается из фокуса',async()=>{
 const orders=[];const a=await webFixture({order:b=>{orders.push(b);return 'offline'}});
 await a.poll(a.model().users[0].menu.find(b=>b.label==='Следовать за участником').onPress);
 a.add(61000);a.voice('2','40');await a.poll();a.voice('2','60');await a.poll();
 assert.deepEqual(orders,[]);
});
test('Обычный фокус не разрешает автоматический вход',async()=>{
 const orders=[];const a=await webFixture({order:b=>{orders.push(b);return 'offline'}});
 await a.poll(a.model().users[0].menu.find(b=>b.label==='В фокус').onPress);
 a.voice('2','60');await a.poll();assert.deepEqual(orders,[]);
});
test('Подписки сохраняют запрос клиента, добавляют до десяти серверов и сбрасываются при смене аккаунта',async()=>{
 let send,removed=false;
 const a=await boot({},false,{here:()=>({userId:'1'}),sql:async()=>[],onSend:(op,fn)=>{assert.equal(op,37);send=fn;return ()=>{removed=true}}});
 for(let i=10;i<=24;i++)a.events.guildCreate({id:String(i),name:'Test'});
 const first={subscriptions:{10:{threads:false,channels:{1:[[0,99]]}}},other:true};
 const next=send(first);
 assert.equal(Object.keys(first.subscriptions).length,1);
 assert.equal(next.other,true);assert.deepEqual(next.subscriptions[10],first.subscriptions[10]);
 assert.equal(Object.keys(next.subscriptions).length,11);
 assert.equal(Object.keys(send(first).subscriptions).length,5);
 assert.equal(send(first),undefined);
 a.add(900001);assert.equal(Object.keys(send(first).subscriptions).length,11);
 a.change();assert.equal(send(first),undefined);a.unload();assert.ok(removed);
});
test('При отключённых фоновых подписках пакеты клиента не меняются',async()=>{
 let send;
 const a=await boot({radar_1:{people:{},log:[],disableBackground:true}},false,{here:()=>({userId:'1'}),onSend:(op,fn)=>{send=fn;return ()=>{}}});
 a.events.guildCreate({id:'30',name:'Test'});
 assert.equal(send({subscriptions:{20:{threads:true}}}),undefined);
});
test('Группы по четыре ждут ответы, при 429 следующая группа не стартует',async()=>{
 const calls=[],replies=[];
 const a=await mod({patch:async url=>{calls.push(url);return new Promise(r=>replies.push(r))}});
 a.click('Сервис');await flush();
 a.sections().find(s=>s.title==='Участников за один шаг').onChange('4');
 a.click('В голосе');for(let n=3;n<8;n++)a.voice(String(n),'30');await flush();
 await a.approve('Всех ко мне');
 assert.equal(calls.length,4);
 replies[0]({ok:false,status:429,json:()=>({retry_after:12})});
 for(const resolve of replies.slice(1))resolve({ok:true});
 await flush();assert.equal(calls.length,4);assert.match(a.text(),/пауза 12/);
});
test('Уведомление не подключает в старый канал после смены комнаты',async()=>{
 const orders=[];const a=await webFixture({order:b=>{orders.push(b);return 'offline'}});
 const bell=a.model().users[0].menu.find(b=>b.label==='Уведомлять');await a.poll(bell.onPress);
 a.voice('2','30');await flush();await a.poll();const join=a.model().notices[0].join;
 assert.ok(join);a.voice('2','40');await a.poll(join.onPress);assert.deepEqual(orders,[]);
});

test('Avatar survives partial voice updates and clears on explicit null',async()=>{
 let model;
 const a=await boot({},false,{fetch:async(url,opt)=>{
   if(url.endsWith('/pair'))return {ok:true,text:()=>'VR1 '+'B'.repeat(32)};
   model=JSON.parse(opt.body.split('\n').at(-1).slice(2)).model;
   return {ok:true,text:()=>'OK'};
 }});
 const hash='a'.repeat(32);
 a.events.guildCreate({id:'10',users:[{id:'2',avatar:hash}]});
 a.voice('1');a.voice('2');await flush();
 a.tick();await flush();
 const person=()=>model.sections.find(x=>x.type==='person');
 assert.equal(person().avatar,'https://cdn.discordapp.com/avatars/2/'+hash+'.png?size=128');
 a.voice('2','20',{self_mute:true});await flush();a.tick();await flush();
 assert.ok(person().avatar);
 a.voice('2','20',{member:{user:{id:'2',avatar:null}},self_mute:false});
 await flush();a.tick();await flush();
 assert.ok(!person().avatar);
});
test('Window keeps hovered rows and updates the active action on new revisions',()=>{
 const html=require('fs').readFileSync(__dirname+'/Radar.html','utf8');
 const js=html.split('<script>')[1].split('</script>')[0];
 new vm.Script(js);
 const api=vm.runInNewContext(js.slice(js.indexOf('function commitRows('),js.indexOf('function card('))+
   '\n({commitRows,updatePerson,refreshControls})',{
   state:{lang:'ru'},card:()=>({dataset:{},classList:{contains:()=>false}})
 });
 const user={id:'123',name:'Alice'};
 const row=api.updatePerson(null,user,[]);
 assert.equal(api.updatePerson(row,{...user},[]),row);
 const host={children:[row],firstElementChild:row,insertBefore(){assert.fail('Moved an unchanged row')}};
 api.commitRows(host,{children:[row]});
 const button={onclick:()=>1,isEqualNode:()=>true};
 const controls=b=>({querySelectorAll:()=>[b]});
 api.refreshControls(controls(button),controls({onclick:()=>2}));
 assert.equal(button.onclick(),2);
});
test('Window renders all recent users and the activity feed without arrow buttons',async()=>{
 const a=await webFixture();
 for(let i=3;i<=19;i++)a.voice(String(i),'20',{member:{nick:'Guest '+i}});
 await a.poll();
 assert.equal(a.model().sections.filter(s=>s.type==='person').length,18);
 const paged=()=>a.model().sections.some(s=>s.buttons?.some(b=>b.label==='→'));
 assert.equal(paged(),false);
 await a.poll(a.model().nav[2].onPress);
 assert.equal(paged(),false);
 assert.ok(a.model().sections.filter(s=>s.eventName && s.eventDate).length>6);
});
test('Window magnet starts directly, returns a member and can undo',async()=>{
 const calls=[];
 const a=await webFixture({here:()=>({userId:'1'}),sql:async q=>q.includes('FROM guilds')?[{v:JSON.stringify({owner_id:'1'})}]:[],
   patch:async (url,body)=>{calls.push([url,body.channel_id]);return {ok:true}}});
 const menu=label=>a.model().users[0].menu.find(b=>b.label===label).onPress;
 const press=label=>a.poll(a.model().sections.flatMap(s=>s.buttons||[]).find(b=>b.label===label).onPress);
 await a.poll(a.model().nav[3].onPress);
 await a.poll(a.model().sections.find(s=>s.title==='Модерация на эту сессию').onToggle,true);
 await a.poll(a.model().nav[0].onPress);
 await a.poll(menu('Магнит'));
 assert.ok(!a.model().confirming);
 assert.equal(calls.length,0);
 a.voice('2','30');await flush();await a.poll();
 assert.deepEqual(calls,[['/guilds/10/members/2','20']]);
 a.voice('2','20');await flush();await a.poll();
 await a.poll(menu('Отключить магнит'));
 await press('Вернуть перемещённых');
 await press('Подтвердить действие');
 assert.deepEqual(calls[1],['/guilds/10/members/2','30']);
});
test('Recent limit accepts arbitrary whole numbers and protects active users',async()=>{
 const a=await webFixture();
 await a.poll(a.model().recentLimit.onInput,'17');
 assert.equal(a.model().capacity,17);
 for(const bad of ['0','3','4','1234','-1','1.5','NaN']){
   await a.poll(a.model().recentLimit.onInput,bad);
   assert.equal(a.model().capacity,17);
 }
 for(let id=3;id<12;id++){
   a.voice(String(id));a.add(2000);a.voice(String(id),null);
 }
 await a.poll();
 await a.poll(a.model().recentLimit.onInput,'5');
 assert.equal(a.model().capacity,5);
 assert.equal(a.model().used,5);
 assert.ok(a.storage.radar_1.people['2']);
 assert.equal(a.storage.radar_1.limit,5);
});
test('Обновление сохраняет карточки сверх старого лимита и выбор записи состава',async()=>{
 const people=Object.fromEntries(Array.from({length:7},(_,i)=>[String(i+2),{name:String(i),last:i+1,total:0,pin:i===1,manual:i===2}]));
 const storage={radar_1:{version:2,limit:5,people,details:false,log:[]},history_1_5:[{id:'5',text:'old',time:1}]};
 const a=await webFixture({storage});
 assert.equal(a.model().capacity,7);
 assert.equal(a.model().used,7);
 assert.equal(storage.history_1_5[0].text,'old');
 assert.equal(storage.history_1_2[0].snapshot,undefined);
 await a.poll(a.model().recentLimit.onInput,'5');
 assert.equal(Object.keys(storage.radar_1.people).length,5);
 for(const id of ['2','3','4'])assert.ok(storage.radar_1.people[id]);
 a.unload();
});
test('После перезапуска только снимок нужного сервера подтверждает неизвестный выход',async()=>{
 const storage={};
 const first=await boot(storage);first.voice('1');first.voice('2');first.add(2000);first.unload();
 const a=await boot(storage);a.add(30000);
 const gaps=()=>storage.history_1_2.filter(e=>e.kind==='gap');
 a.events.guildCreate({id:'10'});
 a.events.guildCreate({id:'10',unavailable:true,voice_states:[]});
 a.events.guildCreate({id:'11',voice_states:[]});
 assert.equal(gaps().length,0);
 a.events.readySupplemental({guilds:[{id:'10',voice_states:[]}]});
 a.events.guildCreate({id:'10',voice_states:[]});
 assert.equal(gaps().length,1);
 assert.equal(gaps()[0].before-gaps()[0].after,28000);
 assert.equal(gaps()[0].visit.channel,'20');
 assert.equal(storage.radar_1.people['2'].total,2000);
 assert.equal(storage.radar_1.people['2'].left,undefined);
 a.unload();
});
test('Семь календарных дней: входы и переходы отдельно, время встречи до выхода',async()=>{
 const today=new Date(1700000000000);
 today.setHours(0,0,0,0);today.setDate(today.getDate()-6);
 const start=today.getTime();
 const history_1_2=[['join',start+60000],['move',start],['move',start-1]].map(([kind,time])=>({kind,time,id:'2',name:'Анна',text:kind}));
 const a=await webFixture({storage:{history_1_2}});
 a.add(5000);a.voice('2',null);await a.poll();
 await a.poll(a.model().sections.find(s=>s.id==='2').menu.find(b=>b.label==='История').onPress);
 const facts=a.model().facts;
 assert.equal(facts.joins,1);assert.equal(facts.moves,1);assert.equal(facts.withMe,false);
 assert.equal(a.storage.radar_1.people['2'].last,1700000005000);
 a.unload();
});
test('Ник и имя пользователя остаются доступны в списке и ленте после выхода',async()=>{
 const a=await webFixture();
 a.voice('2','20',{member:{nick:'Анна',user:{id:'2',username:'alice',global_name:'Alice Smith'}}});
 a.voice('2',null);await a.poll();
 await a.poll(a.section('field').onInput,'alice smith');
 assert.ok(a.model().sections.some(s=>s.id==='2'));
 await a.poll(a.model().nav[2].onPress);
 await a.poll(a.section('field').onInput,'alice');
 assert.ok(a.model().sections.some(s=>s.eventName==='Анна'));
 a.unload();
});
test('Визиты связаны только при подтверждённом переходе, снимки состава разделены',async()=>{
 const a=await webFixture();
 a.add(2500);a.voice('2','30');a.voice('3','30');await a.poll();
 await a.poll(a.model().sections.find(s=>s.id==='2').menu.find(b=>b.label==='История').onPress);
 const blocks=a.model().sections.filter(s=>s.timeline);
 assert.equal(blocks.length,2);
 const move=blocks.find(b=>b.fromPlace);
 assert.ok(move);
 assert.deepEqual(move.timeline[0].then,['Анна']);
 assert.deepEqual(move.timeline[0].now.map(p=>p.name),['Анна','3']);
 assert.equal(a.storage.radar_1.people['2'].total,2500);
 a.unload();
});
test('Пунктир с длительностью отсутствия возможен только без перерыва наблюдения',async()=>{
 for(const pause of [false,true]){
   const a=await webFixture();
   a.add(500);a.voice('2',null);a.add(pause?90000:3500);a.voice('2','30');
   await a.poll();
   await a.poll(a.model().sections.find(s=>s.id==='2').menu.find(b=>b.label==='История').onPress);
   const absences=a.model().sections.filter(s=>s.absence).map(s=>s.absence);
   assert.deepEqual(absences,pause?[]:['0:00:03']);
   a.unload();
 }
});
test('Window directory grows in place without pagination',async()=>{
 const a=await webFixture();
 for(let id=3;id<=90;id++)a.voice(String(id),'30');
 await a.poll();
 await a.poll(a.model().nav[5].onPress);
 const count=()=>a.model().sections.filter(s=>s.id).length;
 const initial=count();
 assert.equal(initial,40);
 await a.poll(a.section('more').onPress);
 assert.equal(count(),80);
 await a.poll(a.section('more').onPress);
 assert.ok(count()>80);
 assert.ok(!a.section('more'));
});

test('Room preview, capacity lock, mouse history and explicit join',async()=>{
 const orders=[];
 const a=await webFixture({order:b=>{orders.push(b);return 'offline'}});
 a.events.channelCreate({guild_id:'10',id:'50',type:2,user_limit:2});
 a.voice('3','50');a.voice('2','50',{self_mute:true});await a.poll();
 const m=a.model();
 assert.equal(m.peeks['50'].total,2);
 assert.ok(m.peeks['50'].members.some(u=>u.id==='2'&&u.muted));
 await a.poll(m.sections.find(v=>v.id==='2').room.onPress);await a.poll();
 assert.equal(a.model().preview.blocked,'full');
 await a.poll(a.model().preview.join.onPress);assert.deepEqual(orders,[]);
 await a.poll(a.model().previous.onPress);assert.equal(a.model().preview,null);
 await a.poll(a.model().nextPage.onPress);assert.equal(a.model().preview.members.length,2);
 a.voice('3',null);await a.poll();
 assert.equal(a.model().preview.blocked,'');
 await a.poll(a.model().preview.join.onPress);assert.deepEqual(orders,['1 join 10 50 50 0']);
});

test('Stock Sunbird: one click moves self, then follows within guild without bridge or moderation menu',async()=>{
 const calls=[];
 const a=await webFixture({bridge:false,here:()=>({userId:'1'}),sql:async q=>q.includes('FROM guilds')?[{v:'{"owner_id":"1"}'}]:[],
   patch:async (url,body)=>{calls.push([url,body.channel_id]);return {ok:true}}});
 const menu=()=>a.model().sections.find(x=>x.id==='2').menu;
 a.voice('2','30');await a.poll();
 assert.ok(!menu().some(x=>x.label==='Войти в голосовой канал'));
 await a.poll(menu().find(x=>x.label==='Следовать за участником').onPress);
 await a.poll();
 assert.deepEqual(calls,[['/guilds/10/members/1','30']]);
 assert.ok(!a.model().moderator&&!a.model().confirming);
 a.voice('1','30');a.add(5000);a.voice('2','40');await a.poll();
 assert.deepEqual(calls[1],['/guilds/10/members/1','40']);
 a.voice('1','40');await a.poll();
 await a.poll(menu().find(x=>x.label==='Остановить следование').onPress);
 a.add(5000);a.voice('2','50');await a.poll();assert.equal(calls.length,2);
 a.voice('1',null);await a.poll();
 assert.ok(!menu().some(x=>['Следовать за участником','Магнит'].includes(x.label)));
});
test('Stock Sunbird: magnet on same channel follows owner, disabled when access denied',async()=>{
 for(const permitted of [true,false]){
  const calls=[];
  const a=await webFixture({bridge:false,here:()=>({userId:'1'}),sql:async q=>q.includes('FROM guilds')?[{v:JSON.stringify({roles:[{id:'10',permissions:permitted?'8':'1024'}]})}]:q.includes('FROM members')?[{v:'{"roles":[]}'}]:[],
    patch:async (url,body)=>{calls.push([url,body.channel_id]);return {ok:true}}});
  await a.poll(a.model().users[0].menu.find(x=>x.label==='Магнит').onPress);await a.poll();
  assert.ok(!a.model().moderator&&!a.model().confirming);
  assert.equal(a.model().users[0].menu.some(x=>x.label==='Отключить магнит'),permitted);
  a.voice('1','40');await a.poll();
  assert.deepEqual(calls,permitted?[['/guilds/10/members/2','40']]:[]);
 }
});

test('Sensor shortcut preserves snowflakes, opens only on click and rejects malformed IDs',()=>{
 const html=require('node:fs').readFileSync(__dirname+'/Radar.html','utf8');
 const code=html.slice(html.indexOf('function sensorButton('),html.indexOf('function card(s,buttons,old)'));
 const buttons=[],sent=[];
 const render=require('node:vm').runInNewContext(code+';sensorButton',{
   btn:(_,onclick)=>({onclick,append(icon){assert.equal(icon,"Sensor")}}),describe(){},art:k=>k,L(){},send:v=>sent.push(v)
 });
 const host={append:b=>buttons.push(b)};
 for(const id of ['','01','1234567890123456/','18446744073709551616','1234567890123456?x',1234567890123456])render(host,id);
 assert.equal(buttons.length,0);
 render(host,'1234567890123456789');render(host,'987654321098765432');
 assert.equal(sent.length,0);
 buttons[1].onclick();buttons[0].onclick();
 assert.deepEqual(sent,['sensor:987654321098765432','sensor:1234567890123456789']);
});

test('native controls, account isolation and cleanup',async()=>{
 const menus={},updates=[];let removed=0;
 const a=await boot({},false,{menu:o=>menus[o.target]=o,addAccountButton:o=>Object.assign(()=>removed++,{update:x=>updates.push(x)})});
 assert.equal(menus.status.children.length,3);
 assert.ok(menus.user.children.some(x=>x.label==='Добавить в радар'));
 assert.equal(menus.user.visible({id:'1'}),false);
 assert.equal(menus.user.visible({id:'2',currentUserId:'9'}),false);
 a.voice('1');a.voice('2');await flush();
 assert.match(updates.at(-1).label,/: 1$/);
 a.voice('2',null);await flush();
 assert.match(updates.at(-1).label,/: 0$/);
 a.unload();assert.equal(removed,1);
});
test('Manual tracking survives unpin, notification changes, trimming and reload',async()=>{
 const menus={},storage={};
 const a=await boot(storage,false,{menu:o=>menus[o.target]=o});
 const ctx={userId:'2',currentUserId:'1'};
 const item=label=>menus.user.children.find(x=>x.label===label);
 const press=label=>{assert.ok(item(label).visible(ctx),label);item(label).onPress(ctx)};
 item('Добавить в радар').onPress({...ctx,currentUserId:'9'});
 assert.ok(!storage.radar_1?.people['2']);
 press('Добавить в радар');
 assert.ok(!storage.radar_1.people['2'].pin);
 assert.equal(item('Добавить в радар').visible(ctx),false);
 press('Закрепить');press('Уведомлять');press('Открепить');
 assert.equal(storage.radar_1.people['2'].bell,true);
 press('Отключить уведомления');
 a.voice('1');
 for(let i=3;i<23;i++){a.voice(String(i));a.add(500);a.voice(String(i),null)}
 await flush();a.unload();
 const b=await boot(storage,false,{menu:o=>menus[o.target]=o});
 assert.equal(storage.radar_1.people['2'].manual,true);
 press('Удалить из радара');await flush();
 assert.ok(storage.radar_1.people['2']);
 b.click('Подтвердить удаление');await flush();
 assert.equal(storage.radar_1.people['2'],undefined);
});
test('Native channel menu keeps the owner last and confirms batches above eight',async()=>{
 for(const members of [1,8]){
   let menu;
   const a=await mod({menu:o=>{if(o.label==='VoiceRadar · Мой канал сюда')menu=o}});
   a.events.channelCreate({guild_id:'10',id:'90',type:2});
   for(let id=3;id<3+members;id++)a.voice(String(id));
   const ctx={id:'90',currentUserId:'1'};
   assert.ok(menu.visible(ctx));
   menu.onPress({...ctx,currentUserId:'9'});assert.equal(a.calls.length,0);
   menu.onPress(ctx);await flush();
   if(members===8){assert.equal(a.calls.length,0);a.click('Подтвердить действие');await flush();}
   assert.equal(a.calls.length,members+1);
   assert.deepEqual(a.calls.at(-1),['/guilds/10/members/1',{channel_id:'90'}]);
   a.unload();
 }
});
test('An armed queue retries busy but stops after the bridge rejects availability',async()=>{
 const orders=[];
 const a=await webFixture({order:b=>{orders.push(b);return orders.length<3?'busy':'offline'}});
 a.events.channelCreate({guild_id:'10',id:'50',type:2,user_limit:1});a.voice('3','50');
 await a.poll(a.model().nav[5].onPress);
 const press=label=>a.poll(a.model().sections.flatMap(s=>s.buttons||[]).find(b=>b.label===label).onPress);
 await press('Ждать место');await press('Войти, когда будет место');
 a.voice('3',null);await flush();
 assert.deepEqual(orders,Array(3).fill('1 join 10 50 50 0'));
 a.unload();
});
test('User menu offers queue only in a full room and rechecks on click',async()=>{
 const menus={},a=await boot({},false,{menu:o=>menus[o.target]=o});
 const ctx={id:'2'},item=label=>menus.user.children.find(x=>x.label===label);
 const wait=item('Ждать место'),cancel=item('Отменить очередь');
 a.events.channelCreate({guild_id:'10',id:'20',type:2,user_limit:1});
 a.voice('2');assert.ok(wait.visible(ctx));
 a.voice('2',null);wait.onPress(ctx);a.voice('2');
 assert.ok(wait.visible(ctx));wait.onPress(ctx);
 assert.ok(cancel.visible(ctx));cancel.onPress(ctx);
 assert.ok(wait.visible(ctx));assert.equal(cancel.visible(ctx),false);
 assert.ok(!wait.visible({...ctx,bot:true}));
});
test('detached room follows the channel while Mod View follows the person',async()=>{
 const a=await webFixture();
 const find=label=>a.model().users[0].menu.find(b=>b.label===label);
 await a.poll(find('Состав в отдельном окне').onPress);
 assert.equal(a.model().roomPanel.people.length,2);
 await a.poll(find('Mod View').onPress);
 assert.equal(a.model().popKind,'mod');
 assert.equal(a.model().pop.id,'2');
 a.voice('2','30');await a.poll();
 assert.equal(a.model().roomPanel.people.length,1);
 assert.equal(a.model().pop.currentGuild,'10');
 a.unload();
});

test('one movement for each shared room, distinct people remain filterable',async()=>{
 const a=await webFixture();
 a.voice('3');a.add(2000);a.voice('1',null);await a.poll();
 await a.poll(a.model().nav[2].onPress);
 const events=()=>a.model().sections.filter(s=>s.timeline);
 assert.equal(events().filter(s=>s.timeline[0].kind==='end').length,1);
 assert.equal(events()[0].participants.length,2);
 assert.equal(events().filter(s=>s.timeline[0].kind==='meeting').length,2);
 await a.poll(a.section('field').onInput,'Анна');
 assert.equal(events()[0].eventName,'Вы');
 assert.deepEqual(events()[0].participants.map(p=>p.name),['Анна']);
 a.unload();
});
test('feed reaches past the shared 200 entry limit',async()=>{
 const a=await webFixture();
 a.voice('3');
 for(let i=0;i<110;i++){
   a.add(1000);a.voice('2',i%2?'30':'40');a.voice('3',i%2?'30':'40');
 }
 await a.poll(a.model().nav[2].onPress);
 assert.equal(a.model().sections.filter(s=>s.timeline).length,60);
 for(let i=0;i<10&&a.section('older');i++)await a.poll(a.section('older').onPress);
 const expected=a.storage.history_1_2.length+a.storage.history_1_3.length;
 assert.ok(expected>200);
 assert.equal(a.model().sections.filter(s=>s.timeline).length,expected);
 a.unload();
});
test('personal history pages by three distinct dates, including old snapshots without IDs',async()=>{
 const lines=Array.from({length:7},(_,i)=>({id:'2',kind:'join',name:'X',time:1700000000000-i*172800000,text:'row '+i,snapshot:{count:1,names:['old']}}));
 const a=await webFixture({storage:{history_1_2:lines}});
 await a.poll(a.model().users[0].menu.find(b=>b.label==='История').onPress);
 const days=()=>new Set(a.model().sections.filter(s=>s.timeline).map(s=>s.eventDate)).size;
 assert.equal(days(),3);assert.equal(a.section('older').hidden,4);
 assert.equal(a.model().sections.find(s=>s.timeline?.[0].then?.includes('old')).timeline[0].pastProfiles,undefined);
 await a.poll(a.section('older').onPress);assert.equal(days(),6);
 await a.poll(a.section('older').onPress);assert.equal(days(),7);assert.equal(a.section('older'),undefined);
 a.unload();
});
test('past profile uses recorded ID after leave; no automatic opening',async()=>{
 const a=await webFixture();
 await a.poll(a.model().nav[3].onPress);
 await a.poll(a.model().sections.find(s=>s.title==='Записывать состав и устройства в историю').onToggle,true);
 a.voice('3');a.voice('2','30');await a.poll();
 await a.poll(a.model().users[0].menu.find(b=>b.label==='История').onPress);
 const event=a.model().sections.find(s=>s.timeline?.[0].pastProfiles).timeline[0];
 assert.equal(a.links.length,0);
 await a.poll(event.pastProfiles[1].onPress);
 assert.deepEqual(a.links,['discord://-/users/2']);
 a.unload();
});
test('join debounce and batching, live joined list and account reset',async()=>{
 const timers=[];
 const a=await webFixture({notifySleep:ms=>new Promise(resolve=>timers.push({ms,resolve}))});
 a.voice('3');a.voice('4');await a.poll();
 for(const user of ['2','3','4'])await a.poll(a.model().users.find(p=>p.id===user).menu.find(b=>b.label==='Уведомлять').onPress);
 for(const id of ['2','3','4'])a.voice(id,'30');
 a.voice('4',null);await a.poll();
 assert.equal(a.model().notices.length,0);
 assert.deepEqual(timers.map(t=>t.ms),[2500,2500,2500]);
 timers.splice(0).forEach(t=>t.resolve());await flush();
 assert.deepEqual(timers.map(t=>t.ms),[1200]);timers[0].resolve();await flush();await a.poll();
 const n=a.model().notices[0];assert.equal(n.batch,true);assert.equal(a.model().joined,null);
 await a.poll(n.open.onPress);
 assert.deepEqual(a.model().joined.rows.map(r=>r.card.id),['2','3']);
 a.voice('2',null);await a.poll();assert.equal(a.model().joined.rows[0].card.online,false);
 a.change('9');await flush();await a.poll();assert.equal(a.model().joined,null);a.unload();
});
test('panel toggles, settings persist and invalid delay is ignored',async()=>{
 let press,removed=0;
 const a=await webFixture({addAccountButton:options=>{press=options.onPress;return ()=>removed++}});
 press();await a.poll();const first=a.model().wake;assert.ok(first<0);
 press();await a.poll();assert.ok(a.model().wake<first);
 await a.poll(a.model().nav[3].onPress);
 const option=t=>a.model().sections.find(s=>s.title===t);
 await a.poll(option('Кнопка на панели аккаунта').onToggle,false);
 assert.equal(removed,1);assert.equal(a.storage.radar_1.panelOff,true);
 for(const value of ['0','17.25','300'])await a.poll(a.section('cooldown').onInput,value);
 for(const value of ['-2','301','NaN',''])await a.poll(a.section('cooldown').onInput,value);
 assert.equal(a.storage.radar_1.followDelay,300);
 const mark=option('Отмечать вход и выход из общего звонка');
 assert.deepEqual(mark.options.map(o=>o.value),['1','2','3','4','5']);
 await a.poll(mark.onChange,'4');assert.equal(a.storage.radar_1.highlight,4);
 a.unload();
});
test('calendar age accounts for the end of February and leap years',async()=>{
 const code=source.slice(source.indexOf('function calendarAge'),source.indexOf('function resetResults'));
 const age=vm.runInNewContext(code+';calendarAge');
 const from=new Date(2020,1,29,12).getTime();
 assert.deepEqual({...age(from,new Date(2023,2,1,12).getTime())},{years:3,months:0,days:1});
 assert.deepEqual({...age(from,new Date(2024,1,29,11).getTime())},{years:3,months:11,days:30});
});
