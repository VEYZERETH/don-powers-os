
// ==UserScript==
// @name         Powers Assets - Bizom Control Centre
// @namespace    https://powersassets.com/
// @version      0.4.50.0
// @description  Powers Assets Bizom Control Centre - V8.3 product-exclusion fulfillment with the correct Fulfill action-menu to Edit Invoice sequence
// @match        https://wilmarng.bizom.in/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    if (window.__POWERS_BIZOM_CC__) return;
    window.__POWERS_BIZOM_CC__ = true;

    const STORE = 'powers_assets_bizom_cc_v030';
    const OLD_STORE = 'powers_assets_bizom_cc_v021';
    const OLDER_STORE = 'powers_assets_bizom_cc_v020';
    const OLDEST_STORE = 'powers_assets_bizom_cc_v010';
    const WAREHOUSE_ID = '53';
    const PA_AUTO_QUEUE_KEY = 'powers_assets_bizom_auto_fulfil_queue_v1';
    const FEATURE_SETTINGS_KEY = 'pa_bizom_feature_settings_v1';
    try { const legacyQueue=JSON.parse(localStorage.getItem(PA_AUTO_QUEUE_KEY)||'null'); if(legacyQueue&&legacyQueue.status==='RUNNING'){legacyQueue.status='PAUSED';legacyQueue.stage='RETIRED_IN_0_4_36_1';legacyQueue.pauseReason='Legacy Rep Stock-dependent queue disabled; use the V8.3 or Custom SKU queue in the Control Centre.';legacyQueue.updatedAt=new Date().toISOString();localStorage.setItem(PA_AUTO_QUEUE_KEY,JSON.stringify(legacyQueue));} } catch (_) {}

    // OCR library fallback sources.
    const OCR_CDNS = [
        'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
        'https://unpkg.com/tesseract.js@5/dist/tesseract.min.js'
    ];

    // Explicit Tesseract supporting-resource locations.
    const OCR_WORKER_PATH =
        'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/worker.min.js';

    const OCR_CORE_PATH =
        'https://cdn.jsdelivr.net/npm/tesseract.js-core@5';

    const OCR_LANG_PATH =
        'https://tessdata.projectnaptha.com/4.0.0';

    let ocrLibraryPromise = null;

    const saved = (() => {
        try {
            return JSON.parse(
                localStorage.getItem(STORE) ||
                localStorage.getItem(OLD_STORE) ||
                localStorage.getItem(OLDER_STORE) ||
                localStorage.getItem(OLDEST_STORE) || '{}'
            );
        } catch (_) {
            return {};
        }
    })();

    const DEFAULT_FEATURE_SETTINGS = {
        normalV83: true,
        v83Exclusion: true,
        customSku: true,
        repStock: true,
        inventory: true,
        allocation: true,
        orderReview: true
    };
    const separatelySavedFeatureSettings = (() => {
        try { const value=JSON.parse(localStorage.getItem(FEATURE_SETTINGS_KEY)||'{}'); return value&&typeof value==='object'&&!Array.isArray(value)?value:{}; }
        catch (_) { return {}; }
    })();
    let featureSettings = Object.assign({}, DEFAULT_FEATURE_SETTINGS,
        saved.featureSettings && typeof saved.featureSettings === 'object' ? saved.featureSettings : {},
        separatelySavedFeatureSettings);
    let storageInventoryCache = null;
    let storageNotice = '';
    let storageActionNotice = '';
    let lastAppArchiveAt = 0;
    let inventorySearch = '';
    let storageDiagnosticText = '';

    function featureIsEnabled(name) {
        if (name === 'allocation') return featureSettings.allocation !== false && featureSettings.repStock !== false;
        return featureSettings[name] !== false;
    }

    function workflowHasUnresolvedActivity(name) {
        try {
            if (name === 'normalV83' || name === 'v83Exclusion') { const q=paV83Load(); return !!(paV83MainBusy || q.running || q.submissionPending || paV83HasExclusionEditLock()); }
            if (name === 'customSku') { const q=paCustomLoadQueue(); return !!(paCustomMainBusy || (q && (q.status==='RUNNING' || q.submissionPending))); }
            if (name === 'allocation' || name === 'repStock') { const q=paAllocationLoadQueue(); return !!(paAllocationMainBusy || (q && (q.status==='RUNNING' || q.submissionPending)) || (name==='repStock' && (userScanBusy || ocrBusy))); }
            if (name === 'inventory') return !!inventoryScanBusy;
            if (name === 'orderReview') { const q=paReviewLoadQueue(); return !!(reviewScanBusy || paReviewMainBusy || paReviewBlocksOtherWorkflows(q)); }
        } catch (_) { return true; }
        return false;
    }

    function changeFeatureSetting(name, enabled) {
        if (!(name in DEFAULT_FEATURE_SETTINGS)) return;
        const next = !!enabled;
        if (featureSettings[name] === next) return;
        if (!next && workflowHasUnresolvedActivity(name)) {
            alert('This feature cannot be deactivated while its workflow is running or has an unresolved submission lock. Stop safely and resolve the current order first.');
            render();
            return;
        }
        const previous = featureSettings[name];
        const previousActive = active;
        featureSettings[name] = next;
        if (!next && ((name === 'repStock' && active === 'repstock') || (name === 'inventory' && active === 'inventory') || (name === 'orderReview' && active === 'review'))) active = 'overview';
        let settingSaved = false;
        try {
            localStorage.setItem(FEATURE_SETTINGS_KEY,JSON.stringify(featureSettings));
            settingSaved = true;
        } catch (firstError) {
            try { paStorageTrimTechnicalHistory(); localStorage.setItem(FEATURE_SETTINGS_KEY,JSON.stringify(featureSettings)); settingSaved = true; }
            catch (_) { settingSaved = false; }
        }
        if (!settingSaved) {
            featureSettings[name] = previous;
            active = previousActive;
            alert('The setting could not be saved because browser storage is full. Download an application archive and use the protected cleanup controls first.');
        } else {
            // The compact feature preference has its own record. The larger dashboard
            // write is best-effort so a full order cache cannot undo this switch.
            if (!persist()) storageNotice = 'Feature preference saved separately. Main dashboard data still needs storage cleanup.';
        }
        storageInventoryCache = null;
        render();
    }

    const modules = [
        ['overview', 'Overview'],
        ['inventory', 'Inventory'],
        ['repstock', 'Rep Stock'],
        ['orders', 'Order Manager'],
        ['review', 'Order Review'],
        ['planner', 'Stock Planner'],
        ['fulfilment', 'Fulfilment'],
        ['history', 'History & Audit'],
        ['diagnostics', 'Diagnostics'],
        ['settings', 'Settings']
    ];

    const defaultRepStock = {
        reps: [],
        skus: [],
        movements: [],
        invoices: []
    };

    const repStock = Object.assign(
        {},
        defaultRepStock,
        saved.repStock || {}
    );

    repStock.reps = Array.isArray(repStock.reps) ? repStock.reps : [];
    repStock.skus = Array.isArray(repStock.skus) ? repStock.skus : [];
    repStock.movements = Array.isArray(repStock.movements) ? repStock.movements : [];
    repStock.invoices = Array.isArray(repStock.invoices) ? repStock.invoices : [];

    const root = document.createElement('div');
    root.id = 'pa-bizom-control-centre';
    document.body.appendChild(root);

    const style = document.createElement('style');
    style.textContent = `
      #pa-bizom-control-centre {
        position:fixed;z-index:2147483646;top:65px;right:10px;
        width:min(480px,calc(100vw - 20px));
        max-height:calc(100dvh - 85px);
        color:#f4f0e7;font:14px/1.45 Arial,sans-serif;
        background:#111;border:1px solid #a88742;
        border-radius:13px;box-shadow:0 8px 35px #0009;
        overflow:hidden;display:flex;flex-direction:column;
      }
      #pa-bizom-control-centre *{box-sizing:border-box}
      #pa-bizom-control-centre button,
      #pa-bizom-control-centre input,
      #pa-bizom-control-centre select,
      #pa-bizom-control-centre textarea{font:inherit}
      #pa-bizom-control-centre .pa-head{
        padding:12px;background:#191919;border-bottom:1px solid #80652f;
        display:flex;align-items:center;justify-content:space-between;
        gap:8px;cursor:move;touch-action:none;user-select:none;
      }
      #pa-bizom-control-centre .pa-brand{font-weight:bold;color:#e1bd70}
      #pa-bizom-control-centre .pa-sub{font-size:10px;color:#aaa}
      #pa-bizom-control-centre .pa-head button{
        background:#292929;color:#e9d29b;border:1px solid #66532d;
        border-radius:7px;padding:5px 10px;cursor:pointer;
      }
      #pa-bizom-control-centre .pa-body{
        display:flex;flex-direction:column;min-height:0;overflow:auto;
      }
      #pa-bizom-control-centre .pa-date{
        padding:12px;border-bottom:1px solid #38322a;
      }
      #pa-bizom-control-centre .pa-label{
        color:#c8a75f;font-size:11px;font-weight:bold;
        text-transform:uppercase;letter-spacing:.6px;
      }
      #pa-bizom-control-centre .pa-presets{
        display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;
      }
      #pa-bizom-control-centre button.pa-chip{
        border:1px solid #62502d;background:#24211a;color:#e8d5a8;
        border-radius:20px;padding:6px 10px;font-size:11px;
      }
      #pa-bizom-control-centre button.pa-chip.active{
        background:#9b7936;color:#111;border-color:#d5b66e;
      }
      #pa-bizom-control-centre .pa-dates{
        display:grid;grid-template-columns:1fr 1fr;gap:8px;
      }
      #pa-bizom-control-centre input[type=date],
      #pa-bizom-control-centre input[type=text],
      #pa-bizom-control-centre input[type=number],
      #pa-bizom-control-centre input[type=file],
      #pa-bizom-control-centre select,
      #pa-bizom-control-centre textarea{
        width:100%;min-width:0;padding:9px;background:#242424;
        color:#fff;border:1px solid #66532d;border-radius:7px;
      }
      #pa-bizom-control-centre textarea{min-height:75px;resize:vertical}
      #pa-bizom-control-centre input[type=checkbox]{accent-color:#b28b42}
      #pa-bizom-control-centre .pa-range{
        margin-top:8px;color:#d9c18c;font-size:11px;
      }
      #pa-bizom-control-centre .pa-nav{
        display:flex;gap:6px;padding:9px;overflow-x:auto;
        border-bottom:1px solid #38322a;scrollbar-width:thin;
      }
      #pa-bizom-control-centre .pa-nav button{
        flex:0 0 auto;background:#222;color:#ddd;border:1px solid #484039;
        padding:7px 10px;border-radius:7px;font-size:11px;
      }
      #pa-bizom-control-centre .pa-nav button.active{
        background:#a18140;color:#111;border-color:#d7b66d;font-weight:bold;
      }
      #pa-bizom-control-centre .pa-content{padding:13px;overflow:auto}
      #pa-bizom-control-centre h3{color:#e0bd70;margin:0 0 8px;font-size:17px}
      #pa-bizom-control-centre h4{color:#dfbd78;margin:12px 0 7px}
      #pa-bizom-control-centre p{color:#c3c0b9;margin:5px 0 12px}
      #pa-bizom-control-centre .pa-card{
        border:1px solid #494033;background:#1b1a18;
        border-radius:9px;padding:11px;margin:8px 0;overflow-wrap:anywhere;
      }
      #pa-bizom-control-centre .pa-status{
        display:inline-block;color:#e5c477;border:1px solid #80652f;
        border-radius:20px;padding:3px 8px;font-size:10px;
      }
      #pa-bizom-control-centre .pa-good{color:#8bd49a}
      #pa-bizom-control-centre .pa-warn{color:#edc36d}
      #pa-bizom-control-centre .pa-error{color:#ef9292}
      #pa-bizom-control-centre .pa-action{
        background:#947437;color:#111;border:1px solid #d5b66e;
        border-radius:7px;padding:9px 12px;font-weight:bold;
        margin:5px 5px 5px 0;cursor:pointer;
      }
      #pa-bizom-control-centre .pa-secondary{
        background:#25221c;color:#e5d4ad;border:1px solid #80652f;
        border-radius:7px;padding:8px 10px;margin:5px 5px 5px 0;
        cursor:pointer;
      }
      #pa-bizom-control-centre button:disabled{opacity:.45;cursor:not-allowed}
      #pa-bizom-control-centre .pa-small{font-size:11px;color:#aaa}
      #pa-bizom-control-centre .pa-foot{
        padding:9px 12px;border-top:1px solid #38322a;
        color:#999;font-size:10px;
      }
      #pa-bizom-control-centre .pa-grid{
        display:grid;grid-template-columns:1fr 1fr;gap:8px;
      }
      #pa-bizom-control-centre .pa-field{margin:7px 0}
      #pa-bizom-control-centre .pa-field label{
        display:block;color:#c8a75f;font-size:11px;margin-bottom:4px;
      }
      #pa-bizom-control-centre .pa-table-wrap{overflow-x:auto}
      #pa-bizom-control-centre table{
        border-collapse:collapse;width:100%;font-size:11px;min-width:360px;
      }
      #pa-bizom-control-centre th,
      #pa-bizom-control-centre td{
        border-bottom:1px solid #494033;padding:7px;text-align:left;
      }
      #pa-bizom-control-centre th{color:#d7b66d}

      #pa-bizom-control-centre.pa-min .pa-body,
      #pa-bizom-control-centre.pa-min .pa-foot{display:none}

      #pa-bizom-control-centre .pa-check{
        display:flex;gap:8px;align-items:flex-start;
        color:#ddd;font-size:12px;margin:9px 0;
      }
      #pa-bizom-control-centre .pa-review-lines-table{border-collapse:separate;border-spacing:0;width:100%;font-size:11px}
      #pa-bizom-control-centre .pa-review-lines-table th{position:sticky;top:0;z-index:1;background:#211e18;white-space:nowrap}
      #pa-bizom-control-centre .pa-review-lines-table td{vertical-align:top;line-height:1.4}
      #pa-bizom-control-centre .pa-review-lines-table tr.pa-review-marked td{background:rgba(180,135,49,.10)}
      #pa-bizom-control-centre .pa-review-lines-table .pa-check input{flex:0 0 auto;margin-top:2px}
      @media(max-width:480px){
        #pa-bizom-control-centre{
          top:48px;right:7px;width:calc(100vw - 14px);
          max-height:calc(100dvh - 58px);
        }
        #pa-bizom-control-centre .pa-content{padding:10px}
      }
    `;
    document.head.appendChild(style);

    const iso = d => {
        const x = new Date(d);
        return x.getFullYear() + '-' +
            String(x.getMonth()+1).padStart(2,'0') + '-' +
            String(x.getDate()).padStart(2,'0');
    };

    const shift = (d,n) => {
        const x = new Date(d);
        x.setDate(x.getDate()+n);
        return x;
    };

    const bizomDate = value => {
        const p = value.split('-');
        return p.length === 3 ? `${p[2]}-${p[1]}-${p[0]}` : '';
    };

    const makeId = prefix =>
        prefix + '-' + Date.now().toString(36) + '-' +
        Math.random().toString(36).slice(2,8);

    const nowText = () => new Date().toLocaleString();

    let start = saved.start || iso(shift(new Date(),-6));
    let end = saved.end || iso(new Date());
    let active = saved.active || 'overview';
    let preset = saved.preset || '7';
    let results = {};
    let orderSnapshots = Array.isArray(saved.orderSnapshots) ? saved.orderSnapshots : [];
    let fulfilmentDetailCaptures = saved.fulfilmentDetailCaptures && typeof saved.fulfilmentDetailCaptures === 'object' ? saved.fulfilmentDetailCaptures : {};
    // Controlled workflow records are separate from Bizom submission and the rep-stock ledger.
    let fulfilmentControl = saved.fulfilmentControl && typeof saved.fulfilmentControl === 'object' ? saved.fulfilmentControl : {procurementRequests:[],completedOrders:{}};
    fulfilmentControl.procurementRequests = Array.isArray(fulfilmentControl.procurementRequests) ? fulfilmentControl.procurementRequests : [];
    fulfilmentControl.completedOrders = fulfilmentControl.completedOrders && typeof fulfilmentControl.completedOrders === 'object' ? fulfilmentControl.completedOrders : {};
    let fulfilmentDetailBusy = false;
    let fulfilmentBatchBusy = false;
    let fulfilmentBatchProgress = '';
    let fulfilmentDetailNotice = '';
    let fulfilmentDetailCurrentId = '';
    let inventoryScanBusy = false;
    let inventoryScanNotice = '';
    let inventoryScanProgress = '';
    let userScanBusy = false;
    let userScanNotice = '';
    let userScanProgress = '';
    let orderScanMeta = saved.orderScanMeta && typeof saved.orderScanMeta === 'object' ? saved.orderScanMeta : null;
    let orderSearch = '';
    let orderStateFilter = 'ALL';
    let orderCaptureNotice = '';
    let orderScanReport = null;
    let orderScanBusy = false;
    let orderScanProgress = '';
    let orderActionBusy = false;
    let orderActionNotice = '';
    let pendingAcceptanceId = '';
    let lastAcceptanceAttempt = null;
    let pageInspection = null;
    let datePanelCapture = null;
    let datePanelObserver = null;
    let datePanelCaptureTimer = null;
    let datePanelInteractionHandler = null;
    let datePanelLastInteraction = null;
    let busy = false;
    let ocrBusy = false;
    let ocrText = '';
    let ocrFileName = '';
    let ocrSuggestions = [];
    let ocrInvoiceNumber = '';
    let ocrInvoiceDate = '';
    let ocrStatus = 'OCR has not been run yet.';
    let customSkuQuery = String(saved.customSkuQuery || '');
    let customSkuCode = String(saved.customSkuCode || '');
    let customSkuId = String(saved.customSkuId || '');
    let customSkuUnits = String(saved.customSkuUnits || ''); // Existing storage key retained for compatibility; now stores the selected quantity amount.
    let customSkuQuantityType = saved.customSkuQuantityType === 'CASES' ? 'CASES' : 'UNITS';
    let customSkuMode = saved.customSkuMode === 'REPLACE' ? 'REPLACE' : 'ADD_ONLY';
    let exclusionProductName = String(saved.exclusionProductName || '');
    let exclusionSkuCode = String(saved.exclusionSkuCode || '');
    let exclusionSkuId = String(saved.exclusionSkuId || '');
    let exclusionUiNotice = '';
    let v83UiNotice = '';
    let customSkuUiNotice = '';
    let allocationUiNotice = '';
    let reviewSearch = '';
    let reviewStatusFilter = 'ALL';
    let reviewScanBusy = false;
    let reviewScanProgress = '';
    let reviewNotice = '';
    let paReviewMainBusy = false;
    let orderReviewState = (() => { try { const value=JSON.parse(localStorage.getItem('pa_bizom_order_review_data_v1')||'null'); return value && value.version===1 && value.origin===location.origin && value.orders && typeof value.orders==='object' ? value : {version:1,origin:location.origin,orders:{},scanMeta:null}; } catch (_) { return {version:1,origin:location.origin,orders:{},scanMeta:null}; } })();

    function persist() {
        try {
            localStorage.setItem(STORE, JSON.stringify({
                start,end,active,preset,
                left:root.style.left,
                top:root.style.top,
                repStock,
                orderSnapshots,
                fulfilmentDetailCaptures,
                fulfilmentControl,
                orderScanMeta,
                customSkuQuery, customSkuCode, customSkuId, customSkuUnits, customSkuQuantityType, customSkuMode,
                exclusionProductName, exclusionSkuCode, exclusionSkuId,
                featureSettings
            }));
            try { localStorage.setItem(FEATURE_SETTINGS_KEY,JSON.stringify(featureSettings)); } catch (_) {}
            storageNotice = '';
            storageInventoryCache = null;
            return true;
        } catch (error) {
            storageNotice = 'Dashboard data could not be saved: ' + (error && error.message ? error.message : String(error));
            console.warn('Powers Assets storage error:',error);
            return false;
        }
    }

    root.innerHTML = `
      <div class="pa-head" id="pa-drag">
        <div>
          <div class="pa-brand">◆ POWERS ASSETS</div>
          <div class="pa-sub">BIZOM CONTROL CENTRE · BUILD 0.4.50.0</div>
        </div>
        <button id="pa-min" type="button">—</button>
      </div>
      <div class="pa-body">
        <div class="pa-date">
          <div class="pa-label">Transaction date range</div>
          <div class="pa-presets">
            <button class="pa-chip" data-range="today">Today</button>
            <button class="pa-chip" data-range="5">Last 5 days</button>
            <button class="pa-chip" data-range="7">Last 7 days</button>
            <button class="pa-chip" data-range="14">14 days</button>
            <button class="pa-chip" data-range="30">30 days</button>
            <button class="pa-chip" data-range="custom">Custom</button>
          </div>
          <div class="pa-dates">
            <label><span class="pa-label">Start date</span>
              <input id="pa-start" type="date">
            </label>
            <label><span class="pa-label">End date</span>
              <input id="pa-end" type="date">
            </label>
          </div>
          <div class="pa-range" id="pa-range"></div>
        </div>
        <div class="pa-nav" id="pa-nav"></div>
        <div class="pa-content" id="pa-content"></div>
      </div>
      <div class="pa-foot">
        LOCAL REP STOCK LEDGER · V8.3 NORMAL FULFILLMENT · OPTIONAL CUSTOM SKU
      </div>
    `;

    const $ = id => root.querySelector('#'+id);
    $('pa-start').value = start;
    $('pa-end').value = end;

    function updateChips() {
        root.querySelectorAll('[data-range]').forEach(b => {
            b.classList.toggle('active',b.dataset.range===preset);
        });
    }

    function updateRange() {
        start = $('pa-start').value;
        end = $('pa-end').value;

        if (start && end && start > end) {
            $('pa-range').textContent =
                'Invalid range: start date must not be after end date.';
        } else {
            $('pa-range').textContent = start && end
                ? 'Selected period: '+start+' → '+end
                : 'Choose both dates.';
        }

        preset = 'custom';
        orderScanReport = null;
        orderScanMeta = null;
        orderCaptureNotice = 'Date range changed. Run a fresh Bizom scan before accepting orders.';
        updateChips();
        persist();
        render();
    }

    root.querySelectorAll('[data-range]').forEach(button => {
        button.addEventListener('click', () => {
            const value = button.dataset.range;
            preset = value;

            if (value === 'today') {
                start = end = iso(new Date());
            } else if (value !== 'custom') {
                const days = Number(value);
                end = iso(new Date());
                start = iso(shift(new Date(),-(days-1)));
            }

            $('pa-start').value = start;
            $('pa-end').value = end;
            orderScanReport = null;
            orderScanMeta = null;
            orderCaptureNotice = 'Date range changed. Run a fresh Bizom scan before accepting orders.';
            $('pa-range').textContent =
                'Selected period: '+start+' → '+end;
            updateChips();
            persist();
            render();
        });
    });

    $('pa-start').addEventListener('change',updateRange);
    $('pa-end').addEventListener('change',updateRange);

    function escapeHTML(value) {
        return String(value ?? '').replace(/[&<>"']/g,c => ({
            '&':'&amp;','<':'&lt;','>':'&gt;',
            '"':'&quot;',"'":'&#39;'
        })[c]);
    }

    function numberValue(value) {
        const n = Number(value);
        return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    }

    function quantityFrom(cases,units,unitsPerCase) {
        return numberValue(cases) * numberValue(unitsPerCase) +
            numberValue(units);
    }

    function splitQuantity(units,unitsPerCase) {
        const upc = numberValue(unitsPerCase);
        if (!upc) return {cases:0,units:numberValue(units)};
        return {
            cases:Math.floor(numberValue(units)/upc),
            units:numberValue(units)%upc
        };
    }

    function getRep(id) {
        return repStock.reps.find(x => x.id === id);
    }

    function getSku(id) {
        return repStock.skus.find(x => x.id === id);
    }

    function repBalance(repId,skuId) {
        return repStock.movements.reduce((balance,m) => {
            if (m.repId !== repId || m.skuId !== skuId) return balance;
            if (m.type === 'ISSUE') return balance + numberValue(m.verifiedUnits);
            if (m.type === 'RETURN') return balance - numberValue(m.verifiedUnits);
            return balance;
        },0);
    }

    function warehouseBalance(skuId) {
        const sku = getSku(skuId);
        if (!sku) return 0;

        return numberValue(sku.openingWarehouseUnits) +
            repStock.movements.reduce((balance,m) => {
                if (m.skuId !== skuId) return balance;
                if (m.type === 'ISSUE') return balance - numberValue(m.verifiedUnits);
                if (m.type === 'RETURN') return balance + numberValue(m.verifiedUnits);
                return balance;
            },0);
    }

    function totalRepUnits(repId) {
        return repStock.skus.reduce(
            (sum,sku) => sum + repBalance(repId,sku.id),0
        );
    }

    function recordMovement(data) {
        repStock.movements.unshift({
            id:makeId('MOV'),
            timestamp:new Date().toISOString(),
            displayTime:nowText(),
            ...data
        });
        persist();
    }

    // --------------------------------------------------
    // RENDERED BIZOM PAGE INSPECTION - READ ONLY
    // --------------------------------------------------

    function isVisible(element) {
        if (!element || !element.isConnected) return false;
        const style = window.getComputedStyle(element);
        return style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            element.getClientRects().length > 0;
    }

    function readTable(table) {
        const headerCells = [...table.querySelectorAll('thead th')];
        let headers = headerCells
            .map(cell => cell.innerText.trim()).filter(Boolean);

        if (!headers.length) {
            const firstRow = table.querySelector('tr');
            if (firstRow) {
                headers = [...firstRow.querySelectorAll('th')]
                    .map(cell => cell.innerText.trim()).filter(Boolean);
            }
        }

        const bodyRows = [...table.querySelectorAll('tbody tr')];
        const sourceRows = bodyRows.length
            ? bodyRows
            : [...table.querySelectorAll('tr')].slice(headers.length ? 1 : 0);

        const dataRows = sourceRows.filter(row => {
            const cells = [...row.querySelectorAll('td')];
            const text = row.innerText.trim();
            if (!cells.length || !text) return false;
            if (/no data available|no matching records|no records found/i.test(text)) {
                return false;
            }
            return true;
        });

        return {
            id:table.id || '(no table ID)',
            classes:String(table.className || '').slice(0,120),
            headers:headers.slice(0,30),
            rows:dataRows.length,
            visible:isVisible(table)
        };
    }

    function describeElementPath(el) {
        if (!el || !el.tagName) return '';
        const parts = [];
        let node = el;
        while (node && node.nodeType === 1 && parts.length < 5 && node !== document.body) {
            let part = node.tagName.toLowerCase();
            if (node.id) { part += '#' + node.id; parts.unshift(part); break; }
            if (node.classList && node.classList.length) part += '.' + [...node.classList].slice(0,2).join('.');
            const parent = node.parentElement;
            if (parent) {
                const siblings = [...parent.children].filter(x => x.tagName === node.tagName);
                if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node)+1) + ')';
            }
            parts.unshift(part);
            node = parent;
        }
        return parts.join(' > ');
    }

    function captureVisibleDatePanel() {
        const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
        const clean = value => String(value || '').replace(/\s+/g,' ').trim().slice(0,180);
        const outsidePanel = el => !el.closest('#pa-bizom-control-centre');
        const popupRoots = [...document.querySelectorAll('.daterangepicker,.datepicker,.ui-datepicker,[class*="daterange"],[class*="datepicker"]')]
            .filter(el => visible(el) && outsidePanel(el));
        const inDatePopup = el => !!el.closest('.daterangepicker,.datepicker,.ui-datepicker,[class*="daterange"],[class*="datepicker"]');
        const describeInput = el => {
            const label = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null;
            return {
                tag:el.tagName.toLowerCase(), type:clean(el.type), id:clean(el.id),
                name:clean(el.name), placeholder:clean(el.getAttribute('placeholder')),
                ariaLabel:clean(el.getAttribute('aria-label')), value:clean(el.value),
                className:clean(typeof el.className === 'string' ? el.className : ''),
                label:clean(label && (label.innerText || label.textContent)),
                path:describeElementPath(el)
            };
        };
        const candidates = [...document.querySelectorAll('input,textarea,[contenteditable="true"]')]
            .filter(el => visible(el) && outsidePanel(el)).map(describeInput);
        // Include every input physically inside the visible date-range popup, even if
        // Bizom gives it generic names such as daterangepicker_start/end.
        const popupInputs = [...document.querySelectorAll('.daterangepicker input,.datepicker input,.ui-datepicker input,[class*="daterange"] input,[class*="datepicker"] input')]
            .filter(el => visible(el) && outsidePanel(el)).map(describeInput);
        // Bizom may keep the actual range values on the launcher element and
        // expose the calendar only as a popup of buttons/table cells. Inspect
        // the visible Date Range launcher and any attached daterangepicker
        // instance without changing dates or invoking its methods.
        const dateRangeLabels = [...document.querySelectorAll('label,.control-label,.form-label,strong,b,span,div')]
            .filter(el => visible(el) && outsidePanel(el))
            .filter(el => clean(el.innerText || el.textContent).toLowerCase() === 'date range');
        const launcherSet = new Set();
        for (const label of dateRangeLabels) {
            const container = label.closest('.form-group,.form-field,.col,.row,td,section') || label.parentElement;
            if (!container) continue;
            for (const control of container.querySelectorAll('input,button,a,[role="button"],.form-control,.dropdown-toggle')) {
                if (visible(control) && outsidePanel(control)) launcherSet.add(control);
            }
        }
        for (const control of document.querySelectorAll('input,button,a,[role="button"],.form-control,.dropdown-toggle')) {
            if (!visible(control) || !outsidePanel(control)) continue;
            const value = clean(control.value || control.innerText || control.textContent);
            if (/\d{1,2}[-\/]\d{1,2}[-\/]\d{4}.*\d{1,2}[-\/]\d{1,2}[-\/]\d{4}/.test(value)) launcherSet.add(control);
        }
        const jq = window.jQuery;
        const launcherDetails = [...launcherSet].slice(0,20).map(el => {
            let picker = null;
            try { picker = jq && jq(el).data('daterangepicker'); } catch (_) {}
            const fmt = value => {
                try { return value && typeof value.format === 'function' ? value.format('YYYY-MM-DD HH:mm:ss') : clean(value); }
                catch (_) { return clean(value); }
            };
            return {
                element:describeInput(el),
                text:clean(el.value || el.innerText || el.textContent),
                hasDateRangePicker:!!picker,
                picker:picker ? {
                    startDate:fmt(picker.startDate), endDate:fmt(picker.endDate),
                    minDate:fmt(picker.minDate), maxDate:fmt(picker.maxDate),
                    autoUpdateInput:picker.autoUpdateInput,
                    singleDatePicker:picker.singleDatePicker,
                    parentEl:clean(picker.parentEl && (picker.parentEl[0] || picker.parentEl).tagName),
                    containerClass:clean(picker.container && (picker.container[0] || picker.container).className),
                    elementValue:clean(picker.element && (picker.element[0] || picker.element).value)
                } : null
            };
        });
        const allPickerInstances = [];
        if (jq && jq.fn && typeof jq.fn.data === 'function') {
            for (const el of [...document.querySelectorAll('input,button,a,[role="button"],.form-control,.dropdown-toggle')]) {
                if (!outsidePanel(el)) continue;
                let picker = null;
                try { picker = jq(el).data('daterangepicker'); } catch (_) {}
                if (!picker) continue;
                const fmt = value => { try { return value && value.format ? value.format('YYYY-MM-DD HH:mm:ss') : clean(value); } catch (_) { return clean(value); } };
                allPickerInstances.push({element:describeInput(el),visible:visible(el),startDate:fmt(picker.startDate),endDate:fmt(picker.endDate),containerClass:clean(picker.container && (picker.container[0] || picker.container).className)});
                if (allPickerInstances.length >= 10) break;
            }
        }
        const buttons = [...document.querySelectorAll('button,a,input[type="button"],input[type="submit"],[role="button"]')]
            .filter(el => visible(el) && outsidePanel(el))
            .map(el => ({
                text:clean(el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.title),
                id:clean(el.id), type:clean(el.type), className:clean(typeof el.className === 'string' ? el.className : ''),
                disabled:!!el.disabled || el.getAttribute('aria-disabled') === 'true',
                path:describeElementPath(el)
            }));
        const dateInputs = candidates.filter(x => /date|start|end|from|to|range|calendar/i.test([x.type,x.id,x.name,x.placeholder,x.ariaLabel,x.label,x.className,x.path].join(' ')));
        const calendarButtons = buttons.filter(x => /apply|cancel|today|yesterday|custom\s*range|last\s*7\s*days|last\s*30\s*days|this\s*month|last\s*month|update/i.test([x.text,x.id,x.className].join(' ')));
        const visibleCalendar = popupRoots.map(el => ({
            tag:el.tagName.toLowerCase(), id:clean(el.id), className:clean(typeof el.className === 'string' ? el.className : ''),
            text:clean(el.innerText || el.textContent), path:describeElementPath(el),
            inputCount:el.querySelectorAll('input').length,
            inputDetails:[...el.querySelectorAll('input')].slice(0,12).map(describeInput)
        })).slice(0,20);
        // Read-only deep inspection of the visible calendar DOM. Bizom's picker
        // has no input fields, so inspect its tables, day cells, attributes,
        // jQuery data keys, and registered event names without invoking handlers.
        const calendarDomDetails = popupRoots.slice(0,5).map(root => ({
            rootClass:clean(root.className), rootPath:describeElementPath(root),
            descendants:[...root.querySelectorAll('*')].slice(0,140).map(el => {
                const attrs = {};
                for (const attr of [...el.attributes || []]) {
                    if (/^(id|class|role|title|aria-|data-|name|type|href|value)/i.test(attr.name)) attrs[attr.name] = clean(attr.value);
                }
                let dataKeys = [], eventNames = [];
                try {
                    if (jq && typeof jq === 'function') {
                        const data = jq(el).data();
                        if (data && typeof data === 'object') dataKeys = Object.keys(data).slice(0,20);
                        if (jq._data) {
                            const events = jq._data(el,'events') || {};
                            eventNames = Object.keys(events).slice(0,20);
                        }
                    }
                } catch (_) {}
                return {tag:el.tagName.toLowerCase(),attrs,text:clean(el.innerText || el.textContent).slice(0,90),dataKeys,eventNames,path:describeElementPath(el)};
            })
        }));
        const nearbyDateControls = [...document.querySelectorAll('input,button,a,select,[role="button"],.form-control,.dropdown-toggle')]
            .filter(el => visible(el) && outsidePanel(el))
            .filter(el => /date|range|calendar/i.test([el.id,el.name,el.className,el.getAttribute('aria-label'),el.title,el.value,el.innerText,el.textContent].join(' ')))
            .slice(0,40).map(el => ({element:describeInput(el),text:clean(el.innerText || el.textContent || el.value)}));
        const hasCalendarChoice = buttons.some(x => /^(today|yesterday|last\s*7\s*days|last\s*30\s*days|this\s*month|last\s*month|custom\s*range)$/i.test(x.text));
        const hasApply = calendarButtons.some(x => /^apply$/i.test(x.text));
        const hasDateInput = dateInputs.length > 0 || popupInputs.length > 0;
        const hasCalendarWidget = popupRoots.length > 0;
        if (!(hasDateInput || hasApply || hasCalendarChoice || hasCalendarWidget)) return null;
        return {
            capturedAt:nowText(), pathname:location.pathname,
            dateInputs:dateInputs.slice(0,20), popupInputs:popupInputs.slice(0,20),
            dateRangeLaunchers:launcherDetails, attachedDateRangePickerInstances:allPickerInstances,
            calendarButtons:calendarButtons.slice(0,30), calendarElements:visibleCalendar,
            calendarDomDetails, nearbyDateControls,
            visibleInputCount:candidates.length,
            note:'Read-only inspection of the opened Bizom date popup, its Date Range launcher, and any attached date-range picker instance. No dates were changed, no controls were clicked, and no transaction action was performed.'
        };
    }

    function stopDatePanelCapture() {
        if (datePanelObserver) datePanelObserver.disconnect();
        datePanelObserver = null;
        if (datePanelCaptureTimer) clearTimeout(datePanelCaptureTimer);
        datePanelCaptureTimer = null;
        if (datePanelInteractionHandler) {
            document.removeEventListener('click', datePanelInteractionHandler, true);
            document.removeEventListener('pointerdown', datePanelInteractionHandler, true);
        }
        datePanelInteractionHandler = null;
    }

    function describeDatePanelOpeningInteraction(event) {
        const target = event && event.target && event.target.nodeType === 1 ? event.target : event && event.target && event.target.parentElement;
        if (!target || target.closest('#pa-bizom-control-centre')) return;
        // Ignore taps inside the already-open calendar; preserve the control that opened it.
        if (target.closest('.daterangepicker,.datepicker,.ui-datepicker')) return;
        const clean = value => String(value || '').replace(/\s+/g,' ').trim().slice(0,160);
        const jq = window.jQuery;
        const ancestors = [];
        let node = target;
        for (let depth=0; node && depth<7 && node!==document.body; depth++,node=node.parentElement) {
            const attrs = {};
            for (const attr of [...node.attributes || []]) {
                if (/^(id|class|role|title|aria-|data-|name|type|href|value)/i.test(attr.name)) attrs[attr.name] = clean(attr.value);
            }
            let dataKeys = [], hasPicker = false, pickerSummary = null;
            try {
                if (jq) {
                    const data = jq(node).data() || {};
                    dataKeys = Object.keys(data).slice(0,20);
                    const picker = jq(node).data('daterangepicker');
                    hasPicker = !!picker;
                    if (picker) {
                        const fmt = value => value && typeof value.format === 'function' ? value.format('YYYY-MM-DD HH:mm:ss') : clean(value);
                        pickerSummary = {startDate:fmt(picker.startDate),endDate:fmt(picker.endDate),containerClass:clean(picker.container && (picker.container[0] || picker.container).className)};
                    }
                }
            } catch (_) {}
            ancestors.push({tag:node.tagName.toLowerCase(),attrs,text:clean(node.innerText || node.textContent || node.value),path:describeElementPath(node),dataKeys,hasPicker,picker:pickerSummary});
        }
        datePanelLastInteraction = {eventType:event.type, targetTag:target.tagName.toLowerCase(), targetText:clean(target.innerText || target.textContent || target.value), targetPath:describeElementPath(target), ancestors};
    }

    function armDatePanelCapture() {
        stopDatePanelCapture();
        datePanelLastInteraction = null;
        const durationMs = 20000;
        datePanelCapture = {status:'CAPTURE ACTIVE — 20 seconds. Open Bizom Date Range now; do not tap the dashboard again.'};
        datePanelInteractionHandler = describeDatePanelOpeningInteraction;
        document.addEventListener('pointerdown', datePanelInteractionHandler, true);
        document.addEventListener('click', datePanelInteractionHandler, true);
        render();
        const attempt = () => {
            if (!datePanelCapture || !/^CAPTURE ACTIVE/.test(datePanelCapture.status)) return;
            const result = captureVisibleDatePanel();
            if (result) {
                datePanelCapture = {status:'CAPTURE COMPLETE — Bizom date-panel controls detected.', ...result, openingInteraction:datePanelLastInteraction};
                stopDatePanelCapture();
                render();
            }
        };
        datePanelObserver = new MutationObserver(() => attempt());
        datePanelObserver.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','aria-hidden','aria-expanded','hidden']});
        // Deliberately do not take an immediate snapshot: wait for the user to open the Bizom calendar.
        datePanelCaptureTimer = setTimeout(() => {
            if (datePanelCapture && /^CAPTURE ACTIVE/.test(datePanelCapture.status)) {
                datePanelCapture = {status:'CAPTURE ENDED — 20 seconds elapsed, but no date-panel controls were detected. No action was taken.'};
                stopDatePanelCapture();
                render();
            }
        },durationMs);
    }

    function inspectBizomControls() {
        const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
        const clean = value => String(value || '').replace(/\s+/g,' ').trim().slice(0,100);
        const outsidePanel = el => !el.closest('#pa-bizom-control-centre');
        const table = document.getElementById('orderwithdatetable');
        const checkboxes = table ? [...table.querySelectorAll('input[type=checkbox]')] : [];
        const headerCheckbox = table ? table.querySelector('thead input[type=checkbox]') : null;
        const headerCells = table ? [...table.querySelectorAll('thead tr:last-child th')] : [];
        const stateHeaderIndex = headerCells.findIndex(th => /^order\s*state$/i.test(clean(th.innerText || th.textContent)));
        const stateCounts = {};
        const rowStateChecks = table ? [...table.querySelectorAll('tbody tr')].filter(row => row.querySelectorAll('td').length).map((row, index) => {
            const cells = [...row.querySelectorAll('td')];
            let stateCellIndex = stateHeaderIndex;
            if (stateCellIndex < 0 || stateCellIndex >= cells.length) {
                stateCellIndex = cells.findIndex(cell => /^(placed|accepted|fulfilled|partially fulfilled|partial fulfilled|rejected|pending from erp|pendingfromerp)$/i.test(clean(cell.innerText || cell.textContent)));
            }
            const status = stateCellIndex >= 0 ? clean(cells[stateCellIndex].innerText || cells[stateCellIndex].textContent) : 'STATUS CELL NOT IDENTIFIED';
            const rowCheckboxes = [...row.querySelectorAll('input[type=checkbox]')].filter(visible);
            const normalizedStatus = status.toLowerCase() === 'partial fulfilled' ? 'Partially Fulfilled' : status.toLowerCase() === 'pendingfromerp' ? 'Pending From ERP' : status;
            stateCounts[normalizedStatus] = (stateCounts[normalizedStatus] || 0) + 1;
            return {row:index+1, status, checkboxCount:rowCheckboxes.length, checkboxChecked:rowCheckboxes.some(box=>box.checked)};
        }) : [];
        const selects = [...document.querySelectorAll('select')].filter(el => visible(el) && outsidePanel(el));
        const buttons = [...document.querySelectorAll('button,a,input[type=button],input[type=submit],[role=button]')]
            .filter(el => visible(el) && outsidePanel(el))
            .map(el => ({
                text:clean(el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.title),
                tag:el.tagName.toLowerCase(),
                type:clean(el.getAttribute('type')),
                disabled:!!el.disabled || el.getAttribute('aria-disabled') === 'true',
                className:clean(typeof el.className === 'string' ? el.className : ''),
                id:clean(el.id)
            })).filter(item => item.text || item.id).slice(0,45);
        const selectInfo = selects.map(el => ({
            id:clean(el.id), name:clean(el.name), value:clean(el.value),
            options:[...el.options].slice(0,15).map(o => ({value:clean(o.value),text:clean(o.text),selected:o.selected}))
        })).slice(0,12);
        const pagination = document.querySelector('.dataTables_paginate');
        const info = document.querySelector('#orderwithdatetable_info, .dataTables_info');
        return {
            orderTableFound:!!table,
            headerCheckboxFound:!!headerCheckbox,
            headerCheckboxChecked:headerCheckbox ? !!headerCheckbox.checked : null,
            tableCheckboxCount:checkboxes.length,
            checkedTableCheckboxes:checkboxes.filter(x=>x.checked).length,
            visibleRowCheckboxCount:table ? [...table.querySelectorAll('tbody input[type=checkbox]')].filter(visible).length : 0,
            stateHeaderFound:stateHeaderIndex >= 0,
            orderStateCounts:stateCounts,
            rowStateChecks:rowStateChecks,
            selects:selectInfo,
            buttons,
            paginationText:pagination ? clean(pagination.innerText || pagination.textContent) : '',
            paginationButtons:pagination ? [...pagination.querySelectorAll('a,button')].filter(visible).map(el=>({text:clean(el.innerText||el.textContent),className:clean(el.className),disabled:!!el.disabled||el.getAttribute('aria-disabled')==='true'})).slice(0,15) : [],
            tableInfo:info ? clean(info.innerText || info.textContent) : ''
        };
    }

    function inspectCurrentPage() {
        const pathname = location.pathname.toLowerCase();
        const knownTables = [
            {id:'usertable',label:'Representative directory',expected:/\/users\//},
            {id:'orderwithdatetable',label:'Secondary orders',expected:/\/orders\//},
            {id:'inventorytable',label:'Warehouse inventory',expected:/\/inventories\//},
            {id:'inventoryaudittable',label:'Inventory audit',expected:/\/inventories\//},
            {id:'grntable',label:'Goods received notes',expected:/\/grns\//}
        ];

        const found = [];
        const checked = new Set();

        knownTables.forEach(item => {
            const table = document.getElementById(item.id);
            if (table && !checked.has(table)) {
                checked.add(table);
                found.push({
                    label:item.label,
                    expectedPage:item.expected.test(pathname),
                    ...readTable(table)
                });
            }
        });

        document.querySelectorAll('table').forEach(table => {
            if (table.closest('#pa-bizom-control-centre') || checked.has(table)) return;
            checked.add(table);
            const info = readTable(table);
            if (info.headers.length || info.rows > 0) {
                found.push({
                    label:'Other Bizom table',
                    expectedPage:false,
                    ...info
                });
            }
        });

        let pageType = 'Other Bizom page';
        if (/\/users\//.test(pathname)) pageType = 'Users page';
        else if (/\/orders\//.test(pathname)) pageType = 'Orders page';
        else if (/\/inventories\//.test(pathname)) pageType = 'Inventory page';
        else if (/\/grns\//.test(pathname)) pageType = 'GRN page';

        return {
            timestamp:nowText(),
            pageType,
            pathname:location.pathname,
            title:document.title,
            tables:found,
            controls: /\/orders\//.test(pathname) ? inspectBizomControls() : null
        };
    }

    async function runPageInspection() {
        let pageLengthMessage = 'Page size was not changed.';
        if (/\/orders\//i.test(location.pathname)) {
            const table = document.getElementById('orderwithdatetable');
            const lengthSelect = document.querySelector('#orderwithdatetable_length select, select[name="orderwithdatetable_length"]');
            const readActualTable = () => {
                const info = document.querySelector('#orderwithdatetable_info, .dataTables_info');
                const infoText = info ? String(info.innerText || info.textContent || '').replace(/\s+/g,' ').trim() : '';
                const bodyRows = table ? [...table.querySelectorAll('tbody tr')].filter(row =>
                    row.querySelectorAll('td').length && !/no data available|no matching records|no records found/i.test(row.innerText || '')
                ) : [];
                const match = infoText.match(/Showing\s+(\d+)\s+to\s+(\d+)\s+of\s+(\d+)/i);
                return {
                    infoText,
                    visibleRows:bodyRows.length,
                    shownTo:match ? Number(match[2]) : null,
                    total:match ? Number(match[3]) : null
                };
            };

            if (!lengthSelect || !table) {
                pageLengthMessage = !lengthSelect
                    ? 'The order page-size dropdown was not found. No transaction action was taken.'
                    : 'The order table was not found. No transaction action was taken.';
            } else if (![...lengthSelect.options].some(option => option.value === '100')) {
                pageLengthMessage = 'The 100-rows option was not available. No transaction action was taken.';
            } else {
                // Set the visible control, then use DataTables' own API where available.
                // Merely changing the select value is not proof that the table was redrawn.
                lengthSelect.value = '100';
                let usedDataTablesApi = false;
                try {
                    const jq = window.jQuery;
                    if (jq && jq.fn && jq.fn.dataTable && jq.fn.dataTable.isDataTable(table)) {
                        jq(table).DataTable().page.len(100).draw(false);
                        usedDataTablesApi = true;
                    }
                } catch (error) {
                    console.warn('Powers Assets: DataTables page-length API was unavailable; trying the select change event.', error);
                }
                if (!usedDataTablesApi) {
                    try {
                        if (window.jQuery) window.jQuery(lengthSelect).trigger('change');
                        else lengthSelect.dispatchEvent(new Event('change', {bubbles:true}));
                    } catch (error) {
                        lengthSelect.dispatchEvent(new Event('change', {bubbles:true}));
                    }
                }

                const started = Date.now();
                let actual = readActualTable();
                let stableSignature = '';
                let stablePasses = 0;
                while (Date.now() - started < 12000) {
                    await new Promise(resolve => setTimeout(resolve, 300));
                    actual = readActualTable();
                    const signature = actual.infoText + '|' + actual.visibleRows + '|' + lengthSelect.value;
                    if (signature === stableSignature) stablePasses++;
                    else stablePasses = 0;
                    stableSignature = signature;
                    const expectedRows = actual.total === null ? null : Math.min(100, actual.total);
                    if (lengthSelect.value === '100' && expectedRows !== null && actual.visibleRows === expectedRows && actual.shownTo === actual.total && stablePasses >= 2) break;
                }
                actual = readActualTable();
                const expectedRows = actual.total === null ? null : Math.min(100, actual.total);
                const reallyApplied = lengthSelect.value === '100' && expectedRows !== null && actual.visibleRows === expectedRows && actual.shownTo === actual.total;
                pageLengthMessage = reallyApplied
                    ? 'Confirmed: 100 rows per page is active. ' + actual.infoText + ' (' + actual.visibleRows + ' visible rows).'
                    : 'NOT CONFIRMED: dropdown value is ' + lengthSelect.value + ', but the table shows ' + (actual.infoText || 'no usable table summary') + ' with ' + actual.visibleRows + ' visible rows. No transaction action was taken.';
            }
        }
        pageInspection = inspectCurrentPage();
        if (pageInspection.controls) pageInspection.controls.pageLengthMessage = pageLengthMessage;
        render();
    }

    function pageInspectionCard() {
        if (!pageInspection) {
            return `<div class="pa-card">
              <b>Rendered page inspection</b>
              <p class="pa-small">No inspection has been run yet. Open a Bizom page and press the inspection button.</p>
            </div>`;
        }

        const p = pageInspection;
        let html = `<div class="pa-card">
          <b>Page inspection result</b>
          <div class="pa-good">Inspection completed</div>
          <p class="pa-small">
            Page: ${escapeHTML(p.pageType)}<br>
            Path: ${escapeHTML(p.pathname)}<br>
            Time: ${escapeHTML(p.timestamp)}
          </p>
          <p>Tables detected: ${p.tables.length}</p>
        </div>`;

        if (!p.tables.length) {
            html += `<div class="pa-card">
              <div class="pa-warn">No matching rendered tables detected.</div>
              <p class="pa-small">Check that Bizom has finished loading.</p>
            </div>`;
        }

        p.tables.forEach(table => {
            html += `<div class="pa-card">
              <b>${escapeHTML(table.label)}</b>
              <div class="pa-small">Table ID: ${escapeHTML(table.id)}</div>
              <div class="${table.rows > 0?'pa-good':'pa-warn'}">Data rows detected: ${table.rows}</div>
              <div class="pa-small">Table visible: ${table.visible?'Yes':'No'}</div>
              <p class="pa-small">Column headings:</p>
              ${
                table.headers.length
                ? table.headers.map((h,i) => `<div class="pa-small">${i+1}. ${escapeHTML(h)}</div>`).join('')
                : '<div class="pa-small">No column headings detected.</div>'
              }
            </div>`;
        });

        if (p.controls) {
            const c = p.controls;
            html += `<div class="pa-card"><b>Order controls (structure only)</b>
              ${c.pageLengthMessage ? `<div class="pa-good">${escapeHTML(c.pageLengthMessage)}</div>` : ''}
              <div class="pa-small">Order table: ${c.orderTableFound?'found':'not found'} | Header checkbox: ${c.headerCheckboxFound?'found':'not found'} | Checked: ${c.headerCheckboxChecked===null?'n/a':c.headerCheckboxChecked?'yes':'no'}</div>
              <div class="pa-small">Table checkboxes: ${c.tableCheckboxCount} | Checked: ${c.checkedTableCheckboxes} | Visible row checkboxes: ${c.visibleRowCheckboxCount}</div>
              <div class="pa-small">Table info: ${escapeHTML(c.tableInfo || 'not detected')}</div>
              <p class="pa-small"><b>Order State summary</b> — status column: ${c.stateHeaderFound?'identified':'not identified'}</p>
              ${Object.keys(c.orderStateCounts).length ? Object.entries(c.orderStateCounts).map(([state,count])=>`<div class="pa-small">${escapeHTML(state)}: ${count}</div>`).join('') : '<div class="pa-small">No order states could be read.</div>'}
              <p class="pa-small"><b>Row-to-checkbox check</b></p>
              ${c.rowStateChecks.map(x=>`<div class="pa-small">Row ${x.row}: ${escapeHTML(x.status)} | visible row checkboxes: ${x.checkboxCount} | checked: ${x.checkboxChecked?'yes':'no'}</div>`).join('') || '<div class="pa-small">No visible order rows found.</div>'}
              <p class="pa-small"><b>Dropdowns</b></p>
              ${c.selects.map(x=>`<div class="pa-small">${escapeHTML(x.id||x.name||'(unnamed)')}: ${escapeHTML(x.value)} — ${x.options.map(o=>escapeHTML(o.text)+' ['+escapeHTML(o.value)+']').join(', ')}</div>`).join('') || '<div class="pa-small">No visible dropdowns found.</div>'}
              <p class="pa-small"><b>Visible action controls</b></p>
              ${c.buttons.map(x=>`<div class="pa-small">${escapeHTML(x.tag)} “${escapeHTML(x.text||x.id)}” | disabled: ${x.disabled?'yes':'no'} | id: ${escapeHTML(x.id||'—')} | class: ${escapeHTML(x.className||'—')}</div>`).join('') || '<div class="pa-small">No visible buttons found.</div>'}
              <p class="pa-small"><b>Pagination</b>: ${escapeHTML(c.paginationText||'not detected')}</p>
              ${c.paginationButtons.map(x=>`<div class="pa-small">${escapeHTML(x.text)} | disabled: ${x.disabled?'yes':'no'} | class: ${escapeHTML(x.className)}</div>`).join('')}
            </div>`;
        }

        html += `<div class="pa-card">
          <div class="pa-good">Privacy protection active</div>
          <p class="pa-small">This inspection reports order-state labels, row numbers, checkbox counts and control structure only. It does not copy order IDs, customer details, phone numbers, addresses or transaction values. No orders are selected, accepted, rejected or fulfilled.</p>
        </div>`;

        return html;
    }

    // --------------------------------------------------
    // READ-ONLY CONNECTION DIAGNOSTICS
    // --------------------------------------------------

    function inspectHTML(html) {
        const doc = new DOMParser().parseFromString(html,'text/html');
        const tables = [...doc.querySelectorAll('table')].map(table => ({
            id:table.id || '(no table ID)',
            rows:Math.max(0,table.querySelectorAll('tr').length-1),
            headers:[...table.querySelectorAll('thead th')]
                .map(th => th.textContent.trim()).filter(Boolean).slice(0,18)
        }));
        const titles = [...doc.querySelectorAll('h1,h2,h3,title')]
            .map(el => el.textContent.trim()).filter(Boolean).slice(0,5);

        return {
            format:'HTML',
            title:doc.title || '',
            tables,
            titles,
            loginPage:/login|sign in/i.test(doc.title+' '+doc.body.innerText.slice(0,500))
        };
    }

    function inspectJSON(data) {
        const arrays = [];
        const keys = new Set();
        const seen = new Set();

        function walk(value,path,depth) {
            if (!value || typeof value !== 'object' || depth > 5 || seen.has(value)) return;
            seen.add(value);

            if (Array.isArray(value)) {
                arrays.push({
                    path:path || '(root)',
                    count:value.length,
                    sampleKeys:value[0] && typeof value[0] === 'object'
                        ? Object.keys(value[0]).slice(0,20) : []
                });
                if (value[0] && typeof value[0] === 'object') {
                    Object.keys(value[0]).forEach(k => keys.add(k));
                }
                return;
            }

            Object.keys(value).forEach(key => {
                keys.add(key);
                walk(value[key],path ? path+'.'+key : key,depth+1);
            });
        }

        walk(data,'',0);
        return {
            format:'JSON',
            arrays:arrays.slice(0,12),
            keys:[...keys].slice(0,35)
        };
    }

    async function probe(name,url) {
        const began = Date.now();

        try {
            const response = await fetch(url,{
                method:'GET',
                credentials:'same-origin',
                cache:'no-store',
                headers:{'Accept':'application/json, text/html, */*'}
            });

            const text = await response.text();
            let structure;

            try {
                structure = inspectJSON(JSON.parse(text));
            } catch (_) {
                structure = inspectHTML(text);
            }

            return {
                name,url,
                ok:response.ok,
                status:response.status,
                duration:Date.now()-began,
                bytes:text.length,
                structure,
                error:structure.loginPage ? 'Response appears to be a login page.' : ''
            };
        } catch (error) {
            return {
                name,url,ok:false,status:0,
                duration:Date.now()-began,
                bytes:0,structure:null,
                error:String(error.message || error)
            };
        }
    }

    function getEndpoints() {
        const from = bizomDate(start);
        const to = bizomDate(end);

        return [
            {
                key:'inventory',
                name:'Warehouse inventory',
                url:'/inventories/getwarehouseinventories/'+WAREHOUSE_ID+
                    '?invStatus=0,1&batchStatus=0,1&skuStatus=1&showNonzeroStock=0'
            },
            {key:'reps',name:'Representative directory',url:'/users/ajaxuserindex'},
            {key:'orders',name:'Secondary order date range',url:'/orders/indexwithdate/'+from+'/'+to+'/0'}
        ];
    }

    async function runDiagnostics() {
        if (busy) return;
        if (!start || !end || start > end) {
            alert('Please select a valid transaction date range first.');
            return;
        }

        busy = true;
        results = {};
        render();

        for (const endpoint of getEndpoints()) {
            results[endpoint.key] = {name:endpoint.name,pending:true};
            render();
            results[endpoint.key] = await probe(endpoint.name,endpoint.url);
            render();
        }

        busy = false;
        render();
        persist();
    }

    function resultCard(key) {
        const r = results[key];

        if (!r) return `<div class="pa-card"><b>${escapeHTML(key)}</b><p class="pa-small">Not tested yet.</p></div>`;
        if (r.pending) return `<div class="pa-card"><b>${escapeHTML(key)}</b><p class="pa-warn">Request in progress…</p></div>`;

        const s = r.structure || {};
        let detail = '';

        if (s.format === 'JSON') {
            detail += `<p>JSON response detected.</p><p>Data arrays: ${s.arrays.length}</p>`;
            detail += s.arrays.map(a => `<div class="pa-small">${escapeHTML(a.path)}: ${a.count} records</div>`).join('');
            if (s.keys.length) detail += `<p class="pa-small">Fields: ${escapeHTML(s.keys.join(', '))}</p>`;
        } else if (s.format === 'HTML') {
            detail += `<p>HTML response detected.</p><p>Tables found: ${s.tables.length}</p>`;
            detail += s.tables.map(t => `<div class="pa-small">${escapeHTML(t.id)}: ${t.rows} data rows</div>`).join('');
            if (s.titles.length) detail += `<p class="pa-small">${escapeHTML(s.titles.join(' / '))}</p>`;
        }

        return `<div class="pa-card">
          <b>${escapeHTML(r.name)}</b>
          <div class="${r.ok && !r.error?'pa-good':'pa-warn'}">HTTP ${r.status || 'Unavailable'} · ${r.duration} ms</div>
          <div class="pa-small">Response size: ${r.bytes} characters</div>
          ${r.error ? `<p class="pa-error">${escapeHTML(r.error)}</p>` : ''}
          ${detail}
        </div>`;
    }

    // --------------------------------------------------
    // REP STOCK - REPRESENTATIVES AND SKU CATALOGUE
    // --------------------------------------------------

    // --------------------------------------------------
    // BIZOM INVENTORY CATALOGUE IMPORT - READ ONLY SOURCE
    // --------------------------------------------------

    // --------------------------------------------------
    // BIZOM INVENTORY CATALOGUE IMPORT - STRUCTURED DATATABLE DATA
    // Uses the same verified record-reading method as Powers Stock Planner V1.2.
    // Do not infer inventory values from visible HTML cell positions.
    // --------------------------------------------------

    function inventorySafeNumber(value) {
        if (value === null || value === undefined || value === '') return null;
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        const cleaned = String(value).replace(/,/g, '').replace(/[₦\s]/g, '');
        const number = Number(cleaned);
        return Number.isFinite(number) ? number : null;
    }

    function inventoryDecodeText(value) {
        if (value === null || value === undefined) return '';
        const str = String(value);
        try {
            const area = document.createElement('textarea');
            area.innerHTML = str;
            return area.value.trim();
        } catch (_) {
            return str.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#039;/g,"'").trim();
        }
    }

    function inventoryParseCaseUnit(value, unitsPerCase) {
        const raw = value === null || value === undefined ? '' : String(value).trim();
        const upc = inventorySafeNumber(unitsPerCase);
        if (raw === '' || raw === '0' || raw === '0,0' || raw === '0, 0') {
            return {raw:value ?? null,cases:0,units:0,totalUnits:upc !== null ? 0 : null,parsed:true};
        }
        const match = raw.match(/^(-?\d[\d,]*(?:\.\d+)?)\s*,\s*(-?\d[\d,]*(?:\.\d+)?)$/);
        if (match) {
            const cases = Number(match[1].replace(/,/g,''));
            const units = Number(match[2].replace(/,/g,''));
            if (Number.isFinite(cases) && Number.isFinite(units) && cases >= 0 && units >= 0) {
                return {raw:value,cases,units,totalUnits:upc !== null ? cases*upc+units : null,parsed:true};
            }
        }
        const numeric = inventorySafeNumber(value);
        if (numeric === 0) return {raw:value,cases:0,units:0,totalUnits:upc !== null ? 0 : null,parsed:true};
        return {raw:value,cases:null,units:null,totalUnits:null,parsed:false};
    }

    function normaliseBizomInventoryRecord(record) {
        const r = record || {};
        const upc = inventorySafeNumber(r.unitspercase);
        const saleable = inventoryParseCaseUnit(r.sellable, upc);
        const nonSaleable = inventoryParseCaseUnit(r.nonsellable, upc);
        const inTransit = inventoryParseCaseUnit(r.transit, upc);
        const total = inventoryParseCaseUnit(r.total_quantity, upc);
        const name = inventoryDecodeText(r.skunit_name ?? r.sku_name ?? r.description ?? '');
        const code = inventoryDecodeText(r.skucode ?? r.sku_code ?? '');
        const skuId = r.skunit_id ?? r.sku_id ?? null;
        if ((!name && !code) || !saleable.parsed) return null;
        return {
            bizomSkuId: skuId === null ? '' : String(skuId),
            name: name || code,
            code,
            unitsPerCase: upc,
            saleableCases: saleable.cases,
            saleableUnits: saleable.units,
            saleableRaw: saleable.raw,
            nonSaleableCases: nonSaleable.cases,
            nonSaleableUnits: nonSaleable.units,
            nonSaleableRaw: nonSaleable.raw,
            inTransitCases: inTransit.cases,
            inTransitUnits: inTransit.units,
            inTransitRaw: inTransit.raw,
            totalCases: total.cases,
            totalUnits: total.units,
            totalRaw: total.raw,
            inventoryId: r.inventory_id ?? null,
            batchId: r.batch_id ?? null
        };
    }

    function getBizomInventoryDataTable(table) {
        const jq = window.jQuery;
        if (!jq || !jq.fn || !jq.fn.dataTable || !jq.fn.dataTable.isDataTable(table)) {
            throw new Error('Bizom inventory DataTables API is not ready. Nothing was imported.');
        }
        const api = jq(table).DataTable();
        if (!api || typeof api.rows !== 'function' || typeof api.page !== 'function' || typeof api.page.info !== 'function') {
            throw new Error('Could not access the structured Bizom inventory records. Nothing was imported.');
        }
        return {api, jq};
    }

    function getBizomInventoryPageRows(api) {
        const data = api.rows({page:'current'}).data();
        if (!data) return [];
        if (typeof data.toArray === 'function') return data.toArray();
        return Array.from(data);
    }

    async function waitForBizomInventoryPage(table, api, pageIndex, total, timeout=25000) {
        const began = Date.now();
        const length = Number(api.page.info().length) || 0;
        const expectedFrom = total > 0 ? pageIndex*length+1 : 0;
        const expectedTo = Math.min((pageIndex+1)*length,total);
        let previous = '';
        let stable = 0;
        while (Date.now()-began < timeout) {
            await new Promise(resolve => setTimeout(resolve,180));
            const info = api.page.info();
            const line = document.querySelector('#inventorytable_info, #inventorytable_wrapper .dataTables_info');
            const lineText = line ? (line.innerText || line.textContent || '').replace(/\s+/g,' ').trim() : '';
            const rows = getBizomInventoryPageRows(api);
            const rowSignature = rows.map(row => JSON.stringify(row)).join('||');
            const processing = document.querySelector('#inventorytable_processing, #inventorytable_wrapper .dataTables_processing');
            const processingVisible = !!(processing && (processing.offsetWidth || processing.offsetHeight || processing.getClientRects().length) && getComputedStyle(processing).display !== 'none');
            const expectedRows = Math.max(0,expectedTo-expectedFrom+1);
            const pageCorrect = Number(info.page)===pageIndex && Number(info.length)===length;
            const countCorrect = rows.length===expectedRows;
            const signature = String(info.page)+'|'+lineText+'|'+rowSignature;
            if (pageCorrect && countCorrect && !processingVisible && signature===previous) stable++;
            else stable=0;
            previous=signature;
            if (pageCorrect && countCorrect && !processingVisible && stable>=2) return rows;
        }
        throw new Error('Timed out waiting for Bizom inventory page '+(pageIndex+1)+' to settle. Nothing from this scan was imported.');
    }

    function reconcileBizomSaleableStockToWarehouse() {
        if (!featureIsEnabled('inventory') || !featureIsEnabled('repStock')) { alert('Activate both Inventory and Rep Stock in Settings before reconciliation.'); return; }
        const candidates = [];
        const skipped = {missingSnapshot:0,unknownPack:0,existingOpening:0,hasMovements:0,invalidQuantity:0};
        for (const sku of repStock.skus) {
            if (sku.bizomSaleableCases===undefined || sku.bizomSaleableCases===null ||
                sku.bizomSaleableUnits===undefined || sku.bizomSaleableUnits===null) {
                skipped.missingSnapshot++; continue;
            }
            const upc = numberValue(sku.bizomUnitsPerCase) || numberValue(sku.unitsPerCase);
            if (!Number.isInteger(upc) || upc<=0) { skipped.unknownPack++; continue; }
            const cases = Number(sku.bizomSaleableCases);
            const loose = Number(sku.bizomSaleableUnits);
            if (!Number.isFinite(cases) || !Number.isFinite(loose) || cases<0 || loose<0 ||
                !Number.isInteger(cases) || !Number.isInteger(loose) || loose>=upc) {
                skipped.invalidQuantity++; continue;
            }
            const movements = repStock.movements.filter(m => m.skuId===sku.id);
            const opening = numberValue(sku.openingWarehouseUnits);
            const previouslyReconciled = sku.bizomOpeningReconciled===true;
            if (movements.length) { skipped.hasMovements++; continue; }
            if (opening>0 && !previouslyReconciled) { skipped.existingOpening++; continue; }
            candidates.push({sku,upc,units:cases*upc+loose,cases,loose});
        }
        if (!candidates.length) {
            alert('No products are currently safe to reconcile. Products with unknown pack sizes, existing manual opening stock, or stock movements were left untouched.');
            return;
        }
        const preview = candidates.slice(0,8).map(x => x.sku.name+': '+x.cases+' cases + '+x.loose+' units = '+x.units+' individual units').join('\n');
        const more = candidates.length>8 ? '\n…and '+(candidates.length-8)+' more products.' : '';
        const skippedTotal = Object.values(skipped).reduce((a,b)=>a+b,0);
        const ok = confirm(
            'CONTROLLED BIZOM STOCK RECONCILIATION\n\n'+candidates.length+' product(s) will receive a warehouse opening balance from the latest Bizom SALEABLE stock snapshot.\n\n'+preview+more+'\n\n'+
            'No representative movements will be created. Products with existing movements or manual opening balances will not be overwritten. Re-running this action will refresh only previously reconciled products that still have no movements.\n\n'+
            skippedTotal+' product(s) will be skipped for safety. Continue?'
        );
        if (!ok) return;
        const now = new Date().toISOString();
        for (const item of candidates) {
            item.sku.unitsPerCase=item.upc;
            item.sku.openingWarehouseUnits=item.units;
            item.sku.bizomOpeningReconciled=true;
            item.sku.bizomOpeningAppliedUnits=item.units;
            item.sku.bizomOpeningAppliedAt=now;
            item.sku.bizomOpeningSource='Bizom saleable stock snapshot (manual confirmed reconciliation)';
        }
        persist();
        alert('Reconciliation complete: '+candidates.length+' product(s) updated. '+skippedTotal+' product(s) were safely skipped. Review the warehouse balances before issuing stock.');
        render();
    }

    async function scanBizomInventoryCatalogue() {
        if (!featureIsEnabled('inventory')) { alert('Inventory is deactivated in Settings. Activate it before scanning.'); return; }
        if (inventoryScanBusy) return;
        const table = document.querySelector('#inventorytable');
        if (!/\/inventories\//i.test(location.pathname) || !table) {
            inventoryScanNotice = 'Open the Bizom Inventory page first, wait for it to load, then run Scan Bizom Inventory.';
            render(); return;
        }
        inventoryScanBusy = true;
        inventoryScanNotice = 'Connecting to Bizom structured inventory records…';
        inventoryScanProgress = '';
        render();
        let api = null;
        let originalPage = 0;
        let shouldRestore = false;
        try {
            const connected = getBizomInventoryDataTable(table);
            api = connected.api;
            const initial = api.page.info();
            const total = Number(initial.recordsDisplay || initial.recordsTotal || 0);
            const length = Number(initial.length || 0);
            const pages = Number(initial.pages || (length ? Math.ceil(total/length) : 0));
            if (!total || !length || !pages) throw new Error('Bizom did not report a valid inventory row count. Nothing was imported.');
            originalPage = Number(initial.page) || 0;
            shouldRestore = true;
            const collected = [];
            for (let page=0; page<pages; page++) {
                inventoryScanProgress = 'Reading structured records · page '+(page+1)+' of '+pages;
                inventoryScanNotice = 'Scanning Bizom inventory records…';
                render();
                if (Number(api.page.info().page)!==page) api.page(page).draw('page');
                const records = await waitForBizomInventoryPage(table,api,page,total,25000);
                if (!records.length) throw new Error('Bizom returned no structured inventory records on page '+(page+1)+'. Nothing from this scan was imported.');
                const normalised = records.map(normaliseBizomInventoryRecord).filter(Boolean);
                if (!normalised.length) {
                    const sampleKeys = records[0] && typeof records[0]==='object' ? Object.keys(records[0]).join(', ') : typeof records[0];
                    throw new Error('The structured records loaded, but their product/stock fields were not recognised. Sample fields: '+sampleKeys+'. Nothing from this scan was imported.');
                }
                collected.push(...normalised);
            }
            if (collected.length!==total) throw new Error('Inventory row-count check failed: Bizom reported '+total+' rows but '+collected.length+' usable product rows were read. Nothing from this scan was imported.');
            const unique = new Map();
            for (const item of collected) {
                const key = (item.bizomSkuId || item.code || item.name).toLowerCase();
                if (!unique.has(key)) unique.set(key,item);
                else {
                    const old = unique.get(key);
                    if (old.saleableCases!==item.saleableCases || old.saleableUnits!==item.saleableUnits) {
                        throw new Error('Conflicting duplicate SKU record for '+key+'. Nothing from this scan was imported.');
                    }
                }
            }
            if (!unique.size) throw new Error('The structured inventory scan returned zero usable products. Nothing was imported.');
            let added=0, updated=0;
            const capturedAt = new Date().toISOString();
            for (const item of unique.values()) {
                let sku = repStock.skus.find(x => item.bizomSkuId && String(x.bizomSkuId || '')===item.bizomSkuId);
                if (!sku) sku = repStock.skus.find(x => item.code && String(x.code || '').toLowerCase()===item.code.toLowerCase());
                if (!sku) sku = repStock.skus.find(x => String(x.name || '').toLowerCase()===item.name.toLowerCase());
                if (sku) {
                    sku.name=item.name;
                    if (item.code) sku.code=item.code;
                    if (item.bizomSkuId) sku.bizomSkuId=item.bizomSkuId;
                    if (item.unitsPerCase!==null) { sku.bizomUnitsPerCase=item.unitsPerCase; if (!numberValue(sku.unitsPerCase) && item.unitsPerCase>0) sku.unitsPerCase=item.unitsPerCase; }
                    sku.bizomSaleableCases=item.saleableCases;
                    sku.bizomSaleableUnits=item.saleableUnits;
                    sku.bizomSaleableRaw=item.saleableRaw;
                    sku.bizomNonSaleableCases=item.nonSaleableCases;
                    sku.bizomNonSaleableUnits=item.nonSaleableUnits;
                    sku.bizomInTransitCases=item.inTransitCases;
                    sku.bizomInTransitUnits=item.inTransitUnits;
                    sku.bizomTotalCases=item.totalCases;
                    sku.bizomTotalUnits=item.totalUnits;
                    sku.bizomInventoryCapturedAt=capturedAt;
                    sku.inventorySource='Bizom structured DataTable scan';
                    updated++;
                } else {
                    repStock.skus.push({id:makeId('SKU'),name:item.name,code:item.code || '',unitsPerCase:(item.unitsPerCase && item.unitsPerCase>0 ? item.unitsPerCase : 0),openingWarehouseUnits:0,bizomSkuId:item.bizomSkuId,bizomUnitsPerCase:item.unitsPerCase,bizomSaleableCases:item.saleableCases,bizomSaleableUnits:item.saleableUnits,bizomSaleableRaw:item.saleableRaw,bizomNonSaleableCases:item.nonSaleableCases,bizomNonSaleableUnits:item.nonSaleableUnits,bizomInTransitCases:item.inTransitCases,bizomInTransitUnits:item.inTransitUnits,bizomTotalCases:item.totalCases,bizomTotalUnits:item.totalUnits,bizomInventoryCapturedAt:capturedAt,inventorySource:'Bizom structured DataTable scan',createdAt:capturedAt});
                    added++;
                }
            }
            inventoryScanNotice='Verified inventory scan complete: '+collected.length+' rows, '+unique.size+' unique products imported ('+added+' new, '+updated+' updated). Saleable cases and units were saved as a separate Bizom snapshot. Use the confirmation-protected reconciliation action to apply eligible stock to the local warehouse ledger; no stock movements were created by this scan.';
            persist();
        } catch(error) {
            inventoryScanNotice='Inventory scan stopped safely: '+(error.message || String(error));
        } finally {
            if (api && shouldRestore) {
                try {
                    if (Number(api.page.info().page)!==originalPage) {
                        api.page(originalPage).draw('page');
                        await waitForBizomInventoryPage(table,api,originalPage,Number(api.page.info().recordsDisplay || api.page.info().recordsTotal || 0),20000);
                    }
                } catch (restoreError) {
                    inventoryScanNotice += ' Page restoration warning: '+restoreError.message;
                }
            }
            inventoryScanBusy=false;
            inventoryScanProgress='';
            render();
        }
    }

    // --------------------------------------------------
    // BIZOM USERS / SALES REPRESENTATIVE DIRECTORY IMPORT
    // Read-only DataTables scan. Does not alter Bizom users or stock.
    // --------------------------------------------------

    function getBizomUsersDataTable(table) {
        const jq = window.jQuery;
        if (!jq || !jq.fn || !jq.fn.dataTable || !jq.fn.dataTable.isDataTable(table)) {
            throw new Error('Bizom Users DataTables API is not ready. Nothing was imported.');
        }
        const api = jq(table).DataTable();
        if (!api || typeof api.rows !== 'function' || typeof api.page !== 'function' || typeof api.page.info !== 'function') {
            throw new Error('Could not access structured Bizom user records. Nothing was imported.');
        }
        return api;
    }

    function getBizomUsersPageRows(api) {
        const data = api.rows({page:'current'}).data();
        if (!data) return [];
        if (typeof data.toArray === 'function') return data.toArray();
        return Array.from(data);
    }

    async function waitForBizomUsersPage(api, pageIndex, total, timeout=25000) {
        const began = Date.now();
        const length = Number(api.page.info().length) || 0;
        const expectedFrom = total > 0 ? pageIndex*length+1 : 0;
        const expectedTo = Math.min((pageIndex+1)*length,total);
        let previous = '';
        let stable = 0;
        while (Date.now()-began < timeout) {
            await new Promise(resolve => setTimeout(resolve,180));
            const info = api.page.info();
            const line = document.querySelector('#usertable_info, #usertable_wrapper .dataTables_info');
            const lineText = line ? (line.innerText || line.textContent || '').replace(/\s+/g,' ').trim() : '';
            const rows = getBizomUsersPageRows(api);
            const signatureRows = rows.map(row => JSON.stringify(row)).join('||');
            const processing = document.querySelector('#usertable_processing, #usertable_wrapper .dataTables_processing');
            const processingVisible = !!(processing && (processing.offsetWidth || processing.offsetHeight || processing.getClientRects().length) && getComputedStyle(processing).display !== 'none');
            const expectedRows = Math.max(0,expectedTo-expectedFrom+1);
            const pageCorrect = Number(info.page)===pageIndex && Number(info.length)===length;
            const countCorrect = rows.length===expectedRows;
            const signature = String(info.page)+'|'+lineText+'|'+signatureRows;
            if (pageCorrect && countCorrect && !processingVisible && signature===previous) stable++;
            else stable=0;
            previous=signature;
            if (pageCorrect && countCorrect && !processingVisible && stable>=2) return rows;
        }
        throw new Error('Timed out waiting for Bizom Users page '+(pageIndex+1)+' to settle. Nothing from this scan was imported.');
    }

    function normaliseBizomUserRecord(row) {
        if (!row || typeof row !== 'object') return null;
        const id = String(row.id ?? row.user_id ?? row.userId ?? '').trim();
        const username = String(row.username ?? row.user_name_login ?? '').trim();
        const name = String(row.user_name ?? row.name ?? row.full_name ?? username).trim();
        const employeeId = String(row.employeeid ?? row.employee_id ?? row.employeeId ?? '').trim();
        const designation = String(row.designation_name ?? row.designation ?? '').trim();
        const role = String(row.role_name ?? row.role ?? '').trim();
        const phone = String(row.phoneno ?? row.phone ?? row.phone_number ?? '').trim();
        const status = String(row.active ?? row.status ?? '').trim();
        const region = String(row.zone ?? row.region ?? '').trim();
        const hierarchy = String(row.for ?? row.hierarchy ?? '').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
        if (!id || !name) return null;
        const isSalesRep = /sales/i.test(role) || /^(VSR|OMSR|MBSR)$/i.test(designation);
        if (!isSalesRep) return null;
        return {bizomUserId:id,username,name,employeeId,designation,phone,status,role,region,hierarchy};
    }

    async function scanBizomUsersAndImportReps() {
        if (!featureIsEnabled('repStock')) { alert('Rep Stock is deactivated in Settings. Activate it before importing representatives.'); return; }
        if (userScanBusy) return;
        const table = document.querySelector('#usertable');
        if (!/\/users\/(ajaxuserindex|ajaxuserlist)/i.test(location.pathname) || !table) {
            userScanNotice = 'Open Bizom Users, select the All Users tab if you want active and inactive representatives, wait for the table to load, then scan.';
            render(); return;
        }
        userScanBusy = true;
        userScanNotice = 'Connecting to Bizom Users directory…';
        userScanProgress = '';
        render();
        let api = null;
        let originalPage = 0;
        let shouldRestore = false;
        try {
            api = getBizomUsersDataTable(table);
            const initial = api.page.info();
            const total = Number(initial.recordsDisplay || initial.recordsTotal || 0);
            const length = Number(initial.length || 0);
            const pages = Number(initial.pages || (length ? Math.ceil(total/length) : 0));
            if (!total || !length || !pages) throw new Error('Bizom did not report a valid Users row count. Nothing was imported.');
            originalPage = Number(initial.page) || 0;
            shouldRestore = true;
            const collected = [];
            for (let page=0; page<pages; page++) {
                userScanProgress = 'Reading user records · page '+(page+1)+' of '+pages;
                userScanNotice = 'Scanning Bizom Users directory…';
                render();
                if (Number(api.page.info().page)!==page) api.page(page).draw('page');
                const records = await waitForBizomUsersPage(api,page,total,25000);
                if (!records.length) throw new Error('Bizom returned no user records on page '+(page+1)+'. Nothing was imported.');
                collected.push(...records);
            }
            if (collected.length!==total) throw new Error('Users row-count check failed: Bizom reported '+total+' rows but '+collected.length+' were read. Nothing was imported.');
            const normalised = collected.map(normaliseBizomUserRecord).filter(Boolean);
            if (!normalised.length) throw new Error('The table loaded, but no sales representatives were recognised. Check that All Users is selected and that the Bizom role/designation fields are present. Nothing was imported.');
            const unique = new Map();
            for (const rep of normalised) {
                if (unique.has(rep.bizomUserId)) {
                    const prior = unique.get(rep.bizomUserId);
                    if (prior.employeeId && rep.employeeId && prior.employeeId!==rep.employeeId) {
                        throw new Error('Conflicting employee IDs for Bizom User ID '+rep.bizomUserId+'. Nothing was imported.');
                    }
                } else unique.set(rep.bizomUserId,rep);
            }
            let added=0, updated=0;
            const capturedAt = new Date().toISOString();
            for (const item of unique.values()) {
                let local = repStock.reps.find(rep => String(rep.bizomUserId || '')===item.bizomUserId);
                if (!local && item.employeeId) local = repStock.reps.find(rep => String(rep.employeeId || '').toLowerCase()===item.employeeId.toLowerCase());
                if (!local && item.username) local = repStock.reps.find(rep => String(rep.username || '').toLowerCase()===item.username.toLowerCase());
                if (local) {
                    local.bizomUserId=item.bizomUserId;
                    local.username=item.username || local.username || '';
                    local.name=item.name || local.name;
                    local.employeeId=item.employeeId || local.employeeId || '';
                    local.designation=item.designation;
                    local.phone=item.phone;
                    local.status=item.status;
                    local.role=item.role;
                    local.region=item.region;
                    local.hierarchy=item.hierarchy;
                    local.bizomUserCapturedAt=capturedAt;
                    local.userSource='Bizom Users DataTable scan';
                    updated++;
                } else {
                    repStock.reps.push({id:makeId('REP'),bizomUserId:item.bizomUserId,username:item.username,name:item.name,employeeId:item.employeeId,designation:item.designation,phone:item.phone,status:item.status,role:item.role,region:item.region,hierarchy:item.hierarchy,bizomUserCapturedAt:capturedAt,userSource:'Bizom Users DataTable scan',createdAt:capturedAt});
                    added++;
                }
            }
            userScanNotice='Users scan complete: '+collected.length+' Bizom users checked; '+unique.size+' sales representatives imported ('+added+' new, '+updated+' updated). Existing local representative IDs and stock movements were preserved. This scan did not allocate or change stock.';
            persist();
        } catch(error) {
            userScanNotice='Users scan stopped safely: '+(error.message || String(error));
        } finally {
            if (api && shouldRestore) {
                try {
                    if (Number(api.page.info().page)!==originalPage) {
                        const currentTotal=Number(api.page.info().recordsDisplay || api.page.info().recordsTotal || 0);
                        api.page(Math.min(originalPage,Math.max(0,Number(api.page.info().pages||1)-1))).draw('page');
                        await waitForBizomUsersPage(api,Number(api.page.info().page)||0,currentTotal,20000);
                    }
                } catch (restoreError) {
                    userScanNotice += ' Page restoration warning: '+restoreError.message;
                }
            }
            userScanBusy=false;
            userScanProgress='';
            render();
        }
    }

    function repOptions(selected) {
        return '<option value="">Select representative</option>' +
            repStock.reps.map(rep =>
                `<option value="${escapeHTML(rep.id)}" ${rep.id===selected?'selected':''}>${escapeHTML(rep.name)}${rep.employeeId?' · '+escapeHTML(rep.employeeId):''}</option>`
            ).join('');
    }

    function skuOptions(selected) {
        return '<option value="">Select product / SKU</option>' +
            repStock.skus.map(sku =>
                `<option value="${escapeHTML(sku.id)}" ${sku.id===selected?'selected':''}>${escapeHTML(sku.name)}${sku.code?' · '+escapeHTML(sku.code):''}</option>`
            ).join('');
    }

    function repStockSummary() {
        if (!repStock.reps.length) {
            return '<p class="pa-small">No representatives added yet.</p>';
        }

        return `<div class="pa-table-wrap"><table>
          <thead><tr><th>Representative</th><th>SKU lines</th><th>Total units</th></tr></thead>
          <tbody>${repStock.reps.map(rep => {
              const balances = repStock.skus.filter(sku => repBalance(rep.id,sku.id)>0);
              return `<tr>
                <td>${escapeHTML(rep.name)}<div class="pa-small">${escapeHTML(rep.employeeId || '')}</div></td>
                <td>${balances.length}</td>
                <td>${totalRepUnits(rep.id)}</td>
              </tr>`;
          }).join('')}</tbody>
        </table></div>`;
    }

    function skuBalanceTable() {
        if (!repStock.skus.length) return '<p class="pa-small">No SKU records added yet.</p>';

        return `<div class="pa-table-wrap"><table>
          <thead><tr><th>Product</th><th>Warehouse units</th><th>Rep stock units</th></tr></thead>
          <tbody>${repStock.skus.map(sku => {
              const repTotal = repStock.reps.reduce((sum,rep) => sum + repBalance(rep.id,sku.id),0);
              return `<tr>
                <td>${escapeHTML(sku.name)}<div class="pa-small">${escapeHTML(sku.code || '')} · ${numberValue(sku.unitsPerCase)} / case</div></td>
                <td>${warehouseBalance(sku.id)}</td>
                <td>${repTotal}</td>
              </tr>`;
          }).join('')}</tbody>
        </table></div>`;
    }

    function renderRepStock() {
        const repRows = repStock.reps.map(rep =>
            `<div class="pa-card">
              <b>${escapeHTML(rep.name)}</b>
              <div class="pa-small">Employee ID: ${escapeHTML(rep.employeeId || 'Not provided')}</div>
              ${rep.bizomUserId?`<div class="pa-small">Bizom User ID: ${escapeHTML(rep.bizomUserId)}</div>`:''}
              ${rep.username?`<div class="pa-small">Bizom username: ${escapeHTML(rep.username)}</div>`:''}
              ${rep.designation || rep.region || rep.status?`<div class="pa-small">${escapeHTML([rep.designation,rep.region,rep.status].filter(Boolean).join(' · '))}</div>`:''}
              <div class="pa-small">Local reference: ${escapeHTML(rep.id)}</div>
              <div class="pa-good">Current recorded stock: ${totalRepUnits(rep.id)} units</div>
            </div>`
        ).join('');

        const skuRows = repStock.skus.map(sku =>
            `<div class="pa-card">
              <b>${escapeHTML(sku.name)}</b>
              <div class="pa-small">SKU code: ${escapeHTML(sku.code || 'Not provided')}</div>
              <div class="pa-small">Units per case: ${numberValue(sku.unitsPerCase) || 'Not verified yet'}</div>
              <div class="pa-small">Bizom saleable stock: ${sku.bizomSaleableCases ?? '—'} cases, ${sku.bizomSaleableUnits ?? '—'} loose units</div>
              <div class="pa-good">Local warehouse balance: ${warehouseBalance(sku.id)} individual units</div>
              ${sku.bizomOpeningReconciled?`<div class="pa-small">Opening balance reconciled from Bizom on ${escapeHTML(new Date(sku.bizomOpeningAppliedAt || '').toLocaleString())}</div>`:''}
            </div>`
        ).join('');

        return `
          <h3>Representative Stock Management</h3>
          <span class="pa-status">BUILD 0.3.1 · LOCAL LEDGER</span>

          <div class="pa-card">
            <b>Stock control rules</b>
            <p class="pa-small">
              Each representative has a separate stock balance.
              An issue reduces the recorded warehouse balance and increases
              that representative's balance. A return does the reverse.
              Only physically verified quantities enter the usable balance.
            </p>
            <div class="pa-warn">These are local records. They do not update Bizom.</div>
          </div>

          <h4>1. Import sales representatives from Bizom</h4>
          <div class="pa-card">
            <p class="pa-small">Open Bizom Users in this same tab. Select <b>All Users</b> before scanning if you want inactive representatives included. The scanner reads every DataTables page and imports the Bizom User ID, username, name, employee ID, designation, phone, status, role and region. It does not change Bizom or allocate stock.</p>
            <button class="pa-action" id="pa-scan-bizom-users" type="button" ${userScanBusy?'disabled':''}>${userScanBusy?'Scanning '+escapeHTML(userScanProgress):'SCAN BIZOM USERS & IMPORT SALES REPS'}</button>
            ${userScanNotice?`<p class="${/stopped safely|error|could not|not found/i.test(userScanNotice)?'pa-warn':'pa-good'}">${escapeHTML(userScanNotice)}</p>`:''}
          </div>

          <h4>2. Representative directory (manual entry fallback)</h4>
          <div class="pa-card">
            <div class="pa-field">
              <label>Representative name</label>
              <input id="pa-rep-name" type="text" placeholder="Enter full name">
            </div>
            <div class="pa-field">
              <label>Employee ID (optional)</label>
              <input id="pa-rep-employee" type="text" placeholder="Employee ID">
            </div>
            <button class="pa-action" id="pa-add-rep">Add representative</button>
            <p class="pa-small">Add each representative once. The local ID generated by this dashboard is used to keep their records separate.</p>
          </div>
          ${repRows || '<div class="pa-card pa-small">Your representative list will appear here.</div>'}

          <h4>Import products from Bizom</h4>
          <div class="pa-card">
            <p class="pa-small">Open Bizom Inventory in this same tab, wait for the table to load, then return to this dashboard panel and scan. The scanner reads all DataTables pages and imports products into the dropdown catalogue.</p>
            <button class="pa-action" id="pa-scan-bizom-inventory" type="button" ${inventoryScanBusy?'disabled':''}>${inventoryScanBusy?'Scanning '+escapeHTML(inventoryScanProgress):'SCAN BIZOM INVENTORY & IMPORT PRODUCTS'}</button>
            <button class="pa-action" id="pa-reconcile-bizom-stock" type="button">RECONCILE BIZOM SALEABLE STOCK TO WAREHOUSE</button>
            <p class="pa-small">Scanning refreshes the separate Bizom snapshot. Reconciliation is a separate, confirmation-protected action. It only applies products with a verified units-per-case value and no existing local stock movements or manual opening balance.</p>
            ${inventoryScanNotice?`<p class="${/stopped safely|error|could not|not found/i.test(inventoryScanNotice)?'pa-warn':'pa-good'}">${escapeHTML(inventoryScanNotice)}</p>`:''}
          </div>

          <h4>3. Product / SKU catalogue</h4>
          <div class="pa-card">
            <div class="pa-field">
              <label>Product name</label>
              <input id="pa-sku-name" type="text" placeholder="Product name">
            </div>
            <div class="pa-grid">
              <div class="pa-field">
                <label>SKU code</label>
                <input id="pa-sku-code" type="text" placeholder="SKU code">
              </div>
              <div class="pa-field">
                <label>Units per case</label>
                <input id="pa-sku-upc" type="number" min="1" step="1" placeholder="e.g. 12">
              </div>
            </div>
            <div class="pa-field">
              <label>Opening verified warehouse balance (individual units)</label>
              <input id="pa-sku-opening" type="number" min="0" step="1" placeholder="Enter verified quantity in units">
            </div>
            <button class="pa-action" id="pa-add-sku">Add SKU</button>
            <p class="pa-small">Use the actual units-per-case for each SKU. Opening balance must be physically checked before entry.</p>
          </div>
          ${skuRows || '<div class="pa-card pa-small">Your SKU catalogue will appear here.</div>'}

          <h4>3. Record a stock movement</h4>
          <div class="pa-card">
            <div class="pa-field">
              <label>Movement type</label>
              <select id="pa-move-type">
                <option value="ISSUE">Issue stock from warehouse to representative</option>
                <option value="RETURN">Return stock from representative to warehouse</option>
              </select>
            </div>
            <div class="pa-field">
              <label>Representative</label>
              <select id="pa-move-rep">${repOptions('')}</select>
            </div>
            <div class="pa-field">
              <label>Product / SKU</label>
              <select id="pa-move-sku">${skuOptions('')}</select>
            </div>
            <div class="pa-grid">
              <div class="pa-field">
                <label>Cases</label>
                <input id="pa-move-cases" type="number" min="0" step="1" value="0">
              </div>
              <div class="pa-field">
                <label>Individual units</label>
                <input id="pa-move-units" type="number" min="0" step="1" value="0">
              </div>
            </div>
            <div class="pa-field">
              <label>Invoice / document number (optional)</label>
              <input id="pa-move-invoice" type="text" placeholder="Invoice reference">
            </div>
            <div class="pa-field">
              <label>Notes / discrepancy details</label>
              <textarea id="pa-move-notes" placeholder="Optional notes"></textarea>
            </div>
            <label class="pa-check">
              <input id="pa-move-verified" type="checkbox">
              <span>I physically checked the quantity being issued or returned. The verified quantity is correct.</span>
            </label>
            <button class="pa-action" id="pa-save-movement">Review and record movement</button>
            <p class="pa-small">
              A movement cannot be recorded without physical verification.
              The system checks the available recorded balance before saving.
            </p>
          </div>

          <h4>4. Current stock overview</h4>
          <div class="pa-card">${repStockSummary()}</div>
          <div class="pa-card">${skuBalanceTable()}</div>

          <h4>5. Invoice photo / OCR assistant</h4>
          ${renderOCRPanel()}

          <h4>6. Recent movement history</h4>
          ${renderMovementHistory()}
        `;
    }

    function renderMovementHistory() {
        if (!repStock.movements.length) {
            return '<div class="pa-card pa-small">No stock movements recorded yet.</div>';
        }

        return repStock.movements.slice(0,30).map(m => {
            const rep = getRep(m.repId);
            const sku = getSku(m.skuId);
            const direction = m.type === 'ISSUE' ? 'Issued to representative' : 'Returned to warehouse';
            const sign = m.type === 'ISSUE' ? '+' : '−';
            const split = sku ? splitQuantity(m.verifiedUnits,sku.unitsPerCase) : {cases:0,units:m.verifiedUnits};

            return `<div class="pa-card">
              <b>${escapeHTML(direction)}</b>
              <div class="pa-good">${sign}${numberValue(m.verifiedUnits)} units</div>
              <div class="pa-small">
                Representative: ${escapeHTML(rep ? rep.name : 'Unknown')}<br>
                Product: ${escapeHTML(sku ? sku.name : 'Unknown')}<br>
                Quantity: ${split.cases} cases, ${split.units} units<br>
                Date: ${escapeHTML(m.displayTime || '')}<br>
                Invoice: ${escapeHTML(m.invoice || 'Not supplied')}<br>
                Source: ${escapeHTML(m.source || 'Manual entry')}<br>
                Recorded by: Dashboard user
              </div>
              ${m.notes ? `<p class="pa-small">Notes: ${escapeHTML(m.notes)}</p>` : ''}
              <div class="pa-small">Record ID: ${escapeHTML(m.id)}</div>
            </div>`;
        }).join('');
    }

    // --------------------------------------------------
    // INVOICE OCR - BROWSER-BASED, USER-REVIEWED
    // --------------------------------------------------

    function renderOCRPanel() {
        return `<div class="pa-card">
          <p class="pa-small">
            Photograph or upload a warehouse invoice. OCR attempts to read
            the printed text and suggest matching products from your SKU
            catalogue. You must review the result. OCR never approves or
            allocates stock automatically.
          </p>
          <div class="pa-field">
            <label>Take invoice photo or choose image</label>
            <input id="pa-invoice-file" type="file" accept="image/*" capture="environment">
          </div>
          <div class="pa-small" id="pa-ocr-status">${escapeHTML(ocrStatus)}</div>
          <button class="pa-action" id="pa-run-ocr" ${ocrBusy?'disabled':''}>${ocrBusy?'Reading invoice…':'Scan invoice with OCR'}</button>
          <div class="pa-field">
            <label>Invoice number suggestion</label>
            <input id="pa-ocr-number" type="text" placeholder="Review and correct invoice number" value="${escapeHTML(ocrInvoiceNumber)}">
          </div>
          <div class="pa-field">
            <label>Invoice date suggestion</label>
            <input id="pa-ocr-date" type="text" placeholder="Review invoice date" value="${escapeHTML(ocrInvoiceDate)}">
          </div>
          <div class="pa-field">
            <label>Recognised invoice text</label>
            <textarea id="pa-ocr-text" placeholder="OCR text will appear here">${escapeHTML(ocrText)}</textarea>
          </div>
          <div class="pa-card">
            <b>Suggested catalogue matches</b>
            <p class="pa-small">Suggestions are based on text matching against your saved SKU names and codes. Quantity recognition may be inaccurate, so verify every line against the original invoice.</p>
            ${renderOCRSuggestions()}
          </div>
          <button class="pa-secondary" id="pa-save-invoice">Save reviewed invoice reference</button>
          <div class="pa-small">Image selected: ${escapeHTML(ocrFileName || 'None')}</div>
          <p class="pa-small">
            Privacy: the image is processed in this browser. The OCR
            JavaScript engine and language data are downloaded from a CDN.
            The image is not uploaded to an OCR provider. This dashboard
            does not retain the original image after the page is closed.
          </p>
        </div>`;
    }

    function renderOCRSuggestions() {
        if (!ocrSuggestions.length) {
            return '<p class="pa-small">No product suggestions yet. Scan an invoice and ensure your SKU catalogue is populated.</p>';
        }

        return ocrSuggestions.map(item =>
            `<div class="pa-card">
              <b>${escapeHTML(item.name)}</b>
              <div class="pa-small">SKU: ${escapeHTML(item.code || 'Not supplied')}</div>
              <div class="pa-small">Matched invoice line: ${escapeHTML(item.line)}</div>
              <div class="pa-warn">Possible quantity: ${item.quantityGuess == null ? 'Not confidently detected' : item.quantityGuess + ' units — verify manually'}</div>
            </div>`
        ).join('');
    }

    // Load the main OCR JavaScript library, trying both CDNs.
    function loadOCRLibrary() {
        if (window.Tesseract) {
            return Promise.resolve(window.Tesseract);
        }

        if (ocrLibraryPromise) {
            return ocrLibraryPromise;
        }

        ocrLibraryPromise = (async () => {
            const errors = [];

            for (const source of OCR_CDNS) {
                try {
                    const library = await new Promise((resolve,reject) => {
                        const script = document.createElement('script');
                        let settled = false;

                        const timeout = setTimeout(() => {
                            finish(new Error('Loading timed out.'));
                        },20000);

                        function finish(error) {
                            if (settled) return;
                            settled = true;
                            clearTimeout(timeout);
                            script.onload = null;
                            script.onerror = null;

                            if (error) {
                                script.remove();
                                reject(error);
                            } else if (window.Tesseract) {
                                resolve(window.Tesseract);
                            } else {
                                script.remove();
                                reject(new Error('Script loaded, but Tesseract was not available.'));
                            }
                        }

                        script.src = source;
                        script.async = true;
                        script.dataset.paTesseract = 'true';
                        script.onload = () => finish(null);
                        script.onerror = () => finish(
                            new Error('Browser could not download this source.')
                        );

                        document.head.appendChild(script);
                    });

                    if (library) return library;
                } catch (error) {
                    errors.push(source + ': ' + (error.message || error));
                }
            }

            throw new Error(
                'The OCR JavaScript library could not load. ' +
                'Tried both available sources. ' + errors.join(' | ')
            );
        })();

        return ocrLibraryPromise.catch(error => {
            ocrLibraryPromise = null;
            throw error;
        });
    }

    function suggestInvoiceFields(text) {
        const invoiceMatch = text.match(/(?:invoice|inv\.?\s*(?:no|number)|bill\s*(?:no|number))\s*[:#\-]?\s*([A-Z0-9\/\-]{3,})/i);
        const dateMatch = text.match(/(?:date|dated)\s*[:#\-]?\s*(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4})/i);

        ocrInvoiceNumber = invoiceMatch ? invoiceMatch[1] : '';
        ocrInvoiceDate = dateMatch ? dateMatch[1] : '';

        const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        const suggestions = [];

        repStock.skus.forEach(sku => {
            const terms = [sku.name,sku.code].filter(Boolean);
            const match = lines.find(line =>
                terms.some(term => term.length > 2 &&
                    line.toLowerCase().includes(term.toLowerCase()))
            );

            if (match) {
                const nums = match.match(/\b\d+(?:\.\d+)?\b/g) || [];
                const quantityGuess = nums.length
                    ? Number(nums[nums.length-1]) : null;

                suggestions.push({
                    skuId:sku.id,
                    name:sku.name,
                    code:sku.code,
                    line:match,
                    quantityGuess
                });
            }
        });

        ocrSuggestions = suggestions;
    }

    // Run OCR with explicit worker, core and language paths.
    async function runOCR() {
        if (!featureIsEnabled('repStock')) { alert('Rep Stock is deactivated in Settings. Activate it before using invoice OCR.'); return; }
        if (ocrBusy) return;

        const file = $('pa-invoice-file')?.files?.[0];
        if (!file) {
            alert('Please take a photo or choose an invoice image first.');
            return;
        }

        if (!file.type.startsWith('image/')) {
            alert('Please select an image file.');
            return;
        }

        ocrBusy = true;
        ocrFileName = file.name;
        ocrStatus = 'Loading OCR library…';
        render();

        let worker = null;

        try {
            const Tesseract = await loadOCRLibrary();

            if (typeof Tesseract.createWorker !== 'function') {
                throw new Error('The loaded Tesseract library does not expose createWorker.');
            }

            ocrStatus = 'Preparing OCR worker and English language data…';
            const statusNode = $('pa-ocr-status');
            if (statusNode) statusNode.textContent = ocrStatus;

            worker = await Tesseract.createWorker(
                'eng',
                1,
                {
                    workerPath:OCR_WORKER_PATH,
                    corePath:OCR_CORE_PATH,
                    langPath:OCR_LANG_PATH,
                    logger:message => {
                        if (message && message.status) {
                            const progress = Number.isFinite(message.progress)
                                ? ' '+Math.round(message.progress*100)+'%' : '';

                            ocrStatus = message.status + progress;

                            const node = $('pa-ocr-status');
                            if (node) node.textContent = ocrStatus;
                        }
                    }
                }
            );

            ocrStatus = 'OCR worker ready. Reading the selected image…';
            const node = $('pa-ocr-status');
            if (node) node.textContent = ocrStatus;

            const result = await worker.recognize(file);

            ocrText = result.data.text || '';
            suggestInvoiceFields(ocrText);

            ocrStatus = ocrText.trim()
                ? 'OCR completed. Review the text and suggestions carefully.'
                : 'OCR completed but no readable text was found.';

        } catch (error) {
            console.error('Powers Assets OCR error:',error);

            const message = String(error.message || error);

            ocrStatus =
                'OCR unavailable: ' + message +
                ' Check the mobile connection or try again later. Manual entry remains available.';

        } finally {
            if (worker) {
                try {
                    await worker.terminate();
                } catch (terminateError) {
                    console.warn('OCR worker cleanup warning:',terminateError);
                }
            }

            ocrBusy = false;
            render();
        }
    }

    function saveInvoiceReference() {
        if (!featureIsEnabled('repStock')) { alert('Rep Stock is deactivated in Settings.'); return; }
        const invoiceNumber = $('pa-ocr-number')?.value.trim() || '';
        const invoiceDate = $('pa-ocr-date')?.value.trim() || '';
        const text = $('pa-ocr-text')?.value || '';

        if (!invoiceNumber && !text.trim()) {
            alert('There is no reviewed invoice information to save yet.');
            return;
        }

        repStock.invoices.unshift({
            id:makeId('INV'),
            invoiceNumber,
            invoiceDate,
            fileName:ocrFileName,
            recognisedText:text,
            suggestions:ocrSuggestions,
            timestamp:new Date().toISOString(),
            displayTime:nowText(),
            status:'REVIEWED - NOT ALLOCATED'
        });

        ocrInvoiceNumber = invoiceNumber;
        ocrInvoiceDate = invoiceDate;
        ocrText = text;
        persist();

        alert('Invoice reference saved locally. No stock was allocated.');
        render();
    }

    // --------------------------------------------------
    // USER ACTIONS
    // --------------------------------------------------

    function addRepresentative() {
        if (!featureIsEnabled('repStock')) { alert('Rep Stock is deactivated in Settings.'); return; }
        const name = $('pa-rep-name')?.value.trim();
        const employeeId = $('pa-rep-employee')?.value.trim() || '';

        if (!name) {
            alert('Enter the representative name.');
            return;
        }

        const duplicate = repStock.reps.some(rep =>
            rep.name.toLowerCase() === name.toLowerCase() ||
            (employeeId && rep.employeeId.toLowerCase() === employeeId.toLowerCase())
        );

        if (duplicate) {
            alert('This representative or employee ID already exists.');
            return;
        }

        repStock.reps.push({
            id:makeId('REP'),
            name,
            employeeId,
            createdAt:new Date().toISOString()
        });

        persist();
        render();
    }

    function addSKU() {
        if (!featureIsEnabled('repStock')) { alert('Rep Stock is deactivated in Settings.'); return; }
        const name = $('pa-sku-name')?.value.trim();
        const code = $('pa-sku-code')?.value.trim() || '';
        const upc = Number($('pa-sku-upc')?.value);
        const opening = Number($('pa-sku-opening')?.value);

        if (!name) {
            alert('Enter the product name.');
            return;
        }

        if (!Number.isInteger(upc) || upc <= 0) {
            alert('Enter the correct units-per-case for this SKU.');
            return;
        }

        if (!Number.isInteger(opening) || opening < 0) {
            alert('Enter a valid opening warehouse quantity in individual units.');
            return;
        }

        const duplicate = repStock.skus.some(sku =>
            (code && sku.code.toLowerCase() === code.toLowerCase()) ||
            sku.name.toLowerCase() === name.toLowerCase()
        );

        if (duplicate) {
            alert('This product name or SKU code already exists.');
            return;
        }

        repStock.skus.push({
            id:makeId('SKU'),
            name,
            code,
            unitsPerCase:upc,
            openingWarehouseUnits:opening,
            createdAt:new Date().toISOString()
        });

        persist();
        render();
    }

    function saveMovement() {
        if (!featureIsEnabled('repStock')) { alert('Rep Stock is deactivated in Settings.'); return; }
        const type = $('pa-move-type')?.value;
        const repId = $('pa-move-rep')?.value;
        const skuId = $('pa-move-sku')?.value;
        const cases = Number($('pa-move-cases')?.value);
        const units = Number($('pa-move-units')?.value);
        const invoice = $('pa-move-invoice')?.value.trim() || '';
        const notes = $('pa-move-notes')?.value.trim() || '';
        const verified = $('pa-move-verified')?.checked;

        const rep = getRep(repId);
        const sku = getSku(skuId);

        if (!rep || !sku) {
            alert('Select both a representative and a product.');
            return;
        }

        if (!Number.isInteger(cases) || cases < 0 ||
            !Number.isInteger(units) || units < 0) {
            alert('Enter whole-number quantities only.');
            return;
        }

        const quantity = quantityFrom(cases,units,sku.unitsPerCase);

        if (quantity <= 0) {
            alert('Enter a quantity greater than zero.');
            return;
        }

        if (!verified) {
            alert('Physical verification is required before recording this movement.');
            return;
        }

        if (type === 'ISSUE') {
            const available = warehouseBalance(skuId);

            if (quantity > available) {
                alert('Insufficient recorded warehouse stock. Available: ' +
                    available + ' units. Requested: ' + quantity + ' units.');
                return;
            }
        } else if (type === 'RETURN') {
            const available = repBalance(repId,skuId);

            if (quantity > available) {
                alert('The representative does not have enough recorded stock to return. Available: ' +
                    available + ' units. Requested: ' + quantity + ' units.');
                return;
            }
        } else {
            alert('Unsupported movement type.');
            return;
        }

        const action = type === 'ISSUE'
            ? 'issue '+quantity+' units of '+sku.name+' to '+rep.name
            : 'record a return of '+quantity+' units of '+sku.name+' from '+rep.name;

        if (!confirm('Confirm this verified stock movement?\n\n' +
            action + '\n\nThis changes the LOCAL Powers Assets ledger only.')) {
            return;
        }

        recordMovement({
            type,
            repId,
            skuId,
            declaredUnits:quantity,
            verifiedUnits:quantity,
            cases,
            units,
            invoice,
            notes,
            source:'Manual entry',
            verification:'User confirmed physical verification'
        });

        alert('Movement recorded in the local ledger.');
        render();
    }

    // --------------------------------------------------
    // DATA PROTECTION: EXPORT AND VALIDATED RESTORE
    // --------------------------------------------------

    const BACKUP_FORMAT = 'POWERS_ASSETS_BIZOM_BACKUP';
    const BACKUP_VERSION = 1;

    function currentSavedData() {
        let existing = {};
        try {
            existing = JSON.parse(localStorage.getItem(STORE) || '{}');
            if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
                existing = {};
            }
        } catch (_) {
            existing = {};
        }

        return Object.assign({}, existing, {
            start,
            end,
            active,
            preset,
            left: root.style.left || existing.left || '',
            top: root.style.top || existing.top || '',
            repStock: {
                reps: repStock.reps,
                skus: repStock.skus,
                movements: repStock.movements,
                invoices: repStock.invoices
            },
            orderSnapshots,
            fulfilmentDetailCaptures,
            fulfilmentControl,
            orderScanMeta,
            customSkuQuery, customSkuCode, customSkuId, customSkuUnits, customSkuQuantityType, customSkuMode,
            featureSettings
        });
    }

    function makeBackupPayload(data) {
        return {
            format: BACKUP_FORMAT,
            backupVersion: BACKUP_VERSION,
            application: 'Powers Assets Bizom Control Centre',
            scriptVersion: '0.4.50.0',
            storageKey: STORE,
            exportedAt: new Date().toISOString(),
            data
        };
    }

    function downloadJSON(payload, filename) {
        const blob = new Blob(
            [JSON.stringify(payload, null, 2)],
            { type: 'application/json' }
        );
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    function backupCounts(data) {
        const stock = data && data.repStock ? data.repStock : {};
        return {
            reps: Array.isArray(stock.reps) ? stock.reps.length : 0,
            skus: Array.isArray(stock.skus) ? stock.skus.length : 0,
            movements: Array.isArray(stock.movements) ? stock.movements.length : 0,
            invoices: Array.isArray(stock.invoices) ? stock.invoices.length : 0,
            orders: Array.isArray(data && data.orderSnapshots) ? data.orderSnapshots.length : 0
        };
    }

    function exportBackup() {
        try {
            const data = currentSavedData();
            const payload = makeBackupPayload(data);
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            downloadJSON(payload, 'Powers-Assets-Bizom-Backup-' + stamp + '.json');
            const counts = backupCounts(data);
            alert(
                'Backup export has been started. Check your Downloads folder.\n\n' +
                'Representatives: ' + counts.reps + '\n' +
                'SKUs: ' + counts.skus + '\n' +
                'Stock movements: ' + counts.movements + '\n' +
                'Invoice references: ' + counts.invoices + '\n' +
                'Order snapshots: ' + counts.orders
            );
        } catch (error) {
            console.error('Backup export failed:', error);
            alert('Backup export failed: ' + (error.message || error));
        }
    }

    function validateBackup(payload) {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('The selected file is not a valid backup object.');
        }
        if (payload.format !== BACKUP_FORMAT) {
            throw new Error('This file is not a Powers Assets Bizom Control Centre backup.');
        }
        if (payload.backupVersion !== BACKUP_VERSION) {
            throw new Error('Unsupported backup format version.');
        }
        const data = payload.data;
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new Error('Backup data is missing or invalid.');
        }
        const stock = data.repStock;
        if (!stock || typeof stock !== 'object' || Array.isArray(stock)) {
            throw new Error('The backup does not contain a valid Rep Stock ledger.');
        }

        ['reps', 'skus', 'movements', 'invoices'].forEach(key => {
            if (!Array.isArray(stock[key])) {
                throw new Error('Backup validation failed: Rep Stock "' + key + '" must be an array.');
            }
        });

        // Check record shapes before allowing a restore.
        if (stock.reps.some(item => !item || typeof item !== 'object' || !item.id || !item.name)) {
            throw new Error('One or more representative records are incomplete.');
        }
        if (stock.skus.some(item => !item || typeof item !== 'object' || !item.id || !item.name)) {
            throw new Error('One or more SKU records are incomplete.');
        }
        if (stock.movements.some(item => !item || typeof item !== 'object' || !item.id || !item.type)) {
            throw new Error('One or more stock movement records are incomplete.');
        }
        if (stock.invoices.some(item => !item || typeof item !== 'object')) {
            throw new Error('One or more invoice reference records are invalid.');
        }
        if (data.orderSnapshots !== undefined &&
            (!Array.isArray(data.orderSnapshots) ||
             data.orderSnapshots.some(item => !item || typeof item !== 'object' || !item.id || typeof item.fields !== 'object'))) {
            throw new Error('The order snapshot section is invalid.');
        }

        return data;
    }

    function importBackupFile(file) {
        if (!file) return;
        if (file.size > 10 * 1024 * 1024) {
            alert('This backup is larger than 10 MB. Import has been cancelled.');
            return;
        }

        const reader = new FileReader();
        reader.onerror = () => alert('The backup file could not be read.');
        reader.onload = () => {
            let payload;
            let restoredData;

            try {
                payload = JSON.parse(String(reader.result || ''));
                restoredData = validateBackup(payload);
            } catch (error) {
                alert('Backup not imported.\n\n' + (error.message || error));
                return;
            }

            const counts = backupCounts(restoredData);
            const current = currentSavedData();
            const currentCounts = backupCounts(current);
            const message =
                'BACKUP VALIDATED\n\n' +
                'Backup date: ' + (payload.exportedAt || 'Not recorded') + '\n' +
                'Representatives: ' + counts.reps + '\n' +
                'SKUs: ' + counts.skus + '\n' +
                'Stock movements: ' + counts.movements + '\n' +
                'Invoice references: ' + counts.invoices + '\n\n' +
                'Your current records:\n' +
                'Representatives: ' + currentCounts.reps + '\n' +
                'SKUs: ' + currentCounts.skus + '\n' +
                'Stock movements: ' + currentCounts.movements + '\n' +
                'Invoice references: ' + currentCounts.invoices + '\n\n' +
                'Restoring replaces the current saved dashboard data with the selected backup. ' +
                'A safety copy of the current data will first be downloaded. Continue?';

            if (!confirm(message)) return;

            try {
                const safetyPayload = makeBackupPayload(current);
                const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                downloadJSON(
                    safetyPayload,
                    'Powers-Assets-Bizom-SAFETY-Before-Restore-' + stamp + '.json'
                );

                // Preserve the established storage key and all saved preferences.
                localStorage.setItem(STORE, JSON.stringify(restoredData));
                alert(
                    'Backup restored successfully.\n\n' +
                    'Your safety backup download has also been started. ' +
                    'The page will now reload to load the restored records.'
                );
                location.reload();
            } catch (error) {
                console.error('Backup restore failed:', error);
                alert(
                    'Restore failed. Your existing in-memory records have not been changed.\n\n' +
                    (error.message || error)
                );
            }
        };

        reader.readAsText(file);
    }


    // --------------------------------------------------
    // STORAGE MANAGER - APP-OWNED RECORDS ONLY
    // Never exports Bizom authentication/session keys or arbitrary site keys.
    // --------------------------------------------------

    const APP_STORAGE_PREFIXES = ['powers_assets_bizom_','pa_bizom_','bzfill_'];
    const APP_STORAGE_EXACT_KEYS = [STORE,OLD_STORE,OLDER_STORE,OLDEST_STORE];

    function paStorageTrimTechnicalHistory() {
        const remove=[];
        for(let i=0;i<localStorage.length;i++){
            const key=localStorage.key(i);
            if(key&&isAppOwnedStorageKey(key)&&/(?:log|diagnostic)/i.test(key))remove.push(key);
        }
        let cleared=0;
        for(const key of remove){try{localStorage.removeItem(key);cleared++;}catch(_){}}
        if(cleared) storageInventoryCache=null;
        return cleared;
    }

    function isAppOwnedStorageKey(key) {
        const value=String(key||'');
        if (/(token|auth|session|csrf|password|secret)/i.test(value)) return false;
        return APP_STORAGE_EXACT_KEYS.includes(value) || APP_STORAGE_PREFIXES.some(prefix=>value.startsWith(prefix));
    }

    // Critical queue/ledger records may make one bounded retry after removing
    // only regenerable app logs/diagnostics. Business records and active locks
    // are never selected for automatic deletion.
    function paSaveCriticalAppRecord(key, serialized, label) {
        try {
            localStorage.setItem(key,serialized);
            return {saved:true,recovered:false,cleared:0};
        } catch (firstError) {
            let cleared=0;
            try { cleared=paStorageTrimTechnicalHistory(); }
            catch (cleanupError) {
                throw new Error(label+' could not be saved, and safe technical-history cleanup failed: '+(cleanupError.message||cleanupError));
            }
            if (!cleared) {
                throw new Error(label+' could not be saved because browser storage is full. No business records were deleted. Download a full application archive and use the protected Storage Manager cleanup controls. Original error: '+(firstError.message||firstError));
            }
            try {
                localStorage.setItem(key,serialized);
                storageNotice=label+' was saved after removing '+cleared+' regenerable technical log/diagnostic key(s). A fresh full application archive is recommended.';
                storageInventoryCache=null;
                return {saved:true,recovered:true,cleared};
            } catch (retryError) {
                throw new Error(label+' still could not be saved after removing '+cleared+' technical log/diagnostic key(s). No business records were deleted. Open Settings → Storage Manager and archive/clean old order cache if appropriate. Original error: '+(firstError.message||firstError)+'; retry: '+(retryError.message||retryError));
            }
        }
    }

    function getStorageInventory() {
        const all=[]; const managed=[]; let allChars=0; let managedChars=0;
        for(let i=0;i<localStorage.length;i++){
            const key=localStorage.key(i); if(!key) continue;
            let value='';
            try{value=localStorage.getItem(key)||'';}catch(_){continue;}
            const bytes=value.length*2 + key.length*2;
            const row={key,chars:value.length,estimatedBytes:bytes,managed:isAppOwnedStorageKey(key)};
            all.push(row); allChars+=value.length+key.length;
            if(row.managed){managed.push(row);managedChars+=value.length+key.length;}
        }
        all.sort((a,b)=>b.estimatedBytes-a.estimatedBytes);
        managed.sort((a,b)=>b.estimatedBytes-a.estimatedBytes);
        return {all,managed,totalEstimatedBytes:allChars*2,managedEstimatedBytes:managedChars*2,keyCount:all.length,managedCount:managed.length};
    }

    function formatBytes(value) {
        const bytes=Math.max(0,Number(value)||0);
        if(bytes<1024)return bytes+' B';
        if(bytes<1024*1024)return (bytes/1024).toFixed(1)+' KB';
        return (bytes/(1024*1024)).toFixed(2)+' MB';
    }

    function buildFullApplicationArchive() {
        const entries={};
        for(let i=0;i<localStorage.length;i++){
            const key=localStorage.key(i);
            if(!key||!isAppOwnedStorageKey(key)) continue;
            try{entries[key]=localStorage.getItem(key);}catch(error){throw new Error('Could not read application record '+key+': '+(error.message||error));}
        }
        // Replace the current main record with the current in-memory state so the archive
        // includes the latest unsaved UI preferences and module data.
        entries[STORE]=JSON.stringify(currentSavedData());
        entries[FEATURE_SETTINGS_KEY]=JSON.stringify(featureSettings);
        const bytes=Object.values(entries).reduce((sum,value)=>sum+String(value||'').length*2,0);
        return {format:'POWERS_ASSETS_BIZOM_APPLICATION_ARCHIVE',archiveVersion:1,application:'Powers Assets Bizom Control Centre',scriptVersion:'0.4.50.0',createdAt:new Date().toISOString(),origin:location.origin,entryCount:Object.keys(entries).length,estimatedPayloadBytes:bytes,entries};
    }

    function exportFullApplicationArchive() {
        try{
            const archive=buildFullApplicationArchive();
            const stamp=new Date().toISOString().replace(/[:.]/g,'-');
            downloadJSON(archive,'Powers-Assets-Bizom-FULL-APP-ARCHIVE-'+stamp+'.json');
            lastAppArchiveAt=Date.now();
            storageActionNotice='Full application archive download started. Confirm that the JSON file appears in Downloads before using any cleanup action.';
            render();
            alert('Full application archive download started.\n\nApplication storage keys: '+archive.entryCount+'\nApproximate archived data: '+formatBytes(archive.estimatedPayloadBytes)+'\n\nThe archive includes the main dashboard, Rep Stock records, inventory catalogue, V8.3/custom/allocation/review queues, review product details and decisions, confirmation ledger, and application logs/diagnostics. It excludes unrelated Bizom site keys and authentication/session data. Verify the downloaded file before cleanup.');
        }catch(error){storageActionNotice='Archive failed: '+(error.message||String(error));render();alert(storageActionNotice);}
    }

    function validateApplicationArchive(archive) {
        if(!archive || typeof archive!=='object' || Array.isArray(archive) || archive.format!=='POWERS_ASSETS_BIZOM_APPLICATION_ARCHIVE' || archive.archiveVersion!==1)
            throw new Error('This is not a supported Powers Assets Bizom full application archive.');
        if(archive.origin!==location.origin) throw new Error('This archive is missing its Bizom origin or was created for a different origin. Restore was blocked.');
        if(!archive.entries || typeof archive.entries!=='object' || Array.isArray(archive.entries) || !Object.prototype.hasOwnProperty.call(archive.entries,STORE))
            throw new Error('The archive does not contain the main dashboard record.');
        for(const [key,value] of Object.entries(archive.entries)){
            if(!isAppOwnedStorageKey(key) || typeof value!=='string') throw new Error('The archive contains an unsupported or invalid storage entry: '+key);
        }
        let main;
        try{main=JSON.parse(archive.entries[STORE]);}catch(_){throw new Error('The archived main dashboard record is not valid JSON.');}
        if(!main || typeof main!=='object' || !main.repStock || !Array.isArray(main.repStock.reps) || !Array.isArray(main.repStock.skus) || !Array.isArray(main.repStock.movements) || !Array.isArray(main.repStock.invoices))
            throw new Error('The archived Rep Stock / SKU catalogue structure is incomplete.');
        return archive;
    }

    function importFullApplicationArchiveFile(file) {
        if(!file)return;
        if(!storageQueuesAreIdle()){alert('Full application restore is blocked while a fulfillment queue, order action, order scan, inventory scan, representative scan, OCR task or order-detail capture is active. Stop safely and resolve all submission locks first.');return;}
        if(file.size>100*1024*1024){alert('The selected application archive exceeds 100 MB. Restore has been cancelled.');return;}
        const reader=new FileReader();
        reader.onerror=()=>alert('The full application archive could not be read.');
        reader.onload=()=>{
            let archive;
            try{archive=validateApplicationArchive(JSON.parse(String(reader.result||'')));}
            catch(error){alert('Full application archive not restored.\n\n'+(error.message||error));return;}
            const count=Object.keys(archive.entries).length;
            if(!window.confirm('RESTORE FULL POWERS ASSETS APPLICATION ARCHIVE?\n\nArchive date: '+(archive.createdAt||'Not recorded')+'\nArchive version: '+(archive.scriptVersion||'Unknown')+'\nApplication storage keys: '+count+'\n\nThis replaces recognized Powers Assets app-owned storage keys on this Bizom origin. It does not change unrelated Bizom site data or authentication/session values. A safety archive of current application records will be downloaded first. Continue?'))return;
            const previous={};
            const existingKeys=[];
            for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(key&&isAppOwnedStorageKey(key)){existingKeys.push(key);previous[key]=localStorage.getItem(key);}}
            try{
                const safety=buildFullApplicationArchive();
                const stamp=new Date().toISOString().replace(/[:.]/g,'-');
                downloadJSON(safety,'Powers-Assets-Bizom-SAFETY-BEFORE-RESTORE-'+stamp+'.json');
                if(!window.confirm('The current application safety archive download has been started. Confirm that the file is visible in Downloads. Only then continue with the restore.')) return;
                // Clear only recognized app keys, then restore the validated archive.
                existingKeys.forEach(key=>localStorage.removeItem(key));
                for(const [key,value] of Object.entries(archive.entries)) localStorage.setItem(key,value);
                // Read-back the main record before accepting the restore.
                const restored=JSON.parse(localStorage.getItem(STORE)||'null');
                if(!restored || !restored.repStock || !Array.isArray(restored.repStock.skus)) throw new Error('Main dashboard restore read-back failed.');
                alert('Full application archive restored and verified. The safety archive download has also been started. The page will reload now.');
                location.reload();
            }catch(error){
                try{
                    for(let i=localStorage.length-1;i>=0;i--){const key=localStorage.key(i);if(key&&isAppOwnedStorageKey(key))localStorage.removeItem(key);}
                    for(const [key,value] of Object.entries(previous))localStorage.setItem(key,value);
                }catch(rollbackError){
                    alert('RESTORE FAILED AND AUTOMATIC ROLLBACK ALSO REPORTED AN ERROR. Do not clear browser data. Keep the downloaded safety archive and contact support before further changes. Restore error: '+(error.message||error)+'; rollback: '+(rollbackError.message||rollbackError));
                    return;
                }
                alert('Full application restore failed. The previous recognized application records were restored from the in-memory safety snapshot. No Bizom server data was changed.\n\n'+(error.message||error));
            }
        };
        reader.readAsText(file);
    }

    function printStorageReport() {
        const report=getStorageInventory();
        const rows=report.managed.map(item=>`<tr><td>${escapeHTML(item.key)}</td><td>${formatBytes(item.estimatedBytes)}</td></tr>`).join('');
        const html=`<!doctype html><html><head><meta charset="utf-8"><title>Powers Assets Bizom Storage Report</title><style>body{font:14px Arial,sans-serif;color:#222;padding:24px}h1{font-size:20px}table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #ccc;text-align:left;word-break:break-word}.note{color:#555;font-size:12px}@media print{button{display:none}}</style></head><body><h1>Powers Assets Bizom - Storage Report</h1><p>Created: ${escapeHTML(new Date().toLocaleString())}</p><p>Total same-origin localStorage estimate: ${formatBytes(report.totalEstimatedBytes)} across ${report.keyCount} keys.</p><p>Recognized Powers Assets application data estimate: ${formatBytes(report.managedEstimatedBytes)} across ${report.managedCount} keys.</p><h2>Application records</h2><table><thead><tr><th>Storage key</th><th>Estimated size</th></tr></thead><tbody>${rows||'<tr><td colspan="2">No application keys found</td></tr>'}</tbody></table><p class="note">This report lists key names and estimated sizes only. It does not contain saved customer, order, stock or authentication data. Choose Print, then Save as PDF in the browser print dialog.</p><button onclick="window.print()">Print / Save PDF</button></body></html>`;
        const win=window.open('','_blank');
        if(!win){storageActionNotice='The browser blocked the report window. Allow pop-ups for Bizom and try again.';render();return;}
        win.document.open();win.document.write(html);win.document.close();
    }

    function storageQueuesAreIdle() {
        const states=[paV83Load(),paCustomLoadQueue(),paAllocationLoadQueue(),paReviewLoadQueue()];
        return states.every(q=>!q || (q.status!=='RUNNING' && !q.running && !q.submissionPending)) && !paReviewBlocksOtherWorkflows(states[3]) &&
            !orderActionBusy && !orderScanBusy && !reviewScanBusy && !paReviewMainBusy &&
            !fulfilmentBatchBusy && !fulfilmentDetailBusy && !userScanBusy && !ocrBusy &&
            !inventoryScanBusy && !paV83MainBusy && !paCustomMainBusy && !paAllocationMainBusy;
    }

    function cleanupTechnicalLogs() {
        if(!lastAppArchiveAt || Date.now()-lastAppArchiveAt>30*60*1000){alert('First download a fresh full application archive from this Settings page. Then confirm the file is present in Downloads.');return;}
        if(!storageQueuesAreIdle() || userScanBusy || ocrBusy || inventoryScanBusy || fulfilmentDetailBusy){alert('Technical cleanup is blocked while a fulfillment queue, inventory/user scan, OCR task or order-detail capture is active. Stop or finish the active operation first.');return;}
        if(!window.confirm('CLEAR ONLY REGENERABLE TECHNICAL LOGS AND DIAGNOSTICS?\n\nThis will not delete inventory, representatives, stock movements, invoices, order snapshots, completion history, queues or submission locks. Confirm that the full application archive is downloaded first.'))return;
        const remove=[];
        for(let i=0;i<localStorage.length;i++){
            const key=localStorage.key(i);
            if(key&&isAppOwnedStorageKey(key)&&/(?:log|diagnostic)/i.test(key))remove.push(key);
        }
        let cleared=0;
        remove.forEach(key=>{try{localStorage.removeItem(key);cleared++;}catch(_){}});
        storageActionNotice='Cleared '+cleared+' technical log/diagnostic key(s). Business records and fulfillment queues were preserved.';
        storageInventoryCache=null;render();alert(storageActionNotice);
    }

    function archiveAndClearOrderCache() {
        if(!lastAppArchiveAt || Date.now()-lastAppArchiveAt>30*60*1000){alert('First download a fresh full application archive from this Settings page. Then confirm the file is present in Downloads.');return;}
        if(!storageQueuesAreIdle()){alert('Order cache cleanup is blocked while a fulfillment queue is active, an order action is running, or a submission lock is unresolved. Stop safely and resolve every lock first.');return;}
        if(!window.confirm('ARCHIVE AND CLEAR SAVED ORDER CACHE?\n\nThis clears only saved order-list snapshots and captured order-detail cache from the dashboard. It preserves Rep Stock, SKU/inventory catalogue, stock movements, invoice references, completion history and separate workflow queues. You can rescan Bizom Orders and recapture details later.\n\nConfirm that the full application archive JSON has downloaded and is available outside this browser. Continue?'))return;
        const previous={orders:orderSnapshots,captures:fulfilmentDetailCaptures,meta:orderScanMeta};
        orderSnapshots=[];fulfilmentDetailCaptures={};orderScanMeta=null;
        if(!persist()){
            orderSnapshots=previous.orders;fulfilmentDetailCaptures=previous.captures;orderScanMeta=previous.meta;
            storageActionNotice='Order cache was not cleared because the smaller dashboard record could not be saved. Existing in-memory records were restored.';
            render();alert(storageActionNotice);return;
        }
        orderScanReport=null;orderCaptureNotice='Saved order cache was archived and cleared. Run a fresh all-pages scan before fulfillment.';
        storageActionNotice='Saved order snapshots and detail captures cleared after archive confirmation. Inventory and Rep Stock records were retained.';
        storageInventoryCache=null;render();alert(storageActionNotice+'\n\nRun a fresh complete order scan before starting fulfillment.');
    }

    function renderStorageManager() {
        const report=storageInventoryCache || (storageInventoryCache=getStorageInventory());
        const top=report.managed.slice(0,10).map(item=>`<div class="pa-small" style="display:flex;justify-content:space-between;gap:8px"><span>${escapeHTML(item.key)}</span><b>${formatBytes(item.estimatedBytes)}</b></div>`).join('');
        return `<div class="pa-card"><b>Browser storage diagnostics</b>
          <div class="pa-grid" style="margin-top:8px"><div><div class="pa-label">Same-origin localStorage</div><div class="pa-good">${formatBytes(report.totalEstimatedBytes)}</div></div><div><div class="pa-label">Powers Assets data</div><div class="pa-good">${formatBytes(report.managedEstimatedBytes)}</div></div></div>
          <div class="pa-small">${report.keyCount} total keys · ${report.managedCount} recognized application keys. These are approximate UTF-16 estimates, not the browser's exact quota or remaining space.</div>
          <div style="margin-top:8px">${top||'<div class="pa-small">No application storage keys found.</div>'}</div>
          <button class="pa-secondary" id="pa-refresh-storage" type="button">REFRESH STORAGE DIAGNOSTICS</button>
          <button class="pa-secondary" id="pa-print-storage-report" type="button">PRINT STORAGE REPORT / SAVE PDF</button>
        </div>
        <div class="pa-card"><b>1. Full application archive</b><p class="pa-small">Download a JSON archive of all recognized Powers Assets app-owned browser keys, including the main dashboard, Rep Stock/inventory, separate queues, confirmation ledger, logs and diagnostics. Unrelated Bizom site keys and authentication/session values are excluded.</p><button class="pa-action" id="pa-export-full-app-archive" type="button">DOWNLOAD FULL APPLICATION ARCHIVE JSON</button><div class="pa-field"><label>Restore full application archive</label><input id="pa-import-full-archive" type="file" accept=".json,application/json"></div><p class="pa-small">Restore validates the archive, downloads a safety copy first, replaces only recognized Powers Assets keys and verifies the main record before reload.</p></div>
        <div class="pa-card"><b>2. Safe technical cleanup</b><p class="pa-small">After downloading and verifying the full archive, clear only application logs and diagnostics. This preserves inventory, Rep Stock, orders, queues and submission locks.</p><button class="pa-secondary" id="pa-clean-technical-logs" type="button">CLEAR TECHNICAL LOGS ONLY</button></div>
        <div class="pa-card"><b>3. Archive and clear saved order cache</b><p class="pa-small">After a fresh full archive, this removes only saved order-list snapshots and captured order-detail cache. It does not clear the SKU catalogue, Bizom inventory snapshot, representative records, stock movements, invoice references, completion history or fulfillment queues. A fresh order scan is required afterwards.</p><button class="pa-secondary" id="pa-clean-order-cache" type="button">ARCHIVE & CLEAR ORDER CACHE</button></div>
        ${storageNotice?`<div class="pa-card pa-warn"><b>Storage warning</b><div class="pa-small">${escapeHTML(storageNotice)}</div></div>`:''}
        ${storageActionNotice?`<div class="pa-card"><div class="pa-small">${escapeHTML(storageActionNotice)}</div></div>`:''}`;
    }

    // --------------------------------------------------
    // ORDER MANAGER 0.4.0 - READ-ONLY DOM SNAPSHOTS
    // --------------------------------------------------

    const ORDER_COLUMNS = [
        'ORDER ID','Amount','Comment','Order Date','Expected Delivery Date',
        'Fulfilled Date','Order State','Invoice Details (Bill No/Sale State)',
        'BEAT','User','OUTLET','OUTLET Erp Id','OUTLET Type',
        'WAREHOUSE/DISTRIBUTOR','WAREHOUSE/DISTRIBUTOR Erp Id',
        'Details (Case, Unit)','Weight(Kg)','Purchase Order No',
        'Purchase Order Date','Purchase Order Expiry Date'
    ];

    function captureBizomOrders() {
        const table = document.getElementById('orderwithdatetable');
        if (!table) {
            orderCaptureNotice = 'Orders table not found. Open Bizom Orders page (/orders/newindex) and try again.';
            render();
            return;
        }

        const headers = Array.from(table.querySelectorAll('thead th'))
            .map(th => (th.innerText || th.textContent || '').replace(/\s+/g,' ').trim())
            .filter(Boolean);
        const rows = Array.from(table.querySelectorAll('tbody tr'));
        const captured = [];

        rows.forEach(row => {
            const cells = Array.from(row.querySelectorAll('td'));
            if (!cells.length) return;
            // Bizom's first table cell is a row-selection checkbox, not an order field.
            const dataCells = cells[0].querySelector('input[type="checkbox"]')
                ? cells.slice(1) : cells;
            const values = dataCells.map(cell => (cell.innerText || cell.textContent || '').replace(/\s+/g,' ').trim());
            const idCell = dataCells[0];
            const idLink = idCell ? idCell.querySelector('a[href]') : null;
            const orderId = values[0] || '';
            if (!orderId || !/\d/.test(orderId)) return;

            let detailUrl = '';
            if (idLink) {
                try {
                    const url = new URL(idLink.getAttribute('href'), location.origin);
                    if (url.origin === location.origin && /^\/orders\/view\/\d+/.test(url.pathname)) {
                        detailUrl = url.href;
                    }
                } catch (_) {}
            }

            const fields = {};
            const usableHeaders = headers.length ? headers : ORDER_COLUMNS;
            values.forEach((value,index) => {
                const header = usableHeaders[index] || ORDER_COLUMNS[index] || ('Column '+(index+1));
                fields[header] = value;
            });

            captured.push({
                id: orderId,
                detailUrl,
                fields,
                capturedAt: new Date().toISOString(),
                sourcePath: location.pathname
            });
        });

        if (!captured.length) {
            orderCaptureNotice = 'No order rows were captured. Check that the Bizom order table is loaded and visible.';
            render();
            return;
        }

        const byId = new Map(orderSnapshots.map(item => [String(item.id),item]));
        captured.forEach(item => byId.set(String(item.id),item));
        orderSnapshots = Array.from(byId.values())
            .sort((a,b) => String(b.id).localeCompare(String(a.id),undefined,{numeric:true}))
            .slice(0,2000);

        let pageInfo = '';
        const info = document.querySelector('#orderwithdatetable_info, .dataTables_info');
        if (info) pageInfo = (info.innerText || '').replace(/\s+/g,' ').trim();

        orderCaptureNotice =
            'Captured '+captured.length+' order row(s) from the currently rendered Bizom table.'+
            (pageInfo ? ' Bizom table status: '+pageInfo+'.' : '')+
            ' Saved locally in this browser; no Bizom records were changed.';
        persist();
        render();
    }

    // --------------------------------------------------
    // ALL-PAGES ORDER SCANNER + ACCEPTANCE PREVIEW
    // --------------------------------------------------

    const orderScanDelay = ms => new Promise(resolve => setTimeout(resolve,ms));

    function readBizomOrderPage(table) {
        const headerCells = [...table.querySelectorAll('thead tr:last-child th')];
        let headers = headerCells.map(th => (th.innerText || th.textContent || '').replace(/\s+/g,' ').trim());
        if (headers.length && !headers[0] && table.querySelector('tbody tr td input[type="checkbox"]')) headers = headers.slice(1);
        const stateIndex = headers.findIndex(h => /^order\s*state$/i.test(h));
        const rows = [...table.querySelectorAll('tbody tr')].filter(row => {
            const cells = [...row.querySelectorAll('td')];
            return cells.length && !/no data available|no matching records|no records found/i.test(row.innerText || '');
        });
        const records = [];
        const issues = [];

        rows.forEach((row,index) => {
            const allCells = [...row.querySelectorAll('td')];
            const hasLeadingCheckbox = !!(allCells[0] && allCells[0].querySelector('input[type="checkbox"]'));
            const dataCells = hasLeadingCheckbox ? allCells.slice(1) : allCells;
            const checkboxes = [...row.querySelectorAll('input[type="checkbox"]')].filter(el =>
                !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
            );
            const values = dataCells.map(cell => (cell.innerText || cell.textContent || '').replace(/\s+/g,' ').trim());
            const idLink = dataCells[0] ? dataCells[0].querySelector('a[href]') : null;
            const id = values[0] || '';
            const status = stateIndex >= 0
                ? (values[stateIndex] || '')
                : (values.find(value => /^(placed|accepted|fulfilled|partially fulfilled|partial fulfilled|rejected|pending from erp|pendingfromerp)$/i.test(value)) || '');
            if (!id || !/\d/.test(id)) {
                issues.push('Row '+(index+1)+': order ID could not be identified.');
                return;
            }
            if (checkboxes.length !== 1) issues.push('Order '+id+': expected exactly one visible row checkbox; found '+checkboxes.length+'.');
            if (!status) issues.push('Order '+id+': status could not be identified.');

            let detailUrl = '';
            if (idLink) {
                try {
                    const url = new URL(idLink.getAttribute('href'),location.origin);
                    if (url.origin === location.origin && /^\/orders\/view\/\d+/.test(url.pathname)) detailUrl = url.href;
                } catch (_) {}
            }
            const fields = {};
            values.forEach((value,i) => { fields[headers[i] || ORDER_COLUMNS[i] || ('Column '+(i+1))] = value; });
            records.push({
                id:String(id), status:String(status).trim(), checkboxCount:checkboxes.length,
                checkboxChecked:checkboxes.some(box=>box.checked), detailUrl, fields,
                capturedAt:new Date().toISOString(), sourcePath:location.pathname
            });
        });
        return {records,issues,visibleRows:rows.length};
    }

    function parseBizomTableInfo() {
        const info = document.querySelector('#orderwithdatetable_info, .dataTables_info');
        const text = info ? String(info.innerText || info.textContent || '').replace(/\s+/g,' ').trim() : '';
        const match = text.match(/Showing\s+(\d+)\s+to\s+(\d+)\s+of\s+(\d+)\s+entries/i);
        return {text,from:match?Number(match[1]):null,to:match?Number(match[2]):null,total:match?Number(match[3]):null};
    }

    async function waitForOrderTableChange(previousText,timeout=9000) {
        const started = Date.now();
        while (Date.now()-started < timeout) {
            await orderScanDelay(180);
            const now = parseBizomTableInfo().text;
            if (now && now !== previousText) {
                await orderScanDelay(250);
                return true;
            }
        }
        return false;
    }

    // DataTables can update its internal page index before the server-side Ajax
    // response has replaced the visible rows. Never read a page after a fixed
    // sleep: wait until the information line matches the requested page and
    // the rendered row signature has remained stable with no processing state.
    async function waitForBizomDataTablePage(table, api, pageIndex, total, timeout=18000) {
        const began = Date.now();
        const length = Number(api.page.info().length);
        const expectedFrom = total > 0 ? pageIndex * length + 1 : 0;
        const expectedTo = Math.min((pageIndex + 1) * length, total);
        let lastSignature = '';
        let stable = 0;
        while (Date.now() - began < timeout) {
            await orderScanDelay(180);
            const info = parseBizomTableInfo();
            const rows = [...table.querySelectorAll('tbody tr')].map(row =>
                [...row.querySelectorAll('td')].map(cell => (cell.innerText || cell.textContent || '').trim()).join('~')
            ).join('||');
            const processing = document.querySelector('#orderwithdatetable_processing, .dataTables_processing');
            const processingVisible = !!(processing && (processing.offsetWidth || processing.offsetHeight || processing.getClientRects().length) && window.getComputedStyle(processing).display !== 'none');
            const pageMeta = api.page.info();
            const correctInfo = info.total === total && info.from === expectedFrom && info.to === expectedTo;
            const correctPage = Number(pageMeta.page) === pageIndex && Number(pageMeta.length) === length;
            const signature = info.text + '|' + rows;
            if (correctInfo && correctPage && rows && !processingVisible && signature === lastSignature) stable++;
            else stable = 0;
            lastSignature = signature;
            if (correctInfo && correctPage && !processingVisible && stable >= 3) {
                return {ready:true, info, rows:table.querySelectorAll('tbody tr').length};
            }
        }
        const finalInfo = parseBizomTableInfo();
        throw new Error('Timed out waiting for Bizom page '+(pageIndex+1)+' to finish loading. Expected Showing '+expectedFrom+' to '+expectedTo+' of '+total+' entries; received "'+finalInfo.text+'". No acceptance action was performed.');
    }

    // --------------------------------------------------
    // DASHBOARD DATE RANGE -> BIZOM FILTER PANEL
    // --------------------------------------------------

    function isVisibleBizomControl(el) {
        return !!(el && !root.contains(el) && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
    }

    function bizomDisplayDate(isoDate) {
        const parts = String(isoDate || '').split('-');
        if (parts.length !== 3) return '';
        return parts[2]+'-'+parts[1]+'-'+parts[0];
    }

    function normaliseDateText(value) {
        return String(value || '').replace(/\s+/g,' ').trim();
    }

    function findVisibleExactText(selectors, expected) {
        const wanted = expected.toLowerCase();
        return [...document.querySelectorAll(selectors)].filter(isVisibleBizomControl).filter(el =>
            normaliseDateText(el.innerText || el.textContent || el.value).toLowerCase() === wanted
        );
    }

    async function waitForBizomTableReady(previousInfo, timeout=30000) {
        const began = Date.now();
        let stableSignature = '';
        let stableCount = 0;
        let sawRefresh = false;
        while (Date.now()-began < timeout) {
            await orderScanDelay(300);
            const table = document.getElementById('orderwithdatetable');
            const info = parseBizomTableInfo();
            const rows = table ? [...table.querySelectorAll('tbody tr')].map(row => {
                const cells = [...row.querySelectorAll('td')];
                return cells.map(cell => (cell.innerText || cell.textContent || '').trim()).join('~');
            }).join('||') : '';
            const processing = document.querySelector('#orderwithdatetable_processing, .dataTables_processing');
            const processingVisible = !!(processing && (processing.offsetWidth || processing.offsetHeight || processing.getClientRects().length) && window.getComputedStyle(processing).display !== 'none');
            if (info.text && info.text !== previousInfo) sawRefresh = true;
            const signature = info.text+'|'+rows;
            if (table && info.text && !processingVisible && signature === stableSignature) stableCount++;
            else stableCount = 0;
            stableSignature = signature;
            // Require a settled table and at least 1.5 seconds after the Update click.
            // The date controls and the actual rows are checked again by the caller/scanner.
            if (table && info.text && !processingVisible && stableCount >= 4 && Date.now()-began >= 1500) {
                return {ready:true, changed:sawRefresh, info};
            }
        }
        return {ready:false, changed:sawRefresh, info:parseBizomTableInfo()};
    }

    async function applyDashboardDateRangeToBizom() {
        if (!start || !end || start > end) throw new Error('Dashboard date range is invalid. Correct the dates before scanning.');
        if (!/\/orders\//i.test(location.pathname)) throw new Error('Open the Bizom Orders page before applying its date filter.');
        const from = bizomDisplayDate(start);
        const to = bizomDisplayDate(end);
        const expectedRange = from+' to '+to;

        // Bizom's diagnostic capture identified the real launcher as span#reportrange.
        // It is a span, not an input/button, and the daterangepicker instance is
        // attached directly to this element through jQuery data.
        const dateControl = document.querySelector('span#reportrange');
        if (!dateControl || !isVisibleBizomControl(dateControl)) {
            throw new Error('Bizom Date Range launcher span#reportrange was not found or is not visible. No date filter was changed.');
        }
        const dateLabelContainer = dateControl.closest('.ml-3.mt-3') || dateControl.parentElement;
        const labelText = normaliseDateText(dateLabelContainer && (dateLabelContainer.innerText || dateLabelContainer.textContent)).toLowerCase();
        if (!labelText.startsWith('date range')) {
            throw new Error('The #reportrange element is not inside the expected Date Range field. No date filter was changed.');
        }
        const jq = window.jQuery;
        let bizomPicker = null;
        try { bizomPicker = jq && jq(dateControl).data('daterangepicker'); } catch (_) { bizomPicker = null; }
        if (!bizomPicker || typeof bizomPicker.setStartDate !== 'function' || typeof bizomPicker.setEndDate !== 'function') {
            throw new Error('Bizom #reportrange does not expose the expected date-range picker instance. No date filter was changed.');
        }

        const beforeInfo = parseBizomTableInfo().text;
        // Open the exact Bizom date-range popup, then set the dashboard dates
        // through the picker's public API. Do not use guessed calendar-cell clicks.
        dateControl.click();
        await orderScanDelay(350);
        if (!bizomPicker.container || !bizomPicker.container[0] || !isVisibleBizomControl(bizomPicker.container[0])) {
            throw new Error('Bizom date-range popup did not become visible. No filter Update action was performed.');
        }
        if (typeof window.moment !== 'function') {
            throw new Error('Bizom Moment.js is unavailable; refusing to set dates through an unverified fallback.');
        }
        bizomPicker.setStartDate(window.moment(start,'YYYY-MM-DD'));
        bizomPicker.setEndDate(window.moment(end,'YYYY-MM-DD'));
        if (typeof bizomPicker.updateView === 'function') bizomPicker.updateView();
        if (typeof bizomPicker.updateCalendars === 'function') bizomPicker.updateCalendars();
        if (typeof bizomPicker.updateInputText === 'function') bizomPicker.updateInputText();

        const pickerStart = bizomPicker.startDate && bizomPicker.startDate.format ? bizomPicker.startDate.format('YYYY-MM-DD') : '';
        const pickerEnd = bizomPicker.endDate && bizomPicker.endDate.format ? bizomPicker.endDate.format('YYYY-MM-DD') : '';
        if (pickerStart !== start || pickerEnd !== end) {
            throw new Error('Bizom picker did not retain the exact requested dates. Expected '+start+' to '+end+'; picker reports '+pickerStart+' to '+pickerEnd+'. No Apply or filter Update action was performed.');
        }

        const activePickerContainer = bizomPicker.container[0];
        const exactApplyIn = container => [...container.querySelectorAll('button,a,input[type="button"],input[type="submit"],[role="button"]')]
            .filter(isVisibleBizomControl)
            .filter(el => normaliseDateText(el.innerText || el.textContent || el.value).toLowerCase() === 'apply');
        const scopedApply = exactApplyIn(activePickerContainer);
        if (scopedApply.length !== 1 || scopedApply[0].disabled || scopedApply[0].getAttribute('aria-disabled') === 'true') {
            throw new Error('Exactly one enabled Apply button could not be verified inside Bizom #reportrange popup. No filter Update action was performed.');
        }
        const applyButton = scopedApply[0];

        // Apply is scoped to the exact popup belonging to #reportrange.
        applyButton.click();
        await orderScanDelay(350);

        // Bizom diagnostic confirmed the exact main filter control:
        // <span id="update" class="btn btn-hash" onclick="getnewdata(1);">Update</span>
        // It is a SPAN, not a BUTTON. Target the exact ID and verify its structure
        // before invoking the site's own click handler.
        const updateControl = document.querySelector('span#update');
        if (!updateControl || !isVisibleBizomControl(updateControl)) {
            throw new Error('Bizom main filter control span#update was not found or is not visible. No order scan or acceptance action was performed.');
        }
        const updateClass = String(updateControl.className || '');
        const updateHandler = String(updateControl.getAttribute('onclick') || '');
        const updateText = normaliseDateText(updateControl.innerText || updateControl.textContent).toLowerCase();
        if (updateText !== 'update' || !/(^|\s)btn-hash(\s|$)/.test(updateClass) || !/getnewdata\s*\(\s*1\s*\)/.test(updateHandler)) {
            throw new Error('The #update element did not match the verified Bizom Update control structure. No order scan or acceptance action was performed.');
        }

        const oldInfo = parseBizomTableInfo().text || beforeInfo;
        updateControl.click();
        orderScanProgress = 'Bizom Update clicked automatically for '+expectedRange+' · waiting for the refreshed order table…';
        const progress = $('pa-order-scan-progress');
        if (progress) progress.textContent = orderScanProgress;

        const readyResult = await waitForBizomTableReady(oldInfo,30000);
        if (!readyResult.ready) {
            throw new Error('Bizom order table did not settle within 30 seconds after automatic Update. Current table summary: '+(readyResult.info.text || 'unavailable')+'. No acceptance action was performed.');
        }
        // Allow late server-side DataTables callbacks to finish before page-size verification.
        await orderScanDelay(1200);

        // Confirm the visible Date Range field reflects the selected dates before scanning.
        const displayed = normaliseDateText(dateControl.value || dateControl.innerText || dateControl.textContent);
        if (!displayed.includes(from) || !displayed.includes(to)) {
            throw new Error('Bizom date field does not visibly confirm '+expectedRange+'. Displayed value: '+(displayed || '(blank)'));
        }
        return {start,end,displayed,updated:true};
    }

    function parseOrderDateOnly(value) {
        const text = String(value || '').trim();
        let match = text.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
        if (match) return match[3]+'-'+String(match[2]).padStart(2,'0')+'-'+String(match[1]).padStart(2,'0');
        match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (match) return match[1]+'-'+String(match[2]).padStart(2,'0')+'-'+String(match[3]).padStart(2,'0');
        return '';
    }

    async function scanAllBizomOrders() {
        const table = document.getElementById('orderwithdatetable');
        if (!table) throw new Error('Orders table not found. Open Bizom Orders (/orders/newindex) first.');

        const jq = window.jQuery;
        let api = null;
        try {
            if (jq && jq.fn && jq.fn.dataTable && jq.fn.dataTable.isDataTable(table)) api = jq(table).DataTable();
        } catch (_) { api = null; }

        // Set page length through the DataTables API where possible, then verify the actual table.
        if (api) {
            api.page.len(100).draw();
            const lengthInfo = api.page.info();
            if (Number(lengthInfo.length) !== 100) throw new Error('Bizom did not apply the 100-row page size.');
            api.page('first').draw('page');
            // Wait for the first server-side page response, not merely the
            // DataTables API's immediately-updated page counter.
            const initialTotal = Number(lengthInfo.recordsDisplay);
            await waitForBizomDataTablePage(table, api, 0, initialTotal, 20000);
        } else {
            const lengthSelect = document.querySelector('#orderwithdatetable_length select, select[name="orderwithdatetable_length"]');
            if (!lengthSelect) throw new Error('Could not find Bizom page-size control.');
            lengthSelect.value = '100';
            lengthSelect.dispatchEvent(new Event('change',{bubbles:true}));
            const began = Date.now();
            let settled = false;
            while (Date.now()-began < 20000) {
                await orderScanDelay(180);
                const info = parseBizomTableInfo();
                const rows = table.querySelectorAll('tbody tr').length;
                const processing = document.querySelector('#orderwithdatetable_processing, .dataTables_processing');
                const busy = !!(processing && (processing.offsetWidth || processing.offsetHeight || processing.getClientRects().length) && window.getComputedStyle(processing).display !== 'none');
                if (info.total !== null && info.to === Math.min(100,info.total) && rows === info.to-info.from+1 && !busy) { settled=true; break; }
            }
            if (!settled) throw new Error('Bizom did not finish applying the 100-row page size within 20 seconds.');
        }

        const firstInfo = parseBizomTableInfo();
        if (!firstInfo.text || firstInfo.total === null) throw new Error('Could not verify Bizom table total from its information line.');
        const expectedFirstPageRows = Math.min(100,firstInfo.total);
        if (firstInfo.to !== expectedFirstPageRows && firstInfo.total > 0) {
            throw new Error('Page-size verification failed: expected up to '+expectedFirstPageRows+' visible rows on page 1, but Bizom reports '+firstInfo.to+'.');
        }
        const firstRead = readBizomOrderPage(table);
        if (firstRead.visibleRows !== firstInfo.to-firstInfo.from+1) {
            throw new Error('Visible row count does not match Bizom table information on the first page.');
        }

        const all = [];
        const issues = [];
        const seenIds = new Set();
        let pageCount = 0;
        let expectedTotal = firstInfo.total;

        if (api) {
            const pageInfo = api.page.info();
            const pages = Number(pageInfo.pages);
            if (!Number.isInteger(pages) || pages < 1 || Number(pageInfo.recordsDisplay) !== expectedTotal) {
                throw new Error('DataTables page metadata does not agree with the displayed total.');
            }
            for (let page=0; page<pages; page++) {
                api.page(page).draw('page');
                await waitForBizomDataTablePage(table, api, page, expectedTotal, 18000);
                const currentInfo = parseBizomTableInfo();
                const read = readBizomOrderPage(table);
                const expectedRows = currentInfo.from !== null ? currentInfo.to-currentInfo.from+1 : -1;
                if (currentInfo.total !== expectedTotal || read.visibleRows !== expectedRows) {
                    issues.push('Page '+(page+1)+': visible rows or total did not match Bizom table information.');
                }
                read.issues.forEach(issue=>issues.push('Page '+(page+1)+': '+issue));
                read.records.forEach(record=>{
                    record.pageIndex = page;
                    if (seenIds.has(record.id)) issues.push('Duplicate order ID encountered: '+record.id+'.');
                    else { seenIds.add(record.id); all.push(record); }
                });
                pageCount++;
                orderScanProgress = 'Scanning page '+(page+1)+' of '+pages+' · '+all.length+' unique orders';
                const progress = $('pa-order-scan-progress');
                if (progress) progress.textContent = orderScanProgress;
            }
            api.page('first').draw('page');
            await waitForBizomDataTablePage(table, api, 0, expectedTotal, 18000);
        } else {
            // Pagination fallback: follow Bizom's Next control until it is disabled.
            let safety = 0;
            while (safety++ < 500) {
                const currentInfo = parseBizomTableInfo();
                const read = readBizomOrderPage(table);
                const expectedRows = currentInfo.from !== null ? currentInfo.to-currentInfo.from+1 : -1;
                if (currentInfo.total !== expectedTotal || read.visibleRows !== expectedRows) issues.push('Pagination page '+(pageCount+1)+' failed row-count validation.');
                read.issues.forEach(issue=>issues.push('Page '+(pageCount+1)+': '+issue));
                read.records.forEach(record=>{
                    record.pageIndex = pageCount;
                    if (seenIds.has(record.id)) issues.push('Duplicate order ID encountered: '+record.id+'.');
                    else { seenIds.add(record.id); all.push(record); }
                });
                pageCount++;
                orderScanProgress = 'Scanning page '+pageCount+' · '+all.length+' unique orders';
                const progress = $('pa-order-scan-progress');
                if (progress) progress.textContent = orderScanProgress;
                const next = document.querySelector('#orderwithdatetable_paginate .next, .dataTables_paginate .paginate_button.next');
                if (!next || next.classList.contains('disabled') || next.getAttribute('aria-disabled')==='true') break;
                const before = currentInfo.text;
                next.click();
                if (!await waitForOrderTableChange(before)) throw new Error('Bizom pagination did not advance after clicking Next.');
                if (pageCount >= 500) throw new Error('Safety stop: pagination exceeded 500 pages.');
            }
            const first = document.querySelector('#orderwithdatetable_paginate .first, .dataTables_paginate .paginate_button.first');
            if (first && !first.classList.contains('disabled')) { first.click(); await orderScanDelay(500); }
        }

        const uniqueCount = all.length;
        const dateIssues = [];
        all.forEach(record => {
            const orderDate = parseOrderDateOnly(record.fields['Order Date'] || record.fields['ORDER DATE'] || '');
            if (!orderDate) dateIssues.push('Order '+record.id+': Order Date could not be parsed; date-range safety cannot be verified.');
            else if (orderDate < start || orderDate > end) dateIssues.push('Order '+record.id+': Order Date '+orderDate+' falls outside selected range '+start+' to '+end+'.');
        });
        dateIssues.forEach(issue=>issues.push(issue));
        const countMatches = uniqueCount === expectedTotal;
        if (!countMatches) issues.push('Unique scanned orders ('+uniqueCount+') do not match Bizom total ('+expectedTotal+').');
        const statusCounts = {};
        all.forEach(record=>{
            const normalized = normalizeOrderStatus(record.status);
            statusCounts[normalized] = (statusCounts[normalized] || 0)+1;
        });
        const checkboxIssues = all.filter(record=>record.checkboxCount !== 1 || record.checkboxChecked);
        checkboxIssues.forEach(record=>{
            if (record.checkboxCount !== 1) issues.push('Order '+record.id+': row checkbox mapping is not exactly one.');
            if (record.checkboxChecked) issues.push('Order '+record.id+': row checkbox was already selected; scan is not safe for an acceptance preview.');
        });
        const complete = countMatches && issues.length===0 && checkboxIssues.length===0 && all.every(record=>record.status && record.status!=='Unknown');
        return {
            timestamp:new Date().toISOString(),total:expectedTotal,uniqueCount,pageCount,
            pageLength:100,statusCounts,records:all,issues,complete,
            dateRange:{start,end}, eligiblePlaced:complete ? all.filter(record=>normalizeOrderStatus(record.status)==='Placed') : [],
            scope:location.pathname
        };
    }

    function normalizeOrderStatus(status) {
        const value = String(status || '').replace(/\s+/g,' ').trim().toLowerCase();
        if (value === 'placed') return 'Placed';
        if (value === 'accepted') return 'Accepted';
        if (value === 'fulfilled') return 'Fulfilled';
        if (value === 'partial fulfilled' || value === 'partially fulfilled') return 'Partially Fulfilled';
        if (value === 'rejected') return 'Rejected';
        if (value === 'pendingfromerp' || value === 'pending from erp') return 'Pending From ERP';
        return value ? value.replace(/\b\w/g,c=>c.toUpperCase()) : 'Unknown';
    }

    function applyOrderScanReport(report) {
        orderScanReport = report;
        orderScanMeta = {
            complete:!!report.complete, timestamp:report.timestamp, total:report.total,
            uniqueCount:report.uniqueCount, pageCount:report.pageCount,
            dateRange:report.dateRange, orderIds:report.records.map(record=>String(record.id))
        };
        const byId = new Map(orderSnapshots.map(item=>[String(item.id),item]));
        report.records.forEach(record=>byId.set(String(record.id),{
            id:record.id,detailUrl:record.detailUrl,fields:record.fields,
            capturedAt:record.capturedAt,sourcePath:record.sourcePath
        }));
        orderSnapshots = [...byId.values()].sort((a,b)=>String(b.id).localeCompare(String(a.id),undefined,{numeric:true})).slice(0,10000);
        persist();
    }

    async function runFullOrderScan() {
        if (orderScanBusy || orderActionBusy || reviewScanBusy) return;
        if (!/\/orders\//i.test(location.pathname)) {
            orderCaptureNotice = 'Open Bizom Orders (/orders/newindex) before running the full scan.';
            render();
            return;
        }
        orderScanBusy = true;
        orderScanMeta = null;
        orderScanProgress = 'Preparing full-page scan…';
        orderCaptureNotice = 'Full order scan started. No Bizom records will be changed.';
        render();
        try {
            orderScanProgress = 'Applying dashboard dates to Bizom…';
            render();
            await applyDashboardDateRangeToBizom();
            const report = await scanAllBizomOrders();
            applyOrderScanReport(report);
            const stateSummary = Object.entries(report.statusCounts).map(([state,count])=>state+': '+count).join(', ') || 'No statuses read';
            orderCaptureNotice = (report.complete ? 'COMPLETE SCAN' : 'INCOMPLETE SCAN')+
                ' · '+report.uniqueCount+'/'+report.total+' unique orders across '+report.pageCount+' page(s). '+stateSummary+'. '+
                (report.complete ? 'Acceptance preview is available; no transactions were performed.' : 'Acceptance is blocked until every scan issue is resolved.');
            persist();
        } catch (error) {
            orderScanReport = null;
            orderCaptureNotice = 'FULL SCAN FAILED: '+(error && error.message ? error.message : String(error));
        } finally {
            orderScanBusy = false;
            orderScanProgress = '';
            render();
        }
    }

    // --------------------------------------------------
    // CONTROLLED ACCEPTANCE: ONE ORDER, OK COMMENT, THEN FULL VERIFY
    // --------------------------------------------------

    function visibleBizomDialog() {
        const selectors = ['.modal.show','.modal.in','[role="dialog"]','.swal2-popup','.bootbox'];
        for (const selector of selectors) {
            const found = [...document.querySelectorAll(selector)].find(el =>
                !root.contains(el) && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
            );
            if (found) return found;
        }
        return null;
    }

    async function completeBizomAcceptanceComment(modal, orderId) {
        if (!modal || !modal.isConnected) throw new Error('The Bizom comment dialog is no longer available.');

        // Identify the comment editor without touching the red X or Close control.
        const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
        const editors = [...modal.querySelectorAll('textarea, input:not([type]), input[type="text"], [contenteditable="true"]')]
            .filter(visible)
            .filter(el => !el.disabled && el.getAttribute('aria-hidden') !== 'true');
        const score = el => {
            const meta = [el.getAttribute('placeholder'),el.getAttribute('aria-label'),el.getAttribute('name'),el.id,
                el.getAttribute('title'),
                el.labels ? [...el.labels].map(label=>label.innerText || label.textContent).join(' ') : '',
                el.parentElement ? el.parentElement.innerText || el.parentElement.textContent : '']
                .join(' ').toLowerCase();
            return /comment|remarks|reason/.test(meta) ? 2 : 0;
        };
        let editor = null;
        const stronglyMatched = editors.filter(el=>score(el)===2);
        if (stronglyMatched.length === 1) editor = stronglyMatched[0];
        else if (stronglyMatched.length > 1) throw new Error('More than one possible comment field was found. Dialog left open for manual review.');
        else if (editors.length === 1) editor = editors[0];
        else throw new Error('Could not identify exactly one safe comment input. Dialog left open; no Save Changes click was made.');

        if (editor.isContentEditable) {
            editor.textContent = 'OK';
        } else {
            const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto,'value')?.set;
            if (setter) setter.call(editor,'OK'); else editor.value = 'OK';
        }
        editor.dispatchEvent(new Event('input',{bubbles:true}));
        editor.dispatchEvent(new Event('change',{bubbles:true}));
        await orderScanDelay(180);
        const entered = editor.isContentEditable ? editor.textContent.trim() : String(editor.value || '').trim();
        if (entered !== 'OK') throw new Error('Bizom comment field did not retain the exact text OK. Dialog left open; Save Changes was not clicked.');

        const buttons = [...modal.querySelectorAll('button, input[type="button"], input[type="submit"], a')]
            .filter(visible)
            .filter(el => !el.disabled && el.getAttribute('aria-disabled') !== 'true')
            .filter(el => String(el.innerText || el.textContent || el.value || '').replace(/\s+/g,' ').trim().toLowerCase() === 'save changes');
        if (buttons.length !== 1) throw new Error('Expected exactly one visible Save Changes button in the comment dialog; found '+buttons.length+'. Dialog left open.');

        orderActionNotice = 'Comment OK entered for order '+orderId+'. Saving acceptance comment…';
        render();
        buttons[0].click();
        const started = Date.now();
        while (Date.now()-started < 12000) {
            await orderScanDelay(250);
            if (!modal.isConnected || !visible(modal)) return true;
        }
        throw new Error('Save Changes was clicked, but the comment dialog did not close. Do not retry acceptance; inspect Bizom.');
    }

    function getOrderRowId(row) {
        const cells = [...row.querySelectorAll('td')];
        const dataCells = cells[0] && cells[0].querySelector('input[type="checkbox"]') ? cells.slice(1) : cells;
        const first = dataCells[0];
        const link = first ? first.querySelector('a[href]') : null;
        return String((link && (link.innerText || link.textContent)) || (first && (first.innerText || first.textContent)) || '').replace(/\s+/g,' ').trim();
    }

    async function findLiveOrderRowById(orderId) {
        const table = document.getElementById('orderwithdatetable');
        if (!table) throw new Error('Bizom Orders table is not available.');
        const jq = window.jQuery;
        let api = null;
        try {
            if (jq && jq.fn && jq.fn.dataTable && jq.fn.dataTable.isDataTable(table)) api = jq(table).DataTable();
        } catch (_) {}
        if (!api) throw new Error('The live DataTables API is unavailable; refusing an unverified row lookup.');
        api.page.len(100).draw();
        const initialInfo = api.page.info();
        const initialTotal = Number(initialInfo.recordsDisplay);
        if (Number(initialInfo.length) !== 100 || !Number.isFinite(initialTotal)) {
            throw new Error('The live table page size or total changed during acceptance lookup.');
        }
        await waitForBizomDataTablePage(table, api, 0, initialTotal, 20000);
        const info = api.page.info();
        if (Number(info.length) !== 100 || Number(info.recordsDisplay) !== parseBizomTableInfo().total) {
            throw new Error('The live table page size or total changed during acceptance lookup.');
        }
        for (let page=0; page<Number(info.pages); page++) {
            api.page(page).draw('page');
            await waitForBizomDataTablePage(table, api, page, initialTotal, 20000);
            const rows = [...table.querySelectorAll('tbody tr')];
            for (const row of rows) {
                if (getOrderRowId(row) !== String(orderId)) continue;
                const record = readBizomOrderPage(table).records.find(item=>String(item.id)===String(orderId));
                if (!record) throw new Error('The target order status could not be read from its live row.');
                return {row,record,page};
            }
        }
        api.page('first').draw('page');
        await orderScanDelay(300);
        return null;
    }

    async function refreshOrdersAfterAction() {
        const report = await scanAllBizomOrders();
        applyOrderScanReport(report);
        return report;
    }

    // Start or resume one global queue across all mapped representatives.
    // A saved READY queue on the order-list page is resumed by opening its current order.
    // Legacy entry point retained for compatibility; normal fulfillment is now V8.3-only.
    async function startAutomaticFulfilmentQueue() {
        return startV83FulfilmentQueue();
    }

    async function verifyPendingAcceptance() {
        if (!pendingAcceptanceId || orderActionBusy) return;
        orderActionBusy = true;
        orderActionNotice = 'Running a fresh all-pages verification for order '+pendingAcceptanceId+'…';
        render();
        try {
            const id = pendingAcceptanceId;
            const report = await refreshOrdersAfterAction();
            const record = report.records.find(item=>String(item.id)===String(id));
            if (!report.complete) {
                orderActionNotice = 'VERIFICATION INCOMPLETE for order '+id+'. The full scan found issues; do not retry the acceptance action.';
                return;
            }
            const state = record ? normalizeOrderStatus(record.status) : 'Not Found';
            if (state === 'Accepted') {
                lastAcceptanceAttempt = {id,state,verifiedAt:new Date().toISOString()};
                pendingAcceptanceId = '';
                orderActionNotice = 'ACCEPTANCE VERIFIED: order '+id+' now shows Accepted. No fulfilment or invoice action was performed.';
            } else {
                orderActionNotice = 'NOT YET VERIFIED: order '+id+' currently shows '+state+'. No second acceptance attempt was sent. Review Bizom before taking any further action.';
            }
        } catch (error) {
            orderActionNotice = 'VERIFICATION ERROR: '+(error && error.message ? error.message : String(error))+'. Do not repeat the acceptance action until the order status is checked.';
        } finally {
            orderActionBusy = false;
            render();
        }
    }

    function paReviewFilterPlacedForAcceptance(records, reviewRecords, reviewEnabled=true) {
        const reviews=reviewRecords&&typeof reviewRecords==='object'?reviewRecords:{};
        return (records||[]).filter(record=>{
            const review=reviews[String(record&&record.id||'')];
            if(!reviewEnabled||!review)return true;
            const lines=Array.isArray(review.lines)?review.lines:[];
            const marked=new Set(Array.isArray(review.removeLineKeys)?review.removeLineKeys:[]);
            const allLinesMarked=lines.length>0&&lines.every(line=>marked.has(line.lineKey));
            return !(review.hold===true||allLinesMarked);
        });
    }

    function getPlacedOrdersAllowedForAcceptance(records) {
        return paReviewFilterPlacedForAcceptance(records,orderReviewState.orders,featureIsEnabled('orderReview'));
    }

    async function acceptOnePlacedOrderTest() {
        if (orderActionBusy || orderScanBusy || reviewScanBusy) return;
        const reviewQueue=paReviewLoadQueue();
        if(paReviewBlocksOtherWorkflows(reviewQueue)){orderActionNotice='Acceptance is blocked while a reviewed-removal queue is active or its paused invoice needs manual verification and release.';render();return;}
        if (!/\/orders\//i.test(location.pathname)) {
            orderActionNotice = 'Open Bizom Orders (/orders/newindex) before starting the acceptance test.';
            render();
            return;
        }
        const confirmed = window.confirm(
            'REAL BIZOM ACTION — ONE ORDER ONLY\n\n' +
            'Powers Assets will refresh the complete order scan, locate the first order still in Placed status, select only its row checkbox and click Bizom Accept once.\n\n' +
            'It will NOT accept all 67 orders, reject anything, fulfil orders or create invoices.\n\nContinue with this one-order test?'
        );
        if (!confirmed) return;

        orderActionBusy = true;
        orderActionNotice = 'Refreshing all Bizom pages before the one-order acceptance test…';
        render();
        try {
            const fresh = await scanAllBizomOrders();
            applyOrderScanReport(fresh);
            if (!fresh.complete) throw new Error('Fresh all-pages scan is incomplete. Acceptance is blocked.');
            const allowedPlaced=getPlacedOrdersAllowedForAcceptance(fresh.eligiblePlaced);
            if (!allowedPlaced.length) throw new Error('No Placed orders are eligible for acceptance. The complete scan found '+fresh.eligiblePlaced.length+' Placed order(s), but all are either on an Order Review compliance HOLD or otherwise excluded. No order was selected or accepted.');

            const table = document.getElementById('orderwithdatetable');
            const checked = table ? [...table.querySelectorAll('input[type="checkbox"]')].filter(box=>box.checked) : [];
            if (checked.length) throw new Error('One or more Bizom table checkboxes are already selected. Clear the selection manually, then run a fresh scan.');

            const candidate = allowedPlaced[0];
            orderActionNotice = 'Locating order '+candidate.id+' and rechecking its live status…';
            render();
            const located = await findLiveOrderRowById(candidate.id);
            if (!located) throw new Error('Could not locate the selected Placed order in the live table.');
            if (normalizeOrderStatus(located.record.status) !== 'Placed') throw new Error('Order '+candidate.id+' is no longer Placed. Current status: '+located.record.status+'.');

            const rowBoxes = [...located.row.querySelectorAll('input[type="checkbox"]')].filter(el=>!!(el.offsetWidth || el.offsetHeight || el.getClientRects().length));
            if (rowBoxes.length !== 1) throw new Error('Expected exactly one visible checkbox in order '+candidate.id+' row; found '+rowBoxes.length+'.');
            rowBoxes[0].click();
            await orderScanDelay(300);
            if (!rowBoxes[0].checked) throw new Error('Bizom did not confirm selection of order '+candidate.id+'. Accept was not clicked.');

            const acceptButtons = [...document.querySelectorAll('button._acceptbutton, ._acceptbutton')].filter(el=>
                !root.contains(el) && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
            );
            if (acceptButtons.length !== 1 || acceptButtons[0].disabled || acceptButtons[0].getAttribute('aria-disabled')==='true') {
                rowBoxes[0].click();
                throw new Error('Bizom Accept control was missing, ambiguous or disabled. The row selection was cleared; no acceptance action was sent.');
            }

            pendingAcceptanceId = String(candidate.id);
            lastAcceptanceAttempt = {id:String(candidate.id),state:'Action sent; verification pending',attemptedAt:new Date().toISOString()};
            orderActionNotice = 'Sending one acceptance action for order '+candidate.id+'…';
            render();
            acceptButtons[0].click();
            await orderScanDelay(2200);

            const commentDialog = visibleBizomDialog();
            if (commentDialog) {
                await completeBizomAcceptanceComment(commentDialog,candidate.id);
                orderActionNotice = 'Bizom comment saved as OK for order '+candidate.id+'. Running full acceptance verification…';
                render();
                await orderScanDelay(900);
            }

            const report = await refreshOrdersAfterAction();
            const verified = report.records.find(item=>String(item.id)===String(candidate.id));
            if (!report.complete) {
                orderActionNotice = 'Acceptance action was sent for order '+candidate.id+', but the full verification scan is incomplete. Do not retry; inspect the order in Bizom.';
            } else if (verified && normalizeOrderStatus(verified.status)==='Accepted') {
                pendingAcceptanceId = '';
                lastAcceptanceAttempt = {id:String(candidate.id),state:'Accepted',verifiedAt:new Date().toISOString()};
                orderActionNotice = 'SUCCESS — order '+candidate.id+' is verified as Accepted. This was one order only. Fulfilment and invoice creation were not touched.';
            } else {
                orderActionNotice = 'The Accept action was sent for order '+candidate.id+', but Bizom currently reports '+(verified?verified.status:'order not found')+'. No retry was sent. Inspect Bizom before proceeding.';
            }
        } catch (error) {
            orderActionNotice = 'ACCEPTANCE TEST STOPPED: '+(error && error.message ? error.message : String(error));
        } finally {
            orderActionBusy = false;
            render();
        }
    }

    // --------------------------------------------------
    // BULK ACCEPTANCE: PLACED ORDERS ONLY, ONE BATCH PER PAGE
    // --------------------------------------------------

    async function acceptAllPlacedOrders() {
        if (orderActionBusy || orderScanBusy || reviewScanBusy) return;
        const reviewQueue=paReviewLoadQueue();
        if(paReviewBlocksOtherWorkflows(reviewQueue)){orderActionNotice='Bulk acceptance is blocked while a reviewed-removal queue is active or its paused invoice needs manual verification and release.';render();return;}
        if (!/\/orders\//i.test(location.pathname)) {
            orderActionNotice = 'Open Bizom Orders (/orders/newindex) before starting bulk acceptance.';
            render();
            return;
        }

        orderActionBusy = true;
        let acceptedCount = 0;
        let batchCount = 0;
        const acceptedIds = [];
        orderActionNotice = 'Refreshing every Bizom page before bulk acceptance…';
        render();

        try {
            orderActionNotice = 'Applying the selected dashboard date range to Bizom…';
            render();
            await applyDashboardDateRangeToBizom();
            let fresh = await scanAllBizomOrders();
            applyOrderScanReport(fresh);
            if (!fresh.complete) throw new Error('Fresh all-pages scan is incomplete. Bulk acceptance is blocked.');
            const initialEligiblePlaced=getPlacedOrdersAllowedForAcceptance(fresh.eligiblePlaced);
            if (!initialEligiblePlaced.length) {
                const held=fresh.eligiblePlaced.length;
                orderActionNotice = held
                    ? 'Nothing to accept: all '+held+' Placed order(s) are on Order Review compliance HOLD. Remove the HOLD only after reviewing the order contents.'
                    : 'Nothing to accept: the complete scan found no orders in Placed status.';
                return;
            }

            const initialCount = initialEligiblePlaced.length;
            const initiallyHeld=fresh.eligiblePlaced.length-initialEligiblePlaced.length;
            const confirmed = window.confirm(
                'REAL BIZOM BULK ACTION\n\n' +
                'Selected Order Date range: '+start+' through '+end+'.\n' +
                'The complete scan found '+initialCount+' Placed order(s) eligible for acceptance within that range. '+initiallyHeld+' order(s) are on compliance HOLD and will be skipped.\n\n' +
                'Powers Assets will select ONLY eligible Placed orders, in page-sized batches, and click Bizom Accept once per batch. ' +
                'For each batch it will enter exactly OK and click Save Changes, then rescan every page to verify the result.\n\n' +
                'It will NOT select Accepted, Fulfilled or Rejected orders. It will NOT fulfil orders or create invoices.\n\n' +
                'Continue with bulk acceptance?'
            );
            if (!confirmed) {
                orderActionNotice = 'Bulk acceptance cancelled. No Bizom order was changed.';
                return;
            }

            while (batchCount < 500) {
                // Re-scan before every batch. This prevents stale page positions or statuses
                // from being used after Bizom has changed the order list.
                fresh = await scanAllBizomOrders();
                applyOrderScanReport(fresh);
                if (!fresh.complete) throw new Error('A fresh all-pages scan became incomplete. Stopped before the next batch.');
                const allowedPlaced=getPlacedOrdersAllowedForAcceptance(fresh.eligiblePlaced);
                if (!allowedPlaced.length) break;

                const pageIndexes = allowedPlaced
                    .map(record => Number(record.pageIndex))
                    .filter(Number.isInteger);
                if (pageIndexes.length !== allowedPlaced.length) {
                    throw new Error('The scanner could not map every Placed order to a page. Bulk acceptance stopped.');
                }
                const targetPage = Math.min(...pageIndexes);
                const targets = allowedPlaced.filter(record => Number(record.pageIndex) === targetPage);
                const targetIds = targets.map(record => String(record.id));
                if (!targetIds.length) throw new Error('No eligible orders were mapped to the next page batch.');

                const table = document.getElementById('orderwithdatetable');
                const jq = window.jQuery;
                let api = null;
                try {
                    if (jq && jq.fn && jq.fn.dataTable && jq.fn.dataTable.isDataTable(table)) api = jq(table).DataTable();
                } catch (_) {}
                if (!table || !api) throw new Error('Bizom DataTables API is unavailable. Refusing an unverified bulk selection.');
                api.page.len(100).draw();
                const pageInfoBeforeWait = api.page.info();
                if (Number(pageInfoBeforeWait.length) !== 100 || Number(pageInfoBeforeWait.recordsDisplay) !== fresh.total) {
                    throw new Error('Live DataTables page size or total no longer matches the verified full scan.');
                }
                await waitForBizomDataTablePage(table, api, 0, fresh.total, 20000);
                const pageInfo = api.page.info();
                if (Number(pageInfo.length) !== 100 || Number(pageInfo.recordsDisplay) !== fresh.total || Number(pageInfo.pages) !== fresh.pageCount) {
                    throw new Error('Live DataTables page size, total or page count no longer matches the verified full scan.');
                }
                if (targetPage < 0 || targetPage >= Number(pageInfo.pages)) {
                    throw new Error('The target page no longer exists. A fresh scan is required.');
                }
                api.page(targetPage).draw('page');
                await waitForBizomDataTablePage(table, api, targetPage, fresh.total, 20000);

                const livePageInfo = parseBizomTableInfo();
                const liveRead = readBizomOrderPage(table);
                const expectedLiveRows = livePageInfo.from !== null ? livePageInfo.to-livePageInfo.from+1 : -1;
                if (livePageInfo.total !== fresh.total || liveRead.visibleRows !== expectedLiveRows) {
                    throw new Error('Live target-page row count does not match Bizom pagination metadata.');
                }
                const liveById = new Map(liveRead.records.map(record => [String(record.id),record]));
                const rowById = new Map();
                [...table.querySelectorAll('tbody tr')].forEach(row => {
                    const id = getOrderRowId(row);
                    if (id) {
                        if (rowById.has(id)) throw new Error('Duplicate live row for order '+id+'.');
                        rowById.set(id,row);
                    }
                });

                // Before selecting anything, require a clean, unselected table page.
                const prechecked = [...table.querySelectorAll('tbody input[type="checkbox"]')].filter(box => box.checked);
                if (prechecked.length) throw new Error('Bizom already has '+prechecked.length+' selected row checkbox(es). Clear them manually; no bulk action was sent.');

                const selectedBoxes = [];
                for (const id of targetIds) {
                    const record = liveById.get(id);
                    const row = rowById.get(id);
                    if (!record || !row) throw new Error('Placed order '+id+' is missing from its expected live page.');
                    if (normalizeOrderStatus(record.status) !== 'Placed') {
                        throw new Error('Order '+id+' is no longer Placed. Current status: '+record.status+'.');
                    }
                    const boxes = [...row.querySelectorAll('input[type="checkbox"]')].filter(el =>
                        !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
                    );
                    if (boxes.length !== 1 || boxes[0].disabled) {
                        throw new Error('Order '+id+' does not have exactly one usable row checkbox.');
                    }
                    selectedBoxes.push({id,box:boxes[0]});
                }

                orderActionNotice = 'Selecting '+targetIds.length+' Placed order(s) on page '+(targetPage+1)+'…';
                render();
                for (const item of selectedBoxes) item.box.click();
                await orderScanDelay(350);

                const wrongSelections = [...table.querySelectorAll('tbody tr')].filter(row => {
                    const id = getOrderRowId(row);
                    const checked = [...row.querySelectorAll('input[type="checkbox"]')].some(box => box.checked);
                    return checked && !targetIds.includes(id);
                });
                const missedSelections = selectedBoxes.filter(item => !item.box.checked);
                const actualChecked = [...table.querySelectorAll('tbody input[type="checkbox"]')].filter(box => box.checked);
                if (wrongSelections.length || missedSelections.length || actualChecked.length !== targetIds.length) {
                    // Clear only the checkboxes this workflow itself selected.
                    selectedBoxes.forEach(item => { if (item.box.checked) item.box.click(); });
                    throw new Error('Checkbox verification failed: selected '+actualChecked.length+' but expected exactly '+targetIds.length+' Placed orders. Accept was not clicked.');
                }

                const acceptButtons = [...document.querySelectorAll('button._acceptbutton, ._acceptbutton')].filter(el =>
                    !root.contains(el) && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
                );
                if (acceptButtons.length !== 1 || acceptButtons[0].disabled || acceptButtons[0].getAttribute('aria-disabled') === 'true') {
                    selectedBoxes.forEach(item => { if (item.box.checked) item.box.click(); });
                    throw new Error('Bizom Accept control was missing, ambiguous or disabled. The batch selection was cleared; no acceptance action was sent.');
                }

                batchCount++;
                orderActionNotice = 'Sending one Accept action for '+targetIds.length+' Placed order(s) on page '+(targetPage+1)+'…';
                render();
                acceptButtons[0].click();
                await orderScanDelay(2200);

                const commentDialog = visibleBizomDialog();
                if (!commentDialog) {
                    // The action may have been applied even if the expected dialog did not appear.
                    const afterMissingDialog = await refreshOrdersAfterAction();
                    const states = targetIds.map(id => {
                        const record = afterMissingDialog.records.find(item => String(item.id) === id);
                        return {id,state:record ? normalizeOrderStatus(record.status) : 'Not Found'};
                    });
                    const allAccepted = afterMissingDialog.complete && states.every(item => item.state === 'Accepted');
                    if (allAccepted) acceptedIds.push(...targetIds);
                    orderActionNotice = (allAccepted ? 'BATCH STATUS VERIFIED, BUT COMMENT DIALOG DID NOT APPEAR' : 'BATCH RESULT UNCERTAIN') +
                        ' for '+targetIds.length+' order(s). '+states.map(item => item.id+': '+item.state).join('; ')+
                        '. Stopped without starting another batch. Inspect Bizom and the comments before continuing.';
                    return;
                }

                await completeBizomAcceptanceComment(commentDialog,targetIds.length+' orders');
                orderActionNotice = 'Saved OK comment for batch '+batchCount+'. Verifying all target orders across every page…';
                render();
                await orderScanDelay(700);

                const verifiedReport = await refreshOrdersAfterAction();
                if (!verifiedReport.complete) throw new Error('The post-batch all-pages verification is incomplete. Do not retry this batch.');
                const verification = targetIds.map(id => {
                    const record = verifiedReport.records.find(item => String(item.id) === id);
                    return {id,state:record ? normalizeOrderStatus(record.status) : 'Not Found'};
                });
                const failed = verification.filter(item => item.state !== 'Accepted');
                if (failed.length) {
                    throw new Error('Batch was sent, but '+failed.length+' order(s) were not verified as Accepted: '+
                        failed.map(item => item.id+' ('+item.state+')').join(', ')+'. Stopped; no retry was sent.');
                }

                acceptedCount += targetIds.length;
                acceptedIds.push(...targetIds);
                orderActionNotice = 'Verified batch '+batchCount+': '+targetIds.length+' order(s) Accepted. '+acceptedCount+' verified so far. Checking for remaining Placed orders…';
                render();
            }

            if (batchCount >= 500) throw new Error('Safety stop: bulk acceptance reached 500 batches.');
            const finalReport = await refreshOrdersAfterAction();
            if (!finalReport.complete) throw new Error('Final all-pages verification is incomplete.');
            const remainingEligible=getPlacedOrdersAllowedForAcceptance(finalReport.eligiblePlaced);
            const remainingHeld=finalReport.eligiblePlaced.length-remainingEligible.length;
            if (remainingEligible.length) {
                throw new Error('Bulk acceptance stopped with '+remainingEligible.length+' non-held Placed order(s) still remaining. No further action was sent.');
            }
            orderActionNotice = 'BULK ACCEPTANCE COMPLETE — '+acceptedCount+' order(s) accepted and individually verified across '+batchCount+' page batch(es). '+remainingHeld+' Placed order(s) remain intentionally excluded by compliance HOLD. No fulfilment or invoice action was performed.';
        } catch (error) {
            orderActionNotice = 'BULK ACCEPTANCE STOPPED: '+(error && error.message ? error.message : String(error));
        } finally {
            orderActionBusy = false;
            render();
        }
    }

    function orderField(order,key) {
        const fields = order && order.fields ? order.fields : {};
        const wanted = key.toLowerCase();
        const actual = Object.keys(fields).find(name => name.toLowerCase() === wanted);
        return actual ? fields[actual] : '';
    }

    // --------------------------------------------------
    // FULFILMENT CENTRE - READ-ONLY QUEUE / PLANNING FOUNDATION
    // --------------------------------------------------

    function matchOrderRepresentative(order) {
        const label = String(orderField(order,'User') || orderField(order,'Rep') || '').trim().toLowerCase();
        if (!label) return null;
        const matches = repStock.reps.filter(rep => {
            const name = String(rep.name || '').trim().toLowerCase();
            const employee = String(rep.employeeId || '').trim().toLowerCase();
            const bizomUser = String(rep.bizomUserId || '').trim().toLowerCase();
            const username = String(rep.username || '').trim().toLowerCase();
            return label === name || (employee && label.includes(employee)) ||
                (bizomUser && label.includes(bizomUser)) || (username && label.includes(username)) ||
                (name && label.includes(name));
        });
        // Prefer the full Bizom Users directory record over an older manually
        // created duplicate with the same display name. This matters because
        // rep stock is isolated by the rep record ID.
        matches.sort((a,b) => {
            const score = rep => (repStock.movements.some(m=>m.repId===rep.id) ? 16 : 0) +
                (rep.bizomUserId ? 8 : 0) + (rep.username ? 4 : 0) +
                (rep.userSource === 'Bizom Users DataTable scan' ? 2 : 0) +
                (rep.designation ? 1 : 0);
            return score(b)-score(a);
        });
        return matches[0] || null;
    }

    function renderFulfilmentDetailCapture(orderId) {
        const capture = fulfilmentDetailCaptures[String(orderId)];
        if (!capture) return '';
        const tables = (capture.tables || []).map((table,index) => `<div class="pa-small" style="margin-top:7px"><b>Table ${index+1}: ${escapeHTML(table.headers.join(' | ') || 'No column headings')}</b>${table.rows.slice(0,12).map(row=>`<div>${escapeHTML(row.join(' · '))}</div>`).join('')}${table.rows.length>12?`<div>…and ${table.rows.length-12} more rows</div>`:''}</div>`).join('');
        const forms = (capture.formFields || []).map(field=>`<div class="pa-small">${escapeHTML(field.label || field.name || field.id || field.type)}: ${escapeHTML(field.value || '—')} <span style="opacity:.7">(${escapeHTML(field.type || field.tag)})</span></div>`).join('');
        return `<div class="pa-card" style="margin-top:8px"><b>Captured Bizom detail · ${escapeHTML(capture.capturedAt || '')}</b><div class="pa-good pa-small">Read-only capture · HTTP ${escapeHTML(capture.httpStatus || '')} · ${capture.tables.length} table(s) · ${capture.formFields.length} form field(s)</div><div class="pa-small">Page heading: ${escapeHTML(capture.heading || 'Not detected')}</div>${tables || '<div class="pa-warn pa-small">No HTML tables were detected on this order page.</div>'}<details style="margin-top:7px"><summary>View fulfilment form fields</summary>${forms || '<div class="pa-small">No form fields detected.</div>'}</details><div class="pa-small">${escapeHTML(capture.note || '')}</div></div>`;
    }

    async function captureFulfilmentOrderDetail(orderId) {
        if (fulfilmentDetailBusy) return;
        const order = orderSnapshots.find(item => String(item.id) === String(orderId));
        if (!order || !order.detailUrl) {
            fulfilmentDetailNotice = 'Order ' + orderId + ': no verified same-origin Bizom detail link was captured. Run a fresh order scan.';
            render();
            return;
        }
        let url;
        try { url = new URL(order.detailUrl, location.origin); }
        catch (_) { url = null; }
        if (!url || url.origin !== location.origin || !/^\/orders\/view\/\d+/.test(url.pathname)) {
            fulfilmentDetailNotice = 'Order ' + orderId + ': detail URL failed the same-origin safety check.';
            render();
            return;
        }
        fulfilmentDetailBusy = true;
        fulfilmentDetailCurrentId = String(orderId);
        fulfilmentDetailNotice = 'Reading order ' + orderId + ' from Bizom. No transaction action will be submitted.';
        render();
        try {
            const response = await fetch(url.href, {method:'GET', credentials:'same-origin', headers:{'Accept':'text/html'}});
            if (!response.ok) throw new Error('Bizom returned HTTP ' + response.status);
            const html = await response.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const parsedTables = Array.from(doc.querySelectorAll('table')).slice(0,30).map(table => {
                const rows = Array.from(table.querySelectorAll('tr')).slice(0,121);
                const headers = Array.from(rows[0]?.querySelectorAll('th,td') || []).map(cell => (cell.innerText || cell.textContent || '').replace(/\s+/g,' ').trim()).slice(0,20);
                const bodyRows = rows.slice(headers.length && rows[0].querySelectorAll('th').length ? 1 : 0)
                    .map(row=>Array.from(row.querySelectorAll('th,td')).map(cell=>(cell.innerText || cell.textContent || '').replace(/\s+/g,' ').trim().slice(0,160)).slice(0,20)).filter(row=>row.some(Boolean));
                return {headers,rows:bodyRows};
            }).filter(table=>table.rows.length || table.headers.length);
            const headerKeys = table => (table.headers || []).map(value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,''));
            const requiredProductHeaders = ['skuid','skuname','unitspercase','orderedcase','orderedunit','fulfilledquantitycase','fulfilledquantityunit'];
            const productTables = parsedTables.filter(table => {
                const keys = headerKeys(table);
                return requiredProductHeaders.every(key=>keys.includes(key)) && keys.some(key=>['discountedprice','unitprice'].includes(key)) && keys.includes('amount');
            });
            // The allocator needs the verified line-item table, not every HTML table
            // on the order page. Keep only that table when found; otherwise retain
            // a very small preview so the user can diagnose a header mismatch.
            const tables = productTables.length ? productTables.slice(0,2).map(table=>({headers:table.headers,rows:table.rows.slice(0,30)})) : parsedTables.slice(0,3).map(table=>({headers:table.headers,rows:table.rows.slice(0,12)}));
            const formFields = Array.from(doc.querySelectorAll('input,select,textarea,button')).slice(0,45).map(el=>({
                tag:el.tagName.toLowerCase(), type:el.type || '', id:String(el.id || '').slice(0,100), name:String(el.name || '').slice(0,120),
                label:(el.labels && el.labels.length ? Array.from(el.labels).map(x=>x.innerText).join(' ').slice(0,120) : ''),
                value:String(el.tagName==='SELECT' ? (el.selectedOptions[0]?.textContent || el.value || '') : (el.value || el.innerText || el.textContent || '')).slice(0,180)
            }));
            const heading = doc.querySelector('h1,h2,h3,.page-title')?.innerText?.replace(/\s+/g,' ').trim() || doc.title || '';
            const bodyText = (doc.body?.innerText || '').replace(/\s+/g,' ').trim();
            const pageOrderMatch = bodyText.match(/Order\s*#?\s*(\d{4,})/i);
            if (pageOrderMatch && pageOrderMatch[1] !== String(orderId)) throw new Error('The returned page identifies order ' + pageOrderMatch[1] + ', not ' + orderId + '. Capture rejected.');
            if (!tables.length && !formFields.length) throw new Error('The page returned no readable order tables or form fields.');
            fulfilmentDetailCaptures[String(orderId)] = {
                orderId:String(orderId), url:url.href, capturedAt:nowText(), httpStatus:response.status,
                heading, tables, formFields,
                note:'Read-only HTML capture. Product-line interpretation, invoice values and fulfilment submission have not been approved.'
            };
            fulfilmentDetailNotice = 'Order ' + orderId + ' detail captured: ' + tables.length + ' table(s), ' + formFields.length + ' form field(s). Review the captured rows before allocation.';
            persist();
        } catch (error) {
            fulfilmentDetailNotice = 'Order ' + orderId + ' detail capture failed: ' + (error.message || String(error));
        } finally {
            fulfilmentDetailBusy = false;
            fulfilmentDetailCurrentId = '';
            render();
        }
    }

    async function captureAllFulfilmentOrderDetails() {
        if (fulfilmentBatchBusy || fulfilmentDetailBusy) return;
        const meta = orderScanMeta;
        if (!meta || !meta.complete || !Array.isArray(meta.orderIds)) {
            fulfilmentDetailNotice = 'Run a fresh complete all-pages order scan before capturing fulfilment details.';
            render();
            return;
        }
        const ids = new Set(meta.orderIds.map(String));
        const eligible = orderSnapshots.filter(order => ids.has(String(order.id)) &&
            ['Accepted','Partially Fulfilled'].includes(normalizeOrderStatus(orderField(order,'Order State'))));
        const pending = eligible.filter(order => !fulfilmentDetailCaptures[String(order.id)]);
        if (!pending.length) {
            fulfilmentDetailNotice = 'All ' + eligible.length + ' eligible orders already have saved detail captures. Use Refresh All to recapture them.';
            render();
            return;
        }
        fulfilmentBatchBusy = true;
        fulfilmentBatchProgress = '0 / ' + pending.length;
        fulfilmentDetailNotice = 'Starting automatic capture of ' + pending.length + ' accepted / partially fulfilled orders. This is read-only; no fulfilment or invoice will be submitted.';
        render();
        let success = 0, failed = 0;
        try {
            for (let i=0; i<pending.length; i++) {
                const order = pending[i];
                fulfilmentBatchProgress = (i+1) + ' / ' + pending.length;
                fulfilmentDetailNotice = 'Capturing order ' + order.id + ' (' + (i+1) + ' of ' + pending.length + ')…';
                render();
                const before = !!fulfilmentDetailCaptures[String(order.id)];
                await captureFulfilmentOrderDetail(order.id);
                const after = !!fulfilmentDetailCaptures[String(order.id)];
                if (after && (!before || fulfilmentDetailCaptures[String(order.id)].capturedAt)) success++;
                else failed++;
                await new Promise(resolve => setTimeout(resolve, 180));
            }
            fulfilmentDetailNotice = 'BULK CAPTURE FINISHED — ' + success + ' captured; ' + failed + ' failed; ' + eligible.length + ' eligible orders in queue. Review failures before allocation.';
        } finally {
            fulfilmentBatchBusy = false;
            fulfilmentBatchProgress = '';
            render();
        }
    }

    // Controlled transaction preview. This is deliberately a planning-only
    // calculation: it never changes Bizom orders or the rep-stock ledger.
    const CONTROL_VALUE_MIN = 15000;
    const CONTROL_VALUE_MAX = 17500;

    function fulfilmentNumber(value) {
        const cleaned = String(value == null ? '' : value).replace(/[,₦\s]/g,'').replace(/[^0-9.\-]/g,'');
        const n = Number(cleaned);
        return Number.isFinite(n) ? n : NaN;
    }

    function tableColumnIndex(headers, candidates) {
        const normalized = headers.map(h => String(h || '').toLowerCase().replace(/[^a-z0-9]/g,''));
        for (const candidate of candidates) {
            const idx = normalized.indexOf(candidate);
            if (idx >= 0) return idx;
        }
        return -1;
    }

    function capturedProductLines(orderId) {
        const capture = fulfilmentDetailCaptures[String(orderId)];
        if (!capture || Number(capture.httpStatus) !== 200) return {lines:[], issue:'No successful HTTP 200 detail capture.'};
        for (const table of capture.tables || []) {
            const h = table.headers || [];
            const skuIdx = tableColumnIndex(h,['skuid']);
            const nameIdx = tableColumnIndex(h,['skuname']);
            const upcIdx = tableColumnIndex(h,['unitspercase','unitscase']);
            const ocIdx = tableColumnIndex(h,['orderedcase']);
            const ouIdx = tableColumnIndex(h,['orderedunit']);
            const fcIdx = tableColumnIndex(h,['fulfilledquantitycase']);
            const fuIdx = tableColumnIndex(h,['fulfilledquantityunit']);
            const priceIdx = tableColumnIndex(h,['discountedprice','discountedprice₦'.toLowerCase().replace(/[^a-z0-9]/g,''),'unitprice']);
            const amountIdx = tableColumnIndex(h,['amount']);
            if ([skuIdx,nameIdx,upcIdx,ocIdx,ouIdx,fcIdx,fuIdx,priceIdx,amountIdx].some(i=>i<0)) continue;
            const lines = (table.rows || []).map((row,index) => {
                const cell = i => row[i] == null ? '' : row[i];
                const skuBizomId = String(cell(skuIdx)).trim();
                const unitsPerCase = fulfilmentNumber(cell(upcIdx));
                const orderedCases = fulfilmentNumber(cell(ocIdx));
                const orderedLoose = fulfilmentNumber(cell(ouIdx));
                const fulfilledCases = fulfilmentNumber(cell(fcIdx));
                const fulfilledLoose = fulfilmentNumber(cell(fuIdx));
                const unitPrice = fulfilmentNumber(cell(priceIdx));
                const amount = fulfilmentNumber(cell(amountIdx));
                if (!skuBizomId || !Number.isFinite(unitsPerCase) || unitsPerCase<=0 ||
                    !Number.isFinite(orderedCases) || !Number.isFinite(orderedLoose) ||
                    !Number.isFinite(fulfilledCases) || !Number.isFinite(fulfilledLoose) ||
                    !Number.isFinite(unitPrice) || unitPrice<=0 || !Number.isFinite(amount)) return null;
                const orderedUnits = Math.max(0,Math.round(orderedCases*unitsPerCase+orderedLoose));
                const fulfilledUnits = Math.max(0,Math.round(fulfilledCases*unitsPerCase+fulfilledLoose));
                return {row:index+1,skuBizomId,name:String(cell(nameIdx)).trim(),unitsPerCase,
                    orderedUnits,fulfilledUnits,remainingUnits:Math.max(0,orderedUnits-fulfilledUnits),
                    unitPrice,amount};
            }).filter(Boolean);
            return {lines,issue:lines.length?'':'Product table found, but no rows passed the required numeric checks.'};
        }
        return {lines:[],issue:'Product table headers did not match the verified Bizom line-item structure.'};
    }

    function buildControlledTransactionPreview() {
        const meta = orderScanMeta;
        const ids = new Set(meta && Array.isArray(meta.orderIds) ? meta.orderIds.map(String) : []);
        if (!meta || !meta.complete) return {ready:false,groups:[],orders:0,issues:['A complete all-pages order scan is required.']};
        const orders = orderSnapshots.filter(order => ids.has(String(order.id)) &&
            !fulfilmentControl.completedOrders[String(order.id)] &&
            ['Accepted','Partially Fulfilled'].includes(normalizeOrderStatus(orderField(order,'Order State'))));
        const groups = new Map();
        const issues = [];
        let parsedOrders = 0;
        orders.forEach(order => {
            const rep = matchOrderRepresentative(order);
            if (!rep) { issues.push('Order '+order.id+': representative not matched to the local rep ledger.'); return; }
            const captured = capturedProductLines(order.id);
            if (!captured.lines.length) { issues.push('Order '+order.id+': '+captured.issue); return; }
            parsedOrders++;
            if (!groups.has(rep.id)) groups.set(rep.id,{rep,orders:[],skuUsage:{}});
            groups.get(rep.id).orders.push({order,lines:captured.lines});
        });
        const resultGroups = [];
        groups.forEach(group => {
            group.orders.sort((a,b)=>String(orderField(a.order,'Order Date')).localeCompare(String(orderField(b.order,'Order Date'))) || String(a.order.id).localeCompare(String(b.order.id)));
            const stockLeft = {};
            const skuTotals = {};
            const plannedOrders = [];
            group.orders.forEach(entry => {
                const plannedLines = entry.lines.map(line => {
                    const sku = repStock.skus.find(x=>String(x.bizomSkuId || '')===String(line.skuBizomId));
                    if (!sku) return {...line,sku:null,status:'SKU NOT MAPPED',extraUnits:0,requiredUnits:line.remainingUnits,availableUnits:0};
                    if (!Object.prototype.hasOwnProperty.call(stockLeft,sku.id)) {
                        const alreadyConsumed = Object.values(fulfilmentControl.completedOrders).reduce((sum,done)=>
                            sum + (done.repId===group.rep.id ? (done.lines||[]).filter(x=>x.skuId===sku.id).reduce((n,x)=>n+numberValue(x.units),0) : 0),0);
                        stockLeft[sku.id]=Math.max(0,repBalance(group.rep.id,sku.id)-alreadyConsumed);
                    }
                    const remainingValue = line.remainingUnits * line.unitPrice;
                    let extraUnits = 0;
                    let valueStatus = 'WITHIN RANGE';
                    if (line.remainingUnits>0 && remainingValue<CONTROL_VALUE_MIN) {
                        extraUnits = Math.max(0,Math.ceil((CONTROL_VALUE_MIN-remainingValue)/line.unitPrice));
                        const projected=(line.remainingUnits+extraUnits)*line.unitPrice;
                        if (projected>CONTROL_VALUE_MAX+0.009) {
                            extraUnits=0; valueStatus='CANNOT REACH MINIMUM UNDER HARD MAX';
                        } else if (projected>16000.009) valueStatus='MINIMUM TOP-UP EXCEEDS PREFERRED BAND · WITHIN HARD MAX';
                        else valueStatus='TOP-UP REQUIRED';
                    } else if (remainingValue>CONTROL_VALUE_MAX) valueStatus='ABOVE HARD MAX — REVIEW';
                    else if (remainingValue>16000.009) valueStatus='ABOVE PREFERRED BAND · WITHIN HARD MAX';
                    const requiredUnits = line.remainingUnits + extraUnits;
                    const availableUnits = stockLeft[sku.id];
                    const coveredUnits = Math.min(requiredUnits,availableUnits);
                    stockLeft[sku.id]=Math.max(0,availableUnits-coveredUnits);
                    const shortageUnits=Math.max(0,requiredUnits-availableUnits);
                    if (!skuTotals[sku.id]) skuTotals[sku.id]={sku,startingUnits:Math.max(0,repBalance(group.rep.id,sku.id)),requiredUnits:0,shortageUnits:0,plannedUnits:0};
                    skuTotals[sku.id].requiredUnits+=requiredUnits;
                    skuTotals[sku.id].shortageUnits+=shortageUnits;
                    skuTotals[sku.id].plannedUnits+=coveredUnits;
                    return {...line,sku,status:shortageUnits?'INSUFFICIENT REP STOCK':valueStatus,
                        extraUnits,requiredUnits,availableUnits,coveredUnits,shortageUnits,
                        projectedValue:(line.remainingUnits+extraUnits)*line.unitPrice};
                });
                plannedOrders.push({order:entry.order,lines:plannedLines});
            });
            resultGroups.push({rep:group.rep,orders:plannedOrders,skuTotals:Object.values(skuTotals)});
        });
        return {ready:true,groups:resultGroups,orders,parsedOrders,issues};
    }

    function createProcurementRequests() {
        if (!featureIsEnabled('repStock')) { alert('Rep Stock is deactivated in Settings. Activate it before creating representative procurement requests.'); return; }
        const preview = buildControlledTransactionPreview();
        if (!preview.ready) { alert('Run a complete order scan first.'); return; }
        const shortages = preview.groups.flatMap(group => group.skuTotals
            .filter(item => item.shortageUnits > 0)
            .map(item => ({rep:group.rep,sku:item.sku,units:item.shortageUnits})));
        if (!shortages.length) { alert('No additional stock is currently required by the controlled calculation.'); return; }
        const summary = shortages.map(x => `${x.rep.name} — ${x.sku.name}: ${x.units} units`).join('\n');
        if (!confirm('Create/update local procurement requests for these representative-specific shortages?\n\n'+summary+'\n\nThis does NOT purchase stock, issue stock, or submit anything to Bizom.')) return;
        const stamp = new Date().toISOString();
        shortages.forEach(item => {
            const existing = fulfilmentControl.procurementRequests.find(r => r.status !== 'CLOSED' && r.repId===item.rep.id && r.skuId===item.sku.id);
            const parts = splitQuantity(item.units, Number(item.sku.unitsPerCase)||1);
            if (existing) {
                existing.requestedUnits = Math.max(numberValue(existing.requestedUnits),item.units);
                existing.cases = Math.floor(existing.requestedUnits/(Number(item.sku.unitsPerCase)||1));
                existing.looseUnits = existing.requestedUnits%(Number(item.sku.unitsPerCase)||1);
                existing.updatedAt = stamp;
            } else {
                fulfilmentControl.procurementRequests.push({id:makeId('PROC'),repId:item.rep.id,repName:item.rep.name,skuId:item.sku.id,skuName:item.sku.name,unitsPerCase:Number(item.sku.unitsPerCase)||1,requestedUnits:item.units,cases:parts.cases,looseUnits:parts.units,status:'REQUESTED',createdAt:stamp,updatedAt:stamp,source:'Controlled fulfilment calculation'});
            }
        });
        persist();
        fulfilmentDetailNotice = 'Procurement request(s) saved locally. Arrange/approve the stock, then record its verified allocation in Rep Stock before resuming.';
        render();
    }

    function renderFulfilmentControlRecords() {
        const requests = fulfilmentControl.procurementRequests.filter(r=>r.status!=='CLOSED');
        const completed = Object.keys(fulfilmentControl.completedOrders);
        const requestHtml = requests.length ? requests.map(r=>`<div class="pa-small">${escapeHTML(r.repName)} · ${escapeHTML(r.skuName)} — <b>${r.requestedUnits} units</b> (${r.cases} cases + ${r.looseUnits} loose) · ${escapeHTML(r.status)} · ${escapeHTML(r.id)}</div>`).join('') : '<div class="pa-small">No open procurement requests yet.</div>';
        return `<div class="pa-card"><b>Procurement requests · local control register</b><p class="pa-small">Create requests from the shortage calculation. Once stock is physically approved and issued to a representative, record the actual issue in the existing Rep Stock module. The request itself never creates stock.</p>${requestHtml}<div class="pa-small" style="margin-top:7px">${completed.length} order(s) recorded as Bizom-confirmed complete in this dashboard.</div></div>`;
    }

    // ==================================================
    // INDEPENDENT V8.3 FULFILMENT ENGINE
    // Rep Stock is deliberately not read by this engine.
    // ==================================================

    const PA_V83_STATE_KEY = 'pa_bizom_v83_engine_state_v1';
    const PA_V83_EXCLUSION_EDIT_LOCK_KEY = 'pa_bizom_v83_exclusion_edit_lock_v1';
    const PA_V83_LOG_KEY = 'pa_bizom_v83_engine_log_v1';
    const PA_V83_DIAG_KEY = 'pa_bizom_v83_engine_diagnostics_v1';
    const PA_CUSTOM_SKU_QUEUE_KEY = 'pa_bizom_custom_sku_queue_v1';
    const PA_ALLOCATION_QUEUE_KEY = 'pa_bizom_rep_stock_allocation_queue_v1';
    const PA_CONFIRMED_ORDERS_KEY = 'pa_bizom_confirmed_order_ledger_v1';
    const PA_ORDER_REVIEW_DATA_KEY = 'pa_bizom_order_review_data_v1';
    const PA_ORDER_REVIEW_QUEUE_KEY = 'pa_bizom_order_review_queue_v1';
    const PA_V83_DELAY = 1000;
    const PA_V83_STOCK_WAIT = 20000;
    let paV83MainBusy = false;
    let paV83CapturedAlert = null;
    let paV83ActiveResultWait = null;
    let paCustomMainBusy = false;

    const paV83Sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const paV83Load = () => {
        try { return JSON.parse(localStorage.getItem(PA_V83_STATE_KEY) || '{}') || {}; }
        catch (_) { return {}; }
    };
    function paV83GetExclusionEditLock() {
        try {
            const raw=localStorage.getItem(PA_V83_EXCLUSION_EDIT_LOCK_KEY);
            if(raw){const lock=JSON.parse(raw);if(lock&&lock.resolved!==true&&/^\d+$/.test(String(lock.orderId||'')))return lock;}
        } catch (_) {}
        const state=paV83Load();
        return state && state.exclusionEditLock && /^\d+$/.test(String(state.exclusionEditLock.orderId||'')) ? state.exclusionEditLock : null;
    }
    function paV83HasExclusionEditLock() { return !!paV83GetExclusionEditLock(); }
    function paV83SetExclusionEditLock(orderId, stage, message) {
        const state=paV83Load();
        const current=state.queue&&state.queue[state.idx];
        if(!state.running||state.engine!=='V8.3_EXCLUSION'||!current||String(current.id)!==String(orderId)||String(state.currentId)!==String(orderId))
            throw new Error('Cannot set the exclusion edit lock because the active queue pointer does not match this order.');
        const existing=paV83GetExclusionEditLock();
        if(existing && String(existing.orderId)!==String(orderId))
            throw new Error('Another exclusion invoice edit lock is already active for order '+existing.orderId+'.');
        const lock={orderId:String(orderId),engine:'V8.3_EXCLUSION',stage:String(stage||'EDIT_STARTED'),createdAt:existing?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),resolved:false,message:String(message||'Invoice editing started. Other fulfillment workflows are blocked until Bizom confirms completion or the operator verifies and releases this lock.')};
        // Persist a tiny dedicated safety record BEFORE the larger V8.3 state write.
        // If the main queue save later fails, other workflows still see this lock.
        paSaveCriticalAppRecord(PA_V83_EXCLUSION_EDIT_LOCK_KEY,JSON.stringify(lock),'V8.3 Exclusion edit lock');
        state.exclusionEditLock=lock;
        paV83SetState(state);
        const check=paV83GetExclusionEditLock();
        if(!check||String(check.orderId)!==String(orderId)||check.stage!==lock.stage)
            throw new Error('The durable V8.3 Exclusion edit lock could not be verified after saving. No invoice action may continue.');
        paV83Log('EXCLUSION EDIT LOCK SAVED and read back for order '+orderId+' ('+lock.stage+'). Other fulfillment workflows are blocked until this order is resolved.');
        return lock;
    }
    const paV83Save = state => {
        const serialized=JSON.stringify(state);
        const verifyWrite = () => {
            const saved=localStorage.getItem(PA_V83_STATE_KEY);
            if(saved!==serialized) throw new Error('V8.3 queue state read-back did not match the state just written.');
            storageInventoryCache=null;
            return true;
        };
        try {
            localStorage.setItem(PA_V83_STATE_KEY, serialized);
            return verifyWrite();
        }
        catch (firstError) {
            // One bounded recovery attempt: remove only regenerable app technical
            // logs/diagnostics. Never delete Rep Stock, inventory, order caches,
            // queues, confirmation records or submission locks.
            try {
                const cleared=paStorageTrimTechnicalHistory();
                if(cleared>0){
                    localStorage.setItem(PA_V83_STATE_KEY,serialized);
                    verifyWrite();
                    storageNotice='V8.3 recovered storage by trimming '+cleared+' technical log/diagnostic key(s). A full archive is still recommended.';
                    return true;
                }
            } catch (retryError) {
                throw new Error('Could not save and verify V8.3 fulfillment state after the safe technical-log cleanup attempt. Storage may be full. Open Settings → Storage Manager, download a full application archive, then use the protected cleanup controls. Original error: '+(firstError.message||firstError)+'; retry: '+(retryError.message||retryError));
            }
            storageNotice='V8.3 queue state could not be saved. Use Settings → Storage Manager, download a full application archive, then run protected cleanup before retrying.';
            throw new Error('Could not save V8.3 fulfillment state to this browser. Storage may be full. Open Settings → Storage Manager, download a full application archive, then use the protected cleanup controls. '+(firstError.message||firstError));
        }
    };
    const paV83Visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden');
    const paV83Normalize = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const paV83ElementText = el => !el ? '' : paV83Normalize(el.tagName === 'INPUT' || el.tagName === 'BUTTON' ? (el.value || el.textContent || '') : (el.textContent || ''));
    const paV83IsDashboardElement = el => !!(el && el.closest && el.closest('#pa-bizom-control-centre'));
    const paV83Numeric = value => {
        const clean = String(value ?? '').replace(/,/g, '').trim();
        if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(clean)) return null;
        const n = Number(clean);
        return Number.isFinite(n) ? n : null;
    };
    function paV83GetLog() {
        try { return JSON.parse(localStorage.getItem(PA_V83_LOG_KEY) || '[]') || []; }
        catch (_) { return []; }
    }
    function paV83Log(message) {
        const lines = paV83GetLog();
        lines.push(new Date().toTimeString().slice(0,8) + ' ' + String(message));
        try { localStorage.setItem(PA_V83_LOG_KEY, JSON.stringify(lines.slice(-250))); }
        catch (error) { console.warn('V8.3 log storage is full:', error); }
        const status = $('pa-v83-status');
        if (status) status.textContent = lines.slice(-5).join('\n');
        const diag = $('pa-v83-diagnostics-status');
        if (diag) diag.textContent = 'V8.3 diagnostic reports: ' + paV83GetDiagnostics().length;
    }
    function paV83GetDiagnostics() {
        try { return JSON.parse(localStorage.getItem(PA_V83_DIAG_KEY) || '[]') || []; }
        catch (_) { return []; }
    }
    // Compare each Bizom line in one common unit. Available loose units are
    // additional to full cases; they must not be compared against requested
    // loose units in isolation when full cases are also available.
    function paV83CompareStock(availableCases, availableUnits, orderedCases, orderedUnits, unitsPerCase) {
        const values = [availableCases, availableUnits, orderedCases, orderedUnits];
        if (values.some(value => !Number.isFinite(value) || value < 0)) {
            return { complete:false, insufficient:null, availableTotalUnits:null, requestedTotalUnits:null,
                reason:'Could not safely read non-negative case/unit quantities.' };
        }
        if (!Number.isSafeInteger(unitsPerCase) || unitsPerCase <= 0) {
            return { complete:false, insufficient:null, availableTotalUnits:null, requestedTotalUnits:null,
                reason:'Units per case is missing or invalid; stock correction stopped safely.' };
        }
        const availableTotalUnits = (availableCases * unitsPerCase) + availableUnits;
        const requestedTotalUnits = (orderedCases * unitsPerCase) + orderedUnits;
        if (!Number.isFinite(availableTotalUnits) || !Number.isFinite(requestedTotalUnits)) {
            return { complete:false, insufficient:null, availableTotalUnits:null, requestedTotalUnits:null,
                reason:'Total stock calculation is outside the supported numeric range.' };
        }
        const insufficient = requestedTotalUnits > availableTotalUnits + 1e-9;
        return { complete:true, insufficient, availableTotalUnits, requestedTotalUnits,
            reason: insufficient
                ? 'Requested total (' + requestedTotalUnits + ' units) exceeds available total (' + availableTotalUnits + ' units).'
                : 'Sufficient total stock (' + requestedTotalUnits + ' requested / ' + availableTotalUnits + ' available units).' };
    }
    function paV83ReadProductRow(row) {
        const index = row.getAttribute('data-index');
        if (index === null) return { complete:false, insufficient:null, reason:'Missing data-index', product:'Unknown product' };
        const get = id => row.querySelector('#' + id) || document.getElementById(id);
        const caseStockEl = get('avaiCases' + index);
        const unitStockEl = get('avaiUnits0' + index);
        const orderedCasesEl = get('ordquantitycases' + index);
        const orderedUnitsEl = get('ordquantityunits' + index);
        const productCell = get('ordskutd' + index);
        const product = productCell ? String(productCell.textContent || '').replace(/\s+/g,' ').trim().slice(0,140) : 'Unknown product';
        const availableCases = paV83Numeric(caseStockEl ? caseStockEl.textContent : null);
        const availableUnits = paV83Numeric(unitStockEl ? unitStockEl.textContent : null);
        const orderedCases = paV83Numeric(orderedCasesEl ? orderedCasesEl.value : null);
        const orderedUnits = paV83Numeric(orderedUnitsEl ? orderedUnitsEl.value : null);
        const upcEl = row.querySelector('input[name*="[unitspercase]"],input[id*="unitspercase"]');
        const unitsPerCase = upcEl ? paV83Numeric(upcEl.value) : null;
        const comparison = paV83CompareStock(availableCases, availableUnits, orderedCases, orderedUnits, unitsPerCase);
        return { rowId:row.id || '', index:Number(index), product, availableCases, availableUnits, orderedCases, orderedUnits, unitsPerCase,
            availableTotalUnits:comparison.availableTotalUnits, requestedTotalUnits:comparison.requestedTotalUnits,
            complete:comparison.complete, insufficient:comparison.insufficient, reason:comparison.reason,
            caseInput:orderedCasesEl, unitInput:orderedUnitsEl, rowHTML:String(row.outerHTML || '').replace(/\s+/g,' ').slice(0,1200) };
    }
    function paV83ScanPage(reason) {
        const candidates = [...document.querySelectorAll('button,a,input[type=button],input[type=submit],[role=button],[onclick],.btn,[title]')]
            .filter(el => paV83Visible(el) && !paV83IsDashboardElement(el)).slice(0,90).map(el => ({
                tag:el.tagName.toLowerCase(), text:paV83ElementText(el).slice(0,100), id:String(el.id || '').slice(0,80),
                className:String(typeof el.className === 'string' ? el.className : '').slice(0,120), html:String(el.outerHTML || '').replace(/\s+/g,' ').slice(0,260)
            }));
        const table = document.querySelector('#paymenttable');
        const rows = table ? [...table.querySelectorAll("tbody tr[id$='sale'][data-index]")].map(paV83ReadProductRow) : [];
        const state = paV83Load();
        const reports = paV83GetDiagnostics();
        reports.push({time:new Date().toLocaleString(),url:location.href,path:location.pathname,phase:state.phase || 'none',running:!!state.running,
            orderId:state.queue && state.queue[state.idx] ? state.queue[state.idx].id : null,reason,elements:candidates,products:rows});
        try { localStorage.setItem(PA_V83_DIAG_KEY, JSON.stringify(reports.slice(-20))); }
        catch (error) { console.warn('V8.3 diagnostic storage is full:', error); }
        paV83Log('Diagnostics captured: ' + candidates.length + ' visible controls; ' + rows.length + ' product rows. Reason: ' + reason);
    }
    function paV83FindButton(text, last=false) {
        const wanted = paV83Normalize(text);
        const selectors = 'button,a,input[type=button],input[type=submit],[role=button],[onclick],.btn';
        const matches = [...document.querySelectorAll(selectors)].filter(el => paV83Visible(el) && !paV83IsDashboardElement(el) && paV83ElementText(el) === wanted);
        return last ? (matches[matches.length-1] || null) : (matches[0] || null);
    }
    async function paV83WaitFor(fn, timeout=20000, step=300) {
        const until = Date.now() + timeout;
        while (Date.now() < until) { const value = fn(); if (value) return value; await paV83Sleep(step); }
        return null;
    }
    function paV83ClickElement(el) {
        if (!el || !el.isConnected || !paV83Visible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') throw new Error('The requested Bizom control is missing, hidden, detached or disabled.');
        const originalConfirm = window.confirm;
        try { window.confirm = () => true; el.click(); }
        finally { window.confirm = originalConfirm; }
    }
    async function paV83ClickButton(text, last=false, timeout=20000, guard=null) {
        const button = await paV83WaitFor(() => paV83FindButton(text,last),timeout);
        if (!button) { paV83ScanPage('Action not found: ' + text); throw new Error('Bizom action not found: ' + text + '. Diagnostics were captured.'); }
        paV83Log('Found action: ' + text + ' | ' + button.tagName + ' | #' + (button.id || 'no-id'));
        button.scrollIntoView({behavior:'auto',block:'center'});
        await paV83Sleep(250);
        if (typeof guard === 'function') guard();
        paV83ClickElement(button);
        await paV83Sleep(PA_V83_DELAY);
        return button;
    }
    function paV83ModalCandidates() {
        const all = [...document.querySelectorAll('.modal.show,.modal.in,.modal,.bootbox,[role=dialog],.swal2-popup')]
            .filter(el => paV83Visible(el) && String(el.innerText || el.textContent || '').trim());
        return all.filter((el,i) => !all.some((other,j) => j !== i && other !== el && other.contains(el)));
    }
    const PA_V83_RESULT_SELECTORS = '.alert,.toast,.toast-message,.notification,.notification-message,.swal2-popup,[role="alert"],.bootbox-body,.modal-body';
    function paV83CaptureResultBaseline() {
        const notifications = new Map([...document.querySelectorAll(PA_V83_RESULT_SELECTORS)].filter(paV83Visible)
            .map(el => [el,String(el.innerText || el.textContent || '').replace(/\s+/g,' ').trim()]).filter(([,t])=>!!t));
        const modals = new Map(paV83ModalCandidates().map(el=>[el,String(el.innerText || el.textContent || '').replace(/\s+/g,' ').trim()]));
        return {notifications,modals};
    }
    function paV83ClassifyResult(raw) {
        const message = String(raw || '').replace(/\s+/g,' ').trim();
        if (!message) return null;
        if (/insufficient|not\s+enough\s+(?:stock|inventory)|stock\s+unavailable/i.test(message)) return {kind:'insufficient',message};
        if (/not\s+fulfilled|failed\s+to\s+fulfil|failed\s+to\s+fulfill|unable\s+to\s+fulfil|unable\s+to\s+fulfill|could\s+not\s+fulfil|could\s+not\s+fulfill|\bcannot\b|\berror\b|\bfailed\b|\brejected\b/i.test(message)) return {kind:'error',message};
        if (/\bfulfilled\b|successfully\s+fulfilled|fulfilled\s+successfully/i.test(message)) return {kind:'success',message};
        return null;
    }
    async function paV83WaitForResult(timeout=60000, baseline=paV83CaptureResultBaseline()) {
        const originalAlert = window.alert;
        const waitToken = {cancelled:false};
        paV83ActiveResultWait = waitToken;
        paV83CapturedAlert = null;
        const captureAlert = message => { paV83CapturedAlert = String(message || ''); };
        window.alert = captureAlert;
        const end = Date.now() + timeout;
        try {
            while (Date.now() < end && !waitToken.cancelled) {
                if (paV83CapturedAlert) {
                    const found = paV83ClassifyResult(paV83CapturedAlert);
                    if (found) return {...found,source:'alert',modal:null};
                }
                for (const el of paV83ModalCandidates()) {
                    const text = String(el.innerText || el.textContent || '').replace(/\s+/g,' ').trim();
                    if (!text || baseline.modals.get(el) === text) continue;
                    const found = paV83ClassifyResult(text);
                    if (found) return {...found,source:'modal',modal:el};
                }
                for (const el of [...document.querySelectorAll(PA_V83_RESULT_SELECTORS)].filter(paV83Visible)) {
                    const text = String(el.innerText || el.textContent || '').replace(/\s+/g,' ').trim();
                    if (!text || baseline.notifications.get(el) === text) continue;
                    const found = paV83ClassifyResult(text);
                    if (found) {
                        const containing = el.closest('.modal,.bootbox,[role=dialog],.swal2-popup');
                        return {...found,source:'notification',modal:containing && paV83Visible(containing) ? containing : null};
                    }
                }
                await paV83Sleep(300);
            }
            return {kind:'unknown',message:waitToken.cancelled?'The Bizom response wait was cancelled after the action failed.':'No new, recognizable Bizom fulfillment response was observed before the timeout.',source:waitToken.cancelled?'cancelled':'timeout',modal:null};
        } finally {
            if (window.alert === captureAlert) window.alert = originalAlert;
            if (paV83ActiveResultWait === waitToken) paV83ActiveResultWait = null;
            paV83CapturedAlert = null;
        }
    }
    function paV83CancelResultWait() {
        if (paV83ActiveResultWait) paV83ActiveResultWait.cancelled = true;
    }
    async function paV83CloseResponseModal(outcome) {
        const modal = outcome && outcome.modal && paV83Visible(outcome.modal) ? outcome.modal : null;
        if (!modal) return false;
        const buttons = [...modal.querySelectorAll('button,[role=button],.btn,input[type=button],input[type=submit]')].filter(paV83Visible);
        const matches = buttons.filter(el => /^(ok|yes|confirm|close)$/i.test(paV83ElementText(el)));
        if (matches.length !== 1) return false;
        paV83ClickElement(matches[0]);
        await paV83Sleep(700);
        return true;
    }
    async function paV83CloseTopModal() {
        const modals=paV83ModalCandidates();
        const modal=modals.length?modals[modals.length-1]:null;
        if(!modal)return false;
        const buttons=[...modal.querySelectorAll('button,[role=button],.btn,input[type=button],input[type=submit]')].filter(paV83Visible);
        const matches=buttons.filter(el=>/^(ok|yes|confirm|close)$/i.test(paV83ElementText(el)));
        if(matches.length!==1)return false;
        paV83ClickElement(matches[0]);
        await paV83Sleep(PA_V83_DELAY);
        return true;
    }
    function paV83SetState(state) { paV83Save(state); }
    function paV83AssertRunOrder(orderId, allowedPhases, allowOwnSubmissionLock=false) {
        const state=paV83Load();
        const current=state.queue&&state.queue[state.idx];
        if(!state.running||!current||String(current.id)!==String(orderId)||String(state.currentId)!==String(orderId))
            throw new Error('V8.3 fulfillment was stopped or its order pointer changed. No further invoice action will be taken.');
        if(typeof location!=='undefined'&&location&&location.pathname){
            const route=String(location.pathname).match(/^\/orders\/(?:view|editfromindex)\/(\d+)/);
            if(!route||String(route[1])!==String(orderId))throw new Error('The current Bizom page no longer matches V8.3 queue order '+orderId+'. No invoice action will be taken.');
        }
        if(state.submissionPending && !(allowOwnSubmissionLock && String(state.submissionPending.orderId)===String(orderId)))
            throw new Error('V8.3 submission lock is already active. No second Submit action will be sent.');
        const exclusionLock=paV83GetExclusionEditLock();
        if(exclusionLock && String(exclusionLock.orderId)!==String(orderId))
            throw new Error('V8.3 Exclusion has an unresolved invoice-edit lock for order '+exclusionLock.orderId+'. Verify and release that exact order before another fulfillment workflow can run.');
        if(Array.isArray(allowedPhases)&&!allowedPhases.includes(state.phase))
            throw new Error('V8.3 queue phase changed to '+String(state.phase)+'. Stopping before the next action.');
        return state;
    }
    function paV83MarkSubmissionPending(orderId, stage) {
        const state = paV83Load();
        state.submissionPending = {orderId:String(orderId),stage,time:new Date().toISOString()};
        paV83SetState(state);
        paV83Log('SUBMISSION LOCK SET for order ' + orderId + ' before Submit was clicked.');
    }
    function paV83ClearSubmissionPending(orderId) {
        const state = paV83Load();
        if (state.submissionPending && String(state.submissionPending.orderId) === String(orderId)) {
            state.submissionPending = null;
            paV83SetState(state);
            paV83Log('Submission lock cleared after a recognized Bizom response for order ' + orderId + '.');
        }
    }
    function paV83Pause(orderId,message,keepLock=false) {
        const state = paV83Load();
        state.running = false;
        state.phase = 'manual_check';
        state.error = String(message || 'Manual review required.');
        if (!keepLock && state.submissionPending && String(state.submissionPending.orderId) === String(orderId)) state.submissionPending = null;
        paV83SetState(state);
        paV83ScanPage('Fulfillment paused for order ' + orderId + ': ' + state.error);
        paV83Log('PAUSED FOR MANUAL REVIEW: order ' + orderId + '. ' + state.error + (keepLock ? ' Submission lock remains active; do not retry.' : ' No automatic retry will be made.'));
        v83UiNotice = state.error;
        const el = $('pa-v83-status'); if (el) el.textContent = 'PAUSED - ' + state.error;
    }
    function paV83Record(orderId,note) {
        const state = paV83Load();
        state.results = Array.isArray(state.results) ? state.results : [];
        if (!state.results.some(row => String(row[0]) === String(orderId) && row[1] === 'OK')) state.results.push([String(orderId),'OK',String(note || 'fulfilled')]);
        state.results = state.results.slice(-5000);
        state.done = (Number(state.done)||0) + 1;
        paV83SetState(state);
        paRecordConfirmedOrder(orderId,'V8.3_NORMAL',{message:String(note || 'fulfilled')});
        paV83Log('Order ' + orderId + ': OK - ' + (note || 'fulfilled'));
    }
    function paV83AssertQueueCurrent(state) {
        const current = state.queue && state.queue[state.idx];
        if (!state.running || !current || String(current.id) !== String(state.currentId)) throw new Error('The saved V8.3 fulfillment queue pointer does not match the current order. Stopped before further action.');
        const url = new URL(location.href);
        if (url.origin !== location.origin) throw new Error('Current order page is not same-origin with Bizom.');
        return current;
    }
    async function paV83Advance() {
        const state = paV83Load();
        if (state.submissionPending) throw new Error('Cannot advance while a submission lock is unresolved.');
        const current = state.queue && state.queue[state.idx];
        if (!current || String(current.id) !== String(state.currentId)) throw new Error('Queue index/current order mismatch. Queue progression stopped.');
        if(!state.running){state.phase='stopped';state.stoppedAt=new Date().toISOString();paV83SetState(state);paV83Log('Current order '+current.id+' was confirmed, but the user requested STOP. Queue progression halted.');return;}
        state.idx = Number(state.idx || 0) + 1;
        if (state.idx < (state.queue || []).length) {
            const next = state.queue[state.idx];
            const exclusionMode=state.engine==='V8.3_EXCLUSION';
            const nextUrl = new URL(next.href, location.origin);
            if (exclusionMode) nextUrl.searchParams.set('pa_v83_exclusion','1');
            if (nextUrl.origin !== location.origin || !/^\/orders\/view\/\d+/.test(nextUrl.pathname)) throw new Error('Next order link failed same-origin or expected order-view route validation.');
            state.currentId = String(next.id);
            state.phase = 'order';
            paV83SetState(state);
            paV83Log('Moving to order ' + (state.idx+1) + ' of ' + state.queue.length + ': ' + state.currentId + '.');
            location.href = nextUrl.href;
            return;
        }
        state.running = false;
        state.phase = 'finished';
        state.currentId = '';
        state.finishedAt = new Date().toISOString();
        paV83SetState(state);
        paV83Log('COMPLETE: V8.3 fulfillment queue finished. ' + (state.done || 0) + ' order(s) confirmed.');
        const status = $('pa-v83-status'); if (status) status.textContent = 'COMPLETE - ' + (state.done || 0) + ' order(s) confirmed. See logs for details.';
    }

    function paV83GetOrderSummaryTable() {
        const table = document.querySelector('#paymenttable');
        if (!table) return null;
        const rows = table.querySelectorAll("tbody tr[id$='sale'][data-index]");
        return rows.length ? table : null;
    }
    function paV83GetInsufficientRows() {
        const table = paV83GetOrderSummaryTable();
        if (!table) throw new Error('Bizom order summary #paymenttable was not found or has no product rows.');
        const rows = [...table.querySelectorAll("tbody tr[id$='sale'][data-index]")].map(row=>({row,data:paV83ReadProductRow(row)}));
        const unreadable = rows.filter(item=>!item.data.complete);
        if (unreadable.length) throw new Error('Could not safely read ordered and available quantities for ' + unreadable.length + ' product row(s). No product will be removed.');
        return rows.filter(item=>item.data.insufficient === true);
    }
    function paV83RemoveButton(row) {
        return [...row.querySelectorAll('span[title="Remove"],[onclick*="removerow"]')].find(el => paV83Visible(el) && /^remove$/i.test(String(el.textContent || '').trim()) && /removerow/i.test(el.getAttribute('onclick') || '')) || null;
    }
    async function paV83RemoveInsufficientRows() {
        let removed = 0;
        const table = paV83GetOrderSummaryTable();
        if (!table) throw new Error('Order Summary #paymenttable was not found.');
        let initial = [...table.querySelectorAll("tbody tr[id$='sale'][data-index]")];
        if (!initial.length) throw new Error('No product rows were found in the order summary.');
        const checks = initial.map(row=>({row,data:paV83ReadProductRow(row)}));
        if (checks.some(x=>!x.data.complete)) {
            paV83ScanPage('One or more product quantities could not be read before smart stock correction.');
            throw new Error('Stock correction stopped because one or more product rows have unreadable quantities. No rows were removed.');
        }
        checks.forEach(x=>paV83Log('STOCK CHECK - ' + x.data.product + ' | Ordered cases ' + x.data.orderedCases + ', available cases ' + x.data.availableCases + ' | Ordered units ' + x.data.orderedUnits + ', available units ' + x.data.availableUnits + ' | ' + x.data.reason));
        for (let n=0;n<100;n++) {
            const insufficient = paV83GetInsufficientRows();
            if (!insufficient.length) { paV83Log('Smart stock check complete. Removed ' + removed + ' insufficient product row(s).'); return removed; }
            const item = insufficient[0], row = item.row, data = item.data;
            paV83AssertRunOrder(paV83Load().currentId,['edit']);
            const button = paV83RemoveButton(row);
            if (!button) { paV83ScanPage('Remove control not found for ' + data.product); throw new Error('Insufficient product ' + data.product + ' has no verifiable Remove control.'); }
            paV83Log('Removing insufficient product row ' + data.product + '.');
            button.scrollIntoView({behavior:'auto',block:'center'});
            await paV83Sleep(500);
            paV83AssertRunOrder(paV83Load().currentId,['edit']);
            paV83ClickElement(button);
            await paV83Sleep(1500);
            await paV83CloseTopModal();
            const gone = await paV83WaitFor(()=>!document.contains(row) || !document.querySelector('#paymenttable')?.contains(row),15000,300);
            if (!gone) { paV83ScanPage('Bizom did not remove product row ' + data.product); throw new Error('Bizom did not remove product row ' + data.product + '. Submission cancelled.'); }
            removed++;
            paV83Log('Removal verified for ' + data.product + '. Total removed: ' + removed + '.');
            await paV83Sleep(PA_V83_DELAY);
        }
        throw new Error('Safety limit reached while removing insufficient-stock rows.');
    }
    async function paV83EnsureCash(orderId) {
        paV83AssertRunOrder(orderId,['edit']);
        const label = await paV83WaitFor(()=>[...document.querySelectorAll('label,span,div,td,th,b,strong')].find(el=>paV83Visible(el)&&el.children.length===0&&/^payment mode/i.test(String(el.textContent||'').trim())),90000);
        if (!label) throw new Error('Payment Mode label did not appear.');
        const dropdown = [...document.querySelectorAll('button,select,[role=button],.btn')].filter(el=>paV83Visible(el)&&(label.compareDocumentPosition(el)&4))[0];
        if (!dropdown) throw new Error('Payment Mode dropdown was not found.');
        if (dropdown.tagName === 'SELECT') {
            const option = [...dropdown.options].find(item=>/^cash$/i.test(item.text.trim()));
            if (!option) throw new Error('Cash is not available in the Payment Mode selector.');
            if (dropdown.value !== option.value) { paV83AssertRunOrder(orderId,['edit']); dropdown.value=option.value; dropdown.dispatchEvent(new Event('change',{bubbles:true})); }
            if (dropdown.value !== option.value) throw new Error('Cash Payment Mode selection could not be verified.');
            paV83Log('Payment Mode set to Cash and verified.'); return;
        }
        if (/cash/i.test(dropdown.textContent || '')) { paV83Log('Payment Mode already shows Cash.'); return; }
        paV83AssertRunOrder(orderId,['edit']);
        paV83ClickElement(dropdown); await paV83Sleep(400);
        const option = [...document.querySelectorAll('li,label,a,[role=option],[onclick],.btn')].find(el=>paV83Visible(el)&&/^cash$/i.test(paV83ElementText(el)));
        if (!option) throw new Error('Cash option was not found after opening Payment Mode.');
        paV83AssertRunOrder(orderId,['edit']);
        paV83ClickElement(option);
        const verified = await paV83WaitFor(()=>/cash/i.test(dropdown.textContent || ''),5000,250);
        if (!verified) throw new Error('Cash payment selection did not verify.');
        paV83Log('Selected Cash payment mode and verified.');
    }
    async function paV83SubmitCurrent(orderId, stage) {
        const phase=stage.startsWith('initial')?'order':'edit';
        paV83AssertRunOrder(orderId,[phase]);
        const submit = await paV83WaitFor(()=>paV83FindButton('Submit',true),20000,250);
        if (!submit) { paV83ScanPage('Submit control not found at ' + stage); throw new Error('Submit control was not found at ' + stage + '.'); }
        paV83AssertRunOrder(orderId,[phase]);
        const baseline = paV83CaptureResultBaseline();
        // Persist first, then install the response reader immediately before clicking.
        paV83MarkSubmissionPending(orderId,stage);
        const responsePromise = paV83WaitForResult(60000,baseline);
        paV83Log('Submitting order ' + orderId + ' (' + stage + ').');
        try { paV83AssertRunOrder(orderId,[phase],true); paV83ClickElement(submit); }
        catch (error) { paV83CancelResultWait(); await responsePromise; paV83Pause(orderId,'Submit click failed: '+(error.message||String(error)),true); throw error; }
        return await responsePromise;
    }
    async function paV83HandleResult(orderId,outcome,note) {
        if (outcome.kind === 'success') {
            const state = paV83Load();
            if (!state.queue || !state.queue[state.idx] || String(state.queue[state.idx].id)!==String(orderId) || String(state.currentId)!==String(orderId)) throw new Error('Queue pointer changed after Bizom success response. Queue progression stopped.');
            state.results = Array.isArray(state.results) ? state.results : [];
            const alreadyRecorded = state.results.some(row=>String(row[0])===String(orderId)&&row[1]==='OK');
            if (!alreadyRecorded) { state.results.push([String(orderId),'OK',String(note || outcome.message || 'fulfilled')]); state.done=(Number(state.done)||0)+1; }
            // Clear the submission and exclusion edit locks only after Bizom's
            // positive response has been recognized for this exact order.
            state.submissionPending = null;
            const durableEditLock=paV83GetExclusionEditLock();
            if((state.exclusionEditLock && String(state.exclusionEditLock.orderId)===String(orderId)) || (durableEditLock && String(durableEditLock.orderId)===String(orderId))) {
                state.lastExclusionEditResolved={orderId:String(orderId),resolvedAt:new Date().toISOString(),resolution:'BIZOM_SUCCESS'};
                state.exclusionEditLock=null;
            }
            state.phase='next';
            paV83SetState(state);
            // Keep a cross-queue positive-completion record as well as the current
            // V8.3 queue result, so a later queue cannot forget an older success.
            const completionEngine=state.engine==='V8.3_EXCLUSION'?'V8.3_EXCLUSION':'V8.3_NORMAL';
            if(!paRecordConfirmedOrder(orderId,completionEngine,{message:String(note||outcome.message||'fulfilled'),mode:completionEngine==='V8.3_EXCLUSION'?'EXCLUSION':'NORMAL'}))
                paV83Log('WARNING: Bizom confirmed order '+orderId+', and the V8.3 queue recorded it, but the cross-queue completion ledger could not be updated. Keep the current V8.3 state until storage is checked.');
            if(durableEditLock && String(durableEditLock.orderId)===String(orderId)) { try { localStorage.removeItem(PA_V83_EXCLUSION_EDIT_LOCK_KEY); } catch (_) {} }
            await paV83CloseResponseModal(outcome);
            paV83Log('Order '+orderId+' confirmed by Bizom.');
            await paV83Sleep(700);
            await paV83Advance();
            return true;
        }
        if (outcome.kind === 'insufficient' || outcome.kind === 'error') {
            const state=paV83Load();
            if(state.submissionPending&&String(state.submissionPending.orderId)===String(orderId))state.submissionPending=null;
            state.running=false;state.phase='manual_check';state.error=outcome.message||'Bizom returned a failure response.';
            paV83SetState(state);
            await paV83CloseResponseModal(outcome);
            paV83Log('Bizom returned a recognized '+outcome.kind+' response for order '+orderId+'. Queue paused for review; no automatic retry.');
            const status=$('pa-v83-status');if(status)status.textContent='PAUSED - '+state.error;
            return false;
        }
        paV83Pause(orderId,outcome.message || 'No clear Bizom response was received.',true);
        return false;
    }
    // Open the Bizom invoice editor using the same action sequence required by
    // the original V8.3 page workflow. On this Bizom layout, Edit And Create
    // Invoice is not present until Fulfill And Create Invoice has first been
    // clicked to reveal the follow-up actions (including Service).
    // IMPORTANT: this function deliberately NEVER clicks Submit.
    async function paV83OpenExclusionInvoiceEditor(orderId) {
        let state=paV83Load();
        let current=paV83AssertQueueCurrent(state);
        if(state.engine!=='V8.3_EXCLUSION' || String(current.id)!==String(orderId))
            throw new Error('Exclusion editor transition was requested for an order not owned by the active exclusion queue.');

        const viewRoute=location.pathname.match(/^\/orders\/view\/(\d+)/);
        const editRoute=location.pathname.match(/^\/orders\/editfromindex\/(\d+)/);
        if(editRoute && String(editRoute[1])===String(orderId)) {
            state=paV83Load();
            state.phase='edit';
            paV83SetState(state);
            paV83Log('EXCLUSION: Bizom is already on the matching Edit Invoice route for order '+orderId+'.');
            return true;
        }
        if(!viewRoute || String(viewRoute[1])!==String(orderId))
            throw new Error('Cannot expose Bizom invoice actions: the current page is not the matching order detail page for '+orderId+'.');

        paV83AssertRunOrder(orderId,['exclusion_action_menu']);

        // Some Bizom layouts may already have the follow-up action open after a
        // soft reload. Reuse it rather than clicking the initial action twice.
        let editButton=paV83FindButton('Edit And Create Invoice');
        let serviceButton=paV83FindButton('Service');
        if(!editButton) {
            const initialAction=await paV83WaitFor(()=>paV83FindButton('Fulfill And Create Invoice'),20000,250);
            if(!initialAction) {
                paV83ScanPage('Exclusion transition: initial Fulfill And Create Invoice action was not visible.');
                throw new Error('Bizom did not expose the initial Fulfill And Create Invoice action. The exclusion product was not removed and Submit was not clicked.');
            }
            state=paV83Load();
            current=paV83AssertQueueCurrent(state);
            if(String(current.id)!==String(orderId)) throw new Error('Exclusion order pointer changed before opening Bizom invoice actions.');
            const queueItem=state.queue&&state.queue[state.idx];
            if(queueItem) queueItem.exclusionActionMenuStage='OPENING_FULFILL_AND_CREATE_INVOICE';
            paV83SetState(state);
            paV83Log('EXCLUSION: clicking Fulfill And Create Invoice first to reveal Bizom follow-up actions. Submit will NOT be clicked at this stage.');
            await paV83ClickButton('Fulfill And Create Invoice',false,20000,()=>paV83AssertRunOrder(orderId,['exclusion_action_menu']));
            state=paV83Load();
            const afterClickItem=state.queue&&state.queue[state.idx];
            if(!afterClickItem || String(afterClickItem.id)!==String(orderId))
                throw new Error('Exclusion queue pointer changed after opening the Fulfill And Create Invoice action.');
            afterClickItem.exclusionActionMenuStage='WAITING_FOR_EDIT_ACTION';
            afterClickItem.exclusionFulfillActionOpenedAt=new Date().toISOString();
            paV83SetState(state);
            // The initial action reveals Edit And Create Invoice and Service on
            // the observed Bizom page. Only Edit is selected for this workflow.
            const actions=await paV83WaitFor(()=>{
                const edit=paV83FindButton('Edit And Create Invoice');
                const service=paV83FindButton('Service');
                return edit ? {edit,service} : null;
            },20000,250);
            editButton=actions&&actions.edit;
            serviceButton=actions&&actions.service;
            if(!editButton) {
                serviceButton=paV83FindButton('Service') || serviceButton;
                paV83ScanPage('Exclusion transition: Edit And Create Invoice did not appear after the initial Fulfill And Create Invoice action.');
                throw new Error('Bizom did not display Edit And Create Invoice after Fulfill And Create Invoice. '+(serviceButton?'The Service action was visible, but Edit And Create Invoice was not. ':'No follow-up Edit action was visible. ')+'The order was not submitted.');
            }
        }

        if(serviceButton) paV83Log('EXCLUSION: Bizom Service action is visible; it was intentionally not selected.');
        paV83Log('EXCLUSION: Edit And Create Invoice is now visible after the initial Fulfill And Create Invoice action. Selecting Edit before any Submit action.');
        state=paV83Load();
        current=paV83AssertQueueCurrent(state);
        if(String(current.id)!==String(orderId)) throw new Error('Exclusion queue pointer changed before selecting Edit And Create Invoice.');
        // Keep the recoverable action-menu phase through the Edit click and
        // route change. If the browser reloads mid-navigation, page-load recovery
        // can see this phase on either the view or edit route.
        state.phase='exclusion_action_menu';
        const queueItem=state.queue&&state.queue[state.idx];
        if(queueItem) queueItem.exclusionActionMenuStage='EDIT_ACTION_VISIBLE';
        paV83SetState(state);
        paV83SetExclusionEditLock(orderId,'EDIT_INVOICE_ACTION_SELECTED','Bizom revealed Edit And Create Invoice after the initial Fulfill And Create Invoice action. The workflow selected Edit; Submit has not been clicked.');
        await paV83ClickButton('Edit And Create Invoice',false,20000,()=>paV83AssertRunOrder(orderId,['exclusion_action_menu']));
        const matchingEditRoute=await paV83WaitFor(()=>{
            const match=location.pathname.match(/^\/orders\/editfromindex\/(\d+)/);
            return match && String(match[1])===String(orderId) ? match : null;
        },30000,250);
        if(!matchingEditRoute) {
            paV83ScanPage('Exclusion transition: Edit And Create Invoice was selected but matching editor route did not open.');
            throw new Error('Bizom displayed Edit And Create Invoice, but did not open the matching invoice editor for order '+orderId+'. No Submit action was clicked.');
        }
        state=paV83Load();
        const openedItem=state.queue&&state.queue[state.idx];
        if(!openedItem||String(openedItem.id)!==String(orderId)) throw new Error('Exclusion queue pointer changed after Bizom opened the invoice editor.');
        state.phase='edit';
        openedItem.exclusionActionMenuStage='EDIT_PAGE_OPENED';
        paV83SetState(state);
        await paV83Sleep(1200);
        return true;
    }

    async function paV83OrderStep() {
        let state = paV83Load();
        const current = paV83AssertQueueCurrent(state);
        const pathMatch = location.pathname.match(/^\/orders\/view\/(\d+)/);
        if (!pathMatch || String(pathMatch[1]) !== String(current.id)) throw new Error('The open Bizom order page does not match queued order ' + current.id + '. No action was taken.');
        paV83Log('['+(state.idx+1)+'/'+state.queue.length+'] '+(state.engine==='V8.3_EXCLUSION'?'V8.3 EXCLUSION':'V8.3 fulfillment')+' - order '+current.id+'.');
        await paV83Sleep(1000);
        paV83AssertRunOrder(current.id,['order']);

        if(state.engine==='V8.3_EXCLUSION'){
            const target=state.exclusionTarget||{};
            let lines=null,lastReadError=null;
            const detailReadDeadline=Date.now()+20000;
            while(Date.now()<detailReadDeadline&&!lines){
                try { lines=paV83ReadExclusionViewLines(current.id,target); }
                catch(error){
                    lastReadError=error;
                    if(/found 0\. No invoice action was taken\./i.test(String(error.message||''))) await paV83Sleep(500);
                    else throw error;
                }
            }
            if(!lines)throw new Error('Bizom order detail product table did not become available within 20 seconds. No fulfillment action was taken. '+(lastReadError?.message||''));
            const matches=lines.filter(line=>paV83ExclusionMatches(line,target)).map(line=>({
                skuId:String(line.skuId),name:String(line.name),skuCode:line.skuCode==null?'':String(line.skuCode),
                orderedCases:Number(line.orderedCases),orderedUnits:Number(line.orderedUnits)
            }));
            const fingerprint=lines.map(line=>({skuId:String(line.skuId),name:String(line.name),orderedCases:Number(line.orderedCases),orderedUnits:Number(line.orderedUnits)}));
            state=paV83Load();
            const item=state.queue&&state.queue[state.idx];
            if(!item||String(item.id)!==String(current.id))throw new Error('Exclusion queue pointer changed while inspecting the read-only order page.');
            item.exclusionViewFingerprint=fingerprint;
            item.exclusionTargetMatches=matches;
            item.exclusionCheckedAt=new Date().toISOString();
            item.exclusionEditStarted=false;
            state.exclusionStats=state.exclusionStats||{checkedOrders:0,ordersWithTarget:0,ordersWithoutTarget:0,targetLinesPlanned:0,targetLinesRemoved:0};
            const checkedItems=(state.queue||[]).filter(row=>Array.isArray(row.exclusionViewFingerprint));
            state.exclusionStats.checkedOrders=checkedItems.length;
            state.exclusionStats.ordersWithTarget=checkedItems.filter(row=>(row.exclusionTargetMatches||[]).length>0).length;
            state.exclusionStats.ordersWithoutTarget=checkedItems.filter(row=>(row.exclusionTargetMatches||[]).length===0).length;
            state.exclusionStats.targetLinesPlanned=checkedItems.reduce((sum,row)=>sum+(row.exclusionTargetMatches||[]).length,0);
            if(matches.length){
                if(matches.length>=lines.length){
                    state.skippedOrders=Array.isArray(state.skippedOrders)?state.skippedOrders:[];
                    if(!state.skippedOrders.some(row=>String(row.id)===String(current.id)))state.skippedOrders.push({id:String(current.id),reason:'All product lines matched the exclusion target; order left unfulfilled.',time:new Date().toISOString()});
                    state.results=Array.isArray(state.results)?state.results:[];
                    if(!state.results.some(row=>String(row[0])===String(current.id)&&row[1]==='SKIPPED'))state.results.push([String(current.id),'SKIPPED','All invoice product lines matched exclusion target; no invoice was submitted.']);
                    state.phase='next';
                    paV83SetState(state);
                    paV83Log('ORDER SKIPPED: every product line on order '+current.id+' matched the exclusion target. No invoice was edited or submitted.');
                    await paV83Advance();
                    return;
                }
                state.phase='exclusion_action_menu';
                item.exclusionEditStarted=true;
                item.exclusionActionMenuStage='PENDING_FULFILL_ACTION';
                paV83SetState(state);
                paV83SetExclusionEditLock(current.id,'TARGET_REMOVAL_ACTION_MENU','Target product was found. The workflow must first open Bizom Fulfill And Create Invoice actions, then choose Edit And Create Invoice. No Submit action is allowed before exclusion.');
                paV83Log('EXCLUSION: target found in the read-only order detail table ('+matches.length+' matching line(s)). Opening the Bizom Fulfill And Create Invoice action menu first; Submit will remain untouched.');
                await paV83OpenExclusionInvoiceEditor(current.id);
                if(paV83Load().running && /^\/orders\/editfromindex\//i.test(location.pathname)) await paV83EditStep();
                return;
            }
            state.phase='order';
            paV83SetState(state);
            paV83Log('EXCLUSION: target not present on the read-only order detail page. Skipping Edit Invoice and continuing through the original V8.3 Fulfill And Create Invoice route.');
        }

        paV83AssertRunOrder(current.id,['order']);
        await paV83ClickButton('Fulfill And Create Invoice',false,20000,()=>paV83AssertRunOrder(current.id,['order']));
        const outcome = await paV83SubmitCurrent(current.id,'initial V8.3 submission');
        if (outcome.kind === 'insufficient') {
            paV83ClearSubmissionPending(current.id);
            await paV83CloseResponseModal(outcome);
            state = paV83Load(); state.phase='edit'; paV83SetState(state);
            if(state.engine==='V8.3_EXCLUSION') paV83SetExclusionEditLock(current.id,'STOCK_CORRECTION_EDIT_STARTED','Bizom reported insufficient stock and V8.3 opened Edit Invoice for stock correction.');
            paV83Log('Insufficient stock detected for order '+current.id+'. Opening Bizom Edit And Create Invoice.');
            await paV83ClickButton('Edit And Create Invoice',false,20000,()=>paV83AssertRunOrder(current.id,['edit']));
            await paV83Sleep(4000);
            if (/\/orders\/view\//i.test(location.pathname) && paV83Load().phase === 'edit') await paV83EditStep();
            return;
        }
        const note=state.engine==='V8.3_EXCLUSION'?'V8.3 exclusion mode: target absent on order view; completed using the original V8.3 fulfillment route.':'V8.3 normal fulfillment confirmed';
        await paV83HandleResult(current.id,outcome,note);
    }


    function paV83ExclusionMatches(row, target) {
        const normName = value => paCustomNorm(value);
        // SKU codes may contain meaningful punctuation (for example 7.10110...);
        // preserve it so two different codes cannot collapse to the same value.
        const normCode = value => String(value||'').trim().toLowerCase().replace(/\s+/g,'');
        const name = String(target.productName || '').trim();
        const code = String(target.skuCode || '').trim();
        const id = String(target.skuId || '').trim();
        if (!name && !code && !id) return false;
        const rowName = normName(row.name || row.productName || '');
        const rowCode = normCode(row.skuCode || '');
        if (name && rowName !== normName(name)) return false;
        if (code && rowCode !== normCode(code)) return false;
        if (id && String(row.skuId || '').trim() !== id) return false;
        return true;
    }
    function paV83FingerprintKey(line) {
        const value={skuId:String(line.skuId||'').trim(),name:paCustomNorm(line.name||line.product||''),orderedCases:Number(line.orderedCases),orderedUnits:Number(line.orderedUnits)};
        if(!value.skuId||!value.name||!Number.isFinite(value.orderedCases)||!Number.isFinite(value.orderedUnits))throw new Error('A product line lacks a stable SKU ID, name or readable case/unit quantities.');
        return [value.skuId,value.name,String(value.orderedCases),String(value.orderedUnits)].join('::');
    }
    function paV83FingerprintMatches(expected, actual) {
        if(!Array.isArray(expected)||!Array.isArray(actual)||expected.length!==actual.length)return false;
        try { const a=expected.map(paV83FingerprintKey).sort();const b=actual.map(paV83FingerprintKey).sort();return a.every((value,index)=>value===b[index]); }
        catch (_) { return false; }
    }
    function paV83ReadCurrentInvoiceFingerprint() {
        const rows=paCustomGetRows();
        if(!rows.length)throw new Error('Invoice product rows could not be read for exclusion verification.');
        return rows.map(row=>{
            if(!row.skuId||!row.name||!row.caseInput||!row.unitInput)throw new Error('A live invoice row has no readable SKU ID, product name or both quantity fields.');
            const orderedCases=paV83Numeric(row.caseInput.value),orderedUnits=paV83Numeric(row.unitInput.value);
            if(orderedCases===null||orderedUnits===null)throw new Error('A live invoice row has unreadable ordered case/unit quantities.');
            return {skuId:row.skuId,name:row.name,orderedCases,orderedUnits};
        });
    }
    function paV83ReadExclusionViewLines(orderId,target) {
        const route=String(location.pathname||'').match(/^\/orders\/view\/(\d+)/);
        if(!route||String(route[1])!==String(orderId))throw new Error('The read-only order page does not match queued order '+orderId+'.');
        const doc=new DOMParser().parseFromString(document.documentElement.outerHTML,'text/html');
        const bodyText=String(doc.body?.textContent||'').replace(/\s+/g,' ').trim();
        const pageOrderMatch=bodyText.match(/Order\s*#?\s*(\d{4,})/i);
        if(pageOrderMatch&&String(pageOrderMatch[1])!==String(orderId))throw new Error('The order detail page identifies '+pageOrderMatch[1]+', not '+orderId+'.');
        const candidates=[];
        for(const table of [...doc.querySelectorAll('table')].slice(0,40)){
            let headerRow=table.querySelector('thead tr:last-child')||null;
            if(!headerRow)headerRow=[...table.querySelectorAll('tr')].find(row=>row.querySelectorAll('th,td').length>=4&&/sku|product/i.test(row.textContent||''))||null;
            const headerCells=headerRow?[...headerRow.querySelectorAll('th,td')]:[];
            if(!headerCells.length)continue;
            const headers=headerCells.map(cell=>(cell.innerText||cell.textContent||'').replace(/\s+/g,' ').trim());
            const keys=headers.map(value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,''));
            const hasCore=['skuid','skuname','orderedcase','orderedunit'].every(key=>keys.includes(key));
            const hasQtyContext=keys.includes('unitspercase')||keys.includes('fulfilledquantitycase')||keys.includes('amount');
            if(!hasCore||!hasQtyContext)continue;
            if(target&&target.skuCode&&!keys.includes('skucode'))throw new Error('The Bizom order detail table does not expose a SKU Code column. Since you supplied a SKU code, this order cannot be checked safely; no invoice action was taken.');
            let rowEls=[...table.querySelectorAll('tbody tr')].filter(row=>row!==headerRow&&!row.querySelector('th'));
            if(!rowEls.length)rowEls=[...table.querySelectorAll('tr')].filter(row=>row!==headerRow&&!row.querySelector('th'));
            const rows=rowEls.map(row=>[...row.querySelectorAll('td')].map(cell=>(cell.innerText||cell.textContent||'').replace(/\s+/g,' ').trim()));
            candidates.push({headers,rows});
        }
        if(candidates.length!==1)throw new Error('Expected exactly one unambiguous Bizom product detail table on order '+orderId+', but found '+candidates.length+'. No invoice action was taken.');
        const lines=paReviewParseProductTable(candidates[0].headers,candidates[0].rows);
        if(target&&target.skuCode&&lines.some(line=>!String(line.skuCode||'').trim()))throw new Error('One or more products on this order have no readable SKU Code. The script cannot prove the exclusion target is absent, so no fulfillment action was taken.');
        return lines;
    }
    function paV83BuildExpectedRemainingFingerprint(original, removedPlans) {
        const remaining=original.map(line=>({...line}));
        for(const target of removedPlans){
            const index=remaining.findIndex(line=>String(line.skuId)===String(target.skuId)&&paCustomNorm(line.name)===paCustomNorm(target.name)&&Number(line.orderedCases)===Number(target.orderedCases)&&Number(line.orderedUnits)===Number(target.orderedUnits));
            if(index<0)throw new Error('The exclusion plan could not be reconciled with the original order lines.');
            remaining.splice(index,1);
        }
        return remaining;
    }
    async function paV83RemoveExcludedProductRows(orderId) {
        let state=paV83Load();
        const queueItem=state.queue&&state.queue[state.idx];
        const planned=queueItem&&Array.isArray(queueItem.exclusionTargetMatches)?queueItem.exclusionTargetMatches:[];
        const original=queueItem&&Array.isArray(queueItem.exclusionViewFingerprint)?queueItem.exclusionViewFingerprint:null;
        if(!original)throw new Error('The original order-view product fingerprint was not saved. No invoice rows will be removed.');
        const liveBefore=paV83ReadCurrentInvoiceFingerprint();
        if(!paV83FingerprintMatches(original,liveBefore))throw new Error('The invoice product list or quantities changed after the read-only order scan. No exclusion rows were removed; inspect this order manually.');
        if(!planned.length){paV83Log('EXCLUSION: target was absent on the read-only order page for order '+orderId+'. No target line will be removed; continuing with normal V8.3 stock correction.');return 0;}
        if(planned.length>=original.length)throw new Error('The exclusion target matches every invoice line. This order would become empty, so it has been held without removing any product.');
        // Every target line is mapped to one distinct current invoice row and every
        // Remove control is verified before the first destructive action.
        let liveRows=paCustomGetRows();
        const used=new Set();
        for(const plan of planned){
            const candidates=liveRows.map((row,index)=>({row,index,qty:{cases:paV83Numeric(row.caseInput?.value),units:paV83Numeric(row.unitInput?.value)}})).filter(item=>!used.has(item.index)&&String(item.row.skuId)===String(plan.skuId)&&paCustomNorm(item.row.name)===paCustomNorm(plan.name)&&item.qty.cases===Number(plan.orderedCases)&&item.qty.units===Number(plan.orderedUnits));
            if(candidates.length!==1)throw new Error('A target product line could not be uniquely matched to its original SKU and quantity. No exclusion row was removed.');
            if(!paCustomRemoveControl(candidates[0].row.tr))throw new Error('A matching exclusion row has no verifiable Remove control. No exclusion row was removed.');
            used.add(candidates[0].index);
        }
        const expectedRemaining=paV83BuildExpectedRemainingFingerprint(original,planned);
        let removed=0;
        for(const targetPlan of planned){
            paV83AssertRunOrder(orderId,['edit']);
            liveRows=paCustomGetRows();
            const candidates=liveRows.map(row=>({row,qty:{cases:paV83Numeric(row.caseInput?.value),units:paV83Numeric(row.unitInput?.value)}})).filter(item=>String(item.row.skuId)===String(targetPlan.skuId)&&paCustomNorm(item.row.name)===paCustomNorm(targetPlan.name)&&item.qty.cases===Number(targetPlan.orderedCases)&&item.qty.units===Number(targetPlan.orderedUnits));
            if(!candidates.length)throw new Error('A planned target line is no longer present. Stopped safely before further invoice changes.');
            const row=candidates[0].row.tr,button=paCustomRemoveControl(row);
            if(!button)throw new Error('Bizom Remove control disappeared for a matching exclusion row. Stopped safely.');
            const before=liveRows.length;
            paV83Log('EXCLUSION: removing target line from order '+orderId+' | '+targetPlan.name+' | SKU ID '+targetPlan.skuId+'.');
            paV83ClickElement(button);
            await paV83Sleep(1200);
            await paV83CloseTopModal();
            const gone=await paV83WaitFor(()=>!document.contains(row)||!document.querySelector('#paymenttable')?.contains(row),12000,250);
            const afterRows=paCustomGetRows();
            if(!gone||afterRows.length!==before-1)throw new Error('Bizom did not verify the matching exclusion row removal. Submission cancelled.');
            removed++;
            state=paV83Load();
            const current=state.queue&&state.queue[state.idx];
            if(!current||String(current.id)!==String(orderId))throw new Error('Exclusion queue pointer changed after a product row was removed. Submission cancelled.');
            current.exclusionRemovedCount=removed;current.exclusionLastRemovedAt=new Date().toISOString();
            state.exclusionStats=state.exclusionStats||{checkedOrders:0,ordersWithTarget:0,ordersWithoutTarget:0,targetLinesPlanned:0,targetLinesRemoved:0};
            state.exclusionStats.targetLinesRemoved=(Number(state.exclusionStats.targetLinesRemoved)||0)+1;
            paV83SetState(state);
        }
        const finalRows=paV83ReadCurrentInvoiceFingerprint();
        if(!paV83FingerprintMatches(expectedRemaining,finalRows))throw new Error('The remaining invoice lines or quantities do not match the expected post-exclusion invoice. Submission cancelled.');
        paV83Log('EXCLUSION verified: removed '+removed+' target line(s) from order '+orderId+'. Every retained line and quantity matches the original order scan.');
        return removed;
    }

    async function paV83EditStep() {
        const state = paV83Load();
        const current = paV83AssertQueueCurrent(state);
        const viewMatch = location.pathname.match(/^\/orders\/view\/(\d+)/);
        const editMatch = location.pathname.match(/^\/orders\/editfromindex\/(\d+)/);
        const pageOrderId = viewMatch?.[1] || editMatch?.[1] || '';
        if (!pageOrderId || String(pageOrderId) !== String(current.id)) {
            throw new Error('The open Bizom invoice page does not match queued order '+current.id+'. No stock correction or submission was attempted.');
        }
        let excluded=0;
        if (state.engine==='V8.3_EXCLUSION') {
            const durableEditLock=paV83GetExclusionEditLock();
            if(editMatch && (!durableEditLock || String(durableEditLock.orderId)!==String(current.id)))
                throw new Error('V8.3 Exclusion reached an invoice-edit page without a matching durable edit lock. No invoice changes will be made.');
            paV83Log('['+(state.idx+1)+'/'+state.queue.length+'] V8.3 EXCLUSION fulfillment - order '+current.id+'.');
            await paV83Sleep(1800);
            paV83ScanPage('Before exclusion-product edit for order '+current.id);
            const queueItem=state.queue&&state.queue[state.idx];
            if(!queueItem||!Array.isArray(queueItem.exclusionViewFingerprint))throw new Error('The read-only order-view fingerprint is missing. No exclusion or stock correction will be attempted.');
            const liveFingerprint=paV83ReadCurrentInvoiceFingerprint();
            if(!paV83FingerprintMatches(queueItem.exclusionViewFingerprint,liveFingerprint))throw new Error('The live invoice no longer matches the products and quantities captured on the read-only order page. No rows were removed; inspect this invoice manually.');
            excluded=await paV83RemoveExcludedProductRows(current.id);
            paV83AssertRunOrder(current.id,['edit']);
        }
        paV83Log('Checking ordered and available cases/units for order '+current.id+'.');
        await paV83Sleep(1200);
        paV83ScanPage('Before V8.3 smart stock correction for order '+current.id);
        const removed = await paV83RemoveInsufficientRows();
        const table = paV83GetOrderSummaryTable();
        if (!table) throw new Error('Order Summary disappeared after stock correction.');
        const rows = [...table.querySelectorAll("tbody tr[id$='sale'][data-index]")];
        if (!rows.length) throw new Error('No products remain after stock correction. Submission cancelled.');
        const decisions = rows.map(paV83ReadProductRow);
        if (decisions.some(x=>!x.complete || x.insufficient !== false)) throw new Error('Final stock validation failed. Invoice submission cancelled.');
        paV83AssertRunOrder(current.id,['edit']);
        await paV83ClickButton('Update Total',false,20000,()=>paV83AssertRunOrder(current.id,['edit']));
        paV83Log('Update Total clicked. Waiting for Bizom recalculation.');
        await paV83Sleep(PA_V83_STOCK_WAIT);
        const afterRows = [...document.querySelectorAll("#paymenttable tbody tr[id$='sale'][data-index]")];
        if (!afterRows.length) throw new Error('Product rows disappeared after Update Total.');
        for (const row of afterRows) { const p=paV83ReadProductRow(row); if(!p.complete || p.insufficient!==false) throw new Error('Stock validation changed or became unreadable after Update Total. Submission cancelled.'); }
        await paV83EnsureCash(current.id);
        await paV83Sleep(700);
        paV83ScanPage('Final V8.3 pre-submission stock check for order '+current.id);
        const outcome = await paV83SubmitCurrent(current.id,'V8.3 corrected submission');
        const exclusionNote=state.engine==='V8.3_EXCLUSION'?'V8.3 exclusion fulfillment: removed '+excluded+' target line(s), then removed '+removed+' insufficient-stock line(s).':'Fulfilled after V8.3 removed '+removed+' insufficient product row(s).';
        await paV83HandleResult(current.id,outcome,exclusionNote);
    }
    async function paV83RunOnPageLoad() {
        if (paV83MainBusy) return;
        let state = paV83Load();
        if (!state.running || !['V8.3_NORMAL','V8.3_EXCLUSION'].includes(state.engine)) return;
        const requiredFeature=state.engine==='V8.3_EXCLUSION'?'v83Exclusion':'normalV83';
        if (!featureIsEnabled(requiredFeature)) {
            state.running=false;
            state.phase=state.submissionPending?'manual_check':'paused_feature_disabled';
            state.error=(state.engine==='V8.3_EXCLUSION'?'V8.3 Exclusion':'Normal V8.3')+' fulfillment is deactivated in Settings. The queue was paused before any page action.';
            paV83SetState(state);
            v83UiNotice=state.error;
            render();
            return;
        }
        const current=state.queue&&state.queue[state.idx];
        if(!current)return;
        const viewMatch=location.pathname.match(/^\/orders\/view\/(\d+)/);
        const editMatch=location.pathname.match(/^\/orders\/editfromindex\/(\d+)/);
        const currentPageId=viewMatch?.[1]||editMatch?.[1]||'';
        if(String(currentPageId)!==String(current.id))return;
        if(state.engine==='V8.3_EXCLUSION' && !((state.phase==='order'&&viewMatch)||(state.phase==='exclusion_action_menu'&&(viewMatch||editMatch))||(state.phase==='edit'&&editMatch))) return;
        if(state.engine!=='V8.3_EXCLUSION' && state.phase==='order'&&!viewMatch)return;
        if(state.engine!=='V8.3_EXCLUSION' && (state.phase==='edit'||state.phase==='next')&&!viewMatch&&!editMatch)return;
        paV83MainBusy = true;
        try {
            if (state.submissionPending) {
                state.running=false; state.phase='manual_check';
                state.error='An earlier submission is still unverified. Check Bizom directly before clearing the lock.';
                paV83SetState(state);
                paV83Log('AUTOMATION BLOCKED by unresolved submission lock for order '+state.submissionPending.orderId+'.');
                return;
            }
            if (state.phase === 'order') await paV83OrderStep();
            else if (state.engine==='V8.3_EXCLUSION' && state.phase==='exclusion_action_menu') {
                await paV83OpenExclusionInvoiceEditor(current.id);
                const resumedEdit=location.pathname.match(/^\/orders\/editfromindex\/(\d+)/);
                if(resumedEdit && String(resumedEdit[1])===String(current.id) && paV83Load().running) await paV83EditStep();
            }
            else if (state.phase === 'edit') await paV83EditStep();
            else if (state.phase === 'next') await paV83Advance();
            else if (state.phase === 'finished') { state.running=false; paV83SetState(state); }
            else throw new Error('Unsupported V8.3 engine phase: '+String(state.phase));
        } catch (error) {
            state=paV83Load();
            state.running=false; state.error=error.message || String(error);
            // Keep an existing submission lock intact. It is cleared only by a recognized Bizom response.
            state.phase=state.submissionPending?'manual_check':'error';
            try { paV83SetState(state); } catch (_) {}
            paV83ScanPage('V8.3 automation error: '+state.error);
            paV83Log('ERROR: '+state.error+'. Automation paused; no further orders will be processed.');
        } finally { paV83MainBusy=false; }
    }
    async function startV83FulfilmentQueue(limit=0) {
        if (!featureIsEnabled('normalV83')) { v83UiNotice='Normal V8.3 fulfillment is deactivated in Settings.'; render(); return; }
        if (orderActionBusy || orderScanBusy || reviewScanBusy) return;
        if (!/\/orders\/newindex/i.test(location.pathname)) {
            v83UiNotice='Open Bizom Orders (/orders/newindex) before starting V8.3 fulfillment.';
            orderActionNotice=v83UiNotice; render(); return;
        }
        const oldState=paV83Load();
        const reviewState=paReviewLoadQueue();
        if(paReviewBlocksOtherWorkflows(reviewState)){v83UiNotice='START BLOCKED: a reviewed-removal queue is active or its paused invoice needs manual verification and release. Resolve it before starting normal fulfillment.';orderActionNotice=v83UiNotice;render();return;}
        const customState=paCustomLoadQueue();
        if(customState&&customState.status==='RUNNING'){
            v83UiNotice='START BLOCKED: a custom SKU queue is active. Stop or finish it before starting normal V8.3 fulfillment.';
            orderActionNotice=v83UiNotice; render(); return;
        }
        if(customState&&customState.submissionPending){
            v83UiNotice='START BLOCKED: custom SKU order '+customState.submissionPending.orderId+' has an unresolved submission lock. Verify that invoice in Bizom before starting another workflow.';
            orderActionNotice=v83UiNotice; render(); return;
        }
        const allocationState=paAllocationLoadQueue();
        if(allocationState&&allocationState.status==='RUNNING'){
            v83UiNotice='START BLOCKED: Rep Stock allocation fulfillment is active. Stop or finish it before starting normal V8.3 fulfillment.';
            orderActionNotice=v83UiNotice; render(); return;
        }
        if(allocationState&&allocationState.submissionPending){
            v83UiNotice='START BLOCKED: allocation order '+allocationState.submissionPending.orderId+' has an unresolved submission lock. Verify it in Bizom first.';
            orderActionNotice=v83UiNotice; render(); return;
        }
        if (oldState.submissionPending) {
            v83UiNotice='START BLOCKED: order '+oldState.submissionPending.orderId+' has an unresolved V8.3 submission lock. Verify that order in Bizom first.';
            orderActionNotice=v83UiNotice; render(); return;
        }
        if (paV83HasExclusionEditLock()) {
            const lock=paV83GetExclusionEditLock();
            v83UiNotice='START BLOCKED: V8.3 Exclusion has an unresolved invoice-edit lock for order '+lock.orderId+'. Inspect that exact invoice in Bizom and use CLEAR VERIFIED EDIT LOCK before starting another workflow.';
            orderActionNotice=v83UiNotice; render(); return;
        }
        if (oldState.running) {
            v83UiNotice='A V8.3 fulfillment queue is already marked RUNNING. Stop and inspect its current order before starting another.';
            orderActionNotice=v83UiNotice; render(); return;
        }
        orderActionBusy=true; active='fulfilment'; v83UiNotice='Refreshing every Bizom order page before building the V8.3 queue…'; persist(); render();
        try {
            await applyDashboardDateRangeToBizom();
            const report=await refreshOrdersAfterAction();
            if (!report || !report.complete) throw new Error('The all-pages Bizom order scan is incomplete. No fulfillment order was opened.');
            const eligibleAll=report.records.filter(row=>['Accepted','Partially Fulfilled'].includes(normalizeOrderStatus(row.status)) && !paIsLocallyConfirmedComplete(row.id));
            const eligible=Number.isSafeInteger(limit)&&limit>0?eligibleAll.slice(0,limit):eligibleAll;
            if (!eligible.length) { v83UiNotice='No Accepted or Partially Fulfilled orders were found in the selected date range.'; orderActionNotice=v83UiNotice; render(); return; }
            const queue=[]; const unsafe=[];
            for (const row of eligible) {
                let href='';
                try { const u=new URL(row.detailUrl || '',location.origin); if(u.origin===location.origin && /^\/orders\/view\/\d+/.test(u.pathname)) href=u.href; } catch (_) {}
                if (!href || !/^\d+$/.test(String(row.id))) unsafe.push(String(row.id));
                else queue.push({id:String(row.id),href});
            }
            if (unsafe.length) throw new Error('Could not verify a safe Bizom order-view link for '+unsafe.length+' eligible order(s): '+unsafe.slice(0,15).join(', ')+'. No queue was started.');
            const testLabel=Number.isSafeInteger(limit)&&limit>0?'TEST MODE: only the first eligible order will be processed.\n\n':'';
            if (!window.confirm('START V8.3 NORMAL FULFILLMENT?\n\n'+testLabel+queue.length+' Accepted / Partially Fulfilled order(s) will be processed in sequence. Rep Stock allocation will not be checked. V8.3 will use its original order-line stock correction when Bizom reports insufficient stock.')) return;
            const fresh=paV83Load();
            if (fresh.submissionPending || fresh.running) throw new Error('V8.3 queue state changed during scanning. No new queue was saved.');
            const next={engine:'V8.3_NORMAL',running:true,phase:'order',queue,idx:0,currentId:queue[0].id,done:0,results:[],submissionPending:null,
                bizomDateRange:{start,end},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
            paV83SetState(next);
            v83UiNotice='V8.3 queue saved: '+queue.length+' order(s). Opening the first order…'; orderActionNotice=v83UiNotice; render();
            const first=new URL(queue[0].href,location.origin);
            if(first.origin!==location.origin) throw new Error('First order failed same-origin validation after queue save.');
            location.href=first.href;
        } catch(error) {
            v83UiNotice='V8.3 fulfillment was not started: '+(error.message||String(error));
            orderActionNotice=v83UiNotice;
        } finally { orderActionBusy=false; render(); }
    }
    function stopV83FulfilmentQueue() {
        const state=paV83Load();
        if (!state.running) { v83UiNotice='No V8.3 queue is currently running.'; render(); return; }
        state.running=false; state.phase=state.submissionPending?'manual_check':'stopped';
        state.error=state.submissionPending?'Stopped with an unresolved submission lock. Verify the current order before restarting.':'Stopped by user.';
        paV83SetState(state); v83UiNotice=state.error; paV83Log('STOPPED by user.'); render();
    }
    function clearVerifiedV83SubmissionLock() {
        const state=paV83Load();
        if(!state.submissionPending){v83UiNotice='No unresolved V8.3 submission lock exists.';render();return;}
        if(state.running){v83UiNotice='Wait for the active submission attempt to pause before resolving its lock.';render();return;}
        const orderId=String(state.submissionPending.orderId||'');
        if(!window.confirm('CLEAR V8.3 SUBMISSION LOCK FOR ORDER '+orderId+'?\n\nOnly continue after checking this exact order directly in Bizom and confirming it was NOT fulfilled. If Bizom shows it was fulfilled, do not clear this lock and retry. This action does not submit or resume anything.'))return;
        state.submissionPending=null;state.running=false;state.phase='manual_check_cleared';state.error='Submission lock manually cleared after user verification. Queue was not resumed.';state.manualUnlockAt=new Date().toISOString();
        paV83SetState(state);v83UiNotice=state.error;paV83Log('MANUAL VERIFICATION: submission lock cleared by user for order '+orderId+'. No automatic retry was made.');render();
    }
    function clearVerifiedV83ExclusionEditLock() {
        const state=paV83Load();
        const lock=paV83GetExclusionEditLock();
        if(!lock){exclusionUiNotice='No unresolved V8.3 Exclusion invoice-edit lock exists.';render();return;}
        if(state.running||paV83MainBusy){exclusionUiNotice='The exclusion workflow is still active. Stop it and wait for the current action to finish before releasing the edit lock.';render();return;}
        if(state.submissionPending){exclusionUiNotice='A submission-result lock still exists for order '+state.submissionPending.orderId+'. Resolve that separately; the edit lock cannot bypass it.';render();return;}
        const orderId=String(lock.orderId||'');
        if(!window.confirm('RELEASE VERIFIED EXCLUSION EDIT LOCK FOR ORDER '+orderId+'?\n\nFirst open this exact order in Bizom and inspect the invoice. Confirm whether any product lines were removed, whether the invoice was submitted, and whether the order is now in a safe state. If the invoice is partly edited, finish or cancel the edit in Bizom before releasing this local lock.\n\nThis only releases the local cross-workflow block. It does not undo invoice changes, submit the order, mark it fulfilled, or resume the queue. Continue only after manual verification.'))return;
        state.exclusionEditLock=null;
        state.running=false;
        state.phase='manual_check_edit_lock_released';
        state.error='Exclusion edit lock manually released after operator verification. The queue was not resumed.';
        state.exclusionEditLockReleasedAt=new Date().toISOString();
        state.exclusionEditLockReleasedOrderId=orderId;
        paV83SetState(state);
        try { localStorage.removeItem(PA_V83_EXCLUSION_EDIT_LOCK_KEY); } catch (_) {}
        exclusionUiNotice='Edit lock released for order '+orderId+'. The queue remains stopped; review the invoice and create a fresh queue only when ready.';
        paV83Log('MANUAL VERIFICATION: exclusion edit lock released for order '+orderId+'. No invoice change or fulfillment action was performed by this release.');
        render();
    }

    async function startV83ExclusionFulfilment(limit=0) {
        if(!featureIsEnabled('v83Exclusion')){exclusionUiNotice='V8.3 Exclusion fulfillment is deactivated in Settings.';render();return;}
        if(orderActionBusy||orderScanBusy||reviewScanBusy)return;
        if(!/\/orders\/newindex/i.test(location.pathname)){exclusionUiNotice='Open Bizom Orders (/orders/newindex) before starting V8.3 Exclusion fulfillment.';render();return;}
        const productName=String($('pa-exclusion-name')?.value ?? exclusionProductName).trim();
        const skuCode=String($('pa-exclusion-code')?.value ?? exclusionSkuCode).trim();
        const skuId=String($('pa-exclusion-id')?.value ?? exclusionSkuId).trim();
        if(!productName&&!skuCode&&!skuId){exclusionUiNotice='Enter at least one identifier: product name, SKU code or SKU ID.';render();return;}
        const old=paV83Load();
        if(old.running||old.submissionPending){exclusionUiNotice='Another V8.3 queue is running or has an unresolved submission lock. Resolve it before starting exclusion.';render();return;}
        if(paV83HasExclusionEditLock()){const lock=paV83GetExclusionEditLock();exclusionUiNotice='An exclusion invoice-edit lock remains for order '+lock.orderId+'. Verify that invoice and use CLEAR VERIFIED EDIT LOCK before starting another queue.';render();return;}
        const custom=paCustomLoadQueue();
        if(custom&&(custom.status==='RUNNING'||custom.submissionPending)){exclusionUiNotice='Custom SKU fulfillment is active or has an unresolved submission lock.';render();return;}
        const allocation=paAllocationLoadQueue();
        if(allocation&&(allocation.status==='RUNNING'||allocation.submissionPending)){exclusionUiNotice='Rep Stock allocation is active or has an unresolved submission lock.';render();return;}
        const review=paReviewLoadQueue();
        if(paReviewBlocksOtherWorkflows(review)){exclusionUiNotice='Order Review has an active or unresolved reviewed-removal queue. Resolve it first.';render();return;}
        orderActionBusy=true;active='fulfilment';exclusionUiNotice='Refreshing all Bizom order pages before building the exclusion queue…';render();
        try{
            await applyDashboardDateRangeToBizom();
            const report=await refreshOrdersAfterAction();
            if(!report||!report.complete)throw new Error('The all-pages Bizom order scan is incomplete. No invoice was opened.');
            const eligibleAll=report.records.filter(row=>['Accepted','Partially Fulfilled'].includes(normalizeOrderStatus(row.status))&&!paIsLocallyConfirmedComplete(row.id));
            const eligible=Number.isSafeInteger(limit)&&limit>0?eligibleAll.slice(0,limit):eligibleAll;
            if(!eligible.length)throw new Error('No Accepted or Partially Fulfilled orders were found in the selected date range.');
            const queue=eligible.map(row=>{
                let href='';try{const u=new URL(row.detailUrl||'',location.origin);if(u.origin===location.origin&&/^\/orders\/view\/\d+/.test(u.pathname))href=u.href;}catch(_){}
                if(!href||!/^\d+$/.test(String(row.id)))throw new Error('Order '+row.id+' has no verified same-origin order link.');
                return {id:String(row.id),href};
            });
            const testLabel=Number.isSafeInteger(limit)&&limit>0?'TEST MODE: only the first eligible order will be processed.\\n\\n':'';
            const identifiers=[productName?'Product name: '+productName:'',skuCode?'SKU code: '+skuCode:'',skuId?'SKU ID: '+skuId:''].filter(Boolean).join('\\n');
            if(!window.confirm('START V8.3 EXCLUSION FULFILLMENT?\n\n'+testLabel+identifiers+'\nOrders: '+queue.length+'\n\nFor each order, the script first reads the read-only order detail page. If the target product is present, it opens Edit Invoice, verifies the complete live invoice against the order-view product/quantity fingerprint, removes every exact matching target line, then continues through V8.3 stock correction and submission. If the target is absent, it skips Edit Invoice and uses the original V8.3 Fulfill And Create Invoice route. If multiple identifiers are supplied, they must identify the same product line. An invoice that would become empty is held.'))return;
            const fresh=paV83Load();if(fresh.running||fresh.submissionPending)throw new Error('Another V8.3 queue started during scanning. No second queue was created.');
            const state={version:3,engine:'V8.3_EXCLUSION',running:true,phase:'order',queue,idx:0,currentId:queue[0].id,done:0,results:[],submissionPending:null,exclusionTarget:{productName,skuCode,skuId},exclusionStats:{checkedOrders:0,ordersWithTarget:0,ordersWithoutTarget:0,targetLinesPlanned:0,targetLinesRemoved:0},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),dateRange:{start,end}};
            paV83SetState(state);
            exclusionProductName=productName;exclusionSkuCode=skuCode;exclusionSkuId=skuId;persist();
            exclusionUiNotice='V8.3 Exclusion queue saved: '+queue.length+' orders. Inspecting the first read-only order detail page…';render();
            const first=new URL(queue[0].href,location.origin);
            if(first.origin!==location.origin||!/^\/orders\/view\/\d+/.test(first.pathname))throw new Error('First exclusion order failed same-origin order-view validation.');
            first.searchParams.set('pa_v83_exclusion','1');
            location.href=first.href;
        }catch(error){exclusionUiNotice='V8.3 Exclusion queue was not started: '+(error.message||String(error));}
        finally{orderActionBusy=false;render();}
    }

    // ==================================================
    // OPTIONAL CUSTOM SKU QUEUE - independent of Rep Stock
    // Quantity entered is the FINAL target quantity, not an increment.
    // ==================================================
    function paCustomLoadQueue() {
        try { return JSON.parse(localStorage.getItem(PA_CUSTOM_SKU_QUEUE_KEY) || 'null'); }
        catch (_) { return null; }
    }
    function paCustomSaveQueue(queue) {
        try {
            const serialized=JSON.stringify(queue);
            paSaveCriticalAppRecord(PA_CUSTOM_SKU_QUEUE_KEY,serialized,'Custom SKU queue');
            const check=JSON.parse(localStorage.getItem(PA_CUSTOM_SKU_QUEUE_KEY)||'null');
            const expectedPending=queue.submissionPending?String(queue.submissionPending.orderId||''):'';
            const savedPending=check&&check.submissionPending?String(check.submissionPending.orderId||''):'';
            if(!check||check.queueId!==queue.queueId||check.currentId!==queue.currentId||check.status!==queue.status||check.stage!==queue.stage||check.index!==queue.index||expectedPending!==savedPending||!Array.isArray(check.ids)||!Array.isArray(queue.ids)||check.ids.length!==queue.ids.length)
                throw new Error('Queue read-back did not match the saved custom SKU pointer, stage, order list or submission lock.');
            storageInventoryCache=null;
            return true;
        } catch (error) {
            throw new Error('Custom SKU queue could not be safely saved: '+(error.message||error));
        }
    }
    function paLoadConfirmedOrderLedger() {
        try {
            const value = JSON.parse(localStorage.getItem(PA_CONFIRMED_ORDERS_KEY) || '{}');
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        } catch (_) { return {}; }
    }
    function paRecordConfirmedOrder(orderId, engine, details={}) {
        const id = String(orderId);
        if (!/^\d+$/.test(id)) return false;
        try {
            const ledger = paLoadConfirmedOrderLedger();
            ledger[id] = {orderId:id,engine:String(engine || 'UNKNOWN'),confirmedAt:new Date().toISOString(),...details};
            const entries = Object.entries(ledger).sort((a,b)=>String(a[1]?.confirmedAt||'').localeCompare(String(b[1]?.confirmedAt||'')));
            while (entries.length > 5000) delete ledger[entries.shift()[0]];
            paSaveCriticalAppRecord(PA_CONFIRMED_ORDERS_KEY,JSON.stringify(ledger),'Confirmed-order ledger');
            const check = paLoadConfirmedOrderLedger();
            storageInventoryCache=null;
            return !!(check[id] && String(check[id].engine) === String(engine || 'UNKNOWN'));
        } catch (error) {
            console.warn('Powers Assets confirmed-order ledger could not be saved:',error);
            return false;
        }
    }
    function paIsLocallyConfirmedComplete(orderId) {
        const id = String(orderId);
        if (paLoadConfirmedOrderLedger()[id]) return true;
        if (fulfilmentControl.completedOrders && fulfilmentControl.completedOrders[id]) return true;
        const v83 = paV83Load();
        if (Array.isArray(v83.results) && v83.results.some(row => Array.isArray(row) && String(row[0]) === id && String(row[1]) === 'OK')) return true;
        const custom = paCustomLoadQueue();
        if (custom && Array.isArray(custom.completedIds) && custom.completedIds.map(String).includes(id)) return true;
        const allocation = paAllocationLoadQueue();
        if (allocation && Array.isArray(allocation.completedIds) && allocation.completedIds.map(String).includes(id)) return true;
        return false;
    }
    function paCustomAssertActive(orderId) {
        const q=paCustomLoadQueue();
        const current=q&&Array.isArray(q.ids)?q.ids[q.index]:null;
        if(!q||q.status!=='RUNNING') throw new Error('Custom SKU queue was stopped or paused. No further invoice action will be taken.');
        if(String(q.currentId)!==String(orderId)||String(current)!==String(orderId)) throw new Error('Custom SKU queue pointer changed. No further invoice action will be taken.');
        const route=String(location.pathname||'').match(/^\/orders\/editfromindex\/(\d+)/);
        if(!route||String(route[1])!==String(orderId)||new URLSearchParams(location.search).get('pa_custom_sku')!=='1')throw new Error('The current Bizom invoice page no longer matches custom SKU queue order '+orderId+'. No invoice action will be taken.');
        if(q.submissionPending) throw new Error('A custom SKU submission lock is active. No second Submit action will be sent.');
        if(q.stage!=='READY') throw new Error('Custom SKU queue stage changed to '+String(q.stage)+'. Stopping before the next action.');
        return q;
    }
    function paCustomStatus(message) {
        customSkuUiNotice=String(message||'');
        const el=$('pa-custom-status'); if(el) el.textContent=customSkuUiNotice;
        const top=$('pa-v83-status'); if(top) top.textContent=customSkuUiNotice;
    }
    function paCustomSetValue(el,value) {
        if(!el || el.disabled) throw new Error('A quantity field is missing or disabled.');
        const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
        if(setter) setter.call(el,String(value)); else el.value=String(value);
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
    }
    function paCustomNorm(value) { return String(value||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' '); }
    function paCustomGetSkuId(tr) {
        // Resolve the row index from Bizom's data-index, quantity IDs/names,
        // or header-position quantity inputs. Do not assume a single markup.
        const unitInput=tr.querySelector('input[id^="ordquantityunits"],input[name*="[units]"],input[name*="quantityunit" i]');
        const caseInput=tr.querySelector('input[id^="ordquantitycases"],input[name*="[cases]"],input[name*="quantitycase" i]');
        const idx=paCustomGetRowIndex(tr,caseInput,unitInput);
        const candidates=[];
        if(idx!=='') {
            candidates.push(document.getElementById('ordskuid'+idx));
            candidates.push(document.getElementById('skunit_id'+idx));
        }
        candidates.push(...tr.querySelectorAll('input[name*="[skunit_id]"],input[name*="[sku_id]"],input[id^="ordskuid"],input[id*="skunit"],input[name*="skunit_id"]'));
        for(const el of candidates.filter(Boolean)){
            const v=String(el.value||el.getAttribute('value')||'').trim();
            if(v)return v;
        }
        const form=document.querySelector('#OrderEditfromindexForm');
        if(form) {
            const hidden=[...form.querySelectorAll('input[type="hidden"][name*="skunit_id"],input[type="hidden"][name*="sku_id"]')]
                .find(el=>idx!=='' && (el.name.includes('['+idx+']') || el.id.endsWith(idx)));
            if(hidden) return String(hidden.value||'').trim();
        }
        return '';
    }
    function paCustomTableHeaders(tr) {
        const table = tr?.closest('table') || document.querySelector('#paymenttable');
        const headerRow = table?.querySelector('thead tr:last-child');
        const cells = headerRow ? [...headerRow.cells] : [];
        const headers = cells.map(cell => paCustomNorm(cell.innerText || cell.textContent));
        const find = (...names) => {
            const wanted = names.map(name => paCustomNorm(name).replace(/[^a-z0-9]/g,''));
            return headers.findIndex(header => wanted.includes(header.replace(/[^a-z0-9]/g,'')));
        };
        return {
            table, headers,
            caseIndex:find('case'), unitIndex:find('unit'),
            availableCaseIndex:find('available case','available cases'),
            availableUnitIndex:find('available unit','available units'),
            skuNameIndex:find('sku name'), skuCodeIndex:find('sku code'),
            rspIndex:find('rsp'), priceIndex:find('price')
        };
    }
    function paCustomRowInputAt(tr, index) {
        if (!tr || index < 0 || !tr.cells || !tr.cells[index]) return null;
        const inputs = [...tr.cells[index].querySelectorAll('input:not([type="hidden"]),textarea,select')]
            .filter(el => !el.disabled && paV83Visible(el));
        return inputs.length === 1 ? inputs[0] : null;
    }
    function paCustomGetRowIndex(tr, caseInput, unitInput) {
        const explicit = String(tr?.getAttribute('data-index') || tr?.getAttribute('data-row-index') || '').trim();
        if (/^\d+$/.test(explicit)) return explicit;
        const attrs = [tr?.id, caseInput?.id, unitInput?.id, caseInput?.name, unitInput?.name].filter(Boolean).join(' ');
        const patterns = [
            /ordquantity(?:cases|units)(\d+)/i,
            /(?:orderdetail|orderdetails)\]?\[(\d+)\]/i,
            /(?:ordskutd|ordskuid|avaicases|avaiunits0)(\d+)/i
        ];
        for (const pattern of patterns) { const match=attrs.match(pattern); if (match) return match[1]; }
        return '';
    }
    function paCustomCatalogMatch(skuId, skuCode, productName) {
        const catalog = Array.isArray(repStock?.skus) ? repStock.skus : [];
        const id = String(skuId || '').trim();
        const code = paCustomSkuCodeNorm(skuCode);
        const name = paCustomNorm(productName);
        const byId = id ? catalog.filter(item => String(item.bizomSkuId || '').trim() === id) : [];
        if (byId.length === 1) return byId[0];
        const byCode = code ? catalog.filter(item => paCustomSkuCodeNorm(item.code || '') === code) : [];
        if (byCode.length === 1) return byCode[0];
        const byName = name ? catalog.filter(item => paCustomNorm(item.name || '') === name) : [];
        if (byName.length === 1) return byName[0];
        return null;
    }
    function paCustomResolveUnitsPerCase(row, hints = {}) {
        if (!row) return null;
        const valid = value => {
            const n = paV83Numeric(value);
            return Number.isSafeInteger(n) && n > 0 ? n : null;
        };
        const direct = valid(row.unitsPerCase ?? row.upcInput?.value ?? row.upcInput?.getAttribute('value'));
        if (direct) return direct;
        const index = paCustomGetRowIndex(row.tr, row.caseInput, row.unitInput);
        const scoped = [...(row.tr?.querySelectorAll('[name*="unitspercase" i],[id*="unitspercase" i],[data-units-per-case]') || [])];
        const global = [...document.querySelectorAll('#OrderEditfromindexForm [name*="unitspercase" i],#OrderEditfromindexForm [id*="unitspercase" i],#OrderEditfromindexForm [data-units-per-case]')];
        const related = [...scoped, ...global].filter((el, i, all) => all.indexOf(el) === i).filter(el => {
            if (row.tr?.contains(el)) return true;
            const text = String(el.name || el.id || '') + ' ' + String(el.getAttribute('data-index') || '');
            return !!index && (text.includes('[' + index + ']') || new RegExp('(?:^|\\D)' + index + '$').test(text) || String(el.getAttribute('data-index') || '') === index);
        });
        for (const el of related) {
            const value = valid(el.value ?? el.getAttribute('value') ?? el.getAttribute('data-units-per-case'));
            if (value) return value;
        }
        for (const key of ['data-units-per-case','data-unitspercase','data-upc']) {
            const value = valid(row.tr?.getAttribute(key));
            if (value) return value;
        }
        const code = hints.skuCode || row.cells?.[1] || '';
        const name = hints.productName || row.name || row.searchText || '';
        const catalogItem = paCustomCatalogMatch(hints.skuId || row.skuId, code, name);
        if (catalogItem) {
            const catalogUpc = valid(catalogItem.bizomUnitsPerCase) || valid(catalogItem.unitsPerCase);
            if (catalogUpc) return catalogUpc;
        }
        return null;
    }
    function paCustomGetRows() {
        const table = document.querySelector('#paymenttable');
        if (!table) return [];
        return [...table.querySelectorAll('tbody tr')].map(tr => {
            const columns = paCustomTableHeaders(tr);
            const unitSelector = 'input[id^="ordquantityunits"],input[name*="[units]"],input[name*="quantityunit" i]';
            const caseSelector = 'input[id^="ordquantitycases"],input[name*="[cases]"],input[name*="quantitycase" i]';
            const directUnit = [...tr.querySelectorAll(unitSelector)].find(el => el.type !== 'hidden' && !el.disabled && paV83Visible(el)) || null;
            const directCase = [...tr.querySelectorAll(caseSelector)].find(el => el.type !== 'hidden' && !el.disabled && paV83Visible(el)) || null;
            // Prefer Bizom's known IDs/names; use the actual Case and Unit
            // column headers when the tenant renders different input names.
            const unitInput = directUnit || paCustomRowInputAt(tr, columns.unitIndex);
            const caseInput = directCase || paCustomRowInputAt(tr, columns.caseIndex);
            if (!unitInput || !caseInput) return null;
            const cells = [...(tr.cells || [])].map(td => (td.innerText || td.textContent || '').replace(/\s+/g,' ').trim());
            const upcInput = tr.querySelector('input[name*="unitspercase" i],input[id*="unitspercase" i],[data-units-per-case]');
            const skuId = paCustomGetSkuId(tr);
            const nameCellIndex = columns.skuNameIndex >= 0 ? columns.skuNameIndex : 0;
            const codeCellIndex = columns.skuCodeIndex >= 0 ? columns.skuCodeIndex : 1;
            const name = (tr.querySelector('[id^="ordskutd"]')?.innerText || tr.querySelector('[id^="ordskutd"]')?.textContent || cells[nameCellIndex] || '').replace(/\s+/g,' ').trim().slice(0,160);
            const row = {
                tr, skuId, name, searchText:cells.join(' '), unitInput, caseInput,
                unitsPerCase:validRowUpc(upcInput), cells, upcInput, columns,
                skuCode:cells[codeCellIndex] || '',
                availableCases:columns.availableCaseIndex >= 0 ? paV83Numeric(cells[columns.availableCaseIndex]) : null,
                availableUnits:columns.availableUnitIndex >= 0 ? paV83Numeric(cells[columns.availableUnitIndex]) : null
            };
            row.unitsPerCase = paCustomResolveUnitsPerCase(row, {skuCode:row.skuCode, skuId:row.skuId, productName:row.name});
            if (!row.skuId) {
                const catalogItem = paCustomCatalogMatch('', row.skuCode, row.name);
                if (catalogItem?.bizomSkuId) row.skuId = String(catalogItem.bizomSkuId);
            }
            return row;
        }).filter(Boolean);
    }
    function validRowUpc(el) {
        const n = paV83Numeric(el?.value ?? el?.getAttribute?.('value') ?? el?.getAttribute?.('data-units-per-case'));
        return Number.isSafeInteger(n) && n > 0 ? n : null;
    }
    function paCustomReadRowStock(tr) {
        const row = paCustomGetRows().find(item => item.tr === tr);
        if (!row) return paV83ReadProductRow(tr);
        const orderedCases = paV83Numeric(row.caseInput?.value);
        const orderedUnits = paV83Numeric(row.unitInput?.value);
        let availableCases = row.availableCases;
        let availableUnits = row.availableUnits;
        const index = paCustomGetRowIndex(tr, row.caseInput, row.unitInput);
        if (availableCases === null && index) {
            const node = tr.querySelector('#avaiCases' + index) || document.getElementById('avaiCases' + index);
            availableCases = paV83Numeric(node?.textContent);
        }
        if (availableUnits === null && index) {
            const node = tr.querySelector('#avaiUnits0' + index) || document.getElementById('avaiUnits0' + index);
            availableUnits = paV83Numeric(node?.textContent);
        }
        const upc = paCustomResolveUnitsPerCase(row, {skuCode:row.skuCode, skuId:row.skuId, productName:row.name});
        const comparison = paV83CompareStock(availableCases, availableUnits, orderedCases, orderedUnits, upc);
        return {
            rowId:tr.id || '', index:index ? Number(index) : null, product:row.name || 'Unknown product',
            availableCases, availableUnits, orderedCases, orderedUnits, unitsPerCase:upc,
            availableTotalUnits:comparison.availableTotalUnits, requestedTotalUnits:comparison.requestedTotalUnits,
            complete:comparison.complete, insufficient:comparison.insufficient, reason:comparison.reason,
            caseInput:row.caseInput, unitInput:row.unitInput,
            rowHTML:String(tr.outerHTML || '').replace(/\s+/g,' ').slice(0,1800)
        };
    }
    function paCustomRemoveControl(tr) {
        const knownV83=paV83RemoveButton(tr);
        if(knownV83)return knownV83;
        const selectors='button,a,input[type="button"],input[type="submit"],span[role="button"],i,[onclick]';
        const all=[...tr.querySelectorAll(selectors)];
        const semantic=all.find(el=>paV83Visible(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true'&&(()=>{const text=(el.innerText||el.value||el.getAttribute('aria-label')||el.title||el.getAttribute('data-original-title')||'').trim();const cls=String(el.className||'')+' '+String(el.getAttribute('onclick')||'');return /remove|delete/i.test(text+' '+cls)||/fa-trash|fa-times|icon-trash|glyphicon-remove|btn-danger/i.test(cls);})());
        if(semantic)return semantic;
        const cells=[...(tr.cells||[])], actionCell=cells[cells.length-1];
        if(!actionCell)return null;
        const candidates=[...actionCell.querySelectorAll(selectors)].filter(paV83Visible);
        const red=candidates.filter(el=>{const cs=getComputedStyle(el);const color=(cs.backgroundColor+' '+cs.color+' '+cs.borderColor).toLowerCase();const cls=String(el.className||'').toLowerCase();return /danger|remove|delete|trash|times|close/.test(cls)||/rgb\(\s*(?:1\d\d|2\d\d)\s*,\s*(?:0|[1-8]\d)\s*,\s*(?:0|[1-8]\d)\s*\)/.test(color);});
        return red.length===1?red[0]:null;
    }
    function paCustomSkuCodeNorm(value) {
        // SKU codes are case-insensitive and may contain separators; preserve
        // punctuation, but ignore whitespace introduced by copying/display.
        return String(value || '').toLowerCase().replace(/\s+/g, '').trim();
    }
    function paCustomProductNameMatches(row, productName) {
        const wanted = paCustomNorm(productName);
        if (!wanted) return false;
        const rowName = paCustomNorm(row && row.name);
        const rowText = paCustomNorm(row && row.searchText);
        return rowName === wanted || (' ' + rowText + ' ').includes(' ' + wanted + ' ');
    }
    function paCustomRowMatchesIdentifiers(row, productName, skuCode, skuId) {
        if (!paCustomProductNameMatches(row, productName)) return false;
        if (skuCode) {
            const actualCode = paCustomSkuCodeNorm(row && row.cells && row.cells[1]);
            if (!actualCode || actualCode !== paCustomSkuCodeNorm(skuCode)) return false;
        }
        if (skuId && String(row && row.skuId || '').trim() !== String(skuId).trim()) return false;
        return true;
    }
    function paCustomSearchInputSignal(el) {
        const nearby = [
            el.placeholder, el.getAttribute('aria-label'), el.getAttribute('title'),
            el.getAttribute('data-placeholder'), el.getAttribute('name'), el.id,
            el.parentElement && el.parentElement.innerText,
            el.closest('td') && el.closest('td').innerText
        ].filter(Boolean).join(' ');
        // The live Bizom UI uses the literal placeholder "Enter 4 character".
        return /enter\s*4\s*characters?/i.test(nearby) ||
            /(?:product|sku)\s*(?:name\s*)?(?:search|lookup)/i.test(nearby);
    }
    function paCustomFindSearch(beforeElements = new Set()) {
        const inputs = [...document.querySelectorAll('input:not([type="hidden"]):not([type="button"]):not([type="submit"]),textarea')]
            .filter(el => paV83Visible(el) && !paV83IsDashboardElement(el) && !el.disabled &&
                !(/^(ordquantity|roundedamount)/i.test((el.id || '') + ' ' + (el.name || ''))));
        const marked = inputs.filter(paCustomSearchInputSignal);
        const newlyMarked = marked.filter(el => !beforeElements.has(el));
        let candidates = newlyMarked.length ? newlyMarked : marked;
        // Prefer the marked field created/revealed within the order summary.
        const inOrderTable = candidates.filter(el => !!el.closest('#paymenttable'));
        if (inOrderTable.length) candidates = inOrderTable;
        if (candidates.length === 1) return candidates[0];
        if (candidates.length > 1) {
            const exactPlaceholder = candidates.filter(el => /enter\s*4\s*characters?/i.test(String(el.placeholder || '')));
            if (exactPlaceholder.length === 1) return exactPlaceholder[0];
            throw new Error('Bizom Add More exposed multiple possible product-search fields. No field was typed into.');
        }
        // Deliberately do not fall back to an arbitrary visible text input. That
        // was the source of the earlier wrong-field/empty-search failure.
        return null;
    }
    function paCustomFindSuggestion(query, skuCode = '') {
        const wanted = paCustomNorm(query);
        if (wanted.length < 3) return null;
        const selectors = '.ui-menu-item,.dropdown-menu li,.dropdown-menu a,.select2-results__option,[role="option"],.autocomplete-suggestion,li a,li, a[onclick],button[onclick]';
        const nodes = [...document.querySelectorAll(selectors)].filter(el => paV83Visible(el));
        const matches = [];
        for (const el of nodes) {
            const raw = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
            const txt = paCustomNorm(raw).replace(/^\d+\s+/, '');
            const wholePhrase = !!txt && (' ' + txt + ' ').includes(' ' + wanted + ' ');
            if (!txt || !(txt === wanted || wholePhrase)) continue;
            matches.push({el, raw, txt, score:txt === wanted ? 100 : 90});
        }
        if (!matches.length) return null;
        // If a SKU code was provided, prefer suggestion text that also displays
        // that code. If Bizom truncates it, the newly-created invoice row is
        // checked against the code before any quantity is changed.
        let preferred = matches;
        if (skuCode) {
            const code = paCustomSkuCodeNorm(skuCode);
            const withCode = matches.filter(item => paCustomSkuCodeNorm(item.raw).includes(code));
            if (withCode.length) preferred = withCode;
        }
        preferred.sort((a,b) => b.score - a.score);
        const bestScore = preferred[0].score;
        const top = preferred.filter(item => item.score === bestScore);
        // Prefer the deepest clickable suggestion when Bizom nests an anchor
        // inside a list item, and collapse duplicate wrappers with same text.
        const deepest = top.filter(x => !top.some(y => y !== x && x.el.contains(y.el) && x.txt === y.txt));
        const uniqueTexts = [...new Set(deepest.map(x => x.txt))];
        if (uniqueTexts.length !== 1 || deepest.length !== 1) {
            throw new Error('Bizom displayed multiple equally matching product suggestions. Add the SKU code to distinguish them, or refine the product name.');
        }
        return deepest[0];
    }
    function paCustomDescribeSearchInputs() {
        return [...document.querySelectorAll('input:not([type="hidden"]),textarea')]
            .filter(el => paV83Visible(el) && !paV83IsDashboardElement(el))
            .slice(0, 20)
            .map(el => ({id:String(el.id || '').slice(0,80),name:String(el.name || '').slice(0,80),type:String(el.type || el.tagName).slice(0,20),placeholder:String(el.placeholder || '').slice(0,100),aria:String(el.getAttribute('aria-label') || '').slice(0,100),inOrderTable:!!el.closest('#paymenttable')}));
    }
    function paCustomSuggestionSkuCode(raw) {
        const text=String(raw||'').replace(/\s+/g,' ').trim();
        const split=text.lastIndexOf(' - ');
        if(split<0) return '';
        const candidate=text.slice(split+3).trim();
        return /^[A-Za-z0-9][A-Za-z0-9._\/-]{5,}$/.test(candidate)?paCustomSkuCodeNorm(candidate):'';
    }
    function paCustomFindLiveQuantityRow(original) {
        const rows=paCustomGetRows();
        if(original?.tr?.isConnected) {
            const same=rows.find(item=>item.tr===original.tr);
            if(same) return same;
        }
        // Bizom can replace a TR while retaining its indexed quantity controls.
        // Rebind by row index before falling back to product identity.
        const originalIndex=original?.tr ? paCustomGetRowIndex(original.tr,original.caseInput,original.unitInput) : '';
        if(originalIndex) {
            const byIndex=rows.filter(item=>paCustomGetRowIndex(item.tr,item.caseInput,item.unitInput)===originalIndex);
            if(byIndex.length===1) return byIndex[0];
        }
        const id=String(original?.skuId||'').trim();
        const code=paCustomSkuCodeNorm(original?.skuCode||original?.cells?.[original?.columns?.skuCodeIndex >= 0 ? original.columns.skuCodeIndex : 1]||'');
        const name=paCustomNorm(original?.name||'');
        let matches=id?rows.filter(item=>String(item.skuId||'').trim()===id):[];
        if(matches.length!==1 && code) matches=rows.filter(item=>paCustomSkuCodeNorm(item.skuCode||item.cells?.[item.columns?.skuCodeIndex >= 0 ? item.columns.skuCodeIndex : 1]||'')===code);
        if(matches.length!==1 && name) matches=rows.filter(item=>paCustomNorm(item.name||'')===name);
        return matches.length===1?matches[0]:null;
    }
    function paCustomWriteQuantityValue(el,value) {
        if(!el || el.disabled || !el.isConnected) throw new Error('A live Bizom quantity input is missing or disabled.');
        const stringValue=String(value);
        const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
        try { el.focus({preventScroll:true}); } catch (_) { try { el.focus(); } catch (_) {} }
        if(setter) setter.call(el,stringValue); else el.value=stringValue;
        // Send one native event sequence. The previous build sent duplicate
        // native + jQuery events and a hard-coded keyup('1'), which did not
        // correspond to the quantity being entered.
        el.dispatchEvent(new Event('input',{bubbles:true}));
        for(const digit of stringValue) {
            const keyCode=/^\d$/.test(digit)?Number(digit)+48:0;
            const keyboardInit={key:digit,code:/^\d$/.test(digit)?'Digit'+digit:'',bubbles:true,cancelable:true,keyCode,which:keyCode};
            el.dispatchEvent(new KeyboardEvent('keydown',keyboardInit));
            el.dispatchEvent(new KeyboardEvent('keyup',keyboardInit));
        }
        el.dispatchEvent(new Event('change',{bubbles:true}));
        try { el.blur(); } catch (_) {}
    }
    async function paCustomWriteAndVerifyField(original,fieldName,wanted,label) {
        let live=original, lastRead=null;
        for(let attempt=1;attempt<=4;attempt++) {
            live=paCustomFindLiveQuantityRow(live)||live;
            let input=live?.[fieldName];
            if(!input || !input.isConnected) {
                await paV83Sleep(200);
                live=paCustomFindLiveQuantityRow(live)||live;
                input=live?.[fieldName];
            }
            if(!input || !input.isConnected) continue;
            const current=paV83Numeric(input.value);
            if(current!==wanted) paCustomWriteQuantityValue(input,wanted);
            await paV83Sleep(350+attempt*150);
            live=paCustomFindLiveQuantityRow(live)||live;
            const actual=paV83Numeric(live?.[fieldName]?.value);
            lastRead=actual;
            if(actual===wanted) return {row:live,value:actual,attempts:attempt};
        }
        throw new Error('Bizom did not retain the requested '+label+' value. Expected '+wanted+', latest live read was '+(lastRead===null?'blank/unreadable':lastRead)+'. The invoice was held safely.');
    }
    async function paCustomSetChosenQuantity(row,quantity,quantityType,requireSkuId=true) {
        const type=quantityType==='CASES'?'CASES':'UNITS';
        if(requireSkuId && !row.skuId) throw new Error('The target product row has no verifiable Bizom SKU ID.');
        if(!row.caseInput||!row.unitInput) throw new Error('The target product row is visible but its Case and Unit inputs are not both available.');
        if(!Number.isSafeInteger(quantity)||quantity<1) throw new Error('Enter a positive whole-number quantity.');
        let live=paCustomFindLiveQuantityRow(row)||row;
        const targetField=type==='CASES'?'caseInput':'unitInput';
        const otherField=type==='CASES'?'unitInput':'caseInput';
        const targetExpected=quantity;
        // Clear the non-selected column first, but only if it is not already
        // zero. Reacquire the row after each event because Bizom may redraw it.
        let otherValue=paV83Numeric(live?.[otherField]?.value);
        if(otherValue!==0) {
            const cleared=await paCustomWriteAndVerifyField(live,otherField,0,type==='CASES'?'loose units':'cases');
            live=cleared.row;
        }
        const entered=await paCustomWriteAndVerifyField(live,targetField,targetExpected,type==='CASES'?'cases':'loose units');
        live=entered.row;
        const actualCases=paV83Numeric(live?.caseInput?.value);
        const actualUnits=paV83Numeric(live?.unitInput?.value);
        if(actualCases!==(type==='CASES'?quantity:0) || actualUnits!==(type==='UNITS'?quantity:0)) {
            throw new Error('Bizom quantity verification did not match the selected mode. Expected '+(type==='CASES'?quantity+' cases + 0 loose units':'0 cases + '+quantity+' loose units')+'; read '+actualCases+' cases + '+actualUnits+' loose units. Invoice held safely.');
        }
        const upc=paCustomResolveUnitsPerCase(live,{skuCode:live.skuCode||row.skuCode,skuId:live.skuId||row.skuId,productName:live.name||row.name});
        const totalUnits=upc?actualCases*upc+actualUnits:null;
        const result={row:live,cases:actualCases,units:actualUnits,upc,total:totalUnits,quantityType:type,quantityValue:quantity,verifiedAfterEvents:true,attempts:Math.max(entered.attempts,1)};
        return result;
    }
    function paCustomVerifyChosenQuantity(row,quantityInfo) {
        if(!row||!quantityInfo) return {ok:false,reason:'Missing row or quantity reference.'};
        const cases=paV83Numeric(row.caseInput?.value), units=paV83Numeric(row.unitInput?.value);
        const expectedCases=quantityInfo.quantityType==='CASES'?Number(quantityInfo.quantityValue):0;
        const expectedUnits=quantityInfo.quantityType==='UNITS'?Number(quantityInfo.quantityValue):0;
        const upc=Number(row.unitsPerCase);
        return {ok:cases===expectedCases&&units===expectedUnits,cases,units,expectedCases,expectedUnits,
            totalUnits:Number.isSafeInteger(upc)&&upc>0?cases*upc+units:null};
    }
    function paCustomRowReadyReport(row,term,skuCode,skuId,suggestionCode,selectedSuggestionText='') {
        const stock=paCustomReadRowStock(row.tr);
        const code=paCustomSkuCodeNorm(row.skuCode || row.cells[row.columns?.skuCodeIndex >= 0 ? row.columns.skuCodeIndex : 1] || '');
        const nameMatch=paCustomProductNameMatches(row,term);
        const suggestionCodeMatch=!!suggestionCode && !!code && code===suggestionCode;
        const manualCodeMatch=!!skuCode && !!code && code===paCustomSkuCodeNorm(skuCode);
        const manualIdMatch=!!skuId && String(row.skuId||'').trim()===String(skuId).trim();
        const codeMatches=!skuCode || manualCodeMatch;
        const idMatches=!skuId || manualIdMatch;
        // The suggestion was uniquely matched against the full typed product
        // name and this row is the sole new DOM row created by clicking it.
        // Bizom sometimes abbreviates the invoice-row name, so the selected
        // suggestion + unique new row + row SKU identity is also valid linkage.
        const selectionLinked=!!selectedSuggestionText && paCustomNorm(selectedSuggestionText).includes(paCustomNorm(term));
        const identityMatches=(nameMatch || suggestionCodeMatch || manualCodeMatch || manualIdMatch || selectionLinked) && codeMatches && idMatches;
        const rspCell=row.columns?.rspIndex >= 0 ? row.cells[row.columns.rspIndex] : row.cells[2];
        const priceCell=row.columns?.priceIndex >= 0 ? row.cells[row.columns.priceIndex] : row.cells[3];
        const rspReady=row.cells.length>=4 && paV83Numeric(rspCell)!==null;
        const priceReady=row.cells.length>=4 && paV83Numeric(priceCell)!==null;
        const ready=!!row.name && !!row.skuId && !!code && identityMatches && !!row.unitInput && !!row.caseInput &&
            Number.isSafeInteger(row.unitsPerCase) && row.unitsPerCase>0 && stock.complete && rspReady && priceReady;
        return {ready,stock,flags:{name:!!row.name,skuId:!!row.skuId,skuCode:!!code,nameMatch,suggestionCodeMatch,manualCodeMatch,manualIdMatch,selectionLinked,codeMatches,idMatches,
            caseInput:!!row.caseInput,unitInput:!!row.unitInput,unitsPerCase:row.unitsPerCase,
            stockComplete:stock.complete,rspReady,priceReady,cells:row.cells.length},code};
    }
    function paCustomRowFingerprint(row) {
        return [row.name,row.skuId,row.skuCode,(row.cells||[]).join('|'),row.caseInput?.id,row.caseInput?.name,row.unitInput?.id,row.unitInput?.name].join('¦');
    }
    function paCustomSelectedProductMatch(row,term,skuCode,skuId,suggestionCode,suggestionText) {
        const normText=paCustomNorm((row.name||'')+' '+(row.searchText||''));
        const wanted=paCustomNorm(term);
        const nameMatch=!!wanted && (normText.includes(wanted) || wanted.split(' ').filter(Boolean).every(token=>normText.includes(token)));
        const code=paCustomSkuCodeNorm(row.skuCode || row.cells?.[1] || '');
        const codeMatch=!!code && [skuCode,suggestionCode].filter(Boolean).some(value=>code===paCustomSkuCodeNorm(value));
        const idMatch=!!skuId && String(row.skuId||'').trim()===String(skuId).trim();
        const suggestionMatch=!!suggestionText && paCustomNorm(suggestionText).includes(wanted);
        return nameMatch || codeMatch || idMatch || (suggestionMatch && !!row.name);
    }
    async function paCustomAddProduct(query, beforeRows, orderId, skuCode = '', skuId = '', targetQuantity = 0, quantityType = 'UNITS') {
        const add = document.querySelector('#addmore');
        if (!add || !paV83Visible(add) || add.disabled) throw new Error('Bizom Add More control (#addmore) was not found or is disabled.');
        const beforeElements = new Set([...document.querySelectorAll('input:not([type="hidden"]),textarea')]);
        const priorRowElements = new Set((beforeRows||[]).map(row=>row.tr).filter(Boolean));
        const priorFingerprints = new Map((beforeRows||[]).map(row=>[row.tr,paCustomRowFingerprint(row)]));
        paCustomAssertActive(orderId);
        paCustomStatus('Order ' + orderId + ': opening Add More and locating Bizom’s "Enter 4 character" search field…');
        paV83ClickElement(add);
        let search;
        try {
            search = await paV83WaitFor(() => paCustomFindSearch(beforeElements), 15000, 250);
        } catch (error) {
            paV83Log('CUSTOM SKU SEARCH FIELD AMBIGUITY - ' + (error.message || String(error)) + ' | Inputs: ' + JSON.stringify(paCustomDescribeSearchInputs()));
            throw error;
        }
        if (!search) {
            paV83Log('CUSTOM SKU SEARCH FIELD NOT FOUND - visible inputs: ' + JSON.stringify(paCustomDescribeSearchInputs()));
            throw new Error('Add More opened, but the actual Bizom product-search field was not detected. No other field was used and no existing invoice row was removed.');
        }
        const term = String(query || '').trim();
        if (term.length < 4) throw new Error('Enter at least four characters of the full product name.');
        if (!Number.isSafeInteger(Number(targetQuantity)) || Number(targetQuantity)<1) throw new Error('The Custom SKU quantity amount is invalid before Add More.');
        if (search.disabled || !paV83Visible(search)) throw new Error('The detected Bizom product-search field became hidden or disabled. Nothing was typed.');
        paCustomAssertActive(orderId);
        search.focus();
        paCustomSetValue(search, term);
        if (String(search.value || '') !== term) throw new Error('Bizom product-search field did not retain the full product name. No product suggestion was selected.');
        try {
            search.dispatchEvent(new KeyboardEvent('keydown', {key:'End', bubbles:true}));
            search.dispatchEvent(new KeyboardEvent('keyup', {key:'End', bubbles:true}));
        } catch (_) {}
        paV83Log('CUSTOM SKU SEARCH TYPED - field=' + (search.id || search.name || search.placeholder || 'Bizom Add More search') + ' | full product name=' + term + ' | optional SKU code=' + (skuCode || 'not supplied') + ' | optional Bizom SKU ID=' + (skuId || 'not supplied'));
        paCustomStatus('Order ' + orderId + ': full product name entered. Waiting for Bizom suggestions…');
        let suggestion = null;
        const suggestionDeadline = Date.now() + 60000;
        while (Date.now() < suggestionDeadline && !suggestion) {
            paCustomAssertActive(orderId);
            suggestion = paCustomFindSuggestion(term, skuCode);
            if (!suggestion) await paV83Sleep(250);
        }
        if (!suggestion) throw new Error('Bizom did not show a matching full-name product suggestion within 60 seconds. The full product name was entered; no existing invoice rows were removed.');
        paCustomAssertActive(orderId);
        const suggestionCode=paCustomSuggestionSkuCode(suggestion.raw);
        try { suggestion.el.scrollIntoView({block:'center', inline:'nearest'}); } catch (_) {}
        paCustomStatus('Order ' + orderId + ': product suggestion found. Selecting it and detecting the invoice row…');
        await paV83Sleep(150);
        paCustomAssertActive(orderId);
        paV83ClickElement(suggestion.el);

        // Bizom may insert a new TR OR populate/replace a pre-existing blank
        // placeholder row. Track both new DOM nodes and rows whose content changed.
        const rowDeadline=Date.now()+90000;
        let newRow=null, lastRowsReport='';
        while(Date.now()<rowDeadline && !newRow) {
            paCustomAssertActive(orderId);
            const current=paCustomGetRows();
            const changed=current.filter(row=>{
                const before=priorFingerprints.get(row.tr);
                return !before || before!==paCustomRowFingerprint(row);
            });
            let candidates=changed.filter(row=>paCustomSelectedProductMatch(row,term,skuCode,skuId,suggestionCode,suggestion.raw));
            if(candidates.length===0) {
                const newlyInserted=changed.filter(row=>!priorRowElements.has(row.tr));
                // Some Bizom tenants populate an existing blank row rather than
                // inserting a new TR. After one unique autocomplete selection,
                // a single changed invoice row is a safe provisional candidate.
                if(newlyInserted.length) candidates=newlyInserted;
                else if(changed.length===1) candidates=changed;
            }
            if(candidates.length===1) newRow=candidates[0];
            else if(candidates.length>1) {
                const codeMatches=candidates.filter(row=>{
                    const code=paCustomSkuCodeNorm(row.skuCode || row.cells?.[1] || '');
                    return !!code && [skuCode,suggestionCode].filter(Boolean).some(value=>code===paCustomSkuCodeNorm(value));
                });
                if(codeMatches.length===1) newRow=codeMatches[0];
                else throw new Error('Bizom changed multiple invoice rows after selecting one product. The queue stopped rather than guessing which line to edit.');
            }
            if(!newRow) {
                const report=current.map(row=>({name:row.name,skuCode:row.skuCode,skuId:row.skuId,caseInput:!!row.caseInput,unitInput:!!row.unitInput,unitsPerCase:row.unitsPerCase,changed:changed.includes(row)}));
                const serialized=JSON.stringify(report);
                if(serialized!==lastRowsReport) { paV83Log('CUSTOM SKU WAITING FOR SELECTED INVOICE ROW - '+serialized); lastRowsReport=serialized; }
                await paV83Sleep(250);
            }
        }
        if(!newRow) {
            const report=paCustomGetRows().map(row=>({name:row.name,skuCode:row.skuCode,skuId:row.skuId,cells:row.cells,caseInput:!!row.caseInput,unitInput:!!row.unitInput,unitsPerCase:row.unitsPerCase,html:String(row.tr.outerHTML||'').slice(0,1800)}));
            paV83Log('CUSTOM SKU NEW ROW NOT DETECTED - '+JSON.stringify(report));
            throw new Error('Bizom displayed the selected product, but the extension could not safely link that product to one changed invoice row with Case and Unit inputs. No existing rows were removed and no submission was attempted.');
        }

        // Enter the operator-selected quantity column immediately after the
        // Case/Unit inputs appear. No units-per-case conversion is required
        // for this initial entry: Cases writes to Case; Loose Units writes to Unit.
        paCustomAssertActive(orderId);
        const selectedQuantityType=quantityType==='CASES'?'CASES':'UNITS';
        let quantityApplied=await paCustomSetChosenQuantity(newRow,Number(targetQuantity),selectedQuantityType,false);
        newRow=quantityApplied.row||newRow;
        paV83Log('CUSTOM SKU QUANTITY ENTERED IN SELECTED COLUMN - type='+selectedQuantityType+' | amount='+targetQuantity+' | cases='+quantityApplied.cases+' | units='+quantityApplied.units+' | units-per-case='+(quantityApplied.upc||'pending'));
        paCustomStatus('Order ' + orderId + ': '+targetQuantity+' '+(selectedQuantityType==='CASES'?'case(s)':'loose unit(s)')+' entered. Now waiting for the full product row and stock details…');

        const detailDeadline=Date.now()+180000;
        let added=null, trackedRow=newRow, lastReport='', lastLog=0, rowMissingSince=0;
        while(Date.now()<detailDeadline && !added) {
            paCustomAssertActive(orderId);
            let currentRows=paCustomGetRows();
            let row=currentRows.find(item=>item.tr===trackedRow.tr);
            if(!row || !trackedRow.tr.isConnected) {
                const candidates=currentRows.filter(item=>paCustomSelectedProductMatch(item,term,skuCode,skuId,suggestionCode,suggestion.raw));
                if(candidates.length===1) { trackedRow=candidates[0]; row=trackedRow; rowMissingSince=0; }
                else {
                    if(!rowMissingSince) rowMissingSince=Date.now();
                    if(Date.now()-rowMissingSince>10000) throw new Error('Bizom redrew the invoice table and the selected product row could not be uniquely re-identified. The queue stopped safely.');
                    await paV83Sleep(250);
                    continue;
                }
            } else rowMissingSince=0;
            row.unitsPerCase=paCustomResolveUnitsPerCase(row,{skuCode:skuCode||suggestionCode,skuId,productName:term});
            const quantityCheck=paCustomVerifyChosenQuantity(row,quantityApplied);
            const report=paCustomRowReadyReport(row,term,skuCode,skuId,suggestionCode,suggestion.raw);
            const flags=JSON.stringify({...report.flags,quantityVerified:quantityCheck.ok,quantityType:selectedQuantityType,quantityCases:quantityCheck.cases,quantityUnits:quantityCheck.units});
            if(report.ready && quantityCheck.ok) added=row;
            else {
                if(flags!==lastReport || Date.now()-lastLog>4000) {
                    paV83Log('CUSTOM SKU ROW VERIFICATION - '+flags+' | rowHTML='+String(row.tr.outerHTML||'').replace(/\s+/g,' ').slice(0,2000));
                    lastReport=flags; lastLog=Date.now();
                    paCustomStatus('Order ' + orderId + ': product row is visible; selected '+selectedQuantityType.toLowerCase()+' quantity is '+(quantityCheck.ok?'verified':'being rechecked')+'. Waiting for remaining verified fields… '+flags);
                }
                await paV83Sleep(300);
            }
        }
        if(!added) {
            const row=paCustomGetRows().find(item=>item.tr===trackedRow.tr) || paCustomGetRows().find(item=>paCustomSelectedProductMatch(item,term,skuCode,skuId,suggestionCode,suggestion.raw)) || null;
            const report=row?paCustomRowReadyReport(row,term,skuCode,skuId,suggestionCode,suggestion.raw):null;
            const upc=row?paCustomResolveUnitsPerCase(row,{skuCode:skuCode||suggestionCode,skuId,productName:term}):null;
            const quantityCheck=row?paCustomVerifyChosenQuantity(row,quantityApplied):null;
            paV83Log('CUSTOM SKU ROW VERIFICATION TIMEOUT - '+JSON.stringify({report:report?.flags||null,unitsPerCase:upc,rowPresent:!!row,quantityCheck}));
            throw new Error('Bizom added the product, but the selected quantity or one or more required product/stock fields could not be verified within 180 seconds. The invoice was held without submission. Check the diagnostic log for the exact fields.');
        }
        added.unitsPerCase=paCustomResolveUnitsPerCase(added,{skuCode:skuCode||suggestionCode,skuId,productName:term});
        const finalQuantity=paCustomVerifyChosenQuantity(added,quantityApplied);
        if(!finalQuantity.ok) throw new Error('Bizom changed the selected '+selectedQuantityType.toLowerCase()+' quantity after the row finished loading. The invoice was held safely.');
        added.quantityApplied={cases:finalQuantity.cases,units:finalQuantity.units,upc:added.unitsPerCase,total:added.unitsPerCase?finalQuantity.cases*added.unitsPerCase+finalQuantity.units:null,quantityType:selectedQuantityType,quantityValue:Number(targetQuantity),verifiedAfterEvents:true};
        const finalStock=paCustomReadRowStock(added.tr);
        if(!finalStock.complete) throw new Error('The selected product row identity loaded, but live stock values remain incomplete. Quantity is set; invoice held safely.');
        paV83Log('CUSTOM SKU ADD MORE READY - ' + added.name + ' | SKU code ' + (added.skuCode || added.cells[1] || '') + ' | Bizom SKU ID ' + added.skuId + ' | RSP ' + (added.cells[2]||'') + ' | Price ' + (added.cells[3]||'') + ' | Units per case ' + added.unitsPerCase + ' | Available cases ' + finalStock.availableCases + ' | Available units ' + finalStock.availableUnits + ' | selected quantity ' + selectedQuantityType + ' ' + targetQuantity + ' ('+added.quantityApplied.total+' total units)');
        return added;
    }
    async function paCustomValidateInvoiceStock(mode,targetSkuId,orderId) {
        let removed=0;
        const targetId=String(targetSkuId||'');
        for(let pass=0;pass<100;pass++){
            const allRows=paCustomGetRows();
            if(!allRows.length)throw new Error('Bizom invoice has no readable product rows. Submission cancelled.');
            const rows=mode==='REPLACE'?allRows.filter(row=>row.skuId===targetId):allRows;
            if(mode==='REPLACE'&&rows.length>1)throw new Error('Replace mode found duplicate target SKU rows. Stock correction stopped safely.');
            const checks=rows.map(row=>({row,stock:paCustomReadRowStock(row.tr)}));
            const unreadable=checks.filter(item=>!item.stock.complete);
            if(unreadable.length)throw new Error('Live Bizom stock quantities are unreadable for '+unreadable.length+' invoice row(s). No product was removed in this pass.');
            checks.forEach(item=>paV83Log('CUSTOM SKU STOCK CHECK - '+item.stock.product+' | Ordered cases '+item.stock.orderedCases+', available cases '+item.stock.availableCases+' | Ordered units '+item.stock.orderedUnits+', available units '+item.stock.availableUnits+' | '+item.stock.reason));
            const insufficient=checks.filter(item=>item.stock.insufficient===true);
            if(!insufficient.length){
                if(!allRows.length)throw new Error('No invoice products remain after stock correction. Submission cancelled.');
                if(mode==='REPLACE'&&!allRows.some(row=>row.skuId===targetId))throw new Error('The selected SKU is no longer present in Replace Invoice mode. Submission cancelled.');
                paV83Log('CUSTOM SKU stock correction complete. Removed '+removed+' insufficient product row(s).');
                return {removed,targetRemoved:!paCustomGetRows().some(row=>row.skuId===targetId),remaining:paCustomGetRows().length};
            }
            // Preflight every currently insufficient line before deleting any.
            for(const item of insufficient){
                if(!item.row.skuId||!paCustomRemoveControl(item.row.tr))throw new Error('Insufficient product '+item.stock.product+' has no unambiguous SKU ID or Remove control. No further rows were removed.');
            }
            const item=insufficient[0];
            paCustomAssertActive(orderId);
            const button=paCustomRemoveControl(item.row.tr);
            if(!button)throw new Error('Remove control disappeared for insufficient product '+item.stock.product+'.');
            paV83Log('CUSTOM SKU removing insufficient row only - '+item.stock.product+' | '+item.stock.reason);
            paCustomStatus('Order '+orderId+': removing insufficient product '+item.stock.product+' ('+(removed+1)+')…');
            try{item.row.tr.scrollIntoView({behavior:'auto',block:'center'});}catch(_){}
            await paV83Sleep(250);
            paCustomAssertActive(orderId);
            paV83ClickElement(button);
            const gone=await paV83WaitFor(()=>!document.contains(item.row.tr)||!document.querySelector('#paymenttable')?.contains(item.row.tr),15000,250);
            if(!gone)throw new Error('Bizom did not confirm removal of insufficient product '+item.stock.product+'. Submission cancelled.');
            removed++;
            paV83Log('CUSTOM SKU removal verified - '+item.stock.product+'.');
            await paV83Sleep(PA_V83_DELAY);
        }
        throw new Error('Custom SKU stock correction reached its safety limit. Submission cancelled.');
    }
    async function paCustomRemoveOtherRows(keepSkuId,orderId) {
        let rows=paCustomGetRows();
        const targetId=String(keepSkuId);
        const kept=rows.filter(row=>row.skuId===targetId);
        if(kept.length!==1)throw new Error('Expected exactly one verified target SKU row before replacement; found '+kept.length+'. No other rows were removed.');
        // Preflight every row before the first deletion so a missing SKU ID/control cannot cause a partial cleanup.
        for(const row of rows.filter(item=>item.skuId!==targetId)){
            if(!row.skuId||!paCustomRemoveControl(row.tr))throw new Error('At least one other invoice row lacks a verifiable SKU ID or Remove control. Nothing was removed.');
        }
        for(let attempt=0;attempt<100;attempt++){
            rows=paCustomGetRows();
            const targetRows=rows.filter(row=>row.skuId===targetId);
            if(targetRows.length!==1)throw new Error('The selected target SKU row changed during replacement. Stopping safely.');
            const other=rows.find(row=>row.skuId!==targetId);
            if(!other)break;
            if(!other.skuId)throw new Error('An invoice row has no verifiable SKU ID. Replacement stopped safely.');
            const button=paCustomRemoveControl(other.tr);
            if(!button)throw new Error('A Remove control disappeared during invoice replacement. Stopped safely.');
            const skuId=other.skuId;
            const oldTotal=rows.length;
            const oldSkuCount=rows.filter(row=>row.skuId===skuId).length;
            paCustomAssertActive(orderId);
            paV83ClickElement(button);
            await paV83Sleep(1500);
            await paV83CloseTopModal();
            const removed=await paV83WaitFor(()=>{
                const after=paCustomGetRows();
                return after.length===oldTotal-1&&after.filter(row=>row.skuId===skuId).length===oldSkuCount-1;
            },12000,250);
            if(!removed)throw new Error('Bizom did not verify removal of invoice row SKU '+skuId+'. Submission cancelled.');
            paCustomAssertActive(orderId);
        }
        rows=paCustomGetRows();
        if(rows.length!==1||rows[0].skuId!==targetId)throw new Error('Final replacement verification failed: invoice does not contain exactly the selected SKU.');
    }
    function paCustomFindReadySubmit() {
        // Bizom normally exposes #OrderSubmit after Update Total. Some layouts
        // expose the same enabled control by its visible Submit text instead.
        const byId=document.querySelector('#OrderSubmit');
        const byText=paV83FindButton('Submit',true);
        const candidates=[byId,byText].filter((el,index,all)=>el&&all.indexOf(el)===index);
        return candidates.find(el=>el.isConnected&&paV83Visible(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true')||null;
    }
    async function paCustomTryEnsureCash(orderId) {
        // Cash is preferred, but it is not a hard blocker for this workflow:
        // when Bizom exposes an enabled Submit control without a Payment Mode
        // selector/Cash option, the normal submission path may still proceed.
        try {
            paCustomAssertActive(orderId);
            const label=await paV83WaitFor(()=>[...document.querySelectorAll('label,span,div,td,th,b,strong')]
                .find(el=>paV83Visible(el)&&el.children.length===0&&/^payment mode\s*:?$/i.test(String(el.textContent||'').trim())),7000,250);
            if(!label){paV83Log('CUSTOM SKU PAYMENT MODE: label not exposed by Bizom; continuing to check Submit.');return false;}
            const dropdown=[...document.querySelectorAll('button,select,[role=button],.btn')]
                .filter(el=>paV83Visible(el)&&!paV83IsDashboardElement(el)&&(label.compareDocumentPosition(el)&4))[0];
            if(!dropdown){paV83Log('CUSTOM SKU PAYMENT MODE: selector not found; continuing to check Submit.');return false;}
            if(dropdown.tagName==='SELECT'){
                const option=[...dropdown.options].find(item=>/^cash$/i.test(String(item.text||'').trim()));
                if(!option){paV83Log('CUSTOM SKU PAYMENT MODE: Cash option unavailable; continuing to check Submit.');return false;}
                if(dropdown.value!==option.value){
                    paCustomAssertActive(orderId);
                    const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;
                    if(setter)setter.call(dropdown,option.value);else dropdown.value=option.value;
                    dropdown.dispatchEvent(new Event('input',{bubbles:true}));
                    dropdown.dispatchEvent(new Event('change',{bubbles:true}));
                    if(window.jQuery){try{window.jQuery(dropdown).trigger('change');}catch(_) {}}
                }
                const selected=dropdown.value===option.value;
                paV83Log('CUSTOM SKU PAYMENT MODE: '+(selected?'Cash selected and verified.':'Cash selection did not verify; continuing to check Submit.'));
                return selected;
            }
            if(/\bcash\b/i.test(String(dropdown.textContent||''))){paV83Log('CUSTOM SKU PAYMENT MODE: already Cash.');return true;}
            paCustomAssertActive(orderId);
            paV83ClickElement(dropdown);
            const option=await paV83WaitFor(()=>[...document.querySelectorAll('li,label,a,[role=option],[onclick],button,.btn')]
                .find(el=>paV83Visible(el)&&!paV83IsDashboardElement(el)&&/^cash$/i.test(paV83ElementText(el))),5000,200);
            if(!option){paV83Log('CUSTOM SKU PAYMENT MODE: Cash option did not appear; continuing to check Submit.');return false;}
            paCustomAssertActive(orderId);
            paV83ClickElement(option);
            const verified=await paV83WaitFor(()=>/\bcash\b/i.test(String(dropdown.textContent||'')),5000,200);
            paV83Log('CUSTOM SKU PAYMENT MODE: '+(verified?'Cash selected and verified.':'Cash selection not confirmed; continuing to check Submit.'));
            return !!verified;
        } catch(error) {
            paV83Log('CUSTOM SKU PAYMENT MODE: best-effort selection failed ('+(error.message||String(error))+'). Will still proceed if Submit is visible and enabled.');
            return false;
        }
    }
    async function paCustomUpdateTotalAndGetSubmit(orderId) {
        const update=document.querySelector('#updatetotal')||paV83FindButton('Update Total',false);
        if(!update||!paV83Visible(update)||update.disabled)throw new Error('Bizom Update Total control was not found or is disabled.');
        paCustomAssertActive(orderId);
        paV83ClickElement(update);
        const began=Date.now();let previous=NaN,stable=0,total=0;
        while(Date.now()-began<30000){
            const field=document.querySelector('#roundedamount');
            const raw=field?(field.value||field.textContent||''):'';
            const n=Number(String(raw).replace(/[^0-9.\-]/g,''));
            total=Number.isFinite(n)?n:0;
            if(total>0&&Number.isFinite(previous)&&Math.abs(total-previous)<0.01)stable++;else stable=total>0?1:0;
            previous=total;
            if(Date.now()-began>=1800&&stable>=4)break;
            await paV83Sleep(350);
        }
        if(!(total>0)||stable<4)throw new Error('Bizom order total did not settle after Update Total. Invoice was not submitted.');
        paCustomAssertActive(orderId);
        const cashSelected=await paCustomTryEnsureCash(orderId);
        // Cash selection can trigger another form refresh. Re-read the amount
        // briefly so the returned total reflects the post-selection state.
        let afterCashTotal=total, cashPrev=NaN, cashStable=0;
        const cashDeadline=Date.now()+8000;
        while(Date.now()<cashDeadline){
            const field=document.querySelector('#roundedamount');
            const raw=field?(field.value||field.textContent||''):'';
            const n=Number(String(raw).replace(/[^0-9.\-]/g,''));
            if(Number.isFinite(n)&&n>0){afterCashTotal=n;if(Number.isFinite(cashPrev)&&Math.abs(n-cashPrev)<0.01)cashStable++;else cashStable=1;cashPrev=n;if(cashStable>=3)break;}
            await paV83Sleep(250);
        }
        if(afterCashTotal>0)total=afterCashTotal;
        paCustomAssertActive(orderId);
        const submit=await paV83WaitFor(()=>paCustomFindReadySubmit(),20000,250);
        if(!submit){
            paV83ScanPage('Custom SKU: Submit control not visible/enabled after Update Total and payment-mode attempt');
            throw new Error('Update Total completed'+(cashSelected?' and Cash was verified':'; Cash was unavailable or not confirmed')+', but Bizom did not expose an enabled Submit control. Invoice was not submitted.');
        }
        paCustomAssertActive(orderId);
        paV83Log('CUSTOM SKU UPDATE TOTAL COMPLETE - total ₦'+total.toLocaleString('en-NG')+' | Cash '+(cashSelected?'verified':'not required/available')+' | enabled Submit control detected ('+(submit.id||submit.tagName)+').');
        return {total,submit};
    }
    async function paCustomAdvanceQueue(orderId,outcome,total,targetRow,quantityInfo) {
        const q=paCustomLoadQueue();
        const current=q&&Array.isArray(q.ids)?q.ids[q.index]:null;
        if(!q||String(q.currentId)!==String(orderId)||String(current)!==String(orderId))throw new Error('Custom SKU queue pointer changed during Bizom response. Queue progression stopped.');
        if(!q.submissionPending||String(q.submissionPending.orderId)!==String(orderId))throw new Error('Bizom success response arrived without the matching saved submission lock. Queue progression stopped for manual review.');
        q.submissionPending=null;
        q.completedIds=Array.isArray(q.completedIds)?q.completedIds:[];
        if(!q.completedIds.includes(String(orderId)))q.completedIds.push(String(orderId));
        q.lastResult={orderId:String(orderId),message:outcome.message,total:Number(total),targetUnits:targetRow&&quantityInfo?Number(quantityInfo.total):null,skuId:targetRow?String(targetRow.skuId):'',targetRemoved:!targetRow,completedAt:new Date().toISOString()};
        paRecordConfirmedOrder(orderId,'CUSTOM_SKU',{skuId:targetRow?String(targetRow.skuId):'',units:targetRow&&quantityInfo?Number(quantityInfo.total):null,targetRemoved:!targetRow,message:outcome.message});
        // Do not infer the final order status from the invoice confirmation alone; refresh the Orders scan separately.
        q.index=Number(q.index||0)+1;q.updatedAt=new Date().toISOString();
        // STOP cannot undo a Submit that was already sent. A positively confirmed result is recorded,
        // but a queue paused by the user never opens the next order.
        if(q.status!=='RUNNING'){
            q.status='PAUSED';q.stage='STOPPED_AFTER_CONFIRMED_ORDER';q.currentId='';
            q.pauseReason='Stop requested while Bizom was processing this order. The current submission was confirmed; no next order was opened.';
            paCustomSaveQueue(q);paCustomStatus('STOPPED SAFELY - current order '+orderId+' was confirmed; no further orders were opened.');return;
        }
        if(q.index>=q.ids.length){q.status='COMPLETED';q.stage='DONE';q.currentId='';paCustomSaveQueue(q);paCustomStatus('CUSTOM SKU QUEUE COMPLETE - '+q.completedIds.length+' order(s) confirmed.');return;}
        q.currentId=String(q.ids[q.index]);q.stage='READY';paCustomSaveQueue(q);
        const nextUrl=new URL('/orders/editfromindex/'+encodeURIComponent(q.currentId)+'?pa_custom_sku=1',location.origin);
        if(nextUrl.origin!==location.origin)throw new Error('Next custom SKU order failed same-origin validation.');
        paCustomStatus('Order '+orderId+' confirmed. Opening next custom SKU order '+(q.index+1)+' of '+q.ids.length+'.');
        location.href=nextUrl.href;
    }
    async function paCustomProcessCurrentOrderCore() {
        if(!featureIsEnabled('customSku')) {
            const stopped=paCustomLoadQueue();
            if(stopped&&stopped.status==='RUNNING') { stopped.status='PAUSED'; stopped.stage='FEATURE_DISABLED'; stopped.pauseReason='Custom SKU fulfillment was deactivated in Settings. No invoice action was taken.'; paCustomSaveQueue(stopped); }
            customSkuUiNotice='Custom SKU fulfillment is deactivated in Settings.'; render(); return;
        }
        const match=location.pathname.match(/^\/orders\/editfromindex\/(\d+)/);
        if(!match||new URLSearchParams(location.search).get('pa_custom_sku')!=='1')return;
        const orderId=String(match[1]);
        const q=paCustomLoadQueue();
        if(!q||q.status!=='RUNNING')return;
        if(String(q.currentId)!==orderId||String(q.ids?.[q.index])!==orderId){q.status='PAUSED';q.stage='ORDER_MISMATCH';q.pauseReason='The open Bizom invoice does not match the saved custom SKU queue pointer. Nothing was changed.';paCustomSaveQueue(q);paCustomStatus(q.pauseReason);return;}
        if(q.submissionPending||q.stage==='SUBMITTING'||q.stage==='SUBMISSION_UNKNOWN'){
            q.status='PAUSED';q.stage='SUBMISSION_UNKNOWN';q.pauseReason='A prior custom SKU submission may already have been sent. Verify the order in Bizom before resuming; the script will not submit it again.';paCustomSaveQueue(q);paCustomStatus(q.pauseReason);return;
        }
        if(q.stage!=='READY'){q.status='PAUSED';q.pauseReason='Unexpected custom SKU queue stage: '+String(q.stage);paCustomSaveQueue(q);paCustomStatus(q.pauseReason);return;}
        // Older queues stored a single total-units target. Do not silently
        // reinterpret that value as Cases or Loose Units after this upgrade.
        if(!['CASES','UNITS'].includes(q.quantityType)) {
            q.status='PAUSED';q.stage='QUANTITY_MODE_REQUIRED';
            q.pauseReason='This saved Custom SKU queue predates the Cases/Loose Units selector. Start a fresh Custom SKU queue and choose the quantity type explicitly. The current invoice was not changed by this compatibility check.';
            q.updatedAt=new Date().toISOString();paCustomSaveQueue(q);paCustomStatus(q.pauseReason);return;
        }
        try{
            const query=String(q.skuQuery||'').trim();
            const skuCode=String(q.skuCode||'').trim();
            const skuId=String(q.skuId||'').trim();
            const targetQuantity=Number(q.targetQuantity);
            const quantityType=q.quantityType;
            const mode=q.mode==='REPLACE'?'REPLACE':'ADD_ONLY';
            if(query.length<4||!Number.isSafeInteger(targetQuantity)||targetQuantity<1)throw new Error('Saved custom SKU or selected quantity is invalid.');
            paCustomAssertActive(orderId);
            paCustomStatus('Order '+orderId+': waiting for invoice product rows…');
            const ready=await paV83WaitFor(()=>paCustomGetRows().length?paCustomGetRows():null,30000,300);
            if(!ready)throw new Error('Bizom invoice product listing did not load within 30 seconds. No row was changed.');
            let rows=paCustomGetRows();
            const queryNorm=paCustomNorm(query);
            const sameNameRows=rows.filter(row=>paCustomProductNameMatches(row,query));
            let targetMatches=rows.filter(row=>paCustomRowMatchesIdentifiers(row,query,skuCode,skuId));
            if(sameNameRows.length && !targetMatches.length)throw new Error('A product with this name already exists on the invoice, but its SKU code or Bizom SKU ID does not match the optional identifier supplied. No duplicate row was added.');
            if(targetMatches.length>1)throw new Error('The target SKU already appears more than once in the invoice. Stopping rather than guessing which row to edit.');
            let targetRow=targetMatches[0]||null;
            if(!targetRow){
                paCustomStatus('Order '+orderId+': target SKU not present. Opening Add More and searching Bizom by full product name…');
                targetRow=await paCustomAddProduct(query,rows,orderId,skuCode,skuId,targetQuantity,quantityType);
            }else paCustomStatus('Order '+orderId+': target SKU already exists and identifiers match. Setting '+targetQuantity+' '+(quantityType==='CASES'?'case(s)':'loose unit(s)')+'…');
            paCustomAssertActive(orderId);
            const quantityInfo=targetRow.quantityApplied || await paCustomSetChosenQuantity(targetRow,targetQuantity,quantityType,true);
            await paV83Sleep(300);
            rows=paCustomGetRows();
            const verified=rows.filter(row=>row.skuId===String(targetRow.skuId));
            if(verified.length!==1)throw new Error('Post-quantity check found '+verified.length+' rows for the selected SKU.');
            targetRow=verified[0];
            targetRow.quantityApplied=quantityInfo;
            const quantityVerify=paCustomVerifyChosenQuantity(targetRow,quantityInfo);
            if(!quantityVerify.ok)throw new Error('Final selected quantity verification failed. Expected '+quantityVerify.expectedCases+' cases + '+quantityVerify.expectedUnits+' loose units; read '+quantityVerify.cases+' cases + '+quantityVerify.units+' loose units.');
            // In Replace mode, remove non-target rows first. In Add Only mode,
            // preserve all other lines and remove only the lines Bizom stock cannot cover.
            if(mode==='REPLACE'){
                paCustomStatus('Order '+orderId+': replacing invoice. Removing other rows only after target SKU and quantity were verified…');
                paCustomAssertActive(orderId);
                await paCustomRemoveOtherRows(targetRow.skuId,orderId);
            }else{
                paCustomStatus('Order '+orderId+': Add Only selected. Existing products will be preserved unless their own stock is insufficient.');
            }
            const stockResult=await paCustomValidateInvoiceStock(mode,targetRow.skuId,orderId);
            let remainingRows=paCustomGetRows();
            if(!remainingRows.length)throw new Error('All invoice product rows were insufficient and removed. Empty invoice held; nothing was submitted.');
            let targetRemoved=!remainingRows.some(row=>row.skuId===String(targetRow.skuId));
            if(targetRemoved&&mode==='REPLACE')throw new Error('The selected Custom SKU has insufficient stock. It was removed, but Replace Invoice would leave no product to submit. Order held safely.');
            if(targetRemoved&&mode==='ADD_ONLY'){
                paV83Log('CUSTOM SKU target was insufficient and removed. Continuing Add Only with '+remainingRows.length+' remaining valid product row(s).');
                paCustomStatus('Order '+orderId+': requested Custom SKU had insufficient stock and was removed. Continuing with '+remainingRows.length+' other valid product row(s)…');
                targetRow=null;
            }else{
                const finalRows=remainingRows.filter(row=>row.skuId===String(targetRow.skuId));
                if(finalRows.length!==1)throw new Error('Final invoice contains '+finalRows.length+' rows for the target SKU. Submission cancelled.');
                targetRow=finalRows[0];
                const finalUpc=Number(targetRow.unitsPerCase);
                const finalQuantityCheck=paCustomVerifyChosenQuantity(targetRow,quantityInfo);
                if(!Number.isSafeInteger(finalUpc)||!finalQuantityCheck.ok||!Number.isFinite(finalQuantityCheck.totalUnits))throw new Error('Selected target quantity changed after invoice row updates. Expected '+quantityInfo.cases+' cases + '+quantityInfo.units+' loose units; read '+finalQuantityCheck.cases+' cases + '+finalQuantityCheck.units+' loose units. Submission cancelled.');
                quantityInfo.upc=finalUpc; quantityInfo.total=finalQuantityCheck.totalUnits;
            }
            paCustomAssertActive(orderId);
            let payment=await paCustomUpdateTotalAndGetSubmit(orderId);
            paCustomAssertActive(orderId);
            // Bizom can refresh its live availability during Update Total. Recheck
            // every remaining line; if stock changed, remove only the newly
            // insufficient line(s), recalculate totals, and verify once more.
            let postStock=await paCustomValidateInvoiceStock(mode,targetRow?targetRow.skuId:'',orderId);
            if(postStock.removed){
                remainingRows=paCustomGetRows();
                if(!remainingRows.length)throw new Error('Bizom stock changed during Update Total and all remaining rows became insufficient. Empty invoice held.');
                if(mode==='REPLACE'&&!remainingRows.some(row=>row.skuId===String(targetRow?.skuId||'')))throw new Error('The selected SKU became insufficient during Update Total. Replace Invoice was held safely.');
                if(targetRow&&!remainingRows.some(row=>row.skuId===String(targetRow.skuId)))targetRow=null;
                payment=await paCustomUpdateTotalAndGetSubmit(orderId);
                postStock=await paCustomValidateInvoiceStock(mode,targetRow?targetRow.skuId:'',orderId);
                if(postStock.removed)throw new Error('Stock changed again after the second Update Total. Invoice held for manual review rather than repeatedly modifying it.');
            }
            const postUpdateRows=paCustomGetRows();
            if(!postUpdateRows.length)throw new Error('No product rows remain after Update Total. Submission cancelled.');
            if(mode==='REPLACE'&&(postUpdateRows.length!==1||!postUpdateRows.some(row=>row.skuId===String(targetRow?.skuId||''))))throw new Error('Replace Invoice verification failed after Update Total. Submission cancelled.');
            if(targetRow){
                const postUpdateTarget=postUpdateRows.filter(row=>row.skuId===String(targetRow.skuId));
                if(postUpdateTarget.length!==1)throw new Error('Post-Update Total verification found '+postUpdateTarget.length+' rows for the selected SKU. Submission cancelled.');
                const postRow=postUpdateTarget[0];
                const postUpc=Number(postRow.unitsPerCase);
                const postQuantityCheck=paCustomVerifyChosenQuantity(postRow,quantityInfo);
                if(!Number.isSafeInteger(postUpc)||postUpc!==quantityInfo.upc||!postQuantityCheck.ok)throw new Error('Bizom changed the selected SKU quantity during Update Total. Expected '+quantityInfo.cases+' cases + '+quantityInfo.units+' loose units; read '+postQuantityCheck.cases+' cases + '+postQuantityCheck.units+' loose units. Submission cancelled.');
                targetRow=postRow;
            }else if(mode==='ADD_ONLY'){
                paV83Log('CUSTOM SKU target absent by verified stock correction; remaining invoice rows are retained for Add Only fulfillment.');
            }
            // Do not rely on the submit element captured immediately after the
            // first Update Total: stock rechecks, payment-mode changes, and
            // Bizom redraws can replace that DOM node. Reacquire it at the last
            // possible moment before setting the one-shot submission lock.
            let submitNow=await paV83WaitFor(()=>paCustomFindReadySubmit(),20000,250);
            if(!submitNow){
                paV83ScanPage('Custom SKU final submission: no enabled Submit control after all post-update checks');
                throw new Error('The invoice passed the final checks, but no live enabled Submit button could be reacquired. No submission was sent.');
            }
            const baseline=paV83CaptureResultBaseline();
            const latest=paCustomLoadQueue();
            if(!latest||latest.status!=='RUNNING'||String(latest.currentId)!==orderId||latest.stage!=='READY')throw new Error('Custom SKU queue changed before submission. No Submit action was sent.');
            latest.stage='SUBMITTING';latest.submissionPending={orderId,stage:'custom SKU '+mode,time:new Date().toISOString()};latest.updatedAt=new Date().toISOString();paCustomSaveQueue(latest);
            paCustomStatus('Order '+orderId+': '+(targetRow?'target SKU set to '+quantityInfo.cases+' cases + '+quantityInfo.units+' loose units':'insufficient target SKU removed; remaining valid products retained')+'. Total ₦'+payment.total.toLocaleString('en-NG')+'. Clicking the verified Submit control and waiting for Bizom confirmation…');
            const responsePromise=paV83WaitForResult(60000,baseline);
            try {
                // Re-query after persisting the lock; use the current connected
                // button, falling back to the just-verified node only if it is
                // still connected, visible, and enabled.
                submitNow=paCustomFindReadySubmit()||submitNow;
                paV83ClickElement(submitNow);
                paV83Log('CUSTOM SKU SUBMIT CLICKED - order '+orderId+' | control '+(submitNow.id||submitNow.tagName)+'. Waiting for Bizom response.');
            } catch(error) { paV83CancelResultWait(); await responsePromise; throw error; }
            const outcome=await responsePromise;
            if(outcome.kind==='success'){
                await paV83CloseResponseModal(outcome);
                await paCustomAdvanceQueue(orderId,outcome,payment.total,targetRow,quantityInfo);
                return;
            }
            const latestQueue=paCustomLoadQueue()||latest;
            latestQueue.status='PAUSED';latestQueue.stage=outcome.kind==='unknown'?'SUBMISSION_UNKNOWN':'REVIEW_REQUIRED';
            latestQueue.pauseReason=outcome.message||'No clear Bizom response was received after custom SKU submission.';
            if(outcome.kind!=='unknown')latestQueue.submissionPending=null;
            latestQueue.updatedAt=new Date().toISOString();paCustomSaveQueue(latestQueue);
            await paV83CloseResponseModal(outcome);
            paCustomStatus('CUSTOM SKU QUEUE PAUSED - '+latestQueue.pauseReason+(outcome.kind==='unknown'?' Submission lock retained; do not retry until Bizom is checked.':''));
        }catch(error){
            const latest=paCustomLoadQueue()||q;
            if(latest.status==='RUNNING'){latest.status='PAUSED';latest.stage=latest.submissionPending?'SUBMISSION_UNKNOWN':'REVIEW_REQUIRED';latest.pauseReason=error.message||String(error);latest.updatedAt=new Date().toISOString();try{paCustomSaveQueue(latest);}catch(_) {}}
            paCustomStatus('CUSTOM SKU QUEUE STOPPED SAFELY - '+(error.message||String(error)));
            paV83ScanPage('Custom SKU workflow stopped for order '+orderId+': '+(error.message||String(error)));
        }
    }
    async function paCustomProcessCurrentOrder() {
        if(paCustomMainBusy)return;
        paCustomMainBusy=true;
        try { await paCustomProcessCurrentOrderCore(); }
        finally { paCustomMainBusy=false; }
    }
    async function startCustomSkuFulfilment(limit=0) {
        if(!featureIsEnabled('customSku')){customSkuUiNotice='Custom SKU fulfillment is deactivated in Settings.';render();return;}
        if(orderActionBusy||orderScanBusy||reviewScanBusy)return;
        if(!/\/orders\/newindex/i.test(location.pathname)){customSkuUiNotice='Open Bizom Orders (/orders/newindex) before starting the custom SKU queue.';render();return;}
        const query=String($('pa-custom-sku-query')?.value??customSkuQuery??'').trim();
        const skuCode=String($('pa-custom-sku-code')?.value??customSkuCode??'').trim();
        const skuId=String($('pa-custom-sku-id')?.value??customSkuId??'').trim();
        const targetQuantity=Number($('pa-custom-units')?.value||customSkuUnits);
        const quantityType=$('pa-custom-quantity-type')?.value==='CASES'?'CASES':'UNITS';
        const mode=$('pa-custom-mode')?.value||customSkuMode;
        if(query.length<4){customSkuUiNotice='Enter the full product name (at least four characters). SKU code and Bizom SKU ID are optional verification fields, not replacements for the product name.';render();return;}
        if(!Number.isSafeInteger(targetQuantity)||targetQuantity<1||targetQuantity>1000000){customSkuUiNotice='Enter a valid whole-number quantity between 1 and 1,000,000.';render();return;}
        const old=paCustomLoadQueue();
        if(old&&old.status==='RUNNING'){customSkuUiNotice='A custom SKU queue is already marked RUNNING. Stop or inspect it before creating another.';render();return;}
        if(old&&old.submissionPending){customSkuUiNotice='A previous custom SKU submission is unresolved for order '+old.submissionPending.orderId+'. Verify it in Bizom before creating another queue.';render();return;}
        const reviewState=paReviewLoadQueue();
        if(paReviewBlocksOtherWorkflows(reviewState)){customSkuUiNotice='Another reviewed-removal queue is active or its paused invoice needs manual verification and release. Resolve it before starting custom SKU processing.';render();return;}
        const v83=paV83Load();
        if(v83.running||v83.submissionPending||paV83HasExclusionEditLock()){customSkuUiNotice='Another V8.3 fulfillment run is active or has an unresolved submission/invoice-edit lock. Finish its review before starting custom SKU processing.';render();return;}
        const allocationState=paAllocationLoadQueue();
        if(allocationState&&(allocationState.status==='RUNNING'||allocationState.submissionPending)){customSkuUiNotice='Rep Stock allocation is active or has an unresolved submission lock. Finish its review before starting custom SKU processing.';render();return;}
        orderActionBusy=true;active='fulfilment';customSkuUiNotice='Refreshing all Bizom order pages before creating the custom SKU queue…';render();
        try{
            await applyDashboardDateRangeToBizom();
            const report=await refreshOrdersAfterAction();
            if(!report||!report.complete)throw new Error('The all-pages Bizom order scan is incomplete. No custom SKU order was opened.');
            const eligibleAll=report.records.filter(row=>['Accepted','Partially Fulfilled'].includes(normalizeOrderStatus(row.status)) && !paIsLocallyConfirmedComplete(row.id));
            const eligible=Number.isSafeInteger(limit)&&limit>0?eligibleAll.slice(0,limit):eligibleAll;
            if(!eligible.length)throw new Error('No Accepted or Partially Fulfilled orders were found in the selected date range.');
            const ids=eligible.map(row=>String(row.id));
            if(ids.some(id=>!/^\d+$/.test(id)))throw new Error('One or more eligible orders have an invalid ID. No queue was created.');
            const testLabel=Number.isSafeInteger(limit)&&limit>0?'TEST MODE: only the first eligible order will be processed.\n\n':'';
            if(!window.confirm('START CUSTOM SKU FULFILLMENT?\n\n'+testLabel+'Product name: '+query+'\nSKU code check: '+(skuCode||'not supplied')+'\nBizom SKU ID check: '+(skuId||'not supplied')+'\nQuantity per invoice: '+targetQuantity+' '+(quantityType==='CASES'?'CASE(S)':'LOOSE UNIT(S)')+'\nMode: '+(mode==='REPLACE'?'Replace invoice (remove other products)':'Add only (preserve other products)')+'\nOrders: '+ids.length+'\n\nThe full product name is the primary Add More search. The selected quantity is entered directly into the matching Bizom Case or Unit field; no pack-size conversion is used for entry. Optional SKU code and ID verify the same product row. Stock validation still compares cases and loose units using the verified pack size. Each invoice is submitted only after verification.'))return;
            const fresh=paCustomLoadQueue();
            if(fresh&&fresh.status==='RUNNING')throw new Error('A custom SKU queue started during the scan. No second queue was created.');
            const queue={version:2,status:'RUNNING',stage:'READY',mode:mode==='REPLACE'?'REPLACE':'ADD_ONLY',skuQuery:query,skuCode,skuId,targetQuantity,quantityType,
                ids,index:0,currentId:ids[0],completedIds:[],submissionPending:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),dateRange:{start,end}};
            paCustomSaveQueue(queue);
            customSkuQuery=query;customSkuCode=skuCode;customSkuId=skuId;customSkuUnits=String(targetQuantity);customSkuQuantityType=quantityType;customSkuMode=queue.mode;persist();
            customSkuUiNotice='Custom SKU queue saved: '+ids.length+' order(s). Opening the first invoice…';
            const first=new URL('/orders/editfromindex/'+encodeURIComponent(ids[0])+'?pa_custom_sku=1',location.origin);
            if(first.origin!==location.origin)throw new Error('First custom SKU order failed same-origin validation.');
            render();location.href=first.href;
        }catch(error){customSkuUiNotice='Custom SKU queue was not started: '+(error.message||String(error));}
        finally{orderActionBusy=false;render();}
    }
    function stopCustomSkuFulfilment() {
        const q=paCustomLoadQueue();
        if(!q||q.status!=='RUNNING'){customSkuUiNotice='No custom SKU queue is currently running.';render();return;}
        q.status='PAUSED';q.stage=q.submissionPending?'SUBMISSION_UNKNOWN':'STOPPED';q.pauseReason=q.submissionPending?'Stopped with an unresolved submission lock. Verify the current Bizom order before resuming.':'Stopped by user.';q.updatedAt=new Date().toISOString();paCustomSaveQueue(q);customSkuUiNotice=q.pauseReason;render();
    }
    function clearVerifiedCustomSubmissionLock() {
        const q=paCustomLoadQueue();
        if(!q||!q.submissionPending){customSkuUiNotice='No unresolved custom SKU submission lock exists.';render();return;}
        if(q.status==='RUNNING'){customSkuUiNotice='Wait for the active custom submission attempt to pause before resolving its lock.';render();return;}
        const orderId=String(q.submissionPending.orderId||'');
        if(!window.confirm('CLEAR CUSTOM SKU SUBMISSION LOCK FOR ORDER '+orderId+'?\n\nOnly continue after checking this exact invoice directly in Bizom and confirming it was NOT fulfilled. If Bizom shows it was fulfilled, do not clear this lock and retry. This action does not submit or resume anything.'))return;
        q.submissionPending=null;q.status='PAUSED';q.stage='MANUALLY_VERIFIED_UNLOCKED';q.pauseReason='Submission lock manually cleared after user verification. Queue was not resumed.';q.manualUnlockAt=new Date().toISOString();q.updatedAt=new Date().toISOString();paCustomSaveQueue(q);
        customSkuUiNotice=q.pauseReason;render();
    }


    // ==================================================
    // EXPLICIT REP-STOCK ALLOCATION FULFILMENT
    // Separate queue + one-dashboard controls. The normal V8.3 engine never
    // reads this queue. Allocation runs only after the user starts it here.
    // ==================================================
    let paAllocationMainBusy = false;

    function paAllocationLoadQueue() {
        try { return JSON.parse(localStorage.getItem(PA_ALLOCATION_QUEUE_KEY) || 'null'); }
        catch (_) { return null; }
    }
    function paAllocationSaveQueue(queue) {
        try {
            queue.updatedAt = new Date().toISOString();
            const serialized = JSON.stringify(queue);
            paSaveCriticalAppRecord(PA_ALLOCATION_QUEUE_KEY,serialized,'Rep Stock allocation queue');
            const check = JSON.parse(localStorage.getItem(PA_ALLOCATION_QUEUE_KEY) || 'null');
            const expectedPending = queue.submissionPending ? String(queue.submissionPending.orderId || '') : '';
            const savedPending = check && check.submissionPending ? String(check.submissionPending.orderId || '') : '';
            if (!check || check.queueId !== queue.queueId || check.currentId !== queue.currentId ||
                check.status !== queue.status || check.stage !== queue.stage || check.index !== queue.index ||
                !Array.isArray(check.plans) || !Array.isArray(queue.plans) || check.plans.length !== queue.plans.length ||
                expectedPending !== savedPending) {
                throw new Error('Queue read-back did not match the saved allocation pointer, stage, plans or submission lock.');
            }
            storageInventoryCache=null;
            return true;
        } catch (error) {
            throw new Error('Allocation queue could not be safely saved: ' + (error.message || error));
        }
    }
    function paAllocationStatus(message) {
        allocationUiNotice = String(message || '');
        const element = $('pa-allocation-status');
        if (element) element.textContent = allocationUiNotice;
    }
    function paAllocationNormalize(value) {
        return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
    }
    function paAllocationDateKey(value) {
        const text = String(value || '').trim();
        if (!text) return null;
        let match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
        if (match) {
            const stamp = Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3]));
            return Number.isFinite(stamp) ? stamp : null;
        }
        match = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
        if (match) {
            const stamp = Date.UTC(Number(match[3]),Number(match[2])-1,Number(match[1]));
            return Number.isFinite(stamp) ? stamp : null;
        }
        const parsed = Date.parse(text);
        return Number.isFinite(parsed) ? parsed : null;
    }
    function paAllocationRepMatch(label, rep) {
        const text = paAllocationNormalize(label);
        if (!text) return 0;
        const fields = [rep.name, rep.username, rep.employeeId, rep.bizomUserId]
            .map(value => paAllocationNormalize(value)).filter(Boolean);
        let score = 0;
        for (const field of fields) {
            if (text === field) score = Math.max(score, 100);
            else if (field.length >= 4 && (text.includes(field) || field.includes(text))) score = Math.max(score, 70);
        }
        return score;
    }
    function paAllocationResolveRep(label) {
        const scored = repStock.reps.map(rep => ({rep, score:paAllocationRepMatch(label, rep)})).filter(x => x.score > 0);
        scored.sort((a,b) => b.score - a.score);
        if (!scored.length) return {rep:null, reason:'No representative matched the order user to Rep Stock.'};
        const top = scored[0].score;
        const tied = scored.filter(x => x.score === top);
        // Preserve the established Control Centre preference: where duplicate
        // display names exist, use the Rep Stock record carrying the relevant
        // movement ledger, then the full Bizom Users record. If this still ties,
        // reject rather than allocate to the wrong representative.
        const priority = rep => (repStock.movements.some(m => String(m.repId) === String(rep.id)) ? 16 : 0) +
            (rep.bizomUserId ? 8 : 0) + (rep.username ? 4 : 0) +
            (rep.userSource === 'Bizom Users DataTable scan' ? 2 : 0) + (rep.designation ? 1 : 0);
        tied.sort((a,b) => priority(b.rep) - priority(a.rep));
        if (tied.length > 1 && priority(tied[0].rep) === priority(tied[1].rep)) {
            return {rep:null, reason:'Representative match remains ambiguous after the established Rep Stock/Bizom directory preference; multiple records match equally.'};
        }
        return {rep:tied[0].rep, reason:''};
    }
    function paAllocationCompletedUnits(repId, skuId) {
        return Object.values(fulfilmentControl.completedOrders || {}).reduce((sum, done) => {
            if (String(done.repId) !== String(repId)) return sum;
            // Only allocation completions consume the representative's allocated
            // balance. Legacy records without an engine tag were created by the
            // older allocation-only Control Centre. Normal V8.3 and Custom SKU
            // completions are deliberately excluded from Rep Stock accounting.
            if (done.engine && done.engine !== 'REP_STOCK_ALLOCATION_V1') return sum;
            return sum + (done.lines || []).filter(line => String(line.skuId) === String(skuId))
                .reduce((n,line) => n + numberValue(line.units), 0);
        }, 0);
    }

    // Pure planning function: reserves stock only when an entire order line is
    // coverable. A shortage does NOT consume the remaining stock in the plan.
    // This prevents an early oversized order from starving later coverable ones.
    function paAllocationBuildPlanData(records, capturesById) {
        const issues = [];
        const plans = [];
        const stockLeft = new Map();
        const ordered = [...records].sort((a,b) => {
            const dateA = paAllocationDateKey(a.orderDate);
            const dateB = paAllocationDateKey(b.orderDate);
            if (dateA !== null && dateB !== null && dateA !== dateB) return dateA - dateB;
            if (dateA !== null && dateB === null) return -1;
            if (dateA === null && dateB !== null) return 1;
            return String(a.id).localeCompare(String(b.id),undefined,{numeric:true});
        });

        for (const record of ordered) {
            const id = String(record.id || '');
            if (!/^\d+$/.test(id)) { issues.push({id:id || 'unknown', reason:'Invalid order ID.'}); continue; }
            const resolved = paAllocationResolveRep(record.repLabel);
            if (!resolved.rep) { issues.push({id, reason:resolved.reason}); continue; }
            const capture = capturesById[id];
            const lines = capture && Array.isArray(capture.lines) ? capture.lines : [];
            if (lines.length !== 1) {
                issues.push({id, rep:resolved.rep.name, reason:lines.length ? 'Order has ' + lines.length + ' product lines; allocation automation currently requires exactly one verified source line.' : (capture && capture.issue || 'No verified product detail was captured.')});
                continue;
            }
            const line = lines[0];
            const remainingUnits = Number(line.remainingUnits);
            const unitPrice = Number(line.unitPrice);
            const upc = Number(line.unitsPerCase);
            if (!Number.isSafeInteger(remainingUnits) || remainingUnits < 1 || !(unitPrice > 0) || !Number.isFinite(unitPrice) || !Number.isSafeInteger(upc) || upc < 1) {
                issues.push({id, rep:resolved.rep.name, reason:'Source line has invalid remaining quantity, price or units-per-case.'});
                continue;
            }
            const skuMatches = repStock.skus.filter(sku => String(sku.bizomSkuId || '').trim() === String(line.skuBizomId || '').trim());
            if (skuMatches.length !== 1) {
                issues.push({id, rep:resolved.rep.name, reason:skuMatches.length ? 'More than one local SKU maps to Bizom SKU ' + line.skuBizomId + '.' : 'Bizom SKU ' + line.skuBizomId + ' is not mapped in Rep Stock.'});
                continue;
            }
            const sku = skuMatches[0];
            const localUpc = Number(sku.unitsPerCase);
            if (!Number.isSafeInteger(localUpc) || localUpc < 1 || localUpc !== upc) {
                issues.push({id, rep:resolved.rep.name, sku:sku.name, reason:'Rep Stock units-per-case (' + localUpc + ') does not match the captured Bizom order line (' + upc + ').'});
                continue;
            }
            const remainingValue = remainingUnits * unitPrice;
            if (remainingValue > CONTROL_VALUE_MAX + 0.009) {
                issues.push({id, rep:resolved.rep.name, sku:sku.name, reason:'Remaining order line value exceeds the ₦17,500 hard ceiling.'});
                continue;
            }
            const minimumUnits = Math.max(1, Math.ceil((CONTROL_VALUE_MIN - 0.009) / unitPrice));
            const targetUnits = Math.max(remainingUnits, minimumUnits);
            const projectedValue = targetUnits * unitPrice;
            if (projectedValue < CONTROL_VALUE_MIN - 0.01 || projectedValue > CONTROL_VALUE_MAX + 0.01) {
                issues.push({id, rep:resolved.rep.name, sku:sku.name, reason:'Required quantity cannot fit the ₦15,000–₦17,500 value band.'});
                continue;
            }
            const key = String(resolved.rep.id) + '|' + String(sku.id);
            if (!stockLeft.has(key)) {
                const liveLedger = Math.max(0, repBalance(resolved.rep.id, sku.id));
                const previouslyUsed = paAllocationCompletedUnits(resolved.rep.id, sku.id);
                stockLeft.set(key, Math.max(0, liveLedger - previouslyUsed));
            }
            const availableUnits = stockLeft.get(key);
            if (availableUnits < targetUnits) {
                // Do not reserve partial stock: leave it available for a later
                // smaller order that can be completed in full.
                issues.push({id, rep:resolved.rep.name, sku:sku.name, reason:'Insufficient representative stock: needs ' + targetUnits + ', available ' + availableUnits + '. No stock was reserved for this order.'});
                continue;
            }
            stockLeft.set(key, availableUnits - targetUnits);
            plans.push({
                id, href:'/orders/editfromindex/' + encodeURIComponent(id) + '?pa_allocation=1',
                repId:String(resolved.rep.id), repName:String(resolved.rep.name || ''),
                skuId:String(sku.id), bizomSkuId:String(sku.bizomSkuId),
                skuName:String(sku.name || line.name || ''), skuCode:String(sku.bizomSkuCode || sku.skuCode || sku.code || ''),
                units:targetUnits, unitsPerCase:upc, unitPrice,
                remainingUnits, topUpUnits:targetUnits - remainingUnits,
                projectedValue, orderDate:String(record.orderDate || ''), plannedAt:new Date().toISOString()
            });
        }
        return {plans, issues};
    }

    async function startAllocationFulfilmentQueue(limit=0) {
        if (!featureIsEnabled('allocation')) { allocationUiNotice='Allocation requires both Rep Stock and Allocation to be enabled in Settings.'; render(); return; }
        if (orderActionBusy || orderScanBusy || reviewScanBusy || fulfilmentBatchBusy || fulfilmentDetailBusy) return;
        if (!/\/orders\/newindex/i.test(location.pathname)) {
            paAllocationStatus('Open Bizom Orders (/orders/newindex) before starting allocation fulfillment.'); render(); return;
        }
        const old = paAllocationLoadQueue();
        if (old && old.status === 'RUNNING') { paAllocationStatus('An allocation queue is already marked RUNNING. Stop or inspect it before creating another.'); render(); return; }
        if (old && old.submissionPending) { paAllocationStatus('Allocation order ' + old.submissionPending.orderId + ' has an unresolved submission lock. Verify it directly in Bizom first.'); render(); return; }
        const reviewQueue = paReviewLoadQueue();
        if (paReviewBlocksOtherWorkflows(reviewQueue)) { paAllocationStatus('START BLOCKED: Order Review & Compliance is active or its paused invoice needs manual verification and release. Resolve it before starting allocation.'); render(); return; }
        const v83 = paV83Load();
        if (v83.running || v83.submissionPending || paV83HasExclusionEditLock()) { paAllocationStatus('START BLOCKED: V8.3 fulfillment is running or has an unresolved submission/invoice-edit lock.'); render(); return; }
        const custom = paCustomLoadQueue();
        if (custom && (custom.status === 'RUNNING' || custom.submissionPending)) { paAllocationStatus('START BLOCKED: custom SKU fulfillment is active or has an unresolved submission lock.'); render(); return; }

        orderActionBusy = true;
        active = 'fulfilment';
        paAllocationStatus('Refreshing Bizom order dates and statuses before allocation planning…');
        render();
        try {
            await applyDashboardDateRangeToBizom();
            const report = await refreshOrdersAfterAction();
            if (!report || !report.complete) throw new Error('The all-pages order scan is incomplete. Allocation was not started.');
            const eligibleCandidates = report.records.filter(row => ['Accepted','Partially Fulfilled'].includes(normalizeOrderStatus(row.status)));
            const locallyCompletedSkipped = eligibleCandidates.filter(row => paIsLocallyConfirmedComplete(row.id)).length;
            const eligibleIds = eligibleCandidates.filter(row => !paIsLocallyConfirmedComplete(row.id)).map(row => String(row.id));
            const eligible = orderSnapshots.filter(order => eligibleIds.includes(String(order.id)) && ['Accepted','Partially Fulfilled'].includes(normalizeOrderStatus(orderField(order,'Order State'))));
            if (!eligible.length) throw new Error('No uncompleted Accepted or Partially Fulfilled orders remain in the selected date range.' + (locallyCompletedSkipped ? ' ' + locallyCompletedSkipped + ' stale Accepted/Partial record(s) were excluded because this dashboard already has a positive completion record.' : ''));

            // Force fresh read-only order-detail captures for this run. Old saved
            // captures can be stale after partial fulfillment or quantity changes.
            eligible.forEach(order => { delete fulfilmentDetailCaptures[String(order.id)]; });
            persist();
            let captured = 0;
            for (let i=0; i<eligible.length; i++) {
                const order = eligible[i];
                paAllocationStatus('Capturing fresh order detail ' + (i+1) + ' / ' + eligible.length + ' · Order ' + order.id + '…');
                render();
                await captureFulfilmentOrderDetail(order.id);
                const value = fulfilmentDetailCaptures[String(order.id)];
                if (value && Number(value.httpStatus) === 200) captured++;
                await new Promise(resolve => setTimeout(resolve, 160));
            }
            persist();

            const capturesById = {};
            const records = eligible.map(order => {
                const id = String(order.id);
                const parsed = capturedProductLines(id);
                capturesById[id] = parsed;
                return {
                    id,
                    repLabel:orderField(order,'User') || orderField(order,'Rep') || '',
                    orderDate:orderField(order,'Order Date') || '',
                    status:orderField(order,'Order State') || ''
                };
            });
            const result = paAllocationBuildPlanData(records, capturesById);
            const plans = Number.isSafeInteger(limit) && limit > 0 ? result.plans.slice(0,limit) : result.plans;
            if (!plans.length) {
                const preview = result.issues.slice(0,8).map(item => 'Order ' + item.id + ': ' + item.reason).join('\n');
                throw new Error('No order passed the safe allocation checks. Fresh details captured for ' + captured + ' / ' + eligible.length + ' orders.\n' + preview);
            }
            const testLabel = Number.isSafeInteger(limit) && limit > 0 ? 'TEST MODE: only the first fully covered allocation order will be processed.\n\n' : '';
            const issueText = result.issues.length ? '\n\nSkipped from this queue: ' + result.issues.length + ' order(s). First issues:\n' + result.issues.slice(0,5).map(item => '• ' + item.id + ': ' + item.reason).join('\n') : '';
            const planText = plans.slice(0,8).map(item => 'Order ' + item.id + ' · ' + item.repName + ' · ' + item.skuName + ' · ' + item.units + ' units').join('\n');
            if (!window.confirm('USE REP STOCK ALLOCATION FOR FULFILLMENT?\n\n' + testLabel +
                plans.length + ' order(s) passed the allocation checks.\n\n' + planText +
                (plans.length > 8 ? '\n…and ' + (plans.length-8) + ' more.' : '') +
                (locallyCompletedSkipped ? '\n\n' + locallyCompletedSkipped + ' stale Accepted/Partial order record(s) were excluded because the dashboard already has a positive completion record.' : '') +
                issueText +
                '\n\nThis is a separate allocation workflow. Normal V8.3 fulfillment is not changed. Each invoice will be set to its planned SKU and target quantity, all other product rows will be removed only after the target is verified, and the queue advances only after a fresh Bizom success response.')) return;

            const recheckV83 = paV83Load();
            const recheckCustom = paCustomLoadQueue();
            const recheckAllocation = paAllocationLoadQueue();
            if (recheckV83.running || recheckV83.submissionPending || recheckCustom && (recheckCustom.status === 'RUNNING' || recheckCustom.submissionPending) || recheckAllocation && (recheckAllocation.status === 'RUNNING' || recheckAllocation.submissionPending)) {
                throw new Error('Another fulfillment workflow became active during allocation planning. No allocation queue was saved.');
            }
            const queue = {
                version:1, engine:'REP_STOCK_ALLOCATION_V1', queueId:makeId('ALLOCQ'),
                status:'RUNNING', stage:'READY', plans, ids:plans.map(item=>item.id),
                index:0, currentId:plans[0].id, completedIds:[], submissionPending:null,
                skippedOrders:[...result.issues,...(locallyCompletedSkipped?[{id:'LOCAL-COMPLETION-LEDGER',reason:locallyCompletedSkipped+' stale Accepted/Partial record(s) were skipped because the dashboard already has positive completion records.'}]:[])],
                locallyCompletedSkipped, dateRange:{start,end},
                freshCaptureCount:captured, eligibleCount:eligible.length,
                createdAt:new Date().toISOString(), updatedAt:new Date().toISOString()
            };
            paAllocationSaveQueue(queue);
            paAllocationStatus('Allocation queue saved: ' + plans.length + ' order(s). Opening the first invoice…');
            render();
            const first = new URL(plans[0].href, location.origin);
            if (first.origin !== location.origin || !/^\/orders\/editfromindex\/\d+/.test(first.pathname)) throw new Error('First allocation order route failed same-origin validation.');
            location.href = first.href;
        } catch (error) {
            paAllocationStatus('Allocation fulfillment was not started: ' + (error.message || String(error)));
            paV83ScanPage('Allocation queue planning stopped: ' + (error.message || String(error)));
        } finally {
            orderActionBusy = false;
            render();
        }
    }

    function stopAllocationFulfilmentQueue() {
        const q = paAllocationLoadQueue();
        if (!q || q.status !== 'RUNNING') { paAllocationStatus('No allocation queue is currently running.'); render(); return; }
        q.status = 'PAUSED';
        q.stage = q.submissionPending ? 'SUBMISSION_UNKNOWN' : 'STOPPED';
        q.pauseReason = q.submissionPending ? 'Stopped while a submission result is unresolved. Verify this order directly in Bizom.' : 'Stopped by user.';
        paAllocationSaveQueue(q);
        paAllocationStatus(q.pauseReason);
        render();
    }
    function clearVerifiedAllocationSubmissionLock() {
        const q = paAllocationLoadQueue();
        if (!q || !q.submissionPending) { paAllocationStatus('No unresolved allocation submission lock exists.'); render(); return; }
        if (q.status === 'RUNNING') { paAllocationStatus('Wait for the active allocation attempt to pause before resolving its lock.'); render(); return; }
        const orderId = String(q.submissionPending.orderId || '');
        if (!window.confirm('CLEAR ALLOCATION SUBMISSION LOCK FOR ORDER ' + orderId + '?\n\nOnly continue after opening this exact order in Bizom and confirming that it was NOT fulfilled. If it was fulfilled, do not clear the lock. This action does not submit or resume anything.')) return;
        q.submissionPending = null;
        q.status = 'PAUSED';
        q.stage = 'MANUALLY_VERIFIED_UNLOCKED';
        q.pauseReason = 'Submission lock manually cleared after direct Bizom verification. Queue was not resumed.';
        q.manualUnlockAt = new Date().toISOString();
        paAllocationSaveQueue(q);
        paAllocationStatus(q.pauseReason);
        render();
    }

    function paAllocationAssertActive(orderId, allowedStages) {
        const q = paAllocationLoadQueue();
        if (!q || q.engine !== 'REP_STOCK_ALLOCATION_V1' || q.status !== 'RUNNING' || String(q.currentId) !== String(orderId)) {
            throw new Error('Allocation queue is no longer active for order ' + orderId + '. No further invoice action will be taken.');
        }
        const route = String(location.pathname || '').match(/^\/orders\/editfromindex\/(\d+)/);
        if (!route || String(route[1]) !== String(orderId)) throw new Error('The current Bizom invoice page does not match allocation order ' + orderId + '.');
        if (q.submissionPending) throw new Error('An allocation submission lock is active. A second Submit action is blocked.');
        if (allowedStages && !allowedStages.includes(q.stage)) throw new Error('Allocation queue stage changed to ' + String(q.stage) + '. Stopping safely.');
        return q;
    }

    function paAllocationVisible(el) {
        return !!(el && el.isConnected && (el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden');
    }
    function paAllocationSetInputValue(element, value) {
        if (!element) throw new Error('A required invoice quantity input is missing.');
        const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto,'value')?.set;
        if (setter) setter.call(element,String(value)); else element.value = String(value);
        element.dispatchEvent(new Event('input',{bubbles:true}));
        element.dispatchEvent(new Event('change',{bubbles:true}));
    }
    function paAllocationGetRows(plan) {
        const table = document.querySelector('#paymenttable');
        if (!table) throw new Error('Bizom Order Summary table (#paymenttable) did not load.');
        const headers = [...table.querySelectorAll('thead th')].map(cell=>paAllocationNormalize(cell.textContent));
        const priceIndex = headers.findIndex(value => ['price','discounted price','unit price'].includes(value));
        return [...table.querySelectorAll('tbody tr')].filter(tr =>
            tr.querySelector('input[id^="ordquantitycases"],input[id^="ordquantityunits"],input[name*="[cases]"],input[name*="[units]"]')
        ).map(tr => {
            const unitInput = tr.querySelector('input[id^="ordquantityunits"],input[name*="[units]"]');
            const caseInput = tr.querySelector('input[id^="ordquantitycases"],input[name*="[cases]"]');
            const idxMatch = String(unitInput?.id || caseInput?.id || unitInput?.name || caseInput?.name || '').match(/(?:ordquantity(?:cases|units)|Orderdetail\]\[)(\d+)/i);
            // V8.3 reads Bizom's row data-index directly; prefer the same stable
            // row identifier and use input-ID parsing only as a fallback.
            const rowIndex = String(tr.getAttribute('data-index') || '').trim();
            const idx = /^\d+$/.test(rowIndex) ? rowIndex : (idxMatch ? idxMatch[1] : '');
            const skuCandidates = [];
            if (idx) skuCandidates.push(document.getElementById('ordskuid' + idx));
            skuCandidates.push(...tr.querySelectorAll('input[name*="[skunit_id]"],input[name*="[sku_id]"],input[id^="ordskuid"],input[id*="skunit"]'));
            const skuId = skuCandidates.filter(Boolean).map(el=>String(el.value || el.getAttribute('value') || '').trim()).find(Boolean) || '';
            const cells = [...(tr.cells || [])];
            const parseMoney = value => {
                const n = Number(String(value == null ? '' : value).replace(/[₦,\s]/g,'').replace(/[^0-9.\-]/g,''));
                return Number.isFinite(n) && n > 0 ? n : 0;
            };
            const priceInput = tr.querySelector('[data-price],input[name*="[price]"]');
            const price = (priceIndex >= 0 ? parseMoney(cells[priceIndex]?.textContent) : 0) ||
                parseMoney(priceInput?.getAttribute('data-price')) || parseMoney(priceInput?.value);
            const upcInput = tr.querySelector('input[name*="[unitspercase]"],input[id*="unitspercase"]');
            const upc = Number(upcInput?.value || plan.unitsPerCase);
            const availableCasesNode = idx ? (tr.querySelector('#avaiCases' + idx) || document.getElementById('avaiCases' + idx)) : null;
            const availableUnitsNode = idx ? (tr.querySelector('#avaiUnits0' + idx) || document.getElementById('avaiUnits0' + idx)) : null;
            const parseStock = value => {
                const cleaned = String(value == null ? '' : value).replace(/,/g,'').trim();
                if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
                const number = Number(cleaned);
                return Number.isFinite(number) && number >= 0 ? number : null;
            };
            const availableCases = parseStock(availableCasesNode?.textContent);
            const availableUnits = parseStock(availableUnitsNode?.textContent);
            const availableTotalUnits = availableCases !== null && availableUnits !== null && Number.isSafeInteger(upc) && upc > 0
                ? Math.floor(availableCases * upc + availableUnits) : null;
            return {tr,skuId,unitInput,caseInput,price,upc,availableCases,availableUnits,availableTotalUnits,cells};
        });
    }
    function paAllocationFindRemoveControl(row) {
        // Reuse the exact row-removal control proven by the embedded V8.3
        // fulfillment engine before attempting a conservative semantic fallback.
        const v83Control = paV83RemoveButton(row);
        if (v83Control) return v83Control;
        const selectors = 'button,a,input[type="button"],input[type="submit"],[role="button"],[onclick],span[title="Remove"],span[title="Delete"],[data-original-title="Remove"],[data-original-title="Delete"]';
        const all = [...row.querySelectorAll(selectors)].filter(paAllocationVisible);
        const semantic = all.filter(el => {
            const text = [el.innerText,el.value,el.getAttribute('aria-label'),el.title,el.getAttribute('data-original-title'),el.className,el.getAttribute('onclick')].join(' ');
            return /\b(remove|delete)\b|fa-trash|icon-trash|glyphicon-remove|btn-danger/i.test(text);
        });
        return semantic.length === 1 ? semantic[0] : null;
    }
    function paAllocationLeafSuggestions() {
        const selector = '.ui-menu-item,.dropdown-menu li,.dropdown-menu a,.select2-results__option,[role="option"],.autocomplete-suggestion,li a';
        const all = [...document.querySelectorAll(selector)].filter(paAllocationVisible);
        return all.filter(el => !all.some(other => other !== el && el.contains(other) && paAllocationVisible(other)));
    }
    function paAllocationFindSearch(beforeInputs) {
        const all = [...document.querySelectorAll('input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"])')]
            .filter(el => paAllocationVisible(el) && !el.closest('#pa-bizom-control-centre') && !/ordquantity|roundedamount/i.test((el.id || '') + ' ' + (el.name || '')));
        const labelled = all.filter(el => /add four characters|search product|product name|sku/i.test([
            el.placeholder,el.getAttribute('aria-label'),el.title,el.getAttribute('data-placeholder'),el.parentElement?.innerText
        ].filter(Boolean).join(' ')));
        if (labelled.length === 1) return labelled[0];
        if (labelled.length > 1) throw new Error('More than one product-search input is visible after Add More. Search selection is ambiguous.');
        const fresh = all.filter(el => !beforeInputs.has(el) || beforeInputs.get(el) === false);
        if (fresh.length === 1) return fresh[0];
        if (fresh.length > 1) throw new Error('Add More exposed multiple new/previously-hidden search inputs. No product suggestion was selected.');
        return null;
    }
    async function paAllocationAddProduct(plan) {
        const add = document.querySelector('#addmore');
        if (!add || !paAllocationVisible(add)) throw new Error('Bizom Add More control (#addmore) was not found or is not visible.');
        const beforeInputs = new Map([...document.querySelectorAll('input')].map(el => [el,paAllocationVisible(el)]));
        paAllocationAssertActive(plan.id,['READY','EDITING']);
        paV83ClickElement(add);
        let search = null;
        for (let i=0; i<100 && !search; i++) {
            await paV83Sleep(200);
            search = paAllocationFindSearch(beforeInputs);
        }
        if (!search) throw new Error('Bizom Add More opened but no unambiguous product-search input appeared. No existing product was removed.');
        const skuCode = String(plan.skuCode || '').trim();
        const productName = String(plan.skuName || '').trim();
        // Bizom's Add More autocomplete is primarily name-search driven. Use
        // the first four product-name characters as the original working helper
        // did; fall back to the SKU code only when the name is too short.
        const searchTerm = productName.length >= 4 ? productName.slice(0,4) : skuCode;
        if (searchTerm.length < 4) throw new Error('The mapped SKU has no usable four-character search term.');
        paAllocationSetInputValue(search,searchTerm);
        search.focus();
        search.dispatchEvent(new KeyboardEvent('keyup',{key:searchTerm.slice(-1),bubbles:true}));
        let matches = [];
        for (let i=0; i<125; i++) {
            const options = paAllocationLeafSuggestions();
            const codeNorm = paAllocationNormalize(skuCode);
            const nameNorm = paAllocationNormalize(productName);
            const codeMatches = codeNorm ? options.filter(el => {
                const text = paAllocationNormalize(el.innerText || el.textContent);
                return text === codeNorm || text.startsWith(codeNorm + ' ') || text.includes(' ' + codeNorm + ' ') || text.endsWith(' ' + codeNorm);
            }) : [];
            const nameMatches = options.filter(el => {
                const text = paAllocationNormalize(el.innerText || el.textContent).replace(/^\d+\s+/, '');
                return nameNorm && (text === nameNorm || text.endsWith(' ' + nameNorm) || text.includes(' ' + nameNorm + ' '));
            });
            matches = codeMatches.length ? codeMatches : nameMatches;
            if (matches.length) break;
            await paV83Sleep(200);
        }
        if (matches.length !== 1) throw new Error(matches.length ? 'Bizom returned multiple matching SKU suggestions. No option was selected.' : 'Bizom did not return an exact SKU/name match after waiting up to 25 seconds. No existing product was removed.');
        paAllocationAssertActive(plan.id,['READY','EDITING']);
        matches[0].scrollIntoView({block:'center',inline:'nearest'});
        await paV83Sleep(200);
        paV83ClickElement(matches[0]);
        const deadline = Date.now() + 60000;
        let row = null;
        while (Date.now() < deadline) {
            const rows = paAllocationGetRows(plan);
            const found = rows.filter(item => item.skuId === String(plan.bizomSkuId));
            if (found.length > 1) throw new Error('The selected SKU was added more than once. No other line was removed.');
            if (found.length === 1 && found[0].price > 0) { row = found[0]; break; }
            await paV83Sleep(400);
        }
        if (!row) throw new Error('The selected suggestion did not create a verified Bizom order row for SKU ' + plan.bizomSkuId + '. No original line was removed.');
        return row;
    }
    async function paAllocationUpdateTotal(orderId, plan) {
        const update = document.querySelector('#updatetotal') || paV83FindButton('Update Total',false);
        if (!update || !paAllocationVisible(update) || update.disabled) throw new Error('Bizom Update Total control is unavailable. Submission cancelled.');
        paAllocationAssertActive(orderId,['READY','EDITING']);
        paV83ClickElement(update);
        const deadline = Date.now() + 25000;
        let previous = NaN, stable = 0, total = 0;
        while (Date.now() < deadline) {
            const field = document.querySelector('#roundedamount');
            total = Number(String(field ? (field.value || field.textContent || '') : '').replace(/[^0-9.\-]/g,''));
            if (total > 0 && Number.isFinite(previous) && Math.abs(total - previous) < 0.01) stable++;
            else stable = total > 0 ? 1 : 0;
            previous = total;
            if (stable >= 4) break;
            await paV83Sleep(350);
        }
        if (!(total > 0) || stable < 4) throw new Error('Bizom total did not stabilize after Update Total. Submission cancelled.');
        if (total < CONTROL_VALUE_MIN || total > CONTROL_VALUE_MAX) throw new Error('Updated invoice total ₦' + total.toLocaleString('en-NG') + ' is outside the ₦15,000–₦17,500 value band. Submission cancelled.');
        let submit = document.querySelector('#OrderSubmit');
        for (let i=0; i<80 && (!submit || !paAllocationVisible(submit) || submit.disabled); i++) {
            await paV83Sleep(250);
            submit = document.querySelector('#OrderSubmit');
        }
        if (!submit || !paAllocationVisible(submit) || submit.disabled) throw new Error('Bizom Submit control did not become visible and enabled. No submission was made.');
        return {total,submit};
    }

    async function paAllocationProcessCurrentOrderCore() {
        if (!featureIsEnabled('allocation')) { const stopped=paAllocationLoadQueue(); if(stopped&&stopped.status==='RUNNING'){stopped.status='PAUSED';stopped.stage='FEATURE_DISABLED';stopped.pauseReason='Allocation or Rep Stock was deactivated in Settings. No invoice action was taken.';paAllocationSaveQueue(stopped);} allocationUiNotice='Allocation is deactivated or Rep Stock is disabled in Settings.';render();return; }
        if (paAllocationMainBusy) return;
        const route = String(location.pathname || '').match(/^\/orders\/editfromindex\/(\d+)/);
        if (!route || new URLSearchParams(location.search).get('pa_allocation') !== '1') return;
        const orderId = String(route[1]);
        let q = paAllocationLoadQueue();
        if (!q || q.engine !== 'REP_STOCK_ALLOCATION_V1' || q.status !== 'RUNNING') return;
        if (String(q.currentId) !== orderId) {
            q.status = 'PAUSED'; q.stage = 'ORDER_MISMATCH'; q.pauseReason = 'The open invoice does not match the saved allocation queue order.';
            paAllocationSaveQueue(q); paAllocationStatus(q.pauseReason); render(); return;
        }
        if (q.submissionPending || q.stage === 'SUBMITTING' || q.stage === 'SUBMISSION_UNKNOWN') {
            q.status = 'PAUSED'; q.stage = 'SUBMISSION_UNKNOWN';
            q.pauseReason = 'This order already has a saved submission attempt. It will not be submitted again automatically. Verify it directly in Bizom.';
            paAllocationSaveQueue(q); paAllocationStatus(q.pauseReason); render(); return;
        }
        const plan = (q.plans || []).find(item => String(item.id) === orderId);
        if (!plan) {
            q.status = 'PAUSED'; q.stage = 'PLAN_MISSING'; q.pauseReason = 'No saved allocation plan exists for the current order.';
            paAllocationSaveQueue(q); paAllocationStatus(q.pauseReason); render(); return;
        }
        paAllocationMainBusy = true;
        active = 'fulfilment';
        render();
        try {
            paAllocationStatus('Allocation order ' + orderId + ': waiting for Bizom invoice controls…');
            const ready = await paV83WaitFor(() => document.querySelector('#paymenttable') && document.querySelector('#addmore') && document.querySelector('#OrderSubmit'),60000,300);
            if (!ready) throw new Error('Bizom invoice editor did not finish loading within 60 seconds. No invoice action was taken.');
            q = paAllocationAssertActive(orderId,['READY','EDITING']);
            q.stage = 'EDITING'; paAllocationSaveQueue(q);

            // Revalidate the locally recorded stock before touching this invoice.
            const available = Math.max(0,repBalance(plan.repId,plan.skuId) - paAllocationCompletedUnits(plan.repId,plan.skuId));
            if (available < Number(plan.units)) throw new Error('Rep Stock changed after planning: allocation needs ' + plan.units + ' units, but only ' + available + ' remain. No invoice rows were changed.');

            let rows = paAllocationGetRows(plan);
            let targetRows = rows.filter(row => row.skuId === String(plan.bizomSkuId));
            if (targetRows.length > 1) throw new Error('The allocated SKU already appears more than once on the invoice. Cannot safely choose one row.');
            let targetRow = targetRows[0] || null;
            if (!targetRow) {
                paAllocationStatus('Order ' + orderId + ': allocated SKU is missing. Opening Bizom Add More and searching for ' + plan.skuName + '…');
                targetRow = await paAllocationAddProduct(plan);
            }
            paAllocationAssertActive(orderId,['EDITING']);
            rows = paAllocationGetRows(plan);
            targetRows = rows.filter(row => row.skuId === String(plan.bizomSkuId));
            if (targetRows.length !== 1) throw new Error('The invoice must contain exactly one verified allocated SKU row before changes. Found ' + targetRows.length + '.');
            targetRow = targetRows[0];
            if (!(targetRow.price > 0)) throw new Error('Bizom did not expose a valid live unit price for the allocated SKU.');
            if (targetRow.upc !== Number(plan.unitsPerCase)) throw new Error('Live Bizom units-per-case (' + targetRow.upc + ') differs from the planned value (' + plan.unitsPerCase + ').');
            // The Rep Stock ledger is the allocation source of truth. Bizom's
            // order-editor availability fields may represent warehouse stock,
            // not stock already issued to a representative, so they are logged
            // for diagnosis but never used to veto a valid Rep Stock allocation.
            // Bizom remains the final authority: any explicit backend rejection
            // pauses the queue and retains the submission lock for manual review.
            if (Number.isFinite(targetRow.availableCases) && Number.isFinite(targetRow.availableUnits)) {
                paV83Log('ALLOCATION STOCK OBSERVATION - ' + plan.skuName + ' | Rep Stock ledger available: ' + available + ' units; target: ' + plan.units + ' | Bizom invoice editor shows ' + targetRow.availableCases + ' cases + ' + targetRow.availableUnits + ' loose units. Informational only; not used to override the representative ledger.');
            } else {
                paV83Log('ALLOCATION STOCK OBSERVATION - Bizom invoice editor availability fields were not readable for ' + plan.skuName + '. Rep Stock ledger check passed; Bizom submission result will determine server acceptance.');
            }
            const liveValue = Number(plan.units) * targetRow.price;
            if (liveValue < CONTROL_VALUE_MIN - 0.01 || liveValue > CONTROL_VALUE_MAX + 0.01) throw new Error('The live SKU price changed. ' + plan.units + ' units now produce ₦' + liveValue.toLocaleString('en-NG') + ', outside the permitted value band. No original invoice rows were removed.');
            if (!targetRow.caseInput || !targetRow.unitInput) throw new Error('The allocated product row is missing its case/unit quantity inputs.');

            // Destructive changes are preceded by a complete row/SKU/remove-control preflight.
            const otherRows = rows.filter(row => row.skuId !== String(plan.bizomSkuId));
            for (const row of otherRows) {
                if (!row.skuId) throw new Error('An existing invoice row has no verifiable Bizom SKU ID. Nothing was removed.');
                if (!paAllocationFindRemoveControl(row.tr)) throw new Error('A unique Remove control could not be verified for an existing invoice row. Nothing was removed.');
            }

            const cases = Math.floor(Number(plan.units) / Number(plan.unitsPerCase));
            const loose = Number(plan.units) % Number(plan.unitsPerCase);
            paAllocationAssertActive(orderId,['EDITING']);
            paAllocationSetInputValue(targetRow.caseInput,cases);
            // Re-read the DOM after the first input event. Some Bizom layouts
            // replace the row node during case/unit recalculation.
            let liveTargetRows = paAllocationGetRows(plan).filter(row => row.skuId === String(plan.bizomSkuId));
            if (liveTargetRows.length !== 1 || !liveTargetRows[0].unitInput) throw new Error('The allocated SKU row changed after setting cases. The unit field could not be safely reacquired.');
            paAllocationSetInputValue(liveTargetRows[0].unitInput,loose);
            let verifyRows = paAllocationGetRows(plan).filter(row => row.skuId === String(plan.bizomSkuId));
            if (verifyRows.length !== 1) throw new Error('Allocated SKU row changed unexpectedly after setting quantity.');
            let actualQuantity = Number(verifyRows[0].caseInput.value || 0) * Number(plan.unitsPerCase) + Number(verifyRows[0].unitInput.value || 0);
            if (actualQuantity !== Number(plan.units)) throw new Error('Bizom did not retain the target quantity. Expected ' + plan.units + ', read ' + actualQuantity + '.');

            for (let removeIndex=0; removeIndex<otherRows.length; removeIndex++) {
                paAllocationAssertActive(orderId,['EDITING']);
                const liveRows = paAllocationGetRows(plan);
                const live = liveRows.find(row => row.skuId !== String(plan.bizomSkuId));
                if (!live) break;
                if (!live.skuId) throw new Error('An invoice row became unidentifiable during replacement. Stopped safely.');
                const button = paAllocationFindRemoveControl(live.tr);
                if (!button) throw new Error('A previously verified Remove control disappeared. Stopped safely.');
                const beforeCount = liveRows.length;
                const beforeSkuCount = liveRows.filter(row=>row.skuId===live.skuId).length;
                paV83ClickElement(button);
                const gone = await paV83WaitFor(() => {
                    const currentRows = paAllocationGetRows(plan);
                    return currentRows.length === beforeCount-1 && currentRows.filter(row=>row.skuId===live.skuId).length === beforeSkuCount-1;
                },15000,250);
                if (!gone) {
                    // Close only an explicit removal confirmation dialog, then verify row state.
                    const modal = paV83ModalCandidates().find(item => /remove|delete/i.test(String(item.innerText || item.textContent || '')));
                    if (modal) {
                        const actions = [...modal.querySelectorAll('button,[role="button"],.btn,input[type="button"],input[type="submit"]')].filter(paV83Visible)
                            .filter(el => /^(ok|yes|confirm|remove|delete)$/i.test(paV83ElementText(el)));
                        if (actions.length === 1) paV83ClickElement(actions[0]);
                    }
                }
                const removed = await paV83WaitFor(() => {
                    const currentRows = paAllocationGetRows(plan);
                    return currentRows.length === beforeCount-1 && currentRows.filter(row=>row.skuId===live.skuId).length === beforeSkuCount-1;
                },10000,250);
                if (!removed) throw new Error('Bizom did not verify removal of invoice row SKU '+live.skuId+'. Submission cancelled.');
            }
            rows = paAllocationGetRows(plan);
            if (rows.length !== 1 || rows[0].skuId !== String(plan.bizomSkuId)) throw new Error('Replace verification failed: the invoice does not contain only the allocated SKU.');
            actualQuantity = Number(rows[0].caseInput?.value || 0) * Number(plan.unitsPerCase) + Number(rows[0].unitInput?.value || 0);
            if (actualQuantity !== Number(plan.units)) throw new Error('Final invoice quantity does not match the planned allocation.');

            paAllocationStatus('Order ' + orderId + ': allocated SKU and quantity verified. Updating invoice total…');
            const payment = await paAllocationUpdateTotal(orderId,plan);
            paAllocationAssertActive(orderId,['EDITING']);
            const finalRows = paAllocationGetRows(plan);
            if (finalRows.length !== 1 || finalRows[0].skuId !== String(plan.bizomSkuId)) throw new Error('Post-total verification failed: only the allocated SKU should remain.');
            const finalUnits = Number(finalRows[0].caseInput?.value || 0) * Number(plan.unitsPerCase) + Number(finalRows[0].unitInput?.value || 0);
            if (finalUnits !== Number(plan.units)) throw new Error('Post-total verification found a different allocated quantity.');
            // Do not apply the original V8.3 warehouse-stock correction to an
            // allocation invoice. The Rep Stock ledger was revalidated above;
            // Bizom's result handler below decides whether the server accepted it.

            const baseline = paV83CaptureResultBaseline();
            q = paAllocationAssertActive(orderId,['EDITING']);
            q.stage = 'SUBMITTING';
            q.submissionPending = {orderId,startedAt:new Date().toISOString(),method:'REP_STOCK_ALLOCATION_CONFIRMED_SUBMIT'};
            paAllocationSaveQueue(q);
            paAllocationStatus('Order ' + orderId + ': submitting ' + plan.units + ' units of ' + plan.skuName + '. Waiting for Bizom confirmation…');
            const responsePromise = paV83WaitForResult(60000,baseline);
            try { paV83ClickElement(payment.submit); }
            catch (error) { paV83CancelResultWait(); await responsePromise; throw error; }
            const outcome = await responsePromise;
            if (outcome.kind !== 'success') {
                const latest = paAllocationLoadQueue() || q;
                latest.status = 'PAUSED';
                latest.stage = outcome.kind === 'unknown' ? 'SUBMISSION_UNKNOWN' : 'REVIEW_REQUIRED';
                latest.pauseReason = 'Bizom did not return a positive fulfillment confirmation: ' + outcome.message + ' Verify this exact order in Bizom before clearing the lock or retrying.';
                // Keep the lock for every non-success result until manual verification.
                latest.submissionPending = latest.submissionPending || {orderId,startedAt:new Date().toISOString(),method:'REP_STOCK_ALLOCATION_CONFIRMED_SUBMIT'};
                paAllocationSaveQueue(latest);
                await paV83CloseResponseModal(outcome);
                paAllocationStatus(latest.pauseReason);
                return;
            }
            await paV83CloseResponseModal(outcome);
            await paAllocationRecordSuccessAndAdvance(orderId,plan,payment.total,outcome);
        } catch (error) {
            const latest = paAllocationLoadQueue();
            if (latest && latest.status === 'RUNNING') {
                latest.status = 'PAUSED';
                latest.stage = latest.submissionPending ? 'SUBMISSION_UNKNOWN' : 'REVIEW_REQUIRED';
                latest.pauseReason = error.message || String(error);
                paAllocationSaveQueue(latest);
            }
            paAllocationStatus('ALLOCATION STOPPED SAFELY: ' + (error.message || String(error)));
            paV83ScanPage('Allocation processing stopped for order ' + orderId + ': ' + (error.message || String(error)));
        } finally {
            paAllocationMainBusy = false;
            render();
        }
    }
    async function paAllocationRecordSuccessAndAdvance(orderId,plan,total,outcome) {
        let q = paAllocationLoadQueue();
        if (!q || q.engine !== 'REP_STOCK_ALLOCATION_V1' || String(q.currentId) !== String(orderId) || !q.submissionPending || String(q.submissionPending.orderId) !== String(orderId)) {
            throw new Error('Allocation queue ownership changed after Bizom confirmation. The order result is positive, but queue progression is stopped for review.');
        }
        fulfilmentControl.completedOrders = fulfilmentControl.completedOrders || {};
        fulfilmentControl.completedOrders[String(orderId)] = {
            orderId:String(orderId),repId:String(plan.repId),repName:plan.repName,completedAt:new Date().toISOString(),
            confirmation:'BIZOM_POSITIVE_FULFILLMENT_RESPONSE',confirmationMessage:outcome.message,
            lines:[{skuId:String(plan.skuId),skuBizomId:String(plan.bizomSkuId),name:plan.skuName,units:Number(plan.units)}],
            total:Number(total),engine:'REP_STOCK_ALLOCATION_V1'
        };
        const localOrder = orderSnapshots.find(item => String(item.id) === String(orderId));
        if (localOrder) {
            localOrder.fields = localOrder.fields || {};
            const key = Object.keys(localOrder.fields).find(name => name.toLowerCase() === 'order state') || 'Order State';
            localOrder.fields[key] = 'Fulfilled';
        }
        persist();
        let persistedCompletion = false;
        try {
            const storeCheck = JSON.parse(localStorage.getItem(STORE) || '{}');
            persistedCompletion = !!(storeCheck.fulfilmentControl && storeCheck.fulfilmentControl.completedOrders && storeCheck.fulfilmentControl.completedOrders[String(orderId)]);
        } catch (_) {}
        if (!persistedCompletion) throw new Error('Bizom confirmed fulfillment, but the local completion ledger did not pass its storage read-back check. The allocation submission lock is retained; do not retry this order.');
        paRecordConfirmedOrder(orderId,'REP_STOCK_ALLOCATION',{repId:String(plan.repId),skuId:String(plan.skuId),units:Number(plan.units),message:outcome.message});
        q = paAllocationLoadQueue() || q;
        q.completedIds = Array.isArray(q.completedIds) ? q.completedIds : [];
        if (!q.completedIds.includes(String(orderId))) q.completedIds.push(String(orderId));
        q.submissionPending = null;
        q.index = Math.max(0,Number(q.index) || 0) + 1;
        if (q.status !== 'RUNNING') {
            q.stage = 'STOPPED_AFTER_CONFIRMED_ORDER';
            q.currentId = String(orderId);
            q.pauseReason = 'Bizom confirmed this order, but the user stopped the queue. No next order was opened.';
            paAllocationSaveQueue(q);
            paAllocationStatus(q.pauseReason);
            return;
        }
        if (q.index >= q.plans.length) {
            q.status = 'COMPLETED'; q.stage = 'DONE'; q.currentId = '';
            paAllocationSaveQueue(q);
            paAllocationStatus('ALLOCATION QUEUE COMPLETE: ' + q.completedIds.length + ' order(s) confirmed by Bizom. Returning to Orders.');
            location.replace(new URL('/orders/newindex',location.origin).href);
            return;
        }
        const next = q.plans[q.index];
        q.currentId = String(next.id); q.stage = 'READY';
        paAllocationSaveQueue(q);
        const nextUrl = new URL(next.href,location.origin);
        if (nextUrl.origin !== location.origin || !/^\/orders\/editfromindex\/\d+/.test(nextUrl.pathname) || new URLSearchParams(nextUrl.search).get('pa_allocation') !== '1') {
            q.status = 'PAUSED'; q.stage = 'NEXT_ROUTE_INVALID'; q.pauseReason = 'Next allocation route failed validation. No next invoice was opened.'; paAllocationSaveQueue(q);
            throw new Error(q.pauseReason);
        }
        paAllocationStatus('Order ' + orderId + ' confirmed. Opening allocation order ' + (q.index+1) + ' of ' + q.plans.length + '…');
        location.replace(nextUrl.href);
    }
    async function paAllocationProcessCurrentOrder() {
        if (paAllocationMainBusy) return;
        await paAllocationProcessCurrentOrderCore();
    }

    function renderFulfilmentCentre() {
        const meta=orderScanMeta;
        const ids=new Set(meta&&Array.isArray(meta.orderIds)?meta.orderIds.map(String):[]);
        const scoped=meta&&meta.complete?orderSnapshots.filter(order=>ids.has(String(order.id))):[];
        const accepted=scoped.filter(order=>['Accepted','Partially Fulfilled'].includes(normalizeOrderStatus(orderField(order,'Order State')))).length;
        const fulfilled=scoped.filter(order=>normalizeOrderStatus(orderField(order,'Order State'))==='Fulfilled').length;
        const v83=paV83Load();
        v83.exclusionEditLock=paV83GetExclusionEditLock()||v83.exclusionEditLock||null;
        const custom=paCustomLoadQueue();
        const v83Summary=v83.running?'RUNNING · '+(v83.idx+1)+' / '+(v83.queue||[]).length+' · Order '+(v83.currentId||'—'):
            v83.phase==='finished'?'FINISHED · '+(v83.done||0)+' confirmed':v83.submissionPending?'MANUAL CHECK · '+v83.submissionPending.orderId:(v83.phase==='manual_check'?'PAUSED · '+(v83.error||'Review required'):'IDLE');
        const customPosition=custom&&custom.currentId?Number(custom.index||0)+1:Number(custom&&custom.index||0);
        const customSummary=custom?(custom.status+' · '+customPosition+' / '+(custom.ids||[]).length+' · '+(custom.currentId||'—')):'IDLE';
        const allocation=paAllocationLoadQueue();
        const allocationPosition=allocation&&allocation.currentId?Number(allocation.index||0)+1:Number(allocation&&allocation.index||0);
        const allocationSummary=allocation?(allocation.status+' · '+allocationPosition+' / '+(allocation.plans||[]).length+' · '+(allocation.currentId||'—')):'IDLE';
        return `<h3>Fulfilment Centre</h3>
          <span class="pa-status">BUILD 0.4.50.0 · V8.3 ENGINE ISOLATED FROM REP STOCK</span>
          <div class="pa-card"><b>Order scope and fresh scan</b>
            ${meta&&meta.complete?`<div class="pa-good">Latest scan verified: ${escapeHTML(meta.uniqueCount)} unique orders across ${escapeHTML(meta.pageCount)} pages.</div><div class="pa-small">${escapeHTML(meta.dateRange.start)} → ${escapeHTML(meta.dateRange.end)} · ${escapeHTML(meta.timestamp)}</div>`:'<div class="pa-warn">Run a complete all-pages order scan before starting either fulfillment mode.</div>'}
            <div class="pa-grid" style="margin-top:8px"><div><span class="pa-label">Accepted / partial</span><div class="pa-good">${accepted}</div></div><div><span class="pa-label">Already fulfilled</span><div>${fulfilled}</div></div></div>
            <button class="pa-secondary" id="pa-capture-all-fulfilment" type="button" ${fulfilmentBatchBusy||!meta||!meta.complete?'disabled':''}>${fulfilmentBatchBusy?'Capturing '+escapeHTML(fulfilmentBatchProgress):'SCAN / CAPTURE ALL ACCEPTED ORDERS'}</button>
          </div>
          <div class="pa-card"><b>1. NORMAL FULFILLMENT - V8.3</b>
            <p class="pa-small">Uses the V8.3 order flow and original case/unit stock-correction routine. It does not read Rep Stock, require allocations, calculate allocation quantities, or use the old allocated-product invoice editor.</p>
            <div class="pa-status">${escapeHTML(v83Summary)}</div>
            <div id="pa-v83-status" class="pa-small" style="white-space:pre-wrap;margin-top:7px">${escapeHTML(v83UiNotice||paV83GetLog().slice(-4).join('\n')||'Ready. Start from the Bizom Orders page after reviewing the date range.')}</div>
            <div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:8px"><button class="pa-action" id="pa-v83-start" type="button" ${orderActionBusy||!featureIsEnabled('normalV83')?'disabled':''}>${orderActionBusy?'Preparing queue…':featureIsEnabled('normalV83')?'START ALL':'DEACTIVATED IN SETTINGS'}</button><button class="pa-secondary" id="pa-v83-test-one" type="button" ${orderActionBusy||!featureIsEnabled('normalV83')?'disabled':''}>TEST 1 ORDER</button><button class="pa-secondary" id="pa-v83-stop" type="button" ${!v83.running?'disabled':''}>STOP V8.3</button><button class="pa-secondary" id="pa-v83-clear-lock" type="button" ${!v83.submissionPending||v83.running?'disabled':''}>CLEAR VERIFIED LOCK</button></div>
            <p class="pa-small">If Bizom returns an unclear submission result, the engine pauses and keeps a safety lock. Verify that order before any retry.</p>
          </div>
          <div class="pa-card"><b>2. V8.3 EXCLUSION FULFILLMENT · REMOVE A PRODUCT FROM EVERY ELIGIBLE ORDER</b>
            <p class="pa-small">Uses the independent V8.3 engine. It first checks the read-only order detail page. When the target is present it first clicks Fulfill And Create Invoice to reveal Bizom follow-up actions, then selects Edit And Create Invoice (without clicking Submit), verifies the full invoice fingerprint and removes matching lines; when absent it skips the editor and starts the original V8.3 fulfillment route. Both paths continue through V8.3 stock correction, Update Total, payment-mode and submission checks. It does not use Rep Stock allocation.</p>
            <div class="pa-field"><label for="pa-exclusion-name">Product name (optional)</label><input id="pa-exclusion-name" type="text" value="${escapeHTML(exclusionProductName)}" placeholder="Exact product name as shown on invoice"></div>
            <div class="pa-field"><label for="pa-exclusion-code">SKU code (optional)</label><input id="pa-exclusion-code" type="text" value="${escapeHTML(exclusionSkuCode)}" placeholder="Exact SKU code"></div>
            <div class="pa-field"><label for="pa-exclusion-id">SKU ID (optional)</label><input id="pa-exclusion-id" type="text" value="${escapeHTML(exclusionSkuId)}" placeholder="Bizom SKU ID"></div>
            <div class="pa-small">Enter any one identifier or combine them. When multiple fields are supplied, every populated identifier must match the same invoice line. Product name matching is normalized but exact; SKU code matching ignores case/spacing but preserves punctuation; SKU ID is exact. No loose partial-name matching. Every matching duplicate line is removed. If no target line is present, the invoice is unchanged before normal V8.3 checks. If removing it would leave no products, the order is held.</div>
            <div class="pa-status" style="margin-top:8px">${escapeHTML(v83.engine==='V8.3_EXCLUSION'?(v83.running?'RUNNING':' '+String(v83.phase||'IDLE')):'IDLE')+' · '+escapeHTML(v83.currentId||'—')+' · '+escapeHTML((v83.queue||[]).length||0)+' order(s)'+(v83.exclusionStats?' · '+Number(v83.exclusionStats.ordersWithTarget||0)+' found / '+Number(v83.exclusionStats.ordersWithoutTarget||0)+' absent':'')}</div>
            <div id="pa-exclusion-status" class="pa-small" style="margin-top:6px">${escapeHTML(exclusionUiNotice || (v83.engine==='V8.3_EXCLUSION' ? (v83.error||'Last exclusion queue status is shown above.') : 'Ready. Enter one or more product identifiers.'))}</div>
            <div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:8px"><button class="pa-action" id="pa-exclusion-start" type="button" ${orderActionBusy||!featureIsEnabled('v83Exclusion')?'disabled':''}>${featureIsEnabled('v83Exclusion')?'START ALL EXCLUSION':'DEACTIVATED IN SETTINGS'}</button><button class="pa-secondary" id="pa-exclusion-test-one" type="button" ${orderActionBusy||!featureIsEnabled('v83Exclusion')?'disabled':''}>TEST 1 ORDER</button><button class="pa-secondary" id="pa-exclusion-stop" type="button" ${!v83.running||v83.engine!=='V8.3_EXCLUSION'?'disabled':''}>STOP EXCLUSION</button><button class="pa-secondary" id="pa-exclusion-clear-lock" type="button" ${!v83.submissionPending||v83.running||v83.engine!=='V8.3_EXCLUSION'?'disabled':''}>CLEAR VERIFIED SUBMISSION LOCK</button><button class="pa-secondary" id="pa-exclusion-clear-edit-lock" type="button" ${!v83.exclusionEditLock||v83.running||v83.submissionPending?'disabled':''}>CLEAR VERIFIED EDIT LOCK</button></div>
            ${v83.exclusionEditLock?`<div class="pa-warn" style="margin-top:7px">INVOICE EDIT LOCK: Order ${escapeHTML(v83.exclusionEditLock.orderId)} · ${escapeHTML(v83.exclusionEditLock.stage||'EDIT_STARTED')}. Other fulfillment methods are blocked until Bizom is checked and this lock is safely resolved.</div>`:''}
            <div class="pa-warn pa-small" style="margin-top:8px">This edits and submits real Bizom invoices. Test one suitable order first. If the target is the only invoice product, or a matching row cannot be verified, the queue pauses without submitting.</div>
          </div>
          <div class="pa-card"><b>3. OPTIONAL CUSTOM SKU FULFILLMENT</b>
            <p class="pa-small">Enter the full product name as the primary Bizom Add More search. SKU code and Bizom SKU ID are optional verification fields that must identify the same product. This workflow is independent of Rep Stock allocation.</p>
            <div class="pa-field"><label for="pa-custom-sku-query">Full product name (required)</label><input id="pa-custom-sku-query" type="text" value="${escapeHTML(customSkuQuery)}" placeholder="Enter the full product name"></div>
            <div class="pa-field"><label for="pa-custom-sku-code">SKU code (optional)</label><input id="pa-custom-sku-code" type="text" value="${escapeHTML(customSkuCode)}" placeholder="Enter exact SKU code to verify the match"></div>
            <div class="pa-field"><label for="pa-custom-sku-id">Bizom SKU ID (optional)</label><input id="pa-custom-sku-id" type="text" value="${escapeHTML(customSkuId)}" placeholder="Enter exact Bizom SKU ID to verify the match"></div>
            <div class="pa-field"><label for="pa-custom-quantity-type">Quantity type</label><select id="pa-custom-quantity-type"><option value="CASES" ${customSkuQuantityType==='CASES'?'selected':''}>Cases</option><option value="UNITS" ${customSkuQuantityType==='UNITS'?'selected':''}>Loose units</option></select></div>
            <div class="pa-field"><label for="pa-custom-units">Quantity amount</label><input id="pa-custom-units" type="number" min="1" max="1000000" step="1" value="${escapeHTML(customSkuUnits)}" placeholder="e.g. 1"></div>
            <div class="pa-field"><label for="pa-custom-mode">Invoice behaviour</label><select id="pa-custom-mode"><option value="ADD_ONLY" ${customSkuMode==='ADD_ONLY'?'selected':''}>Add Only - keep every other product</option><option value="REPLACE" ${customSkuMode==='REPLACE'?'selected':''}>Replace Invoice - remove every other product</option></select></div>
            <div class="pa-small">Choose Cases or Loose Units. After selecting the exact product, the amount is entered directly into that matching Bizom field as soon as the new row inputs appear. The other quantity field is set to zero if needed. The script then waits for product details and verified pack size before stock checks. If the SKU already exists, the selected field is set to your requested final amount, not added on top.</div>
            <div class="pa-status" style="margin-top:8px">${escapeHTML(customSummary)}</div>
            <div id="pa-custom-status" class="pa-small" style="margin-top:6px">${escapeHTML(customSkuUiNotice||custom?.pauseReason||'No custom SKU queue running.')}</div>
            <div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:8px"><button class="pa-action" id="pa-custom-start" type="button" ${orderActionBusy||!featureIsEnabled('customSku')?'disabled':''}>${featureIsEnabled('customSku')?'START ALL CUSTOM':'DEACTIVATED IN SETTINGS'}</button><button class="pa-secondary" id="pa-custom-test-one" type="button" ${orderActionBusy||!featureIsEnabled('customSku')?'disabled':''}>TEST 1 ORDER</button><button class="pa-secondary" id="pa-custom-stop" type="button" ${!custom||custom.status!=='RUNNING'?'disabled':''}>STOP CUSTOM QUEUE</button><button class="pa-secondary" id="pa-custom-clear-lock" type="button" ${!custom||!custom.submissionPending||custom.status==='RUNNING'?'disabled':''}>CLEAR VERIFIED LOCK</button></div>
            <p class="pa-small">Add Only preserves other products. Replace Invoice removes other rows only after the selected SKU and target quantity have been verified. A known failure pauses the queue; an unclear response keeps the submission lock.</p>
          </div>
          <div class="pa-card"><b>4. REP STOCK ALLOCATION - OPTIONAL</b>
            <div class="pa-status">EXPLICITLY STARTED · INDEPENDENT QUEUE</div>
            <p class="pa-small">Normal V8.3 fulfillment never checks this module. Allocation runs only when you press one of the buttons below. It uses fresh order-detail captures, strict representative/SKU mapping, whole-order stock reservations, a fresh Rep Stock ledger recheck and its own submission lock.</p>
            <div class="pa-small">Representatives: ${repStock.reps.length} · Catalogue SKUs: ${repStock.skus.length} · Movements: ${repStock.movements.length}</div>
            <div class="pa-status" style="margin-top:8px">${escapeHTML(allocationSummary)}</div>
            <div id="pa-allocation-status" class="pa-small" style="white-space:pre-wrap;margin-top:7px">${escapeHTML(allocationUiNotice||allocation&&allocation.pauseReason||'Allocation is OFF until you explicitly start it here.')}</div>
            <div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:8px"><button class="pa-action" id="pa-allocation-start" type="button" ${orderActionBusy||!meta||!meta.complete||!featureIsEnabled('allocation')?'disabled':''}>${featureIsEnabled('allocation')?'USE ALLOCATION FOR FULFILLMENT':'ALLOCATION DEACTIVATED'}</button><button class="pa-secondary" id="pa-allocation-test-one" type="button" ${orderActionBusy||!meta||!meta.complete||!featureIsEnabled('allocation')?'disabled':''}>TEST 1 ALLOCATED ORDER</button><button class="pa-secondary" id="pa-allocation-stop" type="button" ${!allocation||allocation.status!=='RUNNING'?'disabled':''}>STOP ALLOCATION</button><button class="pa-secondary" id="pa-allocation-clear-lock" type="button" ${!allocation||!allocation.submissionPending||allocation.status==='RUNNING'?'disabled':''}>CLEAR VERIFIED LOCK</button></div>
            <p class="pa-small">Allocation replaces the invoice with the single mapped SKU at its planned target quantity. It removes other rows only after the target SKU, live price, quantity, Rep Stock balance and removal controls have been verified. Bizom availability fields are logged for diagnosis but are not treated as representative stock; Bizom's submission response remains the final server check. A non-successful or unclear submission pauses with a lock until you check Bizom. For safety, this build currently queues only orders with exactly one verified source product line; multi-line or ambiguous orders are listed as skipped rather than guessed.</p>
          </div>
          ${renderFulfilmentControlRecords()}
          <div class="pa-warn pa-small">Both queue modes submit real Bizom invoices. Test on a small, reviewed batch first. This script cannot verify live Bizom behaviour until you run it in your Bizom session.</div>`;
    }

    function renderOrderManager() {
        const filtered = orderSnapshots.filter(order => {
            const state = orderField(order,'Order State');
            const matchesState = orderStateFilter === 'ALL' ||
                state.toLowerCase().includes(orderStateFilter.toLowerCase());
            const haystack = [
                order.id, ...Object.values(order.fields || {})
            ].join(' ').toLowerCase();
            return matchesState && (!orderSearch || haystack.includes(orderSearch.toLowerCase()));
        });

        const states = ['ALL','Placed','Accepted','Partial Fulfilled','Fulfilled','Rejected'];
        const stateOptions = states.map(state =>
            `<option value="${escapeHTML(state)}" ${orderStateFilter===state?'selected':''}>${escapeHTML(state==='ALL'?'All states':state)}</option>`
        ).join('');

        const cards = filtered.slice(0,100).map(order => {
            const state = orderField(order,'Order State') || 'Unknown';
            const detail = order.detailUrl
                ? `<a href="${escapeHTML(order.detailUrl)}" target="_blank" rel="noopener noreferrer">Open Bizom order ↗</a>`
                : '<span class="pa-small">Detail link not captured</span>';
            return `<div class="pa-card">
              <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
                <b>Order #${escapeHTML(order.id)}</b>
                <span class="pa-status">${escapeHTML(state)}</span>
              </div>
              <div class="pa-grid">
                <div><span class="pa-small">Amount</span><br><b>${escapeHTML(orderField(order,'Amount') || '—')}</b></div>
                <div><span class="pa-small">Order date</span><br>${escapeHTML(orderField(order,'Order Date') || '—')}</div>
                <div><span class="pa-small">Expected delivery</span><br>${escapeHTML(orderField(order,'Expected Delivery Date') || '—')}</div>
                <div><span class="pa-small">Fulfilled date</span><br>${escapeHTML(orderField(order,'Fulfilled Date') || '—')}</div>
              </div>
              <div class="pa-small" style="margin-top:7px">Representative: ${escapeHTML(orderField(order,'User') || '—')}</div>
              <div class="pa-small">Outlet: ${escapeHTML(orderField(order,'OUTLET') || '—')}</div>
              <div style="margin-top:7px">${detail}</div>
              <details style="margin-top:8px">
                <summary>View captured fields</summary>
                <div class="pa-small" style="margin-top:7px">${Object.entries(order.fields || {}).map(([key,value]) =>
                    `<div><b>${escapeHTML(key)}:</b> ${escapeHTML(value || '—')}</div>`
                ).join('')}</div>
                <div class="pa-small">Captured: ${escapeHTML(order.capturedAt || 'Unknown')}</div>
              </details>
            </div>`;
        }).join('');

        const scanPreview = orderScanReport ? (() => {
            const report = orderScanReport;
            const placed = report.statusCounts.Placed || 0;
            const allowedPlaced = report.complete ? getPlacedOrdersAllowedForAcceptance(report.eligiblePlaced) : [];
            const acceptanceEligible = allowedPlaced.length;
            const complianceHeld = Math.max(0,placed-acceptanceEligible);
            const stateRows = Object.entries(report.statusCounts).map(([state,count]) =>
                `<div class="pa-small">${escapeHTML(state)}: <b>${count}</b></div>`
            ).join('');
            const ids = allowedPlaced.slice(0,30).map(item=>escapeHTML(item.id)).join(', ');
            return `<div class="pa-card">
              <b>Full-scan acceptance preview</b>
              <div class="pa-small">Order Date range: ${escapeHTML(start)} → ${escapeHTML(end)}</div>
              <div class="pa-status">${report.complete?'COMPLETE · READ-ONLY':'INCOMPLETE · ACTIONS BLOCKED'}</div>
              <div class="pa-grid" style="margin-top:8px">
                <div><div class="pa-label">Unique orders</div><div class="pa-good">${report.uniqueCount} / ${report.total}</div></div>
                <div><div class="pa-label">Pages scanned</div><div class="pa-good">${report.pageCount}</div></div>
                <div><div class="pa-label">Placed eligible / HOLD</div><div class="pa-good">${report.complete?acceptanceEligible+' / '+complianceHeld:'—'}</div></div>
                <div><div class="pa-label">Scan issues</div><div class="${report.issues.length?'pa-warn':'pa-good'}">${report.issues.length}</div></div>
              </div>
              ${stateRows}
              ${report.complete?`<p class="pa-small">Eligible order IDs (first 30): ${ids || 'None'}</p>`:''}
              ${report.issues.length?`<details><summary>View scan issues</summary>${report.issues.slice(0,50).map(issue=>`<div class="pa-small pa-warn">${escapeHTML(issue)}</div>`).join('')}</details>`:''}
              ${report.complete ? `<div class="pa-card" style="margin-top:10px"><b>Order acceptance controls</b><p class="pa-small">These controls are shown after a complete, verified all-pages scan. The one-order test accepts at most one Placed order. Bulk acceptance selects only Placed orders, processes one page-sized batch at a time, enters exactly OK in the Bizom comment dialog, clicks Save Changes, and verifies every batch before continuing. Neither action performs fulfilment or creates invoices.</p><div style="display:flex;flex-wrap:wrap;gap:8px"><button class="pa-secondary" id="pa-accept-one-test" ${orderActionBusy || !acceptanceEligible ? 'disabled':''}>${orderActionBusy?'Acceptance running…':'Test: Accept ONE eligible order'}</button><button class="pa-action" id="pa-accept-all-placed" ${orderActionBusy || !acceptanceEligible ? 'disabled':''}>${orderActionBusy?'Bulk acceptance running…':`Accept ALL ${acceptanceEligible} eligible orders`}</button></div><p class="pa-small">${acceptanceEligible ? 'Compliance HOLD orders are excluded. Review the eligible count and use the one-order test first.' : (placed ? 'All '+placed+' Placed orders are currently on compliance HOLD. Acceptance controls are disabled.' : 'No Placed orders were found in this complete scan. Acceptance controls are disabled.')}</p></div>` : `<div class="pa-card" style="margin-top:10px"><b>Acceptance locked</b><p class="pa-small">The all-pages scan is incomplete or has validation issues. Resolve the scan issues and run a fresh scan before acceptance becomes available.</p></div>`}
              ${orderActionNotice?`<p class="pa-small ${/SUCCESS|VERIFIED/.test(orderActionNotice)?'pa-good':/STOPPED|ERROR|INCOMPLETE|NOT YET/.test(orderActionNotice)?'pa-warn':''}">${escapeHTML(orderActionNotice)}</p>`:''}
              <p class="pa-small">The scanner covers every Bizom page. The acceptance test is limited to one order. If the comment dialog cannot be identified safely, it is left open for review. Fulfilment and invoice creation remain separate.</p>
            </div>`;
        })() : '';

        return `
          <h3>Order Manager</h3>
          <span class="pa-status">BUILD 0.4.50.0 · VERIFIED PAGE-BY-PAGE BULK ACCEPTANCE</span>
          <div class="pa-card">
            <b>Local order register</b>
            <div class="pa-grid" style="margin-top:8px">
              <div><div class="pa-label">Saved orders</div><div class="pa-good">${orderSnapshots.length}</div></div>
              <div><div class="pa-label">Matching orders</div><div class="pa-good">${filtered.length}</div></div>
            </div>
            <p class="pa-small">Full scan reads every Bizom page, checks unique order IDs, validates row counts and maps each order status to its row checkbox. Bulk acceptance is separately confirmed, selects Placed orders only, and verifies every batch before continuing.</p>
            <button class="pa-action" id="pa-scan-all-orders" ${orderScanBusy?'disabled':''}>${orderScanBusy?'Scanning all pages…':'Scan ALL Bizom order pages & preview acceptance'}</button>
            <div class="pa-small" id="pa-order-scan-progress">${escapeHTML(orderScanProgress)}</div>
            <button class="pa-secondary" id="pa-capture-orders">Capture current visible page only</button>
          </div>
          ${orderCaptureNotice ? `<div class="pa-card"><div class="pa-small">${escapeHTML(orderCaptureNotice)}</div></div>` : ''}
          ${scanPreview}
          <div class="pa-field"><label for="pa-order-search">Search saved orders</label>
            <input id="pa-order-search" type="text" value="${escapeHTML(orderSearch)}" placeholder="Order ID, amount, rep, outlet, date…">
          </div>
          <div class="pa-field"><label for="pa-order-state">Filter by order state</label>
            <select id="pa-order-state">${stateOptions}</select>
          </div>
          ${cards || '<div class="pa-card">No saved orders match this search. Open Bizom Orders and capture the table to begin.</div>'}
          ${filtered.length>100 ? `<p class="pa-small">Showing the first 100 of ${filtered.length} matching saved orders. Narrow your search to find others.</p>` : ''}
        `;
    }

    function renderOrderReview() {
        const state = orderReviewState || {orders:{},scanMeta:null};
        const all = Object.values(state.orders || {}).sort((a,b)=>String(b.orderId).localeCompare(String(a.orderId),undefined,{numeric:true}));
        const matching = all.filter(order => {
            const status = normalizeOrderStatus(order.status);
            const statusOk = reviewStatusFilter === 'ALL' || status === reviewStatusFilter;
            const searchText = [order.orderId,order.representative,order.outlet,order.amount,...(order.lines||[]).map(line=>line.name+' '+line.skuId)].join(' ').toLowerCase();
            return statusOk && (!reviewSearch || searchText.includes(reviewSearch.toLowerCase()));
        });
        const visible = matching.slice(0,100);
        const queue = paReviewLoadQueue();
        const scanMeta = state.scanMeta || null;
        const fresh = !!(scanMeta && scanMeta.complete && orderScanMeta && orderScanMeta.complete && scanMeta.orderScanTimestamp === orderScanMeta.timestamp);
        const readyCount = all.filter(order => {
            const st=normalizeOrderStatus(order.status);
            return ['Accepted','Partially Fulfilled'].includes(st) && !order.hold && (order.removeLineKeys||[]).length>0 && (order.removeLineKeys||[]).length<(order.lines||[]).length && !order.issue;
        }).length;
        const holdCount = all.filter(order=>order.hold || ((order.removeLineKeys||[]).length && (order.removeLineKeys||[]).length >= (order.lines||[]).length)).length;
        const queueSummary = queue ? `${queue.status} · ${Number(queue.index||0)} / ${(queue.plans||[]).length} · ${queue.currentId||'—'}` : 'IDLE';
        const fmtReviewNumber = value => value===null || value===undefined || value==='' ? 'Not captured' : Number(value).toLocaleString('en-NG',{maximumFractionDigits:2});
        const fmtReviewMoney = value => value===null || value===undefined || value==='' ? 'Not captured' : '₦'+Number(value).toLocaleString('en-NG',{minimumFractionDigits:2,maximumFractionDigits:2});
        const fmtReviewQty = (cases,units) => cases===null || cases===undefined || units===null || units===undefined ? 'Not captured' : fmtReviewNumber(cases)+' case(s) + '+fmtReviewNumber(units)+' unit(s)';
        const cards = visible.map(order => {
            const status=normalizeOrderStatus(order.status);
            const removeKeys=new Set(order.removeLineKeys||[]);
            const lineCount=(order.lines||[]).length;
            const markedCount=(order.lines||[]).filter(line=>removeKeys.has(line.lineKey)).length;
            const lines=(order.lines||[]).map(line=>{
                const marked=removeKeys.has(line.lineKey);
                const stockCaptured=line.availableInventoryCases!==null&&line.availableInventoryCases!==undefined || line.availableInventoryUnits!==null&&line.availableInventoryUnits!==undefined;
                const stockText=stockCaptured
                    ? (line.availableInventoryCases===null||line.availableInventoryCases===undefined?'—':fmtReviewNumber(line.availableInventoryCases)+' case(s)')+' / '+(line.availableInventoryUnits===null||line.availableInventoryUnits===undefined?'—':fmtReviewNumber(line.availableInventoryUnits)+' unit(s)')
                    : 'Not provided by Bizom detail page';
                const pack=[line.unitsPerCase===null||line.unitsPerCase===undefined?'UPC —':fmtReviewNumber(line.unitsPerCase)+' units/case',line.innerPerCase===null||line.innerPerCase===undefined?null:'Inner '+fmtReviewNumber(line.innerPerCase)].filter(Boolean).join(' · ');
                const reviewCell=`<label class="pa-check" style="margin:0;min-width:118px;align-items:flex-start"><input type="checkbox" data-pa-review-remove="${escapeHTML(order.orderId)}" data-pa-review-line="${escapeHTML(line.lineKey)}" ${marked?'checked':''}><span class="${marked?'pa-warn':'pa-good'} pa-small">${marked?'REMOVE LINE':'KEEP LINE'}</span></label>`;
                return `<tr class="${marked?'pa-review-marked':''}">
                  <td>${reviewCell}</td>
                  <td><b>${escapeHTML(line.name)}</b><div class="pa-small">Bizom SKU ID: ${escapeHTML(line.skuId)}</div></td>
                  <td>${escapeHTML(line.skuCode||'Not captured')}</td>
                  <td>${escapeHTML(pack||'Not captured')}</td>
                  <td><b>${escapeHTML(stockText)}</b><div class="pa-small">Bizom order-detail snapshot</div></td>
                  <td>${escapeHTML(fmtReviewQty(line.orderedCases,line.orderedUnits))}</td>
                  <td>${escapeHTML(fmtReviewQty(line.fulfilledCases,line.fulfilledUnits))}</td>
                  <td>${escapeHTML(fmtReviewMoney(line.rsp))}</td>
                  <td>${escapeHTML(fmtReviewMoney(line.unitPrice))}</td>
                  <td>${escapeHTML(fmtReviewMoney(line.discountedPrice))}</td>
                  <td><b>${escapeHTML(fmtReviewMoney(line.amount))}</b></td>
                  <td>${escapeHTML(fmtReviewMoney(line.discount))}${line.discountPercent!==null&&line.discountPercent!==undefined?' <div class="pa-small">'+escapeHTML(fmtReviewNumber(line.discountPercent))+'%</div>':''}</td>
                  <td>${escapeHTML(fmtReviewMoney(line.schemeDiscount))}</td>
                  <td>${escapeHTML(line.created||'Not captured')}<div class="pa-small">Contract: ${escapeHTML(line.contractNo||'Not captured')}</div></td>
                </tr>`;
            }).join('');
            const allMarked=lineCount>0 && markedCount>=lineCount;
            const eligible=['Accepted','Partially Fulfilled'].includes(status);
            const stockLines=(order.lines||[]).filter(line=>line.availableInventoryCases!==null&&line.availableInventoryCases!==undefined||line.availableInventoryUnits!==null&&line.availableInventoryUnits!==undefined).length;
            return `<div class="pa-card pa-review-order-card">
              <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap"><b>Order #${escapeHTML(order.orderId)}</b><span class="pa-status">${escapeHTML(status)}</span></div>
              <div class="pa-small">Representative: ${escapeHTML(order.representative||'—')} · Outlet: ${escapeHTML(order.outlet||'—')}</div>
              <div class="pa-small">Amount: ${escapeHTML(order.amount||'—')} · Order date: ${escapeHTML(order.orderDate||'—')} · Captured: ${escapeHTML(order.capturedAt||'—')}</div>
              <div class="pa-grid" style="margin-top:8px"><div><span class="pa-label">Product lines</span><div>${lineCount}</div></div><div><span class="pa-label">Marked for removal</span><div class="${markedCount?'pa-warn':'pa-good'}">${markedCount} / ${lineCount}</div></div><div><span class="pa-label">Lines with stock data</span><div>${stockLines} / ${lineCount}</div></div></div>
              ${order.issue?`<div class="pa-warn pa-small" style="margin-top:7px">DETAIL SCAN ISSUE: ${escapeHTML(order.issue)}</div>`:''}
              <div style="margin-top:10px"><b>Order product table (${lineCount} lines)</b></div>
              <div class="pa-table-wrap" style="margin-top:7px;max-height:360px;overflow:auto;border:1px solid #494033;border-radius:7px"><table class="pa-review-lines-table" style="min-width:1450px"><thead><tr><th>Review</th><th>Product / SKU</th><th>SKU code</th><th>Pack</th><th>Available inventory</th><th>Ordered quantity</th><th>Fulfilled quantity</th><th>RSP</th><th>Unit price</th><th>Discounted price</th><th>Amount</th><th>Discount</th><th>Scheme discount</th><th>Created / Contract</th></tr></thead><tbody>${lines||'<tr><td colspan="14" class="pa-warn">No verified product lines were captured for this order.</td></tr>'}</tbody></table></div>
              <div class="pa-small" style="margin-top:6px">Available inventory is copied from the Bizom order-detail table when those columns exist. It is a captured snapshot, not the representative's Rep Stock ledger and not a live reservation. Fields shown as “Not captured” were not supplied in the source table.</div>
              <label class="pa-check" style="border-top:1px solid #494033;padding-top:8px"><input type="checkbox" data-pa-review-hold="${escapeHTML(order.orderId)}" ${order.hold?'checked':''}><span><b>Place entire order on HOLD</b><br><span class="pa-small">Block automated acceptance and reviewed fulfillment while Order Review is enabled. Orders with every product line marked for removal are also excluded from acceptance. Removing the HOLD only removes the local restriction; it does not accept the Bizom order.</span></span></label>
              ${allMarked?'<div class="pa-warn pa-small">Every product is marked for removal. This order will be held automatically; an empty invoice will never be submitted.</div>':''}
              ${!eligible?'<div class="pa-warn pa-small">Review only. The removal queue processes Accepted / Partially Fulfilled orders. Placed orders must be accepted first, then rescanned.</div>':''}
            </div>`;
        }).join('');
        return `<h3>Order Review & Compliance</h3>
          <span class="pa-status">BUILD 0.4.50.0 · READ, REVIEW, THEN REMOVE SELECTED LINES</span>
          <div class="pa-card">
            <b>Step 1 - Scan order product details</b>
            <p class="pa-small">First run a complete all-pages scan in Order Manager. Then this tool reads each order's same-origin Bizom detail page and extracts its product table, SKU identifiers, pack information, available inventory snapshot, ordered and fulfilled quantities, prices, amounts and discounts where Bizom provides them. This is read-only: scanning does not accept, edit, or submit orders.</p>
            <div class="pa-small">Orders in latest scan: ${orderScanMeta&&orderScanMeta.complete?Number(orderScanMeta.uniqueCount||0):'No complete scan'} · Detailed records saved: ${all.length}</div>
            <button class="pa-action" id="pa-review-scan-details" type="button" ${reviewScanBusy||!orderScanMeta||!orderScanMeta.complete||!featureIsEnabled('orderReview')?'disabled':''}>${reviewScanBusy?'SCANNING '+escapeHTML(reviewScanProgress):'SCAN PRODUCT DETAILS FOR ALL ORDERS'}</button>
            <div id="pa-review-scan-progress" class="pa-small" style="margin-top:6px">${escapeHTML(reviewNotice||reviewScanProgress||(scanMeta?('Last review scan: '+scanMeta.scannedAt+' · '+scanMeta.capturedCount+'/'+scanMeta.expectedCount+' captured'+(scanMeta.complete?' · COMPLETE':' · INCOMPLETE')):'No order details scanned yet.'))}</div>
            ${scanMeta&&!fresh?'<div class="pa-warn pa-small">The order list has changed since product details were scanned. Run a fresh product-detail scan before reviewed fulfillment.</div>':''}
          </div>
          <div class="pa-card">
            <b>Step 2 - Review and mark restricted products</b>
            <div class="pa-grid"><div><span class="pa-label">Orders with removal selections</span><div class="pa-good">${readyCount}</div></div><div><span class="pa-label">Orders on hold / all lines marked</span><div class="pa-warn">${holdCount}</div></div></div>
            <p class="pa-small">The expanded table shows each product sold, its SKU code, pack sizes, Bizom available inventory (when supplied), ordered and fulfilled quantities, RSP, unit and discounted prices, amount and discounts. Tick a product to mark that exact line for removal. Unchecked lines are preserved. You can also hold an entire order from reviewed fulfillment. This review does not directly change Bizom order status. A whole-order HOLD or an order with every product line marked for removal is excluded from automated acceptance while Order Review is enabled. A partial line-level removal selection may remain on a Placed order; after acceptance, rescan the orders and use reviewed removal. The original order detail and your decisions are saved separately from the normal V8.3 queue.</p>
            <div class="pa-field"><label for="pa-review-search">Search orders, representatives, outlets or products</label><input id="pa-review-search" type="text" value="${escapeHTML(reviewSearch)}" placeholder="Search review records"></div>
            <div class="pa-field"><label for="pa-review-state">Filter order status</label><select id="pa-review-state">${['ALL','Placed','Accepted','Partially Fulfilled','Fulfilled','Rejected','Pending From ERP'].map(v=>`<option value="${escapeHTML(v)}" ${reviewStatusFilter===v?'selected':''}>${escapeHTML(v==='ALL'?'All statuses':v)}</option>`).join('')}</select></div>
            ${cards || '<div class="pa-small">No matching review records. Run the product-detail scan to populate this section.</div>'}
            ${matching.length>visible.length?`<p class="pa-small">Showing first ${visible.length} of ${matching.length} matching orders. Use search or status filters to narrow the list.</p>`:''}
          </div>
          <div class="pa-card">
            <b>Step 3 - Reviewed removal fulfillment</b>
            <div class="pa-status">${escapeHTML(queueSummary)}</div>
            <div id="pa-review-queue-status" class="pa-small" style="margin-top:6px">${escapeHTML(queue&&queue.pauseReason||'No reviewed-removal queue currently active.')}</div>
            <p class="pa-small">Only Accepted / Partially Fulfilled orders with at least one marked line and at least one retained line can enter the queue. The queue opens the invoice edit page, matches each marked product by unique Bizom SKU ID and name, preflights every removal control, removes only marked lines, verifies all remaining lines and quantities, recalculates the total, then waits for Bizom's submission result. Placed, Fulfilled, Held, ambiguous and all-lines-marked orders are never submitted.</p>
            <div style="display:flex;gap:7px;flex-wrap:wrap"><button class="pa-action" id="pa-review-start" type="button" ${!fresh||reviewScanBusy||!featureIsEnabled('orderReview')?'disabled':''}>START REVIEWED REMOVAL FULFILLMENT</button><button class="pa-secondary" id="pa-review-test-one" type="button" ${!fresh||reviewScanBusy||!featureIsEnabled('orderReview')?'disabled':''}>TEST 1 REVIEWED ORDER</button><button class="pa-secondary" id="pa-review-stop" type="button" ${!queue||queue.status!=='RUNNING'?'disabled':''}>STOP REVIEWED QUEUE</button><button class="pa-secondary" id="pa-review-clear-lock" type="button" ${!queue||!queue.submissionPending||queue.status==='RUNNING'||queue.stage==='CONFIRMED_LEDGER_SAVE_FAILED'?'disabled':''}>CLEAR VERIFIED LOCK</button><button class="pa-secondary" id="pa-review-release" type="button" ${!paReviewNeedsManualRelease(queue)||!/^\/orders\/newindex/i.test(location.pathname)?'disabled':''}>RELEASE PAUSED QUEUE AFTER VERIFICATION</button><button class="pa-secondary" id="pa-review-record-confirmed" type="button" ${!queue||queue.status==='RUNNING'||!((queue.stage==='CONFIRMED_LEDGER_SAVE_FAILED'&&queue.submissionPending)||(queue.stage==='SUBMISSION_UNKNOWN'&&!queue.submissionPending&&queue.currentId))||!/^\/orders\/newindex/i.test(location.pathname)?'disabled':''}>RECORD VERIFIED FULFILLED ORDER</button></div>
            <div class="pa-warn pa-small" style="margin-top:8px">This mode edits and submits real Bizom invoices. Test one reviewed order first. It does not alter the Normal V8.3 stock-correction engine, Custom SKU engine or Rep Stock allocation engine.</div>
          </div>`;
    }

    function inventoryDisplayQty(cases, loose) {
        if (cases === null || cases === undefined || loose === null || loose === undefined) return 'Not captured';
        return Number(cases).toLocaleString() + ' cases + ' + Number(loose).toLocaleString() + ' loose units';
    }

    function renderInventoryCatalogue() {
        const query = String(inventorySearch || '').trim().toLowerCase();
        const products = repStock.skus.filter(sku => !query ||
            String(sku.name || '').toLowerCase().includes(query) ||
            String(sku.code || '').toLowerCase().includes(query) ||
            String(sku.bizomSkuId || '').toLowerCase().includes(query));
        const visible = products.slice(0,120);
        const rows = visible.map(sku => {
            const captured = sku.bizomInventoryCapturedAt ? new Date(sku.bizomInventoryCapturedAt).toLocaleString() : 'No Bizom snapshot yet';
            const saleable = inventoryDisplayQty(sku.bizomSaleableCases,sku.bizomSaleableUnits);
            const transit = inventoryDisplayQty(sku.bizomInTransitCases,sku.bizomInTransitUnits);
            const nonSaleable = inventoryDisplayQty(sku.bizomNonSaleableCases,sku.bizomNonSaleableUnits);
            return `<tr>
              <td><b>${escapeHTML(sku.name || 'Unnamed product')}</b><div class="pa-small">${escapeHTML(sku.code || 'No SKU code')}${sku.bizomSkuId?' · Bizom ID '+escapeHTML(sku.bizomSkuId):''}</div></td>
              <td>${escapeHTML(saleable)}<div class="pa-small">Non-saleable: ${escapeHTML(nonSaleable)}</div><div class="pa-small">In transit: ${escapeHTML(transit)}</div></td>
              <td>${numberValue(sku.bizomUnitsPerCase || sku.unitsPerCase) || 'Unverified'}</td>
              <td>${warehouseBalance(sku.id).toLocaleString()} units</td>
              <td class="pa-small">${escapeHTML(captured)}</td>
            </tr>`;
        }).join('');
        const lastScan = repStock.skus.reduce((latest,sku)=>{
            const value=sku.bizomInventoryCapturedAt || '';
            return value>latest?value:latest;
        },'');
        return `<div class="pa-card">
          <b>Imported catalogue</b>
          <div class="pa-grid" style="margin-top:8px">
            <div><div class="pa-label">Saved products</div><div class="pa-good">${repStock.skus.length.toLocaleString()}</div></div>
            <div><div class="pa-label">Matching search</div><div>${products.length.toLocaleString()}</div></div>
          </div>
          <div class="pa-small" style="margin-top:6px">Last successful Bizom inventory capture: ${lastScan?escapeHTML(new Date(lastScan).toLocaleString()):'No scan timestamp found.'}</div>
          <div class="pa-field"><label for="pa-inventory-search">Search product name, SKU code or Bizom ID</label><input id="pa-inventory-search" type="text" value="${escapeHTML(inventorySearch)}" placeholder="Search inventory"></div>
          <div class="pa-table-wrap"><table style="min-width:620px"><thead><tr><th>Product / SKU</th><th>Bizom stock snapshot</th><th>Units / case</th><th>Local warehouse ledger</th><th>Last captured</th></tr></thead><tbody>${rows || '<tr><td colspan="5">No matching products. Scan Bizom Inventory or change the search.</td></tr>'}</tbody></table></div>
          ${products.length>visible.length?`<p class="pa-small">Showing ${visible.length} of ${products.length} products. Narrow your search to find others.</p>`:''}
          <p class="pa-small">Bizom saleable, non-saleable and transit quantities are read-only snapshots. The local warehouse ledger is separate and changes only through verified local stock movements or the protected reconciliation action.</p>
        </div>`;
    }

    // --------------------------------------------------
    // MAIN RENDER
    // --------------------------------------------------

    function render() {
        const moduleFeature = {inventory:'inventory',repstock:'repStock',review:'orderReview'};
        if ((active==='inventory'&&!featureIsEnabled('inventory')) || (active==='repstock'&&!featureIsEnabled('repStock')) || (active==='review'&&!featureIsEnabled('orderReview'))) active='overview';
        $('pa-nav').innerHTML = modules.map(([id,name]) => {
            const feature = moduleFeature[id];
            const disabled = feature && !featureIsEnabled(feature);
            return `<button type="button" data-module="${id}" class="${active===id?'active':''}" ${disabled?'disabled title="Feature deactivated in Settings"':''}>${escapeHTML(name)}${disabled?' · OFF':''}</button>`;
        }).join('');

        $('pa-nav').querySelectorAll('[data-module]').forEach(button => {
            button.addEventListener('click',() => {
                if (button.disabled) return;
                active = button.dataset.module;
                render();
                persist();
            });
        });

        const period = `<div class="pa-card">
          <div class="pa-label">Selected transaction period</div>
          <p>${escapeHTML(start)} → ${escapeHTML(end)}</p>
        </div>`;

        const runButton = `<button class="pa-action" id="pa-run">${busy?'Checking Bizom…':'Run read-only connection check'}</button>`;
        const inspectButton = `<button class="pa-action" id="pa-inspect">Inspect current Bizom page</button>`;

        const descriptions = {
            overview:`
              <h3>Operations Overview</h3>
              <span class="pa-status">BUILD 0.4.50.0 · BIZOM CASE/UNIT INVENTORY IMPORT</span>
              <div class="pa-card">
                The dashboard includes independent fulfillment engines, a local representative stock ledger, SKU catalogue, warehouse-to-rep issue records, returns, invoice OCR assistance and a separate Order Review & Compliance workflow.
              </div>
              ${period}
              <div class="pa-card">
                <b>Representative records</b>
                <div class="pa-good">${repStock.reps.length} representatives added</div>
                <b>SKU catalogue</b>
                <div class="pa-good">${repStock.skus.length} products recorded</div>
                <b>Stock movements</b>
                <div class="pa-good">${repStock.movements.length} local movements recorded</div>
              </div>
              ${inspectButton}
              ${pageInspectionCard()}
              ${runButton}
              ${resultCard('inventory')}
              ${resultCard('reps')}
              ${resultCard('orders')}
              <p class="pa-small">A successful request does not yet mean that business data has been fully mapped or verified.</p>`,

            inventory:`
              <h3>Warehouse Inventory</h3>
              <span class="pa-status">BIZOM SNAPSHOT + LOCAL CATALOGUE</span>
              ${period}
              <div class="pa-card"><p class="pa-small">The inventory scanner imports structured Bizom catalogue rows into the saved product catalogue. This page now displays those imported products directly; it does not change Bizom stock.</p>
                <button class="pa-action" id="pa-scan-bizom-inventory" type="button" ${inventoryScanBusy||!featureIsEnabled('inventory')?'disabled':''}>${inventoryScanBusy?'Scanning '+escapeHTML(inventoryScanProgress):'SCAN BIZOM INVENTORY & IMPORT PRODUCTS'}</button>
                <button class="pa-secondary" id="pa-reconcile-bizom-stock" type="button" ${!featureIsEnabled('inventory')||!featureIsEnabled('repStock')?'disabled':''}>RECONCILE BIZOM SALEABLE STOCK TO LOCAL WAREHOUSE</button>
                ${inventoryScanNotice?`<p class="pa-small">${escapeHTML(inventoryScanNotice)}</p>`:''}
              </div>
              ${renderInventoryCatalogue()}`,

            repstock:renderRepStock(),

            orders:renderOrderManager(),

            review:renderOrderReview(),

            planner:`
              <h3>Stock Planner</h3>
              <span class="pa-status">STAND-ALONE SIMULATION PAUSED</span>
              ${period}
              <p>The older standalone planning simulation remains disabled. Live Rep Stock allocation is available separately in the Fulfilment Centre: open that module and press <b>USE ALLOCATION FOR FULFILLMENT</b> when you deliberately want allocation to control invoice quantities. Normal V8.3 fulfillment does not use this planner or the Rep Stock ledger.</p>`,

            fulfilment:renderFulfilmentCentre(),

            history:`
              <h3>History & Audit</h3>
              <span class="pa-status">LOCAL REP STOCK AUDIT</span>
              ${period}
              <div class="pa-card">
                <b>Stock movement records</b>
                <div class="pa-good">${repStock.movements.length} recorded movements</div>
                <b>Invoice references</b>
                <div class="pa-good">${repStock.invoices.length} saved invoice references</div>
              </div>
              ${renderMovementHistory()}
              <h4>Saved invoice references</h4>
              ${repStock.invoices.length ? repStock.invoices.slice(0,20).map(inv => `
                <div class="pa-card">
                  <b>${escapeHTML(inv.invoiceNumber || 'Invoice without number')}</b>
                  <div class="pa-small">Date: ${escapeHTML(inv.invoiceDate || 'Not supplied')}</div>
                  <div class="pa-small">Saved: ${escapeHTML(inv.displayTime)}</div>
                  <div class="pa-warn">${escapeHTML(inv.status)}</div>
                  <div class="pa-small">${escapeHTML(inv.fileName || 'No image retained')}</div>
                </div>`).join('') : '<p class="pa-small">No invoice references saved.</p>'}`,

            diagnostics:`
              <h3>System Diagnostics</h3>
              <span class="pa-status">READ-ONLY TESTS</span>
              <div class="pa-card">
                <b>Current Bizom page</b>
                <div class="pa-small">${escapeHTML(location.pathname)}</div>
              </div>
              ${period}
              <div class="pa-card">
                <b>Live Bizom date-panel inspection</b>
                <p class="pa-small">Press Start live date-panel capture. The 20-second timer starts immediately; open Bizom's Date Range panel during that window. Do not tap the dashboard again while it is open.</p>
                <button class="pa-action" id="pa-arm-date-capture" type="button">Start live date-panel capture</button>
                ${datePanelCapture ? `<div class="pa-small"><b>${escapeHTML(datePanelCapture.status)}</b></div>` : ''}
                ${datePanelCapture && datePanelCapture.dateInputs ? `<p class="pa-small"><b>Date inputs</b></p>${datePanelCapture.dateInputs.map(x=>`<div class="pa-small">${escapeHTML(x.tag)} | type: ${escapeHTML(x.type||'—')} | id: ${escapeHTML(x.id||'—')} | name: ${escapeHTML(x.name||'—')} | placeholder: ${escapeHTML(x.placeholder||'—')} | label: ${escapeHTML(x.label||'—')} | value: ${escapeHTML(x.value||'—')}<br>Path: ${escapeHTML(x.path)}</div>`).join('')}<p class="pa-small"><b>Popup inputs</b></p>${(datePanelCapture.popupInputs||[]).map(x=>`<div class="pa-small">${escapeHTML(x.tag)} | type: ${escapeHTML(x.type||'—')} | id: ${escapeHTML(x.id||'—')} | name: ${escapeHTML(x.name||'—')} | value: ${escapeHTML(x.value||'—')} | class: ${escapeHTML(x.className||'—')}<br>Path: ${escapeHTML(x.path)}</div>`).join('') || '<div class="pa-small">No visible input elements inside the popup.</div>'}<p class="pa-small"><b>Date Range launchers</b></p>${(datePanelCapture.dateRangeLaunchers||[]).map(x=>`<div class="pa-small">Element: ${escapeHTML(x.element && x.element.tag || '—')} | type: ${escapeHTML(x.element && x.element.type || '—')} | id: ${escapeHTML(x.element && x.element.id || '—')} | name: ${escapeHTML(x.element && x.element.name || '—')}<br>Text/value: ${escapeHTML(x.text||'—')} | Has picker: ${x.hasDateRangePicker?'YES':'NO'}<br>Picker: ${escapeHTML(JSON.stringify(x.picker||null))}<br>Path: ${escapeHTML(x.element && x.element.path || '—')}</div>`).join('') || '<div class="pa-small">No launcher matched the visible Date Range label or date-range text.</div>'}<p class="pa-small"><b>All attached date-range picker instances</b></p>${(datePanelCapture.attachedDateRangePickerInstances||[]).map(x=>`<div class="pa-small">Visible: ${x.visible?'yes':'no'} | Start: ${escapeHTML(x.startDate||'—')} | End: ${escapeHTML(x.endDate||'—')}<br>Element: ${escapeHTML(x.element && x.element.tag || '—')} | id: ${escapeHTML(x.element && x.element.id || '—')} | name: ${escapeHTML(x.element && x.element.name || '—')}<br>Path: ${escapeHTML(x.element && x.element.path || '—')} | Popup: ${escapeHTML(x.containerClass||'—')}</div>`).join('') || '<div class="pa-small">No jQuery daterangepicker instances were found on inspected controls.</div>'}<p class="pa-small"><b>Calendar popup details</b></p>${(datePanelCapture.calendarElements||[]).map(x=>`<div class="pa-small">Class: ${escapeHTML(x.className||'—')} | Inputs: ${x.inputCount}<br>Text: ${escapeHTML(x.text||'—')}<br>Path: ${escapeHTML(x.path||'—')}<br>Input details: ${escapeHTML(JSON.stringify(x.inputDetails||[]))}</div>`).join('') || '<div class="pa-small">No popup details captured.</div>'}<p class="pa-small"><b>Calendar internal DOM / data / events</b></p>${(datePanelCapture.calendarDomDetails||[]).map(root=>`<div class="pa-small">Popup: ${escapeHTML(root.rootClass||'—')}<br>${(root.descendants||[]).map(x=>`<div> ${escapeHTML(x.tag)} | ${escapeHTML(JSON.stringify(x.attrs||{}))} | text: ${escapeHTML(x.text||'—')} | jQuery data: ${escapeHTML((x.dataKeys||[]).join(', ')||'—')} | events: ${escapeHTML((x.eventNames||[]).join(', ')||'—')}<br>${escapeHTML(x.path||'')}</div>`).join('')}</div>`).join('') || '<div class="pa-small">No calendar DOM details captured.</div>'}<p class="pa-small"><b>Date Range opening interaction (target and ancestors)</b></p><div class="pa-small">${datePanelCapture.openingInteraction ? escapeHTML(JSON.stringify(datePanelCapture.openingInteraction)) : 'No external click target was captured.'}</div><p class="pa-small"><b>Nearby date-related controls</b></p>${(datePanelCapture.nearbyDateControls||[]).map(x=>`<div class="pa-small">${escapeHTML(x.element.tag)} | id: ${escapeHTML(x.element.id||'—')} | class: ${escapeHTML(x.element.className||'—')} | text/value: ${escapeHTML(x.text||'—')}<br>Path: ${escapeHTML(x.element.path||'')}</div>`).join('') || '<div class="pa-small">No nearby date-related controls found.</div>'}<p class="pa-small"><b>Calendar / filter buttons</b></p>${(datePanelCapture.calendarButtons||[]).map(x=>`<div class="pa-small">${escapeHTML(x.text||x.id||'(unnamed)')} | id: ${escapeHTML(x.id||'—')} | class: ${escapeHTML(x.className||'—')} | disabled: ${x.disabled?'yes':'no'}<br>Path: ${escapeHTML(x.path)}</div>`).join('')}</div>` : ''}
              </div>
              ${inspectButton}
              ${pageInspectionCard()}
              ${runButton}
              ${resultCard('inventory')}
              ${resultCard('reps')}
              ${resultCard('orders')}
              <p class="pa-small">Requests use your existing Bizom browser session. No passwords or authentication tokens are stored by this dashboard.</p>`,

            settings:`
              <h3>Control Centre Settings</h3>
              <span class="pa-status">BUILD 0.4.50.0 · STORAGE, FEATURES & REVIEW CONTROLS</span>
              ${period}
              <div class="pa-card"><b>Feature activation</b><p class="pa-small">Deactivate a feature to disable its module and start controls without deleting its saved records. A running workflow or unresolved submission lock must be resolved before deactivation.</p>
                ${[['normalV83','Normal V8.3 fulfillment','Independent normal fulfillment engine'],['v83Exclusion','V8.3 Exclusion fulfillment','V8.3 engine with selected product removed before stock correction'],['customSku','Custom SKU fulfillment','Optional target-SKU invoice workflow'],['repStock','Rep Stock management','Representatives, ledger, stock movements and invoice references'],['inventory','Inventory catalogue','Imported Bizom product catalogue and inventory snapshots'],['allocation','Rep Stock allocation fulfillment','Optional allocation queue; requires Rep Stock to be enabled'],['orderReview','Order Review & Compliance','Inspect order lines and optionally remove marked lines before reviewed fulfilment']].map(([id,label,desc])=>`<label class="pa-check"><input type="checkbox" data-pa-feature="${id}" ${featureSettings[id]!==false?'checked':''} ${id==='allocation'&&!featureIsEnabled('repStock')?'disabled':''}><span><b>${escapeHTML(label)}</b><br><span class="pa-small">${escapeHTML(desc)} · ${featureIsEnabled(id)?'ACTIVE':'DEACTIVATED'}</span></span></label>`).join('')}
                ${!featureIsEnabled('repStock')?'<div class="pa-warn pa-small">Allocation is unavailable while Rep Stock is deactivated. Its data and settings are preserved.</div>':''}
              </div>
              <div class="pa-card"><b>Application status</b><div class="pa-small">Warehouse ID: ${WAREHOUSE_ID}<br>Representatives: ${repStock.reps.length}<br>Catalogue products: ${repStock.skus.length}<br>Stock movements: ${repStock.movements.length}<br>Invoice references: ${repStock.invoices.length}<br>Order snapshots: ${orderSnapshots.length}<br>Order-detail captures: ${Object.keys(fulfilmentDetailCaptures||{}).length}</div><p class="pa-small">Normal V8.3, Custom SKU, Rep Stock allocation and Order Review use independent queues. Feature switches do not erase saved records.</p></div>
              <div class="pa-card"><b>Current Bizom page inspection</b><p class="pa-small">Capture the current page's table and control structure for troubleshooting. This does not accept, reject, edit or submit orders. On the Orders page, the existing inspection routine may set the visible table page size to 100; it does not change transaction records.</p><button class="pa-secondary" id="pa-inspect-page-from-settings" type="button">INSPECT CURRENT BIZOM PAGE (NO ORDER ACTIONS)</button></div>
              ${renderStorageManager()}
              <div class="pa-card"><b>Legacy main-record backup</b><p class="pa-small">This older backup/restore remains available for the primary dashboard record. For storage cleanup use the full application archive above, which includes the independent workflow queues and confirmation ledger.</p><button class="pa-secondary" id="pa-export-backup" type="button">DOWNLOAD LEGACY DASHBOARD JSON</button><div class="pa-field"><label>Restore legacy dashboard JSON</label><input id="pa-import-backup" type="file" accept=".json,application/json"></div></div>
              <div class="pa-card"><b>Data safety</b><p class="pa-small">Do not clear Firefox website data or all localStorage manually. This dashboard intentionally excludes unrelated Bizom authentication/session values from application archives. The PDF report contains storage-key names and sizes only; the JSON archive is the data backup.</p></div>`
        };

        $('pa-content').innerHTML = descriptions[active] || descriptions.overview;

        const run = $('pa-run');
        if (run) run.addEventListener('click',runDiagnostics);

        const inspect = $('pa-inspect');
        if (inspect) inspect.addEventListener('click',runPageInspection);
        const armDateCapture = $('pa-arm-date-capture');
        if (armDateCapture) armDateCapture.addEventListener('click',armDatePanelCapture);

        const scanAllOrders = $('pa-scan-all-orders');
        if (scanAllOrders) scanAllOrders.addEventListener('click',runFullOrderScan);

        $('pa-content').querySelectorAll('[data-pa-capture-fulfilment]').forEach(button => {
            button.addEventListener('click',() => captureFulfilmentOrderDetail(button.getAttribute('data-pa-capture-fulfilment')));
        });
        const captureAllFulfilment = $('pa-capture-all-fulfilment');
        if (captureAllFulfilment) captureAllFulfilment.addEventListener('click',captureAllFulfilmentOrderDetails);
        const createProcurement = $('pa-create-procurement');
        if (createProcurement) createProcurement.addEventListener('click',createProcurementRequests);
        const v83Start = $('pa-v83-start');
        if (v83Start) v83Start.addEventListener('click',()=>startV83FulfilmentQueue(0));
        const v83TestOne = $('pa-v83-test-one');
        if (v83TestOne) v83TestOne.addEventListener('click',()=>startV83FulfilmentQueue(1));
        const v83Stop = $('pa-v83-stop');
        if (v83Stop) v83Stop.addEventListener('click',stopV83FulfilmentQueue);
        const v83ClearLock = $('pa-v83-clear-lock');
        if (v83ClearLock) v83ClearLock.addEventListener('click',clearVerifiedV83SubmissionLock);
        const exclusionStart=$('pa-exclusion-start');if(exclusionStart)exclusionStart.addEventListener('click',()=>startV83ExclusionFulfilment(0));
        const exclusionTest=$('pa-exclusion-test-one');if(exclusionTest)exclusionTest.addEventListener('click',()=>startV83ExclusionFulfilment(1));
        const exclusionStop=$('pa-exclusion-stop');if(exclusionStop)exclusionStop.addEventListener('click',()=>{const q=paV83Load();if(q.engine!=='V8.3_EXCLUSION'||!q.running){exclusionUiNotice='No exclusion queue is currently running.';render();return;}q.running=false;q.phase=q.submissionPending?'manual_check':'stopped';q.error=q.submissionPending?'Stopped with an unresolved submission lock. Verify the invoice before retrying.':'Exclusion queue stopped by user.';paV83SetState(q);exclusionUiNotice=q.error;render();});
        const exclusionClear=$('pa-exclusion-clear-lock');if(exclusionClear)exclusionClear.addEventListener('click',clearVerifiedV83SubmissionLock);
        const exclusionClearEdit=$('pa-exclusion-clear-edit-lock');if(exclusionClearEdit)exclusionClearEdit.addEventListener('click',clearVerifiedV83ExclusionEditLock);
        const exclusionName=$('pa-exclusion-name');if(exclusionName)exclusionName.addEventListener('change',e=>{exclusionProductName=e.target.value||'';persist();});
        const exclusionCode=$('pa-exclusion-code');if(exclusionCode)exclusionCode.addEventListener('change',e=>{exclusionSkuCode=e.target.value||'';persist();});
        const exclusionId=$('pa-exclusion-id');if(exclusionId)exclusionId.addEventListener('change',e=>{exclusionSkuId=e.target.value||'';persist();});
        const customStart = $('pa-custom-start');
        if (customStart) customStart.addEventListener('click',()=>startCustomSkuFulfilment(0));
        const customTestOne = $('pa-custom-test-one');
        if (customTestOne) customTestOne.addEventListener('click',()=>startCustomSkuFulfilment(1));
        const customStop = $('pa-custom-stop');
        if (customStop) customStop.addEventListener('click',stopCustomSkuFulfilment);
        const customClearLock = $('pa-custom-clear-lock');
        if (customClearLock) customClearLock.addEventListener('click',clearVerifiedCustomSubmissionLock);
        const allocationStart = $('pa-allocation-start');
        if (allocationStart) allocationStart.addEventListener('click',()=>startAllocationFulfilmentQueue(0));
        const allocationTestOne = $('pa-allocation-test-one');
        if (allocationTestOne) allocationTestOne.addEventListener('click',()=>startAllocationFulfilmentQueue(1));
        const allocationStop = $('pa-allocation-stop');
        if (allocationStop) allocationStop.addEventListener('click',stopAllocationFulfilmentQueue);
        const allocationClearLock = $('pa-allocation-clear-lock');
        if (allocationClearLock) allocationClearLock.addEventListener('click',clearVerifiedAllocationSubmissionLock);
        const customQueryInput = $('pa-custom-sku-query');
        if (customQueryInput) customQueryInput.addEventListener('change',event=>{customSkuQuery=event.target.value||'';persist();});
        const customSkuCodeInput = $('pa-custom-sku-code');
        if (customSkuCodeInput) customSkuCodeInput.addEventListener('change',event=>{customSkuCode=event.target.value||'';persist();});
        const customSkuIdInput = $('pa-custom-sku-id');
        if (customSkuIdInput) customSkuIdInput.addEventListener('change',event=>{customSkuId=event.target.value||'';persist();});
        const customUnitsInput = $('pa-custom-units');
        if (customUnitsInput) customUnitsInput.addEventListener('change',event=>{customSkuUnits=event.target.value||'';persist();});
        const customQuantityTypeInput = $('pa-custom-quantity-type');
        if (customQuantityTypeInput) customQuantityTypeInput.addEventListener('change',event=>{customSkuQuantityType=event.target.value==='CASES'?'CASES':'UNITS';persist();});
        const customModeInput = $('pa-custom-mode');
        if (customModeInput) customModeInput.addEventListener('change',event=>{customSkuMode=event.target.value==='REPLACE'?'REPLACE':'ADD_ONLY';persist();});
        $('pa-content').querySelectorAll('[data-pa-view-rep-orders]').forEach(button => {
            button.addEventListener('click',() => {
                const section = button.closest('details');
                if (section) section.open = !section.open;
            });
        });

        const acceptAllPlaced = $('pa-accept-all-placed');
        if (acceptAllPlaced) acceptAllPlaced.addEventListener('click',acceptAllPlacedOrders);

        const acceptOneTest = $('pa-accept-one-test');
        if (acceptOneTest) acceptOneTest.addEventListener('click',acceptOnePlacedOrderTest);

        const verifyAcceptance = $('pa-verify-acceptance');
        if (verifyAcceptance) verifyAcceptance.addEventListener('click',verifyPendingAcceptance);

        const captureOrders = $('pa-capture-orders');
        if (captureOrders) captureOrders.addEventListener('click',captureBizomOrders);

        const orderSearchInput = $('pa-order-search');
        if (orderSearchInput) orderSearchInput.addEventListener('input',event => {
            orderSearch = event.target.value || '';
            const cursor = event.target.selectionStart;
            render();
            const next = $('pa-order-search');
            if (next) {
                next.focus();
                try { next.setSelectionRange(cursor,cursor); } catch (_) {}
            }
        });

        const orderStateSelect = $('pa-order-state');
        if (orderStateSelect) orderStateSelect.addEventListener('change',event => {
            orderStateFilter = event.target.value || 'ALL';
            render();
        });

        const reviewScanButton=$('pa-review-scan-details');
        if(reviewScanButton)reviewScanButton.addEventListener('click',scanAllOrderReviewDetails);
        const reviewSearchInput=$('pa-review-search');
        if(reviewSearchInput)reviewSearchInput.addEventListener('input',event=>{
            reviewSearch=event.target.value||'';
            const cursor=event.target.selectionStart;
            render();
            const next=$('pa-review-search');
            if(next){next.focus();try{next.setSelectionRange(cursor,cursor);}catch(_){}}
        });
        const reviewStateSelect=$('pa-review-state');
        if(reviewStateSelect)reviewStateSelect.addEventListener('change',event=>{reviewStatusFilter=event.target.value||'ALL';render();});
        $('pa-content').querySelectorAll('[data-pa-review-remove]').forEach(input=>input.addEventListener('change',event=>{
            const orderId=String(event.target.getAttribute('data-pa-review-remove')||'');
            const lineKey=String(event.target.getAttribute('data-pa-review-line')||'');
            const record=orderReviewState.orders&&orderReviewState.orders[orderId];
            if(!record||!record.lines.some(line=>line.lineKey===lineKey)){reviewNotice='Review selection could not be matched to its saved product line. No change was saved.';render();return;}
            const previousKeys=Array.isArray(record.removeLineKeys)?record.removeLineKeys.slice():[];
            const selected=new Set(previousKeys);
            if(event.target.checked)selected.add(lineKey);else selected.delete(lineKey);
            record.removeLineKeys=[...selected];record.updatedAt=new Date().toISOString();
            try{paReviewSaveState();reviewNotice='Saved review decision for order '+orderId+'.';}catch(error){record.removeLineKeys=previousKeys;reviewNotice='Review decision could not be saved; the unsaved change was reverted. '+(error.message||error);}
            const scroll=$('pa-content')?.scrollTop||0;render();if($('pa-content'))$('pa-content').scrollTop=scroll;
        }));
        $('pa-content').querySelectorAll('[data-pa-review-hold]').forEach(input=>input.addEventListener('change',event=>{
            const orderId=String(event.target.getAttribute('data-pa-review-hold')||'');
            const record=orderReviewState.orders&&orderReviewState.orders[orderId];
            if(!record){reviewNotice='Order review record was not found. No change was saved.';render();return;}
            const previousHold=!!record.hold;
            record.hold=!!event.target.checked;record.updatedAt=new Date().toISOString();
            try{paReviewSaveState();reviewNotice=record.hold?'Order '+orderId+' placed on hold.':'Hold removed from order '+orderId+'.';}catch(error){record.hold=previousHold;reviewNotice='Order hold change could not be saved; the unsaved change was reverted. '+(error.message||error);}
            const scroll=$('pa-content')?.scrollTop||0;render();if($('pa-content'))$('pa-content').scrollTop=scroll;
        }));
        const reviewStart=$('pa-review-start');
        if(reviewStart)reviewStart.addEventListener('click',()=>startReviewedRemovalFulfilment(0));
        const reviewTest=$('pa-review-test-one');
        if(reviewTest)reviewTest.addEventListener('click',()=>startReviewedRemovalFulfilment(1));
        const reviewStop=$('pa-review-stop');
        if(reviewStop)reviewStop.addEventListener('click',stopReviewedRemovalFulfilment);
        const reviewClear=$('pa-review-clear-lock');
        if(reviewClear)reviewClear.addEventListener('click',clearVerifiedReviewSubmissionLock);
        const reviewRelease=$('pa-review-release');
        if(reviewRelease)reviewRelease.addEventListener('click',releasePausedReviewedQueue);
        const reviewRecordConfirmed=$('pa-review-record-confirmed');
        if(reviewRecordConfirmed)reviewRecordConfirmed.addEventListener('click',recordVerifiedReviewedCompletion);

        const scanInventory = $('pa-scan-bizom-inventory');
        if (scanInventory) scanInventory.addEventListener('click',scanBizomInventoryCatalogue);
        const inventorySearchInput = $('pa-inventory-search');
        if (inventorySearchInput) inventorySearchInput.addEventListener('input',event=>{
            inventorySearch=event.target.value||'';
            const cursor=event.target.selectionStart;
            render();
            const next=$('pa-inventory-search');
            if(next){next.focus();try{next.setSelectionRange(cursor,cursor);}catch(_){}}
        });
        const reconcileBizomStock = $('pa-reconcile-bizom-stock');
        if (reconcileBizomStock) reconcileBizomStock.addEventListener('click',reconcileBizomSaleableStockToWarehouse);

        const scanUsers = $('pa-scan-bizom-users');
        if (scanUsers) scanUsers.addEventListener('click',scanBizomUsersAndImportReps);

        const addRep = $('pa-add-rep');
        if (addRep) addRep.addEventListener('click',addRepresentative);

        const addSku = $('pa-add-sku');
        if (addSku) addSku.addEventListener('click',addSKU);

        const saveMove = $('pa-save-movement');
        if (saveMove) saveMove.addEventListener('click',saveMovement);

        const runOcr = $('pa-run-ocr');
        if (runOcr) runOcr.addEventListener('click',runOCR);

        const saveInvoice = $('pa-save-invoice');
        if (saveInvoice) saveInvoice.addEventListener('click',saveInvoiceReference);

        const exportBackupButton = $('pa-export-backup');
        if (exportBackupButton) exportBackupButton.addEventListener('click',exportBackup);

        $('pa-content').querySelectorAll('[data-pa-feature]').forEach(input=>{
            input.addEventListener('change',event=>changeFeatureSetting(event.target.getAttribute('data-pa-feature'),event.target.checked));
        });
        const inspectPageFromSettings=$('pa-inspect-page-from-settings');
        if(inspectPageFromSettings)inspectPageFromSettings.addEventListener('click',async()=>{
            active='diagnostics';
            render();
            await runPageInspection();
        });
        const refreshStorage=$('pa-refresh-storage');
        if(refreshStorage)refreshStorage.addEventListener('click',()=>{storageInventoryCache=null;storageActionNotice='Storage diagnostics refreshed.';render();});
        const printStorage=$('pa-print-storage-report');
        if(printStorage)printStorage.addEventListener('click',printStorageReport);
        const fullArchive=$('pa-export-full-app-archive');
        if(fullArchive)fullArchive.addEventListener('click',exportFullApplicationArchive);
        const importFullArchive=$('pa-import-full-archive');
        if(importFullArchive)importFullArchive.addEventListener('change',event=>{const file=event.target.files&&event.target.files[0];importFullApplicationArchiveFile(file);event.target.value='';});
        const cleanLogs=$('pa-clean-technical-logs');
        if(cleanLogs)cleanLogs.addEventListener('click',cleanupTechnicalLogs);
        const cleanOrderCache=$('pa-clean-order-cache');
        if(cleanOrderCache)cleanOrderCache.addEventListener('click',archiveAndClearOrderCache);

        const importBackupInput = $('pa-import-backup');
        if (importBackupInput) {
            importBackupInput.addEventListener('change',event => {
                const file = event.target.files && event.target.files[0];
                importBackupFile(file);
                event.target.value = '';
            });
        }
    }


    // ==================================================
    // ORDER REVIEW & COMPLIANCE - SEPARATE GUARDED QUEUE
    // Product details are scanned read-only. User decisions are saved in a
    // separate app-owned record. Only marked lines are removed from an edited
    // invoice, after strict live matching and before a separate submission.
    // ==================================================
    function paReviewNormalize(value) { return String(value||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' '); }
    function paReviewNumber(value) {
        const raw=String(value==null?'':value).replace(/[,₦\s]/g,'');
        if(raw==='')return 0;
        if(!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw))return null;
        const n=Number(raw);return Number.isFinite(n)?n:null;
    }
    function paReviewOptionalNumber(value, columnExists=true) {
        if (!columnExists || value === null || value === undefined || String(value).trim() === '') return null;
        return paReviewNumber(value);
    }
    function paReviewOptionalText(value, columnExists=true, maxLength=120) {
        if (!columnExists || value === null || value === undefined) return null;
        const text=String(value).replace(/\s+/g,' ').trim();
        return text ? text.slice(0,maxLength) : null;
    }
    function paReviewParseProductTable(headers, rows) {
        // Bizom's order-detail table is the source of the displayed stock/price
        // context. Missing optional columns remain null and are never fabricated.
        const keys=headers.map(value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,''));
        const indexOf=(...names)=>{for(const name of names){const index=keys.indexOf(name);if(index>=0)return index;}return -1;};
        const ix={
            sku:indexOf('skuid'), name:indexOf('skuname'), code:indexOf('skucode'),
            upc:indexOf('unitspercase'), innerPerCase:indexOf('innerpercase'), rsp:indexOf('rsp'),
            unitPrice:indexOf('unitprice'), fulfilledCases:indexOf('fulfilledquantitycase','fulfilledcase','fulfilledcases'),
            fulfilledUnits:indexOf('fulfilledquantityunit','fulfilledunit','fulfilledunits'),
            discountedPrice:indexOf('discountedprice'),
            availableCases:indexOf('availableinventorycase','availableinventorycases'),
            availableUnits:indexOf('availableinventoryunit','availableinventoryunits'),
            cases:indexOf('orderedcase','orderedcases'), units:indexOf('orderedunit','orderedunits'),
            amount:indexOf('amount'), discount:(()=>{const exact=headers.findIndex(value=>/^\s*discount\s*$/i.test(String(value||'')));return exact>=0?exact:indexOf('discountamount');})(),
            discountPercent:(()=>{const exact=headers.findIndex(value=>/discount.*%|%.*discount/i.test(String(value||'')));return exact>=0?exact:indexOf('discountpercent');})(),
            schemeDiscount:indexOf('schemediscount'), created:indexOf('created'), contractNo:indexOf('contractno')
        };
        if(ix.sku<0||ix.name<0||ix.cases<0||ix.units<0)throw new Error('Bizom product table does not expose the required SKU ID, SKU Name, Ordered Case and Ordered Unit columns.');
        const lines=[];
        rows.forEach((cells,rowIndex)=>{
            const cell=i=>i>=0?cells[i]:null;
            const skuId=String(cell(ix.sku)||'').trim();
            const name=String(cell(ix.name)||'').replace(/\s+/g,' ').trim();
            const rowText=cells.map(value=>String(value||'').trim()).filter(Boolean).join(' ');
            if(!skuId&&!name&&!rowText)return;
            // Some Bizom detail tables place a summary row inside tbody.
            // Ignore explicit Total rows, but never ignore a malformed SKU row.
            if(/^(?:grand\s+)?total$/i.test(skuId) && !name)return;
            if(!skuId||!name)throw new Error('Product row '+(rowIndex+1)+' has a missing SKU ID or product name. Review capture rejected.');
            const orderedCases=paReviewNumber(cell(ix.cases));
            const orderedUnits=paReviewNumber(cell(ix.units));
            const unitsPerCase=paReviewOptionalNumber(cell(ix.upc),ix.upc>=0);
            const fulfilledCases=paReviewOptionalNumber(cell(ix.fulfilledCases),ix.fulfilledCases>=0);
            const fulfilledUnits=paReviewOptionalNumber(cell(ix.fulfilledUnits),ix.fulfilledUnits>=0);
            const amount=paReviewOptionalNumber(cell(ix.amount),ix.amount>=0);
            const line={
                lineKey:skuId+'::'+(rowIndex+1), skuId, name,
                skuCode:paReviewOptionalText(cell(ix.code),ix.code>=0,80),
                unitsPerCase, innerPerCase:paReviewOptionalNumber(cell(ix.innerPerCase),ix.innerPerCase>=0),
                rsp:paReviewOptionalNumber(cell(ix.rsp),ix.rsp>=0),
                unitPrice:paReviewOptionalNumber(cell(ix.unitPrice),ix.unitPrice>=0),
                discountedPrice:paReviewOptionalNumber(cell(ix.discountedPrice),ix.discountedPrice>=0),
                availableInventoryCases:paReviewOptionalNumber(cell(ix.availableCases),ix.availableCases>=0),
                availableInventoryUnits:paReviewOptionalNumber(cell(ix.availableUnits),ix.availableUnits>=0),
                orderedCases, orderedUnits, fulfilledCases, fulfilledUnits, amount,
                discount:paReviewOptionalNumber(cell(ix.discount),ix.discount>=0),
                discountPercent:paReviewOptionalNumber(cell(ix.discountPercent),ix.discountPercent>=0),
                schemeDiscount:paReviewOptionalNumber(cell(ix.schemeDiscount),ix.schemeDiscount>=0),
                created:paReviewOptionalText(cell(ix.created),ix.created>=0,40),
                contractNo:paReviewOptionalText(cell(ix.contractNo),ix.contractNo>=0,80),
                rowIndex:rowIndex+1
            };
            if(orderedCases===null||orderedUnits===null)throw new Error('Product row '+(rowIndex+1)+' contains an unreadable ordered case or unit quantity. Review capture rejected.');
            lines.push(line);
        });
        if(!lines.length)throw new Error('No product lines were found in the verified Bizom product table.');
        return lines;
    }
    function paReviewParseOrderHtml(html, orderId) {
        const doc=new DOMParser().parseFromString(String(html||''),'text/html');
        const bodyText=String(doc.body?.textContent||'').replace(/\s+/g,' ').trim();
        const pageOrderMatch=bodyText.match(/Order\s*#?\s*(\d{4,})/i);
        if(pageOrderMatch&&String(pageOrderMatch[1])!==String(orderId))throw new Error('Bizom detail page identifies order '+pageOrderMatch[1]+', not '+orderId+'.');
        const candidates=[];
        for(const table of [...doc.querySelectorAll('table')].slice(0,40)){
            let headerRow=table.querySelector('thead tr:last-child')||null;
            if(!headerRow)headerRow=[...table.querySelectorAll('tr')].find(row=>row.querySelectorAll('th,td').length>=4&&/sku|product/i.test(row.textContent||''))||null;
            const headerCells=headerRow?[...headerRow.querySelectorAll('th,td')]:[];
            if(!headerCells.length)continue;
            const headers=headerCells.map(cell=>(cell.innerText||cell.textContent||'').replace(/\s+/g,' ').trim());
            const keys=headers.map(value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,''));
            const hasCore=['skuid','skuname','orderedcase','orderedunit'].every(key=>keys.includes(key));
            const hasQtyContext=keys.includes('unitspercase')||keys.includes('fulfilledquantitycase')||keys.includes('amount');
            if(!hasCore||!hasQtyContext)continue;
            let rowEls=[...table.querySelectorAll('tbody tr')].filter(row=>row!==headerRow&&!row.querySelector('th'));
            if(!rowEls.length)rowEls=[...table.querySelectorAll('tr')].filter(row=>row!==headerRow&&!row.querySelector('th'));
            const rows=rowEls.map(row=>[...row.querySelectorAll('td')].map(cell=>(cell.innerText||cell.textContent||'').replace(/\s+/g,' ').trim()));
            try{candidates.push({headers,lines:paReviewParseProductTable(headers,rows)});}catch(error){candidates.push({headers,error:error.message,lines:[]});}
        }
        if(candidates.length!==1)throw new Error('Expected exactly one clearly identified Bizom product-line table, but found '+candidates.length+'. Nothing was changed.');
        if(candidates[0].error)throw new Error(candidates[0].error);
        return candidates[0].lines;
    }
    function paReviewSaveState() {
        orderReviewState.version=1;orderReviewState.origin=location.origin;orderReviewState.updatedAt=new Date().toISOString();
        const serialized=JSON.stringify(orderReviewState);
        paSaveCriticalAppRecord(PA_ORDER_REVIEW_DATA_KEY,serialized,'Order Review decisions and product detail records');
        const check=JSON.parse(localStorage.getItem(PA_ORDER_REVIEW_DATA_KEY)||'null');
        if(localStorage.getItem(PA_ORDER_REVIEW_DATA_KEY)!==serialized||!check||check.version!==1||check.origin!==location.origin||Object.keys(check.orders||{}).length!==Object.keys(orderReviewState.orders||{}).length)throw new Error('Order Review data read-back did not exactly match the saved data.');
        return true;
    }
    function paReviewLoadQueue() { try{return JSON.parse(localStorage.getItem(PA_ORDER_REVIEW_QUEUE_KEY)||'null');}catch(_){return null;} }
    function paReviewNeedsManualRelease(queue) {
        return !!(queue && queue.status==='PAUSED' && (queue.stage==='REVIEW_REQUIRED' || (queue.stage==='SUBMISSION_UNKNOWN' && !queue.submissionPending) || (queue.stage==='MANUALLY_VERIFIED_UNLOCKED' && queue.invoiceEditStarted)) && String(queue.currentId||''));
    }
    function paReviewBlocksOtherWorkflows(queue) {
        return !!(queue && (queue.status==='RUNNING' || queue.submissionPending || paReviewNeedsManualRelease(queue) || (queue.status==='PAUSED' && ['CONFIRMED_LEDGER_SAVE_FAILED','SUBMITTING'].includes(queue.stage) && String(queue.currentId||''))));
    }
    function paReviewSaveQueue(queue) {
        queue.updatedAt=new Date().toISOString();
        const serialized=JSON.stringify(queue);
        paSaveCriticalAppRecord(PA_ORDER_REVIEW_QUEUE_KEY,serialized,'Reviewed-removal fulfillment queue');
        const check=JSON.parse(localStorage.getItem(PA_ORDER_REVIEW_QUEUE_KEY)||'null');
        const expectedPending=queue.submissionPending?String(queue.submissionPending.orderId||''):'';
        const savedPending=check&&check.submissionPending?String(check.submissionPending.orderId||''):'';
        if(localStorage.getItem(PA_ORDER_REVIEW_QUEUE_KEY)!==serialized||!check||check.queueId!==queue.queueId||check.status!==queue.status||check.stage!==queue.stage||check.index!==queue.index||check.currentId!==queue.currentId||!Array.isArray(check.plans)||check.plans.length!==queue.plans.length||expectedPending!==savedPending)throw new Error('Reviewed-removal queue read-back did not exactly match its order pointer, plan list, stage or submission lock.');
        storageInventoryCache=null;return true;
    }
    async function scanAllOrderReviewDetails() {
        if(reviewScanBusy||orderScanBusy||orderActionBusy)return;
        if(!featureIsEnabled('orderReview')){reviewNotice='Order Review & Compliance is deactivated in Settings.';render();return;}
        if(!orderScanMeta||!orderScanMeta.complete||!Array.isArray(orderScanMeta.orderIds)){reviewNotice='Run a complete all-pages order scan in Order Manager before scanning product details.';render();return;}
        if(!/\/orders\/newindex/i.test(location.pathname)){reviewNotice='Open Bizom Orders (/orders/newindex) before scanning order details.';render();return;}
        const ids=orderScanMeta.orderIds.map(String);
        if(!ids.length){reviewNotice='The current verified order scan contains no orders.';render();return;}
        if(ids.length>500){reviewNotice='This date range contains '+ids.length+' orders. Narrow the date range to 500 or fewer orders for one review scan, then scan the remaining date range separately.';render();return;}
        const byId=new Map(orderSnapshots.map(order=>[String(order.id),order]));
        const entries=ids.map(id=>byId.get(id));
        if(entries.some(order=>!order||!order.detailUrl)){reviewNotice='At least one order is missing a verified same-origin detail link. Run a fresh complete order scan or inspect the affected order links before review.';render();return;}
        reviewScanBusy=true;reviewScanProgress='Preparing '+ids.length+' order detail request(s)…';reviewNotice='Read-only review scan started. No order will be accepted, edited or submitted.';orderReviewState.scanMeta={complete:false,orderScanTimestamp:orderScanMeta.timestamp,dateRange:{start,end},expectedCount:ids.length,capturedCount:0,failedCount:0,startedAt:new Date().toISOString(),scannedAt:null,orderIds:ids};
        try{paReviewSaveState();}catch(error){reviewScanBusy=false;reviewNotice='Review scan could not start because its safety state could not be saved: '+(error.message||error);render();return;}
        render();let captured=0,failed=0;const issues=[];
        try{
            for(let i=0;i<entries.length;i++){
                const order=entries[i];const id=String(order.id);reviewScanProgress=(i+1)+' / '+entries.length+' · Order '+id;
                const progress=$('pa-review-scan-progress');if(progress)progress.textContent=reviewScanProgress;
                try{
                    const url=new URL(order.detailUrl,location.origin);
                    const detailPathMatch=url.pathname.match(/^\/orders\/view\/(\d+)(?:\/|$)/);
                    if(url.origin!==location.origin||!detailPathMatch||String(detailPathMatch[1])!==id)throw new Error('Order detail URL failed same-origin or order-ID validation.');
                    const response=await fetch(url.href,{method:'GET',credentials:'same-origin',headers:{'Accept':'text/html'}});
                    if(!response.ok)throw new Error('Bizom returned HTTP '+response.status+'.');
                    const finalUrl=new URL(response.url||url.href,location.origin);
                    const finalPathMatch=finalUrl.pathname.match(/^\/orders\/view\/(\d+)(?:\/|$)/);
                    if(finalUrl.origin!==location.origin||!finalPathMatch||String(finalPathMatch[1])!==id)throw new Error('Bizom redirected away from the expected order detail page.')
                    const html=await response.text();
                    const lines=paReviewParseOrderHtml(html,id);
                    const previous=orderReviewState.orders[id];
                    const previousByKey=new Map((previous&&previous.lines||[]).map(line=>[line.lineKey,line]));
                    const decisions=[];
                    const savedLines=lines.map(line=>{
                        const old=previousByKey.get(line.lineKey);
                        const same=old&&String(old.skuId)===String(line.skuId)&&paReviewNormalize(old.name)===paReviewNormalize(line.name);
                        if(same&&previous.removeLineKeys?.includes(line.lineKey))decisions.push(line.lineKey);
                        return line;
                    });
                    orderReviewState.orders[id]={orderId:id,status:normalizeOrderStatus(orderField(order,'Order State')),representative:orderField(order,'User'),outlet:orderField(order,'OUTLET'),amount:orderField(order,'Amount'),orderDate:orderField(order,'Order Date'),detailUrl:url.href,capturedAt:new Date().toISOString(),lines:savedLines,removeLineKeys:decisions,hold:!!previous?.hold,executionStatus:previous?.executionStatus||'NOT_SUBMITTED',issue:''};
                    captured++;
                }catch(error){
                    failed++;issues.push('Order '+id+': '+(error.message||String(error)));
                    const previous=orderReviewState.orders[id];
                    orderReviewState.orders[id]={orderId:id,status:normalizeOrderStatus(orderField(order,'Order State')),representative:orderField(order,'User'),outlet:orderField(order,'OUTLET'),amount:orderField(order,'Amount'),orderDate:orderField(order,'Order Date'),detailUrl:order.detailUrl,capturedAt:new Date().toISOString(),lines:previous?.lines||[],removeLineKeys:previous?.removeLineKeys||[],hold:!!previous?.hold,executionStatus:previous?.executionStatus||'NOT_SUBMITTED',issue:error.message||String(error)};
                }
                orderReviewState.scanMeta.capturedCount=captured;orderReviewState.scanMeta.failedCount=failed;
                try{paReviewSaveState();}catch(saveError){throw new Error('Stopping because Order Review data could not be saved after order '+id+'. Previous review records remain in storage. '+(saveError.message||saveError));}
                if((i+1)%5===0||i===entries.length-1){render();await new Promise(resolve=>setTimeout(resolve,150));}
                else await new Promise(resolve=>setTimeout(resolve,120));
            }
            orderReviewState.scanMeta.complete=failed===0&&captured===entries.length;
            orderReviewState.scanMeta.scannedAt=new Date().toISOString();
            orderReviewState.scanMeta.issues=issues.slice(0,100);
            paReviewSaveState();
            reviewNotice=orderReviewState.scanMeta.complete?'PRODUCT DETAIL SCAN COMPLETE — '+captured+' of '+entries.length+' orders have verified product lines. Review selections are saved locally.':'PRODUCT DETAIL SCAN INCOMPLETE — '+captured+' captured, '+failed+' failed. Reviewed fulfillment remains locked until every order detail in this scan is captured.';
        }catch(error){
            orderReviewState.scanMeta.complete=false;orderReviewState.scanMeta.scannedAt=new Date().toISOString();orderReviewState.scanMeta.issues=issues.slice(0,100);
            try{paReviewSaveState();}catch(_){}
            reviewNotice='PRODUCT DETAIL SCAN STOPPED: '+(error.message||String(error));
        }finally{reviewScanBusy=false;reviewScanProgress='';render();}
    }
    function paReviewGetCurrentPlan(queue,orderId) {
        if(!queue||!Array.isArray(queue.plans))return null;
        const plan=queue.plans[Number(queue.index||0)];
        return plan&&String(plan.orderId)===String(orderId)&&String(queue.currentId)===String(orderId)?plan:null;
    }
    function paReviewAssertActive(orderId) {
        const q=paReviewLoadQueue();const plan=paReviewGetCurrentPlan(q,orderId);
        if(!featureIsEnabled('orderReview'))throw new Error('Order Review & Compliance was deactivated. No further invoice action will be taken.');
        if(!q||q.status!=='RUNNING'||!plan)throw new Error('Reviewed-removal queue was stopped or its saved order pointer changed.');
        const route=String(location.pathname||'').match(/^\/orders\/editfromindex\/(\d+)/);
        if(!route||String(route[1])!==String(orderId)||new URLSearchParams(location.search).get('pa_review')!=='1')throw new Error('Current Bizom invoice page does not match reviewed order '+orderId+'.');
        if(q.submissionPending)throw new Error('A reviewed-removal submission lock is active. No second Submit action will be sent.');
        if(q.stage!=='READY')throw new Error('Reviewed-removal queue stage changed to '+String(q.stage)+'.');
        return {queue:q,plan};
    }
    function paReviewStatus(message) { reviewNotice=String(message||'');const el=$('pa-review-queue-status');if(el)el.textContent=reviewNotice; }
    function paReviewRecordLineIdentity(row) { return {skuId:String(row.skuId||''),name:String(row.name||''),norm:paReviewNormalize(row.name),cases:String(row.caseInput?.value??''),units:String(row.unitInput?.value??''),upc:Number(row.unitsPerCase)}; }
    function paReviewFindLine(rows,line) {
        const sku=String(line.skuId||'');const name=paReviewNormalize(line.name);
        return rows.filter(row=>String(row.skuId||'')===sku&&paReviewNormalize(row.name)===name);
    }
    async function paReviewUpdateTotalAndGetSubmit(orderId) {
        const update=document.querySelector('#updatetotal');
        if(!update||!paV83Visible(update)||update.disabled)throw new Error('Bizom Update Total control (#updatetotal) was not found or is disabled.');
        paReviewAssertActive(orderId);paV83ClickElement(update);
        const began=Date.now();let previous=NaN,stable=0,total=0;
        while(Date.now()-began<30000){
            const field=document.querySelector('#roundedamount');const raw=field?(field.value||field.textContent||''):'';const n=Number(String(raw).replace(/[^0-9.\-]/g,''));
            total=Number.isFinite(n)?n:0;if(total>0&&Number.isFinite(previous)&&Math.abs(total-previous)<0.01)stable++;else stable=total>0?1:0;previous=total;
            if(Date.now()-began>=1800&&stable>=4)break;await paV83Sleep(350);
        }
        if(!(total>0)||stable<4)throw new Error('Bizom invoice total did not settle after Update Total. Reviewed invoice was not submitted.');
        paReviewAssertActive(orderId);
        const submit=await paV83WaitFor(()=>{const el=document.querySelector('#OrderSubmit');return el&&paV83Visible(el)&&!el.disabled?el:null;},15000,250);
        if(!submit)throw new Error('Bizom Submit button did not become visible and enabled. No submission was made.');
        paReviewAssertActive(orderId);return {total,submit};
    }
    async function paReviewAdvance(orderId,outcome,total,removedLines) {
        const q=paReviewLoadQueue();const plan=paReviewGetCurrentPlan(q,orderId);
        if(!q||!plan||!q.submissionPending||String(q.submissionPending.orderId)!==String(orderId))throw new Error('Reviewed queue pointer or submission lock did not match the confirmed order. Progression stopped.');
        const ledgerSaved=paRecordConfirmedOrder(orderId,'ORDER_REVIEW_REMOVAL',{removedLines:removedLines.map(line=>({skuId:line.skuId,name:line.name})),message:outcome.message,total});
        if(!ledgerSaved){q.status='PAUSED';q.stage='CONFIRMED_LEDGER_SAVE_FAILED';q.pauseReason='Bizom returned a success response, but the local confirmed-order ledger could not be verified. The submission lock is retained. Do not retry this order.';paReviewSaveQueue(q);paReviewStatus(q.pauseReason);return;}
        q.completedIds=Array.isArray(q.completedIds)?q.completedIds:[];if(!q.completedIds.includes(String(orderId)))q.completedIds.push(String(orderId));
        q.invoiceEditStarted=false;q.editedLineKeys=[];q.lastResult={orderId:String(orderId),message:outcome.message,total:Number(total),removedLines:removedLines.map(line=>({skuId:line.skuId,name:line.name})),confirmedAt:new Date().toISOString()};
        q.submissionPending=null;q.index=Number(q.index||0)+1;
        const review=orderReviewState.orders[String(orderId)];if(review){review.executionStatus='CONFIRMED';review.executedAt=new Date().toISOString();review.removedLines=removedLines.map(line=>({skuId:line.skuId,name:line.name}));try{paReviewSaveState();}catch(error){console.warn('Review decision archive status could not be updated after confirmation:',error);}}
        if(q.status!=='RUNNING'){
            q.status='PAUSED';q.stage='STOPPED_AFTER_CONFIRMED_ORDER';q.currentId='';q.pauseReason='Stop was requested while Bizom processed this order. The confirmed order was recorded; no next order was opened.';paReviewSaveQueue(q);paReviewStatus(q.pauseReason);return;
        }
        if(q.index>=q.plans.length){q.status='COMPLETED';q.stage='DONE';q.currentId='';paReviewSaveQueue(q);paReviewStatus('REVIEWED REMOVAL QUEUE COMPLETE — '+q.completedIds.length+' order(s) confirmed.');return;}
        q.currentId=String(q.plans[q.index].orderId);q.stage='READY';paReviewSaveQueue(q);
        const nextUrl=new URL('/orders/editfromindex/'+encodeURIComponent(q.currentId)+'?pa_review=1',location.origin);
        if(nextUrl.origin!==location.origin)throw new Error('Next reviewed order failed same-origin validation.');
        paReviewStatus('Order '+orderId+' confirmed. Opening reviewed order '+(q.index+1)+' of '+q.plans.length+'.');location.href=nextUrl.href;
    }
    async function paReviewProcessCurrentOrderCore() {
        const match=String(location.pathname||'').match(/^\/orders\/editfromindex\/(\d+)/);
        if(!match||new URLSearchParams(location.search).get('pa_review')!=='1')return;
        const orderId=String(match[1]);const q=paReviewLoadQueue();
        if(!q||q.status!=='RUNNING')return;
        if(!featureIsEnabled('orderReview')){q.status='PAUSED';q.stage='FEATURE_DISABLED';q.pauseReason='Order Review & Compliance was deactivated in Settings. The queue was paused before any invoice action.';paReviewSaveQueue(q);reviewNotice=q.pauseReason;return;}
        // A page reload can occur after the queue saved its pre-submit lock but
        // before Bizom's result was received. Detect that state BEFORE requiring
        // the READY stage; never let a reload turn an unresolved submit into a
        // fresh attempt, and keep the lock available for manual verification.
        if(q.submissionPending||q.stage==='SUBMITTING'||q.stage==='SUBMISSION_UNKNOWN'){
            q.status='PAUSED';q.stage='SUBMISSION_UNKNOWN';q.pauseReason='A reviewed-removal submission may already have been sent. Check this exact order in Bizom before attempting any retry. The submission lock has been retained.';paReviewSaveQueue(q);paReviewStatus(q.pauseReason);return;
        }
        if(q.stage!=='READY'){
            q.status='PAUSED';q.stage='REVIEW_REQUIRED';q.pauseReason='The saved reviewed-removal queue was not at the READY stage ('+String(q.stage)+'). No invoice action was attempted.';paReviewSaveQueue(q);paReviewStatus(q.pauseReason);return;
        }
        if(q.invoiceEditStarted || (Array.isArray(q.editedLineKeys)&&q.editedLineKeys.length)){
            q.status='PAUSED';q.stage='REVIEW_REQUIRED';q.pauseReason='This reviewed invoice was interrupted after editing began. Check the invoice directly in Bizom. No automatic continuation or submission will occur.';paReviewSaveQueue(q);paReviewStatus(q.pauseReason);return;
        }
        let invoiceMutationStarted=false;
        try{
            const active=paReviewAssertActive(orderId);const plan=active.plan;
            if(!Array.isArray(plan.removeLines)||!plan.removeLines.length||plan.removeLines.length>=Number(plan.sourceLineCount||0))throw new Error('Saved review plan is invalid or would remove every invoice line.');
            paReviewStatus('Order '+orderId+': waiting for Bizom invoice product rows…');
            let rows=await paV83WaitFor(()=>{const found=paCustomGetRows();return found.length?found:null;},30000,300);
            if(!rows)throw new Error('Bizom invoice product rows did not load within 30 seconds. No line was changed.');
            paReviewAssertActive(orderId);
            if(rows.length!==Number(plan.sourceLineCount))throw new Error('Live invoice has '+rows.length+' product rows but the reviewed scan captured '+plan.sourceLineCount+'. Refreshed details are required; no line was removed.');
            if(rows.some(row=>!row.skuId||!row.name))throw new Error('At least one live invoice row has no verifiable SKU ID or product name. No removal was made.');
            const identityCounts=new Map();rows.forEach(row=>{const key=String(row.skuId)+'|'+paReviewNormalize(row.name);identityCounts.set(key,(identityCounts.get(key)||0)+1);});
            if([...identityCounts.values()].some(count=>count!==1))throw new Error('The live invoice contains duplicate SKU/name lines. This reviewed plan cannot distinguish them safely. No line was removed.');
            if(!Array.isArray(plan.sourceLines)||plan.sourceLines.length!==rows.length)throw new Error('The saved review plan has no complete source-line fingerprint. Rescan product details before reviewed fulfillment.');
            for(const expected of plan.sourceLines){
                const matches=paReviewFindLine(rows,expected);
                if(matches.length!==1)throw new Error('The live invoice no longer matches the scanned product list for '+expected.name+'. No line was removed.');
                const live=paReviewRecordLineIdentity(matches[0]);
                const liveCases=Number(String(live.cases).replace(/,/g,''));
                const liveUnits=Number(String(live.units).replace(/,/g,''));
                if(!Number.isFinite(liveCases)||!Number.isFinite(liveUnits)||liveCases!==Number(expected.orderedCases)||liveUnits!==Number(expected.orderedUnits))throw new Error('The live quantities for '+expected.name+' differ from the reviewed scan. Expected '+expected.orderedCases+' case(s) + '+expected.orderedUnits+' unit(s); live invoice shows '+live.cases+' case(s) + '+live.units+' unit(s). Rescan and review again; no line was removed.');
                if(expected.unitsPerCase!==null&&Number.isFinite(expected.unitsPerCase)&&Number(expected.unitsPerCase)>0&&Number(live.upc)!==Number(expected.unitsPerCase))throw new Error('Units-per-case for '+expected.name+' changed since review. No line was removed.');
            }
            const removeTargets=[];
            for(const item of plan.removeLines){
                const matches=paReviewFindLine(rows,item);
                if(matches.length!==1)throw new Error('Marked product '+item.name+' (SKU '+item.skuId+') matched '+matches.length+' live invoice rows. No line was removed.');
                const control=paCustomRemoveControl(matches[0].tr);
                if(!control)throw new Error('Marked product '+item.name+' has no verifiable Remove control. No line was removed.');
                removeTargets.push({skuId:String(item.skuId),name:String(matches[0].name)});
            }
            const keepTargets=rows.filter(row=>!removeTargets.some(item=>String(item.skuId)===String(row.skuId)&&paReviewNormalize(item.name)===paReviewNormalize(row.name))).map(paReviewRecordLineIdentity);
            if(!keepTargets.length)throw new Error('The review would leave an empty invoice. The order has been held; no submission was made.');
            paReviewStatus('Order '+orderId+': preflight passed. Removing '+removeTargets.length+' marked product line(s); keeping '+keepTargets.length+' line(s)…');
            const editMarker=paReviewLoadQueue();if(!editMarker||editMarker.status!=='RUNNING'||String(editMarker.currentId)!==orderId||editMarker.stage!=='READY')throw new Error('Reviewed queue changed before the first invoice edit. No product line was removed.');
            editMarker.invoiceEditStarted=true;editMarker.invoiceEditStartedAt=new Date().toISOString();editMarker.editedLineKeys=[];paReviewSaveQueue(editMarker);invoiceMutationStarted=true;
            for(const item of removeTargets){
                paReviewAssertActive(orderId);rows=paCustomGetRows();const matches=paReviewFindLine(rows,item);
                if(matches.length!==1)throw new Error('Before removal, product '+item.name+' matched '+matches.length+' live rows. Stopping safely.');
                const row=matches[0];const control=paCustomRemoveControl(row.tr);if(!control)throw new Error('Remove control for '+item.name+' disappeared.');
                const before=rows.length;paV83ClickElement(control);await paV83Sleep(1200);await paV83CloseTopModal();
                const verified=await paV83WaitFor(()=>{const after=paCustomGetRows();return after.length===before-1&&paReviewFindLine(after,item).length===0?after:null;},15000,250);
                if(!verified)throw new Error('Bizom did not verify removal of '+item.name+' (SKU '+item.skuId+'). Submission cancelled.');
                const afterRemoval=paReviewLoadQueue();if(!afterRemoval||afterRemoval.status!=='RUNNING'||String(afterRemoval.currentId)!==orderId||!afterRemoval.invoiceEditStarted)throw new Error('Reviewed invoice edit marker changed after a product removal. Manual verification is required.');
                afterRemoval.editedLineKeys=Array.isArray(afterRemoval.editedLineKeys)?afterRemoval.editedLineKeys:[];if(!afterRemoval.editedLineKeys.includes(item.skuId+'|'+paReviewNormalize(item.name)))afterRemoval.editedLineKeys.push(item.skuId+'|'+paReviewNormalize(item.name));paReviewSaveQueue(afterRemoval);
                paReviewAssertActive(orderId);
            }
            rows=paCustomGetRows();
            if(rows.length!==keepTargets.length)throw new Error('After removal, invoice row count is '+rows.length+'; expected '+keepTargets.length+'. Submission cancelled.');
            for(const kept of keepTargets){
                const matches=paReviewFindLine(rows,kept);
                if(matches.length!==1)throw new Error('A retained product row '+kept.name+' is missing or duplicated after removal. Submission cancelled.');
                const live=paReviewRecordLineIdentity(matches[0]);
                if(live.cases!==kept.cases||live.units!==kept.units||live.upc!==kept.upc)throw new Error('A retained product quantity changed unexpectedly for '+kept.name+'. Submission cancelled.');
            }
            for(const item of removeTargets)if(paReviewFindLine(rows,item).length!==0)throw new Error('A marked product remains on the invoice: '+item.name+'. Submission cancelled.');
            paReviewAssertActive(orderId);const payment=await paReviewUpdateTotalAndGetSubmit(orderId);
            rows=paCustomGetRows();if(rows.length!==keepTargets.length)throw new Error('Invoice product count changed after Update Total. Submission cancelled.');
            for(const kept of keepTargets){const matches=paReviewFindLine(rows,kept);if(matches.length!==1)throw new Error('Retained product '+kept.name+' could not be verified after Update Total.');const live=paReviewRecordLineIdentity(matches[0]);if(live.cases!==kept.cases||live.units!==kept.units||live.upc!==kept.upc)throw new Error('Retained quantity changed after Update Total for '+kept.name+'.');}
            const baseline=paV83CaptureResultBaseline();const latest=paReviewLoadQueue();
            if(!latest||latest.status!=='RUNNING'||String(latest.currentId)!==orderId||latest.stage!=='READY')throw new Error('Reviewed queue changed before submission. Submit was not clicked.');
            latest.stage='SUBMITTING';latest.submissionPending={orderId,stage:'reviewed removal',time:new Date().toISOString()};paReviewSaveQueue(latest);
            paReviewStatus('Order '+orderId+': '+removeTargets.length+' marked line(s) removed and verified. Total ₦'+payment.total.toLocaleString('en-NG')+'. Waiting for Bizom confirmation…');
            const responsePromise=paV83WaitForResult(60000,baseline);
            try{paV83ClickElement(payment.submit);}catch(error){paV83CancelResultWait();await responsePromise;throw error;}
            const outcome=await responsePromise;
            if(outcome.kind==='success'){await paV83CloseResponseModal(outcome);await paReviewAdvance(orderId,outcome,payment.total,removeTargets);return;}
            const latestQueue=paReviewLoadQueue()||latest;latestQueue.status='PAUSED';latestQueue.stage=outcome.kind==='unknown'?'SUBMISSION_UNKNOWN':'REVIEW_REQUIRED';latestQueue.pauseReason=outcome.message||'No clear Bizom result was received after reviewed invoice submission.';
            if(outcome.kind!=='unknown')latestQueue.submissionPending=null;paReviewSaveQueue(latestQueue);await paV83CloseResponseModal(outcome);paReviewStatus('REVIEWED REMOVAL QUEUE PAUSED — '+latestQueue.pauseReason+(outcome.kind==='unknown'?' Submission lock retained; do not retry until Bizom is checked.':''));
        }catch(error){
            const latest=paReviewLoadQueue()||q;if(latest.status==='RUNNING'){latest.status='PAUSED';latest.stage=latest.submissionPending?'SUBMISSION_UNKNOWN':((invoiceMutationStarted||latest.invoiceEditStarted)?'REVIEW_REQUIRED':'PRECHECK_FAILED');latest.pauseReason=error.message||String(error);try{paReviewSaveQueue(latest);}catch(_) {}}
            paReviewStatus('REVIEWED REMOVAL QUEUE PAUSED SAFELY — '+(error.message||String(error)));paV83ScanPage('Reviewed removal stopped for order '+orderId+': '+(error.message||String(error)));
        }
    }
    async function paReviewProcessCurrentOrder() {
        if(paReviewMainBusy)return;paReviewMainBusy=true;
        try{await paReviewProcessCurrentOrderCore();}finally{paReviewMainBusy=false;}
    }
    function paReviewBuildPlans(reviewRecords, latestOrders, completedIds=[]) {
        const plans=[];
        const completed=new Set((completedIds||[]).map(String));
        const stats={skippedPlaced:0,skippedHeld:0,skippedEmpty:0,skippedComplete:0,skippedAmbiguous:0,skippedInvalid:0,skippedOther:0};
        for(const record of reviewRecords||[]) {
            if(!record||record.issue||!Array.isArray(record.lines)||!record.lines.length){stats.skippedInvalid++;continue;}
            const id=String(record.orderId||'');
            const snapshot=(latestOrders||{})[id];
            const status=normalizeOrderStatus(snapshot?.status||record.status);
            const removeKeys=new Set(record.removeLineKeys||[]);
            if(record.hold){stats.skippedHeld++;continue;}
            if(!removeKeys.size)continue;
            if(status==='Placed'){stats.skippedPlaced++;continue;}
            if(!['Accepted','Partially Fulfilled'].includes(status)){stats.skippedOther++;continue;}
            if(completed.has(id)){stats.skippedComplete++;continue;}
            const removeLines=record.lines.filter(line=>removeKeys.has(line.lineKey)).map(line=>({lineKey:line.lineKey,skuId:String(line.skuId),name:String(line.name)}));
            if(!removeLines.length)continue;
            if(removeLines.length>=record.lines.length){stats.skippedEmpty++;continue;}
            const identityCounts=new Map();
            record.lines.forEach(line=>{const key=String(line.skuId)+'|'+paReviewNormalize(line.name);identityCounts.set(key,(identityCounts.get(key)||0)+1);});
            if(removeLines.some(line=>(identityCounts.get(String(line.skuId)+'|'+paReviewNormalize(line.name))||0)!==1)){stats.skippedAmbiguous++;continue;}
            if(!snapshot||!snapshot.detailUrl||!/^\d+$/.test(id)){stats.skippedAmbiguous++;continue;}
            let verifiedDetailUrl;
            try{verifiedDetailUrl=new URL(String(snapshot.detailUrl),location.origin);}catch(_){stats.skippedAmbiguous++;continue;}
            const detailMatch=verifiedDetailUrl.pathname.match(/^\/orders\/view\/(\d+)(?:\/|$)/);
            if(verifiedDetailUrl.origin!==location.origin||!detailMatch||String(detailMatch[1])!==id){stats.skippedAmbiguous++;continue;}
            const sourceLines=record.lines.map(line=>({skuId:String(line.skuId),name:String(line.name),orderedCases:Number(line.orderedCases),orderedUnits:Number(line.orderedUnits),unitsPerCase:line.unitsPerCase===null||line.unitsPerCase===undefined?null:Number(line.unitsPerCase)}));
            if(sourceLines.some(line=>!Number.isFinite(line.orderedCases)||line.orderedCases<0||!Number.isFinite(line.orderedUnits)||line.orderedUnits<0||!line.skuId||!line.name)){stats.skippedInvalid++;continue;}
            plans.push({orderId:id,status,detailUrl:verifiedDetailUrl.href,sourceLineCount:record.lines.length,sourceLines,removeLines,reviewCapturedAt:record.capturedAt});
        }
        return {plans,stats};
    }

    async function startReviewedRemovalFulfilment(limit=0) {
        if(!featureIsEnabled('orderReview')){reviewNotice='Order Review & Compliance is deactivated in Settings.';render();return;}
        if(orderActionBusy||orderScanBusy||reviewScanBusy){reviewNotice='Wait for the current scan or order action to finish.';render();return;}
        if(!/^\/orders\/newindex/i.test(location.pathname)){reviewNotice='Open Bizom Orders (/orders/newindex) before starting reviewed removal fulfillment.';render();return;}
        const scan=orderReviewState.scanMeta;
        if(!scan||!scan.complete||!orderScanMeta||!orderScanMeta.complete||scan.orderScanTimestamp!==orderScanMeta.timestamp||scan.dateRange?.start!==start||scan.dateRange?.end!==end){reviewNotice='A complete current order scan and matching complete product-detail scan are required. Rescan orders and product details before starting.';render();return;}
        const v83=paV83Load(),custom=paCustomLoadQueue(),allocation=paAllocationLoadQueue(),old=paReviewLoadQueue();
        if(v83.running||v83.submissionPending||paV83HasExclusionEditLock()||custom?.status==='RUNNING'||custom?.submissionPending||allocation?.status==='RUNNING'||allocation?.submissionPending||paReviewBlocksOtherWorkflows(old)){reviewNotice='Another fulfillment queue is running, or a previous invoice needs manual verification and release. Resolve it before starting reviewed removal.';render();return;}
        const latestOrders={};
        orderSnapshots.forEach(order=>{latestOrders[String(order.id)]={status:normalizeOrderStatus(orderField(order,'Order State')),detailUrl:order.detailUrl};});
        const candidateRecords=(scan.orderIds||[]).map(id=>orderReviewState.orders[String(id)]).filter(Boolean);
        const completionIds=(scan.orderIds||[]).filter(id=>paIsLocallyConfirmedComplete(id)).map(String);
        const built=paReviewBuildPlans(candidateRecords,latestOrders,completionIds);
        const plans=built.plans,stats=built.stats;
        const skippedPlaced=stats.skippedPlaced,skippedHeld=stats.skippedHeld,skippedEmpty=stats.skippedEmpty,skippedComplete=stats.skippedComplete,skippedAmbiguous=stats.skippedAmbiguous;
        const selected=Number.isSafeInteger(limit)&&limit>0?plans.slice(0,limit):plans;
        if(!selected.length){reviewNotice='No executable reviewed orders found. Accepted/Partial status, current scan, unique line matching, a kept product line and no HOLD are required. Skipped: '+skippedPlaced+' Placed, '+skippedHeld+' held, '+skippedEmpty+' all-lines-marked, '+skippedComplete+' already completed, '+skippedAmbiguous+' ambiguous/missing, '+stats.skippedInvalid+' invalid detail record(s), '+stats.skippedOther+' other status.';render();return;}
        const removeCount=selected.reduce((sum,plan)=>sum+plan.removeLines.length,0);
        const testLabel=limit>0?'TEST MODE: only the first eligible reviewed order will be processed.\n\n':'';
        const confirmed=window.confirm('START REVIEWED REMOVAL FULFILLMENT?\n\n'+testLabel+'Orders to edit and submit: '+selected.length+'\nProduct lines to remove: '+removeCount+'\nOrders held/skipped: '+(skippedPlaced+skippedHeld+skippedEmpty+skippedComplete+skippedAmbiguous)+'\n\nOnly the checked product lines will be removed. All other invoice product lines and their quantities must remain exactly as verified. An order with no remaining products will never be submitted. Continue?');
        if(!confirmed)return;
        const queue={version:1,queueId:makeId('REVQ'),engine:'ORDER_REVIEW_REMOVAL_V1',status:'RUNNING',stage:'READY',plans:selected,index:0,currentId:selected[0].orderId,completedIds:[],submissionPending:null,invoiceEditStarted:false,editedLineKeys:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),dateRange:{start,end},reviewScanTimestamp:scan.scannedAt};
        try{paReviewSaveQueue(queue);}catch(error){reviewNotice='Reviewed-removal queue was not started because its safety state could not be saved: '+(error.message||error);render();return;}
        reviewNotice='Reviewed-removal queue saved. Opening order '+queue.currentId+'.';active='review';render();
        const first=new URL('/orders/editfromindex/'+encodeURIComponent(queue.currentId)+'?pa_review=1',location.origin);
        if(first.origin!==location.origin){queue.status='PAUSED';queue.stage='URL_REJECTED';queue.pauseReason='First reviewed order URL failed same-origin validation.';paReviewSaveQueue(queue);reviewNotice=queue.pauseReason;render();return;}
        location.href=first.href;
    }
    function stopReviewedRemovalFulfilment() {
        const q=paReviewLoadQueue();if(!q||q.status!=='RUNNING'){reviewNotice='No reviewed-removal queue is currently running.';render();return;}
        const activeInvoicePage=/^\/orders\/editfromindex\/\d+/.test(location.pathname)&&new URLSearchParams(location.search).get('pa_review')==='1';
        q.status='PAUSED';q.stage=q.submissionPending?'SUBMISSION_UNKNOWN':(paReviewMainBusy||activeInvoicePage?'REVIEW_REQUIRED':'STOPPED');
        q.pauseReason=q.submissionPending?'Stop requested while a Bizom submission is unresolved. Verify this exact order before continuing.':(paReviewMainBusy||activeInvoicePage?'Stopped on the reviewed invoice page. Verify the invoice in Bizom, return to Orders, then use the manual release control before starting another workflow.':'Stopped by user. No next order will be opened.');
        paReviewSaveQueue(q);reviewNotice=q.pauseReason;render();
    }
    function recordVerifiedReviewedCompletion() {
        const q=paReviewLoadQueue();
        const recoverable=!!(q&&q.status!=='RUNNING'&&((q.stage==='CONFIRMED_LEDGER_SAVE_FAILED'&&q.submissionPending)||(q.stage==='SUBMISSION_UNKNOWN'&&!q.submissionPending&&q.currentId)));
        if(!recoverable){reviewNotice='No confirmed-order recovery is awaiting verification.';render();return;}
        if(!/^\/orders\/newindex/i.test(location.pathname)){reviewNotice='Open Bizom Orders and verify the exact order status before recording its confirmed completion.';render();return;}
        const orderId=String(q.submissionPending?.orderId||q.currentId||'');
        if(!/^\d+$/.test(orderId)){reviewNotice='The unresolved order ID is invalid. No ledger record was written.';render();return;}
        const hadPositiveResponse=q.stage==='CONFIRMED_LEDGER_SAVE_FAILED'&&!!q.submissionPending;
        const verificationPrompt=hadPositiveResponse
            ? 'The previous run received a positive Bizom success response, but the local completion ledger could not be saved. Check this exact order in Bizom and confirm that it is Fulfilled before continuing.'
            : 'The previous run did not leave a verified success record. Check this exact order directly in Bizom and continue ONLY if its current state is clearly Fulfilled. If its state is unclear, cancel and investigate; do not guess.';
        if(!window.confirm('RECORD ORDER '+orderId+' AS MANUALLY VERIFIED FULFILLED?\n\n'+verificationPrompt+'\n\nThis records a manually verified completion locally. It does not submit or edit an invoice and does not resume the queue.'))return;
        const saved=paRecordConfirmedOrder(orderId,'ORDER_REVIEW_REMOVAL',{manualVerified:true,verificationNote:hadPositiveResponse?'User manually verified the order as fulfilled in Bizom after the positive response could not be written to the local ledger.':'User independently checked Bizom and manually confirmed this order is currently Fulfilled after an unresolved reviewed-removal result.'});
        if(!saved){reviewNotice='The confirmed-order ledger still could not be saved. The reviewed queue remains blocked. Do not retry this order.';render();return;}
        q.completedIds=Array.isArray(q.completedIds)?q.completedIds:[];if(!q.completedIds.includes(orderId))q.completedIds.push(orderId);
        q.submissionPending=null;q.status='PAUSED';q.stage='MANUALLY_VERIFIED_CONFIRMED';q.currentId='';q.invoiceEditStarted=false;q.editedLineKeys=[];q.manualConfirmationAt=new Date().toISOString();q.pauseReason='Order '+orderId+' was manually verified as Fulfilled in Bizom and recorded in the shared completion ledger. Queue was not resumed.';
        try{paReviewSaveQueue(q);}catch(error){reviewNotice='The order is now in the shared confirmed-order ledger, but the reviewed queue lock could not be updated. Keep this backup and do not retry order '+orderId+'. '+(error.message||error);render();return;}
        const record=orderReviewState.orders&&orderReviewState.orders[orderId];if(record){record.executionStatus='CONFIRMED';record.executedAt=new Date().toISOString();record.manualVerified=true;try{paReviewSaveState();}catch(_) {}}
        reviewNotice=q.pauseReason;render();
    }
    function releasePausedReviewedQueue() {
        const q=paReviewLoadQueue();
        if(!paReviewNeedsManualRelease(q)){reviewNotice='No paused reviewed invoice is awaiting manual release.';render();return;}
        if(!/^\/orders\/newindex/i.test(location.pathname)){reviewNotice='Return to the Bizom Orders list after checking the paused order, then release the queue here.';render();return;}
        const orderId=String(q.currentId);
        if(!window.confirm('RELEASE PAUSED REVIEW QUEUE FOR ORDER '+orderId+'?\n\nFirst confirm you have checked this exact order directly in Bizom and verified that no reviewed-removal submission was completed. If you left the invoice editor without submitting, verify that Bizom still shows the original products.\n\nThis only releases the local queue so another workflow can start. It does not submit, reverse or edit any Bizom order. Continue?'))return;
        q.status='ABANDONED';q.stage='MANUALLY_RELEASED';q.currentId='';q.manuallyReleasedAt=new Date().toISOString();q.pauseReason='Paused reviewed queue manually released after the user verified the order in Bizom. No submission or automatic retry was made.';
        try{paReviewSaveQueue(q);reviewNotice=q.pauseReason;}catch(error){reviewNotice='Paused review queue was not released because its state could not be saved: '+(error.message||error);}
        render();
    }
    function clearVerifiedReviewSubmissionLock() {
        const q=paReviewLoadQueue();if(!q||!q.submissionPending){reviewNotice='No unresolved reviewed-removal submission lock exists.';render();return;}
        if(q.status==='RUNNING'){reviewNotice='Wait for the active submission attempt to pause before resolving its lock.';render();return;}
        const id=String(q.submissionPending.orderId||'');if(!window.confirm('CLEAR REVIEWED-REMOVAL SUBMISSION LOCK FOR ORDER '+id+'?\n\nOnly continue after checking this exact invoice directly in Bizom and confirming it was NOT fulfilled. If Bizom shows it was fulfilled, do not clear this lock. This action does not submit or resume anything.'))return;
        q.submissionPending=null;q.status='PAUSED';q.stage='MANUALLY_VERIFIED_UNLOCKED';q.pauseReason='Submission lock manually cleared after direct Bizom verification. Queue was not resumed. If invoice editing had started, use the separate manual release control after verifying the order.';q.manualUnlockAt=new Date().toISOString();paReviewSaveQueue(q);reviewNotice=q.pauseReason;render();
    }

    // --------------------------------------------------
    // LIVE ORDER EDITOR ASSISTANT 0.4.39.0
    // Allocation and V8.3 fulfilment are intentionally separate:
    // - the rep-stock ledger determines which SKU/quantity this invoice may use;
    // - V8.3's old order-row stock-correction routine is NOT run here, because
    //   it would compare/remove the original order lines, not validate the
    //   allocated SKU selected for this representative;
    // - the V8.3 fresh-result reader, submission lock and no-duplicate rule
    //   are retained for the actual Bizom submission.
    // --------------------------------------------------
    // The old allocation-driven floating invoice helper has been removed.
    // Custom SKU processing now runs inside the single Control Centre dashboard.
    function installLiveOrderEditorAssistant() {
        if (/^\/orders\/editfromindex\/\d+/.test(location.pathname)) {
            const params=new URLSearchParams(location.search);
            const custom=paCustomLoadQueue();
            const v83=paV83Load();
            const allocation=paAllocationLoadQueue();
            const review=paReviewLoadQueue();
            if(review&&review.status==='RUNNING'&&params.get('pa_review')==='1') {
                active='review';
                render();
                window.setTimeout(()=>paReviewProcessCurrentOrder(),900);
            } else if(v83&&v83.engine==='V8.3_EXCLUSION'&&v83.running&&params.get('pa_v83_exclusion')==='1') {
                active='fulfilment';
                render();
                window.setTimeout(()=>paV83RunOnPageLoad(),900);
            } else if(custom&&custom.status==='RUNNING'&&params.get('pa_custom_sku')==='1') {
                active='fulfilment';
                render();
                window.setTimeout(()=>paCustomProcessCurrentOrder(),900);
            } else if(allocation&&allocation.engine==='REP_STOCK_ALLOCATION_V1'&&allocation.status==='RUNNING'&&params.get('pa_allocation')==='1') {
                active='fulfilment';
                render();
                window.setTimeout(()=>paAllocationProcessCurrentOrder(),900);
            }
        }
    }

    // --------------------------------------------------
    // DASHBOARD CONTROLS: MINIMISE AND MOVE
    // --------------------------------------------------

    $('pa-min').addEventListener('click',() => {
        root.classList.toggle('pa-min');
        $('pa-min').textContent = root.classList.contains('pa-min')?'+':'—';
    });

    const head = $('pa-drag');
    let drag = null;

    head.addEventListener('pointerdown',e => {
        if (e.target.closest('button')) return;

        const rect = root.getBoundingClientRect();
        drag = {
            x:e.clientX,y:e.clientY,
            left:rect.left,top:rect.top
        };
        head.setPointerCapture(e.pointerId);
    });

    head.addEventListener('pointermove',e => {
        if (!drag) return;

        const left = Math.max(0,Math.min(
            window.innerWidth-root.offsetWidth,
            drag.left+e.clientX-drag.x
        ));

        const top = Math.max(0,Math.min(
            window.innerHeight-45,
            drag.top+e.clientY-drag.y
        ));

        root.style.left=left+'px';
        root.style.top=top+'px';
        root.style.right='auto';
    });

    head.addEventListener('pointerup',() => {
        if (drag) persist();
        drag=null;
    });

    head.addEventListener('pointercancel',() => {
        drag=null;
    });

    if (saved.left && saved.top) {
        root.style.left=saved.left;
        root.style.top=saved.top;
        root.style.right='auto';
    }

    $('pa-range').textContent = 'Selected period: '+start+' → '+end;
    updateChips();
    render();
    persist();

    // Resume only the embedded queue whose own state key and engine marker match.
    window.setTimeout(() => {
        paV83RunOnPageLoad();
        installLiveOrderEditorAssistant();
    }, 700);

    console.info(
        'Powers Assets Bizom Control Centre 0.4.50.0 loaded. Custom SKU supports explicit Case or Loose Unit quantity entry, writes only the selected quantity column with one native event sequence, reacquires live rows, then verifies metadata and stock.'
    );
})();
