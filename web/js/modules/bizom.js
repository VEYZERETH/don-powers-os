import {registry,store,notes,esc} from '../core.js';
// READ-ONLY. The injected script only reads tables on the page. It never clicks, types or submits anything.
const BASE='https://wilmarng.bizom.in/';
function injected(){
 if(window.__dpos){window.__dpos.scan();return}
 const tx=e=>(e.innerText||'').replace(/\s+/g,' ').trim();
 const toast=m=>{let t=document.getElementById('dpos-t');if(!t){t=document.createElement('div');t.id='dpos-t';t.style.cssText='position:fixed;right:10px;bottom:70px;z-index:99999;background:#0b1220;color:#c9a24b;border:1px solid #c9a24b;border-radius:8px;padding:8px 12px;font:12px sans-serif;max-width:70%';document.body.appendChild(t)}t.textContent=m;clearTimeout(t._h);t._h=setTimeout(()=>t.remove(),4000)};
 const scan=()=>{try{
  const tables=[...document.querySelectorAll('table')].filter(t=>t.offsetParent&&t.tBodies[0]&&t.tBodies[0].rows.length).slice(0,3).map(t=>({
   headers:[...t.querySelectorAll('thead tr:last-child th')].map(tx),
   rows:[...t.tBodies[0].rows].filter(r=>!(r.cells.length===1&&r.cells[0].classList.contains('dataTables_empty'))).slice(0,300).map(r=>[...r.cells].map(tx))}));
  const filters=[...document.querySelectorAll('button.multiselect,select')].map(e=>e.tagName==='SELECT'?((e.selectedOptions[0]||{}).text||''):tx(e)).map(s=>s.trim()).filter(Boolean).slice(0,20);
  const h=document.querySelector('h1,h2,h3,.page-title');
  window.mobileApp.postMessage({detail:{type:'scan',url:location.href,title:h?tx(h):document.title,filters,tables,ua:navigator.userAgent,text:(document.body.innerText||'').replace(/\s+/g,' ').slice(0,100),ts:Date.now()}});
  toast('Powers OS: scanned '+tables.reduce((a,t)=>a+t.rows.length,0)+' rows')}catch(e){toast('Powers OS scan failed: '+e.message)}};
 window.__dpos={scan};
 let h;const deb=()=>{clearTimeout(h);h=setTimeout(scan,2500)};
 try{window.jQuery&&window.jQuery(document).on('draw.dt',deb)}catch(e){}
 deb();
 const b=document.createElement('button');b.textContent='Scan';b.style.cssText='position:fixed;right:10px;bottom:20px;z-index:99999;background:#c9a24b;color:#1a1405;border:0;border-radius:20px;padding:10px 16px;font:600 13px sans-serif';b.onclick=scan;document.body.appendChild(b);
}
export function kindOf(d){const s=((d.title||'')+' '+(d.url||'')).toLowerCase();
 if(/orders\/(edit|view)/.test(s))return'other';
 if(/transfer history|accept grn|stocktransfer/.test(s))return'grn';
 if(/loadin/.test(s)&&!/loadout/.test(s))return'loadin';if(/loadout/.test(s))return'loadout';
 if(/inventory audit/.test(s))return'audit';if(/inventor/.test(s))return'inventory';
 if(/my orders|\/orders/.test(s))return'orders';return'other'}
