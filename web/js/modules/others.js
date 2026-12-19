import {registry,store,esc} from '../core.js';
const P=(id,name,icon,order,about,pin)=>registry.register({id,name,icon,order,pin,status:'planned',about,widget:()=>`<p>Planned. ${esc(about)}</p>`,view:()=>`<h2>${esc(name)}</h2><div class="card"><h3>Planned<span class="badge">not built</span></h3><p>${esc(about)}</p></div>`});
registry.register({id:'powers',name:'Powers Assets',icon:'◈',order:20,pin:true,status:'planned',
 about:'Connects to your Powers Assets backend. New divisions appear automatically once the backend publishes them.',
 widget:()=>`<p>${store.get('pa:url')?'Connected: '+esc(store.get('pa:url')):'Not connected.'}</p>`,
 view:()=>`<h2>Powers Assets</h2><div class="card"><h3>Connection<span class="badge awaiting">proposed</span></h3><p>The backend must publish a registry at /api/registry. That endpoint does not exist yet.</p>
 <input id="pa" placeholder="https://your-site" value="${esc(store.get('pa:url',''))}" style="width:100%;padding:9px;margin:8px 0;background:#0e1626;color:#e8e2d0;border:1px solid #26314a;border-radius:8px">
 <button id="pas">Save and discover</button><p id="pam"></p></div>`,
 actions:{bind(){const b=document.getElementById('pas');if(!b)return;b.onclick=async()=>{const u=document.getElementById('pa').value.replace(/\/$/,'');store.set('pa:url',u);const m=document.getElementById('pam');
  try{const d=await (await fetch(u+'/api/registry',{cache:'no-store'})).json();(d.divisions||[]).forEach(x=>registry.fromDescriptor(x,u));m.textContent=`Found ${(d.divisions||[]).length} divisions.`}catch(e){m.textContent='Could not read the registry: '+e.message}}}}});
P('ecom','E-commerce','🛒',30,'Stores, suppliers, pricing, orders, tracking and returns. Providers are added by configuration.');
P('freelance','Freelance','✎',31,'Fiverr and other platforms: gigs, orders, client requests and tasks.');
P('journal','Journal','✐',32,'Business and trading journal with R statistics, tags, search and backup.');
P('browser','Browser','◎',33,'Built-in browser with tabs, bookmarks and saved sites.');
