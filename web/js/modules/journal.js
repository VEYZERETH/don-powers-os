import {registry,store,esc} from '../core.js';
const CATS=['Business','Trading','Ideas','Reflections','Learning','Project','Meeting','General'];
const get=()=>store.get('journal',[]),put=l=>store.set('journal',l);
const S={mode:'list',tab:'entries',cat:'All',q:'',draft:null};
const num=v=>(v===''||v==null||isNaN(+v))?null:+v;
const r2=x=>x==null?'–':String(Math.round(x*100)/100);
const nowLocal=ts=>new Date(ts-new Date(ts).getTimezoneOffset()*6e4).toISOString().slice(0,16);
// R maths: risk = distance entry->stop. Planned RR from take profit, actual R from exit.
export function calc(t){const e=num(t.entry),s=num(t.sl),p=num(t.tp),x=num(t.exit),L=t.dir!=='Short';let rr=null,res=null,bad=false;
 if(e!=null&&s!=null){const k=L?e-s:s-e;if(k<=0)bad=true;else{if(p!=null)rr=(L?p-e:e-p)/k;if(x!=null)res=(L?x-e:e-x)/k}}return{rr,res,bad}}
const trades=()=>get().filter(e=>e.cat==='Trading'&&e.t&&e.t.res!=null);
export function stats(list=trades()){const R=list.map(e=>e.t.res),w=R.filter(r=>r>0),l=R.filter(r=>r<0),sum=a=>a.reduce((x,y)=>x+y,0);
 const grp=f=>{const g={};list.forEach(e=>{const k=(f(e)||'').trim()||'(blank)';(g[k]=g[k]||[]).push(e.t.res)});return Object.entries(g).map(([k,v])=>[k,v.length,sum(v)/v.length]).sort((a,b)=>b[1]-a[1]).slice(0,6)};
 return{n:R.length,winRate:R.length?w.length/R.length*100:null,total:sum(R),avg:R.length?sum(R)/R.length:null,best:R.length?Math.max(...R):null,worst:R.length?Math.min(...R):null,
  pf:l.length?sum(w)/Math.abs(sum(l)):null,followed:grp(e=>e.t.followed),setups:grp(e=>e.t.setup),emotions:grp(e=>e.t.emotion)}}
function readForm(){const v=id=>document.getElementById(id)?.value??'';const old=get().find(e=>e.id===S.id);
 const e={id:S.id||Date.now().toString(36),ts:v('j-ts')?new Date(v('j-ts')).getTime():Date.now(),upd:Date.now(),cat:v('j-cat'),title:v('j-title').trim(),project:v('j-proj').trim(),
  tags:v('j-tags').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean),body:v('j-body')};
 if(e.cat==='Trading'){e.t={asset:v('t-asset'),dir:v('t-dir'),tf:v('t-tf'),setup:v('t-setup'),entry:v('t-entry'),sl:v('t-sl'),tp:v('t-tp'),exit:v('t-exit'),risk:v('t-risk'),followed:v('t-fol'),why:v('t-why'),emotion:v('t-emo'),lesson:v('t-les')};Object.assign(e.t,calc(e.t))}
 return e}