const NAMES={grn:'Transfers / GRN',loadout:'Loadout',loadin:'Loadin',orders:'Orders',inventory:'Inventory',audit:'Inventory Audit'};
const idOf=r=>r.find(c=>/^\d{3,}$/.test(c))||null;
const log=(o)=>store.set('bz:log',[{ts:Date.now(),...o},...store.get('bz:log',[])].slice(0,15));
export function handle(ev){let d=ev?.detail?.detail??ev?.detail??ev;if(typeof d==='string'){try{d=JSON.parse(d)}catch{}}
 if(!d||d.type!=='scan'){log({kind:'unknown event',rows:0});return}
 const kind=kindOf(d),T=d.tables?.[0]||{headers:[],rows:[]},rows=T.rows;log({kind,rows:rows.length,url:d.url,ua:d.ua,text:d.text});
 if(kind==='other')return;
 store.set('bz:snap:'+kind,{ts:Date.now(),title:d.title,filters:d.filters,count:rows.length,headers:T.headers});
 const mk='bz:ids:'+kind+':'+T.headers.length,known=store.get(mk,null),ids=rows.map(idOf).filter(Boolean),name=NAMES[kind];
 if(known===null){store.set(mk,ids);notes.add({module:'bizom',type:'baseline',priority:'low',title:name+': baseline saved',body:rows.length+' rows recorded. Future scans will flag anything new.'});return}
 const fresh=rows.filter(r=>{const i=idOf(r);return i&&!known.includes(i)});
 if(fresh.length){store.set(mk,[...new Set([...known,...ids])].slice(-2000));
  notes.add({module:'bizom',type:kind+'_new',priority:'high',title:fresh.length+' new in '+name,body:fresh.slice(0,3).map(r=>r.filter(Boolean).slice(0,6).join(' · ').slice(0,90)).join('\n')})}
 if(kind==='grn'&&(d.filters||[]).includes('Pending')&&rows.length&&store.get('bz:pend',0)!==rows.length){store.set('bz:pend',rows.length);
  notes.add({module:'bizom',type:'grn_pending',priority:'high',title:rows.length+' GRN waiting to be accepted',body:'Open Bizom, Accept GRN.'})}
 if(kind==='loadout'){const p=rows.filter(r=>r.some(c=>/pending/i.test(c))).length;if(p&&store.get('bz:lopend',0)!==p){store.set('bz:lopend',p);notes.add({module:'bizom',type:'loadout_pending',priority:'high',title:p+' loadout line(s) pending approval',body:'Open Bizom, Loadout.'})}}}
