import {registry,store,esc} from '../core.js';
const SEED=[['Bizom','https://wilmarng.bizom.in/'],['Powers Assets','https://powersassets.com/'],['Fiverr','https://www.fiverr.com/'],['Shopify','https://admin.shopify.com/']];
const sites=()=>store.get('br:sites',null)||SEED.map(([name,url],i)=>({id:'s'+i,name,url}));
const marks=()=>store.get('br:marks',[]),hist=()=>store.get('br:hist',[]);
const S={q:''};
// Only http(s). Anything that is not an address becomes a web search.
export function norm(v){v=String(v||'').trim();if(!v)return null;
 if(/^[a-z][a-z0-9+.-]*:/i.test(v)&&!/^https?:\/\//i.test(v))return null;
 if(/^https?:\/\//i.test(v))return v;
 if(!/\s/.test(v)&&/\.[a-z]{2,}(\/|$|:)/i.test(v))return 'https://'+v;
 return 'https://www.google.com/search?q='+encodeURIComponent(v)}
async function open(url){const u=norm(url);if(!u){alert('Only web addresses (http or https) can be opened.');return}
 store.set('br:hist',[{url:u,ts:Date.now()},...hist().filter(h=>h.url!==u)].slice(0,200));
 try{const B=window.Capacitor?.Plugins?.Browser;if(B)await B.open({url:u,presentationStyle:'fullscreen'});else window.open(u,'_blank')}catch(e){alert('Could not open the page: '+e.message)}}
function html(){const s=sites(),m=marks(),h=hist().slice(0,25);
 const sty='<style>.bf input{width:100%;padding:9px;margin:4px 0 8px;background:#0e1626;color:#e8e2d0;border:1px solid #26314a;border-radius:8px;font:inherit}.x{background:none;color:var(--mute);padding:4px 8px}</style>';
 const lst=(a,k)=>a.map(x=>`<div class="row"><div data-open="${esc(x.url)}" style="flex:1">${esc(x.name||x.title||x.url)}<small>${esc(x.url)}</small></div><button class="x" data-del="${k}:${x.id||x.ts}">✕</button></div>`).join('');
 return sty+`<h2>Browser</h2><div class="card bf"><input id="b-url" placeholder="Type a web address or search" value="${esc(S.q)}"><button id="b-go">Open</button> <button class="ghost" id="b-mark">Bookmark address</button></div>
 <h4>Saved sites</h4><div class="card">${lst(s,'site')||'<p>No saved sites.</p>'}</div>
 <div class="card bf"><h3>Add a site</h3><input id="a-n" placeholder="Name"><input id="a-u" placeholder="https://..."><button id="a-add">Save site</button></div>
 <h4>Bookmarks</h4><div class="card">${lst(m,'mark')||'<p>No bookmarks yet.</p>'}</div>
 <h4>History</h4><div class="card">${h.map(x=>`<div class="row" data-open="${esc(x.url)}"><div>${esc(x.url.replace(/^https?:\/\//,'').slice(0,50))}<small>${new Date(x.ts).toLocaleString()}</small></div></div>`).join('')||'<p>No history yet.</p>'}${h.length?'<button class="ghost" id="h-clr">Clear history</button>':''}</div>
 <div class="card"><p class="mute">Pages open in a full-screen browser inside the app. Logins are kept and shared with Chrome. Tampermonkey scripts do not run here, so keep using Firefox for the Bizom Control Centre until the Bizom module takes over.</p></div>`}
function draw(){document.getElementById('main').innerHTML=html();bind()}
function bind(){const $=id=>document.getElementById(id);
 document.querySelectorAll('[data-open]').forEach(e=>e.onclick=()=>open(e.dataset.open));
 $('b-go')&&($('b-go').onclick=()=>{S.q=$('b-url').value;open(S.q)});
 $('b-mark')&&($('b-mark').onclick=()=>{const u=norm($('b-url').value);if(!u||u.includes('google.com/search?q=')){alert('Type a web address first.');return}store.set('br:marks',[...marks(),{id:Date.now().toString(36),title:u.replace(/^https?:\/\//,''),url:u}]);S.q='';draw()});
 $('a-add')&&($('a-add').onclick=()=>{const u=norm($('a-u').value),n=$('a-n').value.trim();if(!u||!n||u.includes('google.com/search?q=')){alert('Enter a name and a full web address.');return}store.set('br:sites',[...sites(),{id:Date.now().toString(36),name:n,url:u}]);draw()});
 document.querySelectorAll('[data-del]').forEach(b=>b.onclick=ev=>{ev.stopPropagation();const[k,id]=b.dataset.del.split(':');
  if(k==='site')store.set('br:sites',sites().filter(x=>x.id!==id));else store.set('br:marks',marks().filter(x=>x.id!==id));draw()});
 $('h-clr')&&($('h-clr').onclick=()=>{store.set('br:hist',[]);draw()})}
registry.register({id:'browser',name:'Browser',icon:'◎',order:33,pin:false,status:'active',about:'Saved sites, bookmarks and history.',
 widget:()=>{const h=hist()[0];return `<p>${sites().length} saved sites · ${marks().length} bookmarks</p>${h?`<p>Last: ${esc(h.url.replace(/^https?:\/\//,'').slice(0,40))}</p>`:''}`},
 view:()=>html(),actions:{bind}});