function form(){const e=S.draft,t=e.t||{dir:'Long'},opt=(a,s)=>a.map(x=>`<option ${x===s?'selected':''}>${esc(x)}</option>`).join('');
 const f=(id,l,val,type='text')=>`<label>${l}</label><input id="${id}" type="${type}" ${type==='number'?'step="any" inputmode="decimal"':''} value="${esc(val??'')}">`;
 const ta=(id,l,val)=>`<label>${l}</label><textarea id="${id}" rows="3">${esc(val??'')}</textarea>`;
 let h=`<h2>${S.id?'Edit entry':'New entry'}</h2><div class="card jf">${f('j-ts','Date and time',nowLocal(e.ts),'datetime-local')}
 <label>Category</label><select id="j-cat">${opt(CATS,e.cat)}</select>${f('j-title','Title',e.title)}${f('j-proj','Project (optional)',e.project)}${f('j-tags','Tags, separated by commas',(e.tags||[]).join(', '))}${ta('j-body','Notes',e.body)}</div>`;
 if(e.cat==='Trading')h+=`<div class="card jf"><h3>Trade</h3>${f('t-asset','Asset',t.asset)}<label>Direction</label><select id="t-dir">${opt(['Long','Short'],t.dir)}</select>${f('t-tf','Timeframe',t.tf)}${f('t-setup','Setup',t.setup)}
 ${f('t-entry','Entry',t.entry,'number')}${f('t-sl','Stop loss',t.sl,'number')}${f('t-tp','Take profit',t.tp,'number')}${f('t-exit','Exit (leave empty while open)',t.exit,'number')}${f('t-risk','Amount risked',t.risk,'number')}
 <label>Followed trading plan?</label><select id="t-fol">${opt(['','Yes','No'],t.followed)}</select>${ta('t-why','Reason for entering',t.why)}${f('t-emo','Emotional state',t.emotion)}${ta('t-les','Lessons learned',t.lesson)}
 <p class="mute">Planned RR and actual R are calculated for you when you save.</p></div>`;
 return h+`<button id="j-save">Save entry</button> <button class="ghost" id="j-cancel">Cancel</button>${S.id?' <button class="ghost" id="j-del" style="color:var(--bad);border-color:var(--bad)">Delete</button>':''}`}
function match(e){const q=S.q.toLowerCase();if(S.cat!=='All'&&e.cat!==S.cat)return false;if(!q)return true;return JSON.stringify([e.title,e.body,e.tags,e.project,e.t&&[e.t.asset,e.t.setup,e.t.why,e.t.lesson]]).toLowerCase().includes(q)}
function list(){const l=get().filter(match).sort((a,b)=>b.ts-a.ts);let d='',h=`<div class="jf"><div style="display:flex;gap:8px"><button id="j-new">+ New entry</button><button class="ghost" id="j-csv">Export trades</button></div>
 <select id="f-cat" style="margin-top:10px"><option>All</option>${CATS.map(c=>`<option ${c===S.cat?'selected':''}>${c}</option>`).join('')}</select><input id="f-q" placeholder="Search entries, tags, projects" value="${esc(S.q)}"></div>`;
 if(!l.length)return h+`<div class="card"><p>${get().length?'No entries match your filter.':'No entries yet. Tap New entry to write your first one.'}</p></div>`;
 for(const e of l){const day=new Date(e.ts).toDateString();if(day!==d){h+=`<h4>${esc(day)}</h4>`;d=day}
  const r=e.t&&e.t.res!=null?`<span class="badge ${e.t.res>0?'yes':'failed'}">${r2(e.t.res)}R</span>`:e.cat==='Trading'?'<span class="badge awaiting">open</span>':'';
  h+=`<div class="row" data-j="${e.id}"><div>${esc(e.title||'(untitled)')}<small>${esc(e.cat)}${e.project?' · '+esc(e.project):''}${e.tags?.length?' · #'+e.tags.map(esc).join(' #'):''}</small><small>${esc((e.body||'').slice(0,90))}</small></div>${r}</div>`}
 return h}
function statsView(){const s=stats();if(!s.n)return `<div class="card"><p>No closed trades yet. Log a Trading entry with entry, stop loss and exit to see statistics.</p></div>`;
 const row=(a,b)=>`<div class="row"><span>${a}</span><b>${b}</b></div>`,g=(t,a)=>`<h4>${t}</h4><div class="card">${a.map(([k,n,v])=>row(esc(k)+` (${n})`,r2(v)+' R avg')).join('')}</div>`;
 return `<div class="card">${row('Closed trades',s.n)}${row('Win rate',r2(s.winRate)+'%')}${row('Total R',r2(s.total))}${row('Average R (expectancy)',r2(s.avg))}${row('Best / worst',r2(s.best)+' / '+r2(s.worst))}${row('Profit factor',r2(s.pf))}</div>`+g('Plan followed?',s.followed)+g('By setup',s.setups)+g('By emotional state',s.emotions)}
