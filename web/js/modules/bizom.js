import {registry,esc} from '../core.js';
// Page map built ONLY from screenshots + Control Centre 0.4.50.0 source. ext: yes = code found, no = no code found.
const MAP=[
['Users','Users list','yes','Scan and import reps'],['Users','User profile','no',''],
['Inventory','Inventory','yes','Catalogue scan, warehouse 53'],['Inventory','Inventory Audit','no',''],
['Primary transactions','My Orders','no',''],['Primary transactions','Place Primary Order','no',''],['Primary transactions','Goods Received Notes','no',''],
['Primary transactions','Accept GRN (Transfer History)','no','Approve button not yet seen'],['Primary transactions','My Payments','no',''],['Primary transactions','Primary Sale Return','no',''],
['Secondary transactions','Orders','yes','Scan, review, fulfil'],['Secondary transactions','Edit Invoice','yes','V8.3 and Custom SKU'],
['Secondary transactions','Place order / Create Invoice','no',''],['Secondary transactions','Billing','no',''],['Secondary transactions','Sale Return / Receipt','no','Menu only seen'],
['Secondary collections','Collection report / New collection','no',''],['Secondary collections','Raise and Print CN/DN','no',''],
['Loadout / Loadin','Loadout','no','Approve/Reject buttons not yet seen'],['Loadout / Loadin','Loadin','no','No data seen'],
['Reports','Reports index','no',''],['Reports','Analytics','no','Menu only seen']];
registry.register({id:'bizom',name:'Bizom DMS',icon:'▦',order:10,pin:true,status:'awaiting',
 about:'Baseline: Control Centre 0.4.50.0. No automation is live yet; each workflow unlocks after inspection.',
 notificationTypes:['grn_pending','loadout_pending','order_attention','fulfilment_failed','stock_discrepancy'],
 widget:()=>`<p>${MAP.length} Bizom pages mapped. ${MAP.filter(r=>r[2]==='yes').length} covered by the extension.</p><p>Automation: not live yet.</p>`,
 view:()=>{let g='',h=`<h2>Bizom DMS</h2><div class="card"><p>Baseline: Control Centre 0.4.50.0. Nothing here automates Bizom yet. Pages are unlocked one at a time after inspection.</p></div>`;
  for(const [grp,pg,ext,note] of MAP){if(grp!==g){h+=`<h4>${esc(grp)}</h4>`;g=grp}
   h+=`<div class="row"><div>${esc(pg)}<small>${esc(note)}</small></div><span class="badge ${ext}">${ext==='yes'?'in extension':'to build'}</span></div>`}return h}});
