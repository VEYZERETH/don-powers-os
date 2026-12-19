// Core: storage, events, Module Registry, notifications, update check.
export const VERSION='0.1.0';
const NS='dpos:';
export const store={
 get(k,d){try{const v=localStorage.getItem(NS+k);return v==null?d:JSON.parse(v)}catch{return d}},
 set(k,v){try{localStorage.setItem(NS+k,JSON.stringify(v));return true}catch{return false}},
 dump(){const o={};for(const k of Object.keys(localStorage))if(k.startsWith(NS))o[k.slice(NS.length)]=localStorage.getItem(k);return o},
 load(o){for(const k in o)localStorage.setItem(NS+k,o[k])}
};
export const bus=new EventTarget();
export const emit=(t,d)=>bus.dispatchEvent(new CustomEvent(t,{detail:d}));
export const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

// ---- Module Registry ----
// A module = {id,name,icon,order,pin,status:'active'|'awaiting'|'planned',about,widget(){html},view(){html},notificationTypes[],actions{}}
const mods=new Map();
export const registry={
 register(m){
  if(!m||!m.id||!m.name){console.error('Bad module manifest',m);return}
  mods.set(m.id,{status:'planned',order:50,icon:'◆',notificationTypes:[],state:'ok',...m});
 },
 // Descriptor = JSON a backend (e.g. Powers Assets) publishes. Becomes a generic module with no new app code.
 fromDescriptor(d,base){
  this.register({id:d.id,name:d.name,icon:d.icon||'◆',order:d.order||40,status:'active',remote:true,
   notificationTypes:d.notificationTypes||[],about:d.about||'',
   widget:()=>`<p>${esc((d.collections||[]).length)} collections</p>`,
   view:async()=>{let h='';for(const c of d.collections||[]){let items=[];try{const r=await fetch(base+c.endpoint,{cache:'no-store'});items=await r.json()}catch(e){h+=`<div class="card"><h3>${esc(c.label)}</h3><p>Could not load: ${esc(e.message)}</p></div>`;continue}
    h+=`<div class="card"><h3>${esc(c.label)}<span class="badge">${items.length}</span></h3>${items.slice(0,20).map(i=>`<div class="row">${esc(i[c.titleField||'title']||i.id)}</div>`).join('')||'<p>Nothing yet.</p>'}</div>`}return h}});
 },
 all(){return [...mods.values()].sort((a,b)=>a.order-b.order)},
 enabled(){return this.all().filter(m=>store.get('on:'+m.id,true))},
 get(id){return mods.get(id)},
 // One broken module must never take the app down.
 async safe(m,fn){try{return await m[fn]?.()??''}catch(e){m.state='failed';m.error=e.message;return `<div class="card"><h3>${esc(m.name)}<span class="badge failed">failed</span></h3><p>${esc(e.message)}</p></div>`}}
};

// ---- Notification centre ----
export const notes={
 list(){return store.get('notes',[])},
 unread(){return this.list().filter(n=>!n.read).length},
 add({module='system',type='info',title,body='',priority='normal'}){
  const l=this.list();l.unshift({id:Date.now().toString(36)+Math.random().toString(36).slice(2,5),module,type,title,body,priority,ts:Date.now(),read:false});
  store.set('notes',l.slice(0,500));emit('notes');this.push(title,body)},
 read(id){const l=this.list();const n=l.find(x=>x.id===id);if(n)n.read=true;store.set('notes',l);emit('notes')},
 readAll(){store.set('notes',this.list().map(n=>({...n,read:true})));emit('notes')},
 async push(title,body){try{const LN=window.Capacitor?.Plugins?.LocalNotifications;
  if(LN){await LN.requestPermissions();await LN.schedule({notifications:[{id:Math.floor(Math.random()*2e9),title,body}]})}
  else if('Notification' in window&&Notification.permission==='granted')new Notification(title,{body})}catch{}}
};

// ---- Update check: new version.json on GitHub Pages => banner ----
export async function checkUpdate(){try{const r=await fetch('version.json',{cache:'no-store'});const v=(await r.json()).version;return v&&v!==VERSION?v:null}catch{return null}}