let hooked=false,ccCode=null;
// Bizom reads "Version/4.0" from the Android WebView and thinks Chrome is version 4. This runs before the page and hides that token.
const CHROME_UA='Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const UA_FIX="(function(){try{var u=navigator.userAgent.replace(/Version\\/[\\d.]+\\s*/,'').replace(/;\\s*wv\\)/,')');Object.defineProperty(navigator,'userAgent',{get:function(){return u},configurable:true});Object.defineProperty(navigator,'appVersion',{get:function(){return u.replace('Mozilla/','')},configurable:true})}catch(e){}})();";
async function openBizom(){const IB=window.Capacitor?.Plugins?.InAppBrowser;
 if(!IB){alert('The Bizom browser plugin is missing. Install the newest APK from GitHub (Build Android APK).');return}
 ccCode=null;if(store.get('bz:cc',true)){try{const r=await fetch('cc.js',{cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status);ccCode=await r.text()}catch(e){alert('Control Centre file (cc.js) was not found in the app ('+e.message+'). Bizom will open with scanning only.')}}
 try{if(!hooked){hooked=true;await IB.addListener('messageFromWebview',handle);
   await IB.addListener('browserPageLoaded',()=>{IB.executeScript({code:'('+injected.toString()+')()'});if(ccCode)IB.executeScript({code:'try{'+ccCode+'\n}catch(e){}'})})}
  await IB.openWebView({url:store.get('bz:url',BASE),title:'Bizom',toolbarType:'navigation',headers:{'User-Agent':CHROME_UA},isPresentAfterPageLoad:true,preShowScript:UA_FIX,preShowScriptInjectionTime:'documentStart'})}catch(e){hooked=false;alert('Could not open Bizom: '+e.message)}}
const MAP=[['Users','Users list','yes'],['Users','User profile','no'],['Inventory','Inventory','yes'],['Inventory','Inventory Audit','no'],['Primary transactions','My Orders','no'],['Primary transactions','Place Primary Order','no'],['Primary transactions','Goods Received Notes','no'],['Primary transactions','Accept GRN (Transfer History)','no'],['Primary transactions','My Payments','no'],['Primary transactions','Primary Sale Return','no'],['Secondary transactions','Orders','yes'],['Secondary transactions','Edit Invoice','yes'],['Secondary transactions','Place order / Create Invoice','no'],['Secondary transactions','Billing','no'],['Secondary transactions','Sale Return / Receipt','no'],['Secondary collections','Collections','no'],['Secondary collections','CN/DN','no'],['Loadout / Loadin','Loadout','no'],['Loadout / Loadin','Loadin','no'],['Reports','Reports and Analytics','no']];
const ago=t=>{const m=Math.round((Date.now()-t)/6e4);return m<1?'just now':m<60?m+' min ago':Math.round(m/60)+' h ago'};
function html(){const snaps=Object.keys(NAMES).map(k=>[k,store.get('bz:snap:'+k,null)]).filter(x=>x[1]),lg=store.get('bz:log',[]);let g='';
 return `<h2>Bizom DMS</h2><div class="card"><h3>Bizom inside the app<span class="badge active">live</span></h3><p>Open Bizom here, log in, and use the whole site as normal. Your Control Centre runs on every page, exactly as in Firefox. Separately, the app scans tables and alerts you to new transfers, orders and loadouts. That scanner is read-only and never clicks anything.</p><div class="row"><span>Run Control Centre 0.4.50.0</span><input type="checkbox" id="bz-cc" ${store.get('bz:cc',true)?'checked':''}></div><p class="mute">Keep the Bizom screen open and the phone awake while a fulfilment run is going.</p>
 <button id="bz-open">Open Bizom</button> <button class="ghost" id="bz-reset">Reset scan memory</button></div>
 <h4>Last scans</h4><div class="card">${snaps.map(([k,s])=>`<div class="row"><div>${NAMES[k]}<small>${ago(s.ts)}${(s.filters||[]).includes('Pending')?' · filter: Pending':''}</small></div><b>${s.count} rows</b></div>`).join('')||'<p>Nothing scanned yet. Open Bizom and visit Transfer History, Loadout or Orders.</p>'}</div>
 <h4>Scan log</h4><div class="card">${lg.map(l=>`<div class="row"><div>${esc(l.kind)}<small>${ago(l.ts)} · ${esc((l.text||'').slice(0,80))}</small><small>${esc((l.ua||'').slice(-90))}</small></div><span>${l.rows}</span></div>`).join('')||'<p>Empty.</p>'}</div>
 <h4>Bizom page map</h4>`+MAP.map(([a,b,e])=>{const h=a!==g?`<h4>${esc(a)}</h4>`:'';g=a;return h+`<div class="row"><span>${esc(b)}</span><span class="badge ${e}">${e==='yes'?'in extension':'to build'}</span></div>`}).join('')}
function bind(){const $=id=>document.getElementById(id);$('bz-open')&&($('bz-open').onclick=openBizom);$('bz-cc')&&($('bz-cc').onchange=e=>store.set('bz:cc',e.target.checked));
 $('bz-reset')&&($('bz-reset').onclick=()=>{if(confirm('Forget what has been scanned? The next scan saves a fresh baseline.')){Object.keys(localStorage).filter(k=>k.startsWith('dpos:bz:ids:')||k.startsWith('dpos:bz:snap:')||k==='dpos:bz:pend'||k==='dpos:bz:lopend').forEach(k=>localStorage.removeItem(k));document.getElementById('main').innerHTML=html();bind()}})}
registry.register({id:'bizom',name:'Bizom DMS',icon:'▦',order:10,pin:true,status:'active',about:'Read-only scans of Bizom pages.',
 notificationTypes:['grn_new','grn_pending','loadout_new','loadout_pending','orders_new'],
 widget:()=>{const g=store.get('bz:snap:grn',null),o=store.get('bz:snap:orders',null),l=store.get('bz:snap:loadout',null);const x=[g&&'Transfers '+g.count,o&&'Orders '+o.count,l&&'Loadout '+l.count].filter(Boolean);
  return x.length?`<p>${x.join(' · ')}</p><p>Last scan ${ago(Math.max(...[g,o,l].filter(Boolean).map(s=>s.ts)))}</p>`:'<p>No scans yet. Open Bizom to start. Read-only.</p>'},
 view:()=>html(),actions:{bind}});
