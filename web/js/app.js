import {registry,store,notes,bus,esc,checkUpdate,VERSION} from './core.js';
import './modules/bizom.js';import './modules/others.js';
const $=s=>document.querySelector(s);
const bd=s=>`<span class="badge ${s}">${s}</span>`;
function shell(){return `<div id="ub"></div><header><h1>Don <b>Powers</b> OS</h1><button class="bell" id="bell">🔔<s id="bc"></s></button></header><main id="main"></main><nav id="nav"></nav>`}
function nav(r){const pins=registry.enabled().filter(m=>m.pin).slice(0,2);
 const it=[['#/home','⌂','Home'],...pins.map(m=>['#/m/'+m.id,m.icon,m.name.split(' ')[0]]),['#/notes','🔔','Alerts'],['#/more','☰','More']];
 $('#nav').innerHTML=it.map(([h,i,l])=>`<a href="${h}" class="${r===h||location.hash===h?'on':''}"><i>${i}</i>${esc(l)}</a>`).join('')}
function bell(){const n=notes.unread();$('#bc').textContent=n||'';$('#bc').style.display=n?'':'none'}
async function home(){let h='<h2>Overview</h2>';for(const m of registry.enabled()){if(!m.widget)continue;h+=`<div class="card"><h3><a href="#/m/${m.id}" style="color:inherit;text-decoration:none">${esc(m.name)}</a>${bd(m.status)}</h3>${await registry.safe(m,'widget')}</div>`}return h}
function alerts(){const l=notes.list();return `<h2>Alerts</h2><div style="display:flex;gap:8px;margin-bottom:12px"><button class="ghost" id="ra">Mark all read</button><button class="ghost" id="tn">Send test</button></div>`+
 (l.length?l.map(n=>`<div class="row" data-id="${n.id}"><div>${n.read?'':'<span class="dot"></span>'}${esc(n.title)}<small>${esc(n.module)} · ${esc(n.priority)} · ${new Date(n.ts).toLocaleString()}</small>${n.body?`<small>${esc(n.body)}</small>`:''}</div></div>`).join(''):'<div class="card"><p>No alerts yet. When a module finds something that needs you, it shows up here.</p></div>')}
function more(){return `<h2>All sections</h2><div class="grid">`+registry.all().map(m=>`<a href="#/m/${m.id}" style="text-decoration:none;color:inherit"><div class="card"><h3>${m.icon} ${bd(m.status)}</h3>${esc(m.name)}</div></a>`).join('')+`</div><p><a href="#/settings" style="color:var(--gold)">Settings and backup</a></p>`}
function settings(){return `<h2>Settings</h2><div class="card"><h3>Sections</h3>`+registry.all().map(m=>`<div class="row"><span>${esc(m.name)}</span><input type="checkbox" data-mod="${m.id}" ${store.get('on:'+m.id,true)?'checked':''}></div>`).join('')+`</div>
 <div class="card"><h3>Backup</h3><p>Everything is stored on this phone. Download a backup before reinstalling.</p><button id="ex">Download backup</button> <button class="ghost" id="im">Restore backup</button><input type="file" id="fi" hidden></div>
 <div class="card"><h3>About</h3><p>Version ${VERSION}</p>${registry.all().map(m=>`<div class="row"><span>${esc(m.name)}</span>${bd(m.state==='failed'?'failed':'active')}</div>`).join('')}</div>`}
async function route(){const h=location.hash||'#/home';let html='',m;
 if(h==='#/home')html=await home();else if(h==='#/notes')html=alerts();else if(h==='#/more')html=more();else if(h==='#/settings')html=settings();
 else if((m=h.match(/^#\/m\/(.+)/))&&registry.get(m[1])){const mod=registry.get(m[1]);html=await registry.safe(mod,'view');if(mod.about&&mod.id!=='bizom')html+=''}
 else html='<div class="card"><p>Section not found.</p></div>';
 $('#main').innerHTML=html;nav(h);bell();bind(m&&registry.get(m[1]))}
function bind(mod){mod?.actions?.bind?.();
 $('#ra')&&($('#ra').onclick=()=>{notes.readAll();route()});$('#tn')&&($('#tn').onclick=()=>{notes.add({title:'Test alert',body:'Notifications are working.',module:'system'});route()});
 document.querySelectorAll('[data-id]').forEach(e=>e.onclick=()=>{notes.read(e.dataset.id);route()});
 document.querySelectorAll('[data-mod]').forEach(e=>e.onchange=()=>store.set('on:'+e.dataset.mod,e.checked));
 $('#ex')&&($('#ex').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(store.dump())],{type:'application/json'}));a.download='powers-os-backup-'+new Date().toISOString().slice(0,10)+'.json';a.click()});
 $('#im')&&($('#im').onclick=()=>$('#fi').click());$('#fi')&&($('#fi').onchange=async e=>{try{store.load(JSON.parse(await e.target.files[0].text()));alert('Backup restored.');route()}catch{alert('That file is not a valid backup.')}})}
$('#app').innerHTML=shell();$('#bell').onclick=()=>location.hash='#/notes';
addEventListener('hashchange',route);bus.addEventListener('notes',bell);route();
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
checkUpdate().then(v=>{if(v){const b=$('#ub');b.className='banner';b.textContent='Update '+v+' ready. Tap to reload.';b.onclick=()=>location.reload()}});