function html(){const sty='<style>.jf input,.jf select,.jf textarea{width:100%;padding:9px;margin:4px 0 10px;background:#0e1626;color:#e8e2d0;border:1px solid #26314a;border-radius:8px;font:inherit}.jf label{font-size:12px;color:#8d97aa}.tabs{display:flex;gap:8px;margin-bottom:12px}.tabs .on{background:var(--gold);color:#1a1405}</style>';
 if(S.mode==='edit')return sty+form();
 return sty+`<h2>Journal</h2><div class="tabs"><button class="ghost ${S.tab==='entries'?'on':''}" data-tab="entries">Entries</button><button class="ghost ${S.tab==='stats'?'on':''}" data-tab="stats">Trading stats</button></div>`+(S.tab==='stats'?statsView():list())}
function draw(){document.getElementById('main').innerHTML=html();bind()}
function bind(){const $=id=>document.getElementById(id);
 document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{S.tab=b.dataset.tab;draw()});
 document.querySelectorAll('[data-j]').forEach(r=>r.onclick=()=>{const e=get().find(x=>x.id===r.dataset.j);S.id=e.id;S.draft=structuredClone(e);S.mode='edit';draw()});
 $('j-new')&&($('j-new').onclick=()=>{S.id=null;S.draft={ts:Date.now(),cat:'General',title:'',project:'',tags:[],body:''};S.mode='edit';draw()});
 $('f-cat')&&($('f-cat').onchange=e=>{S.cat=e.target.value;draw()});$('f-q')&&($('f-q').onchange=e=>{S.q=e.target.value;draw()});
 $('j-cat')&&($('j-cat').onchange=()=>{const e=readForm();delete e.t;if(e.cat==='Trading')e.t={dir:'Long'};S.draft=e;draw()});
 $('j-cancel')&&($('j-cancel').onclick=()=>{S.mode='list';draw()});
 $('j-save')&&($('j-save').onclick=()=>{const e=readForm();if(!e.title&&!e.body){alert('Add a title or some notes first.');return}
  if(e.t?.bad){alert('Your stop loss is on the wrong side of your entry for a '+e.t.dir+' trade. Check the numbers.');return}
  const l=get(),i=l.findIndex(x=>x.id===e.id);if(i<0)l.push(e);else l[i]=e;if(!put(l)){alert('Could not save: phone storage is full. Download a backup in Settings.');return}S.mode='list';draw()});
 $('j-del')&&($('j-del').onclick=()=>{if(confirm('Delete this entry permanently?')){put(get().filter(x=>x.id!==S.id));S.mode='list';draw()}});
 $('j-csv')&&($('j-csv').onclick=()=>{const h=['date','asset','dir','tf','setup','entry','sl','tp','exit','risk','planned_rr','result_r','plan_followed','emotion'];const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const rows=get().filter(e=>e.cat==='Trading'&&e.t).map(e=>[new Date(e.ts).toISOString(),e.t.asset,e.t.dir,e.t.tf,e.t.setup,e.t.entry,e.t.sl,e.t.tp,e.t.exit,e.t.risk,e.t.rr,e.t.res,e.t.followed,e.t.emotion].map(q).join(','));
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([[h.join(','),...rows].join('\n')],{type:'text/csv'}));a.download='trades.csv';a.click()})}
registry.register({id:'journal',name:'Journal',icon:'✐',order:32,status:'active',about:'Business and trading journal.',
 widget:()=>{const l=get(),s=stats();return `<p>${l.length} entries · ${s.n} closed trades${s.n?' · '+r2(s.total)+' R total':''}</p>${l[0]?`<p>Latest: ${esc(l.sort((a,b)=>b.ts-a.ts)[0].title||'(untitled)')}</p>`:'<p>Nothing written yet.</p>'}`},
 view:()=>{S.mode='list';return html()},actions:{bind}});
