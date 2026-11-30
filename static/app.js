// === Theme (hell/dunkel) ===
(function(){
  var t = 'dark'; try { localStorage.setItem('cm_theme', 'dark'); } catch(e){}
  document.documentElement.setAttribute('data-theme', t);
})();
function toggleTheme(){
  var cur = document.documentElement.getAttribute('data-theme') || 'light';
  var next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('cm_theme', next);
  var btn = document.getElementById('theme-toggle');
  if(btn) btn.textContent = next === 'dark' ? '☀️' : '🌙';
}
// Initial Icon setzen sobald DOM bereit
document.addEventListener('DOMContentLoaded', function(){
  var t = document.documentElement.getAttribute('data-theme');
  var btn = document.getElementById('theme-toggle');
  if(btn) btn.textContent = t === 'dark' ? '☀️' : '🌙';
});

// Live-Stats fuer Landing Page
fetch('/api/public-stats').then(function(r){return r.json();}).then(function(s){
  var n=function(v){return (v==null?0:v)};
  var sites=n(s.sites)||1, total=n(s.total), aktiv=n(s.aktiv), fotos=n(s.fotos), users=n(s.users);
  var siteWord=sites===1?'Baustelle':'Baustellen';
  var si=document.getElementById('lp-sites');
  var t=document.getElementById('lp-aktiv'); // bestehendes ID wird als "gesamt" interpretiert
  var f=document.getElementById('lp-fotos');
  var u=document.getElementById('lp-users');
  if(si) si.innerHTML='<strong>'+sites+'</strong> '+siteWord;
  if(t) t.innerHTML='<strong>'+total+'</strong> Container <span style="opacity:.6">('+aktiv+' aktiv)</span>';
  if(f) f.innerHTML='<strong>'+fotos+'</strong> Fotos';
  if(u) u.innerHTML='<strong>'+users+'</strong> Nutzer';
  var fs=document.getElementById('lg-footer-sites'); if(fs) fs.textContent=sites+' '+siteWord;
  var fu=document.getElementById('lg-footer-users'); if(fu) fu.textContent=users;
  var fy=document.getElementById('lg-footer-year'); if(fy) fy.textContent=new Date().getFullYear();
}).catch(function(){var p=document.getElementById('lg-proof');if(p)p.style.display='none';});

let TOKEN = localStorage.getItem('cm_token') || '';

// ── Globaler fetch-Override: hängt X-Token Header an JEDEN Request ──
// Damit das Backend Auth prüfen kann ohne dass jeder fetch-Call angepasst werden muss.
(function() {
  const _origFetch = window.fetch;
  window.fetch = function(input, init) {
    init = init || {};
    init.headers = new Headers(init.headers || {});
    const tk = localStorage.getItem('cm_token');
    if (tk && !init.headers.has('X-Token')) {
      init.headers.set('X-Token', tk);
    }
    return _origFetch(input, init);
  };
})();

let viewerImages = [];
let viewerIdx = 0;

function openViewer(images, startIdx){
  viewerImages = images;
  viewerIdx = startIdx || 0;
  showViewerImg();
  document.getElementById('img-viewer').classList.add('open');
}
function closeViewer(e){
  document.getElementById('img-viewer').classList.remove('open');
}
function showViewerImg(){
  document.getElementById('viewer-img').src = viewerImages[viewerIdx];
  document.getElementById('viewer-counter').textContent = (viewerIdx+1) + ' / ' + viewerImages.length;
}
function viewerPrev(e){ if(e)e.stopPropagation(); viewerIdx = (viewerIdx - 1 + viewerImages.length) % viewerImages.length; showViewerImg(); }
function viewerNext(e){ if(e)e.stopPropagation(); viewerIdx = (viewerIdx + 1) % viewerImages.length; showViewerImg(); }
let containers = [];
let ROLE = localStorage.getItem('cm_role') || 'readonly';

function applyRole(){
  const isSuper = ROLE === 'superadmin';
  const isAdmin = ROLE === 'admin' || isSuper;
  const isWorker = ROLE === 'worker';
  document.querySelectorAll('.admin-only').forEach(el => {
    el.style.display = isAdmin ? '' : 'none';
  });
  // Container-Löschrecht: Admins und Superadmins.
  var _canDelC = isAdmin;
  document.querySelectorAll('.can-delete-container').forEach(el => {
    el.style.display = _canDelC ? '' : 'none';
  });
  document.querySelectorAll('.superadmin-only').forEach(el => {
    el.style.display = isSuper ? '' : 'none';
  });
  document.querySelectorAll('.waage-only').forEach(el => {
    el.style.display = (ROLE === 'waage' || isAdmin) ? '' : 'none';
  });
  document.querySelectorAll('.stoffstrom-only').forEach(el => {
    el.style.display = (ROLE === 'stoffstrom' || isAdmin) ? '' : 'none';
  });
  document.querySelectorAll('.can-edit').forEach(el => {
    el.style.display = (isAdmin || isWorker) ? '' : 'none';
  });
  document.querySelectorAll('.worker-only').forEach(el => {
    el.style.display = (isWorker || ROLE==='driver' || isAdmin) ? '' : 'none';
  });
  document.querySelectorAll('.admin-or-readonly').forEach(el => {
    el.style.display = (isAdmin || ROLE==='readonly') ? '' : 'none';
  });

  // [redesign] populate header user chip
  try {
    var userName = localStorage.getItem('cm_user') || 'User';
    var nameEl = document.getElementById('app-user-name');
    var avEl = document.getElementById('app-user-avatar');
    var roleEl = document.getElementById('app-user-role');
    if (nameEl) nameEl.textContent = userName;
    if (avEl) avEl.textContent = (userName.charAt(0) || '?').toUpperCase();
    if (roleEl) roleEl.textContent = (ROLE || 'readonly');
  } catch(e){}
}

// Auto-login if token exists
// Auto-login check
if(TOKEN){
  document.getElementById('login').style.display='none';
  document.getElementById('app').style.display='block';
  loadContainers(); applyRole(); checkRequests(); setTimeout(renderRequests,800); renderRequests();
}



async function doLogin(){
  var user = document.getElementById('l-user').value.trim();
  var pw = document.getElementById('l-pw').value;
  var err = document.getElementById('l-err');
  if(!user||!pw){err.textContent='Benutzer und Passwort eingeben';return;}
  err.textContent='Verbinde...';
  try{
    var r = await fetch('api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user:user,pw:pw})});
    var d = await r.json();
    if(d.status==='ok'){
      localStorage.setItem('cm_token',d.token);
      localStorage.setItem('cm_role',d.role||'readonly');
      localStorage.setItem('cm_user',user);
      if(d.active_site_id) localStorage.setItem('cm_active_site', d.active_site_id);
      if(d.active_site_name) localStorage.setItem('cm_active_site_name', d.active_site_name);
      // Schritt 2: hat der User mehrere Baustellen, erst waehlen lassen
      try{
        var rs = await fetch('/api/me/sites', {credentials:'include', headers:{'X-Token': d.token}});
        if(rs.ok){
          var ds = await rs.json();
          var sites = ds.sites || [];
          if(sites.length >= 1){ showSiteStep(sites, ds.active_site_id); return; }
        }
      }catch(e2){}
      location.reload();
    }else{
      err.textContent = d.message || 'Falsche Zugangsdaten';
    }
  }catch(e){
    err.textContent='Verbindungsfehler: '+e.message;
  }
}

// ── Login Schritt 2: Baustelle waehlen (gleiches Karten-Design) ──
function showSiteStep(sites, activeId){
  var card = document.getElementById('lg2-login');
  if(!card){ location.reload(); return; }
  card.innerHTML =
    '<div class="lg2-card-hd"><div class="lg2-eyebrow">Schritt 2 von 2</div><h2>Baustelle wählen</h2></div>' +
    '<div class="lg2-sitelist">' +
    sites.map(function(s){
      var active = s.id === activeId;
      return '<button type="button" class="lg2-site-btn' + (active ? ' active' : '') + '" onclick="pickSite(\''+s.id+'\')">' +
        '<strong>' + escapeHtml(s.name) + '</strong>' +
        (s.customer ? '<span>' + escapeHtml(s.customer) + '</span>' : '') +
        '</button>';
    }).join('') +
    '</div>';
}

async function pickSite(id){
  try{
    var r = await fetch('/api/auth/switch-site', {method:'POST',
      headers:{'Content-Type':'application/json','X-Token': localStorage.getItem('cm_token')||''},
      credentials:'include', body: JSON.stringify({site_id: id})});
    if(r.ok){
      var d = await r.json();
      if(d.active_site_id) localStorage.setItem('cm_active_site', d.active_site_id);
      if(d.active_site_name) localStorage.setItem('cm_active_site_name', d.active_site_name);
    }
  }catch(e){}
  location.reload();
}
document.getElementById('l-pw').addEventListener('keydown', e => { if(e.key==='Enter') doLogin(); });

// ESC schließt alle Modals
document.addEventListener('keydown', e => {
  if(e.key==='Escape'){
    closeModal();
    closeDetail();
    closeViewer();
    document.getElementById('tausch-modal').classList.remove('open');
    document.getElementById('bestell-modal').classList.remove('open');
  }
});

function doLogout(){
  // Session serverseitig invalidieren (Token noch im localStorage -> fetch-Wrapper hängt X-Token an)
  try{ fetch('api/logout',{method:'POST'}).catch(function(){}); }catch(e){}
  TOKEN = '';
  ROLE = 'readonly';
  localStorage.clear();
  document.getElementById('app').style.display='none';
  document.getElementById('login').style.display='block';
  document.getElementById('l-user').value='';
  document.getElementById('l-pw').value='';
  document.getElementById('l-err').textContent='';
}

function fixFotoUrl(url){
  // /uploads/xxx.jpg -> uploads/xxx.jpg (relativ)
  if(url && url.startsWith('/uploads/')) return url.substring(1);
  return url;
}

async function loadContainers(){
  let r;
  try {
    r = await fetch('api/containers?_='+Date.now(), {cache:'no-store'});
  } catch(e){
    const el = document.getElementById('list');
    if(el) el.innerHTML = '<div style="padding:24px;text-align:center;color:var(--muted)">Keine Verbindung&nbsp;–&nbsp;<wbr>bitte erneut versuchen.</div>';
    return;
  }
  if(r.status === 401){ doLogout(); return; }   // Session abgelaufen -> Login statt weißem Screen
  if(!r.ok){
    const el = document.getElementById('list');
    if(el) el.innerHTML = '<div style="padding:24px;text-align:center;color:var(--rose)">Fehler beim Laden ('+r.status+').</div>';
    return;
  }
  const data = await r.json();
  containers = Array.isArray(data) ? data : [];   // Fehler-Objekt darf nie als Array durchrutschen
  // Nur URL normalisieren, KEIN Cache-Buster (sonst werden 700+ Bilder bei jedem Load neu angefordert)
  containers.forEach(c => { c.fotos = (c.fotos||[]).map(u=>fixFotoUrl(u)); });
  buildFilters();
  renderMonthCards();
  renderList();
}

// Such-Eingabe entprellt (verhindert Ruckeln bei jeder Taste, v.a. auf Tablet/Surface bei vielen Containern)
let _searchTimer;
function searchInput(){ clearTimeout(_searchTimer); _searchTimer = setTimeout(renderList, 180); }

function buildFilters(){
  // Dynamische Filter: Material + AVV kombiniert
  const mats = {};
  containers.forEach(c => { if(c.material) mats[c.material] = c.avv_nummer||''; });
  if(!mats['Beton/Estrich RC-1 (gebrochen)']) mats['Beton/Estrich RC-1 (gebrochen)'] = '17 01 01';
  if(!mats['Schwermetallbelastete Metalle']) mats['Schwermetallbelastete Metalle'] = '17 04 09*';  // immer filterbar (Catalog-Eintrag, auch ohne Container)  // immer filterbar (Catalog-Eintrag, auch ohne Container)
  const keys = Object.keys(mats).sort();
  const mSel = document.getElementById('filter-material');
  const curM = mSel.value;
  const DK_KLASSEN = [
    'DK 0 — Inertabfalldeponie',
    'DK I — Gering belastete Abfälle',
    'DK II — Siedlungsabfalldeponie',
    'DK III — Sonderabfalldeponie',
    'DK IV — Untertagedeponie'
  ];
  const dkOpts = DK_KLASSEN.map(dk => `<option value="${dk}">${dk}</option>`).join('');
  const nonDk = keys.filter(m => !m.startsWith('DK '));
  const isAsbest = m => /asbest/i.test(m) && !/asbestfrei/i.test(m);  // 'Asbestfrei' ist NICHT asbesthaltig
  const asbestKeys = nonDk.filter(isAsbest);
  const otherKeys = nonDk.filter(m => !isAsbest(m));
  const optHtml = (k) => {
    const label = mats[k] ? k+' ('+mats[k]+')' : k;
    return `<option value="${k}">${label}</option>`;
  };
  const asbestOpts = asbestKeys.map(optHtml).join('');
  const otherOpts = otherKeys.map(optHtml).join('');
  mSel.innerHTML = '<option value="">∅ Abfallart</option>'
    + '<optgroup label="── Deponieklassen (DepV) ──">' + dkOpts + '</optgroup>'
    + (asbestOpts ? '<optgroup label="── Asbesthaltige Stoffe ──">' + asbestOpts + '</optgroup>' : '')
    + (otherOpts ? '<optgroup label="── Materialien ──">' + otherOpts + '</optgroup>' : '');
  mSel.value = curM;

  // Standort-Filter: dynamisch aus vorhandenen Containern
  const standorte = new Set();
  containers.forEach(c => { if(c.standort) standorte.add(c.standort); });
  const sSel = document.getElementById('filter-standort');
  if(sSel){
    const curS = sSel.value;
    const sortedS = Array.from(standorte).sort();
    sSel.innerHTML = '<option value="">⊘ Standort</option>' + sortedS.map(s => {
      const label = s.split(',')[0].trim();
      return `<option value="${s.replace(/"/g,'&quot;')}">${label}</option>`;
    }).join('');
    sSel.value = curS;
  }
}

// Helfer: ISO-Datum "YYYY-MM-DD" in DE-Format "DD.MM.YYYY" umwandeln
function formatDateDE(d){
  if(!d) return '';
  var s=String(d).substr(0,10);
  var m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(m) return m[3]+'.'+m[2]+'.'+m[1];
  return d;
}
// Helfer: Jahr-Monat-Key für Gruppierung — Abfuhrdatum bevorzugt, sonst erstellt
function monthKey(c){
  var a=(c.abfuhrdatum||'').substr(0,7);
  if(/^\d{4}-\d{2}$/.test(a)) return a;
  var e=(c.erstellt||'').substr(0,7);
  if(/^\d{4}-\d{2}$/.test(e)) return e;
  return '';
}

function renderMonthCards(){
  var el=document.getElementById('month-cards');
  if(!el) return;
  var months=['Jan','Feb','Mär','Apr','Mai','Jun','Jul','Aug','Sep','Okt','Nov','Dez'];
  // Sammle alle Jahr-Monat-Keys aus den tatsächlich vorhandenen Containern
  var counts={};
  containers.forEach(function(c){
    var key=monthKey(c);
    if(key){
      counts[key]=(counts[key]||0)+1;
    }
  });
  // Stelle sicher dass das aktuelle Jahr + Monat immer sichtbar ist (auch wenn 0 Container)
  var now=new Date();
  var curKey=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
  if(!(curKey in counts)) counts[curKey]=0;
  var sortedKeys=Object.keys(counts).sort();
  // Styling kommt aus der .month-card / .month-card.active CSS-Klasse (themt korrekt in Hell + Dunkel)
  var html='<button class="month-card'+(window._monthFilter===''?' active':'')+'" onclick="setMonth(\'\')">Alle</button>';
  sortedKeys.forEach(function(key){
    var parts=key.split('-');
    var year=parts[0];
    var m=parseInt(parts[1],10)-1;
    var label=months[m]+' '+year;
    var active=window._monthFilter===key;
    var count=counts[key];
    html+='<button class="month-card'+(active?' active':'')+'" onclick="setMonth(\''+key+'\')">'+label+'<span class="month-card-count">'+count+'</span></button>';
  });
  el.innerHTML=html;
}

window._monthFilter='';
function setMonth(m){
  window._monthFilter=m;
  renderMonthCards();
  renderList();
}

function renderList(){
  const q = document.getElementById('search').value.toLowerCase();
  const fs = document.getElementById('filter-status').value;
  const fm = document.getElementById('filter-material').value;
  const fSt = (document.getElementById('filter-standort')||{}).value || '';
  const fGr = (document.getElementById('filter-transport')||{}).value || '';
  let filtered = containers.filter(function(c){return !window._monthFilter || monthKey(c)===window._monthFilter;}).sort((a,b)=>String(b.erstellt||'').localeCompare(String(a.erstellt||''))).filter(c => {
    if(fs && c.status !== fs) return false;
    if(fm && c.material !== fm) return false;
    if(fSt && c.standort !== fSt) return false;
    // Absetzer/Abroller = Sammelfilter über alle Größen ("Abroller 40 m³" …), Sattelzug/Plateau exakt
    if(fGr && c.container_groesse !== fGr && String(c.container_groesse||"").indexOf(fGr+" ")!==0) return false;
    // Suche nur über sichtbare Felder (nicht id/site_id/Foto-URLs/log -> keine Fehltreffer, schneller)
    if(q){
      var hay=[c.container_nr,c.container_name,c.standort,c.bauteil,c.material,c.avv_nummer,c.container_groesse,c.entsorger,c.transporteur,c.notiz].join(' ').toLowerCase();
      if(!hay.includes(q)) return false;
    }
    return true;
  });

  const aktiv = containers.filter(c=>c.status==='aktiv').length;
  const abgeholt = containers.filter(c=>c.status==='abgeholt').length;
  const angefragt = containers.filter(c=>c.status==='angefragt').length;
  const abbestellt = containers.filter(c=>c.status==='abbestellt').length;
  document.getElementById('stats').innerHTML = `<span>Gesamt: <span class="stat-num">${containers.length}</span></span><span>Aktiv: <span class="stat-num">${aktiv}</span></span><span style="color:var(--slate)">Angefragt: <span class="stat-num" style="color:var(--slate)">${angefragt}</span></span><span style="color:var(--amber)">Abbestellt: <span class="stat-num" style="color:var(--amber)">${abbestellt}</span></span><span>Abgeholt: <span class="stat-num">${abgeholt}</span></span>`;

  const totalFiltered = filtered.length;
  if(totalFiltered > 50 && !window._showAll){
    filtered = filtered.slice(0, 50);
  }
  let html = '';
  for(const c of filtered){
    const fotos = (c.fotos||[]);
    let fotosHtml = '';
    for(let fi=0;fi<2;fi++){
      if(fi<fotos.length) fotosHtml+=`<img src="${fotos[fi]}" loading="lazy" onclick="event.stopPropagation();openViewer(${JSON.stringify(fotos)},${fi})">`;
      else if(!fotos.length){ fotosHtml+='<div class="c-fotos-empty"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5h3.2l1.6-2.5h7.4l1.6 2.5h3.2v10h-17z"/><circle cx="12" cy="13" r="3.2"/></svg><span>Kein Foto</span></div>'; break; }
    }
    html += `<div class="c-card ${c.status}" onclick="openDetail('${c.id}')">
      <div class="c-data">
        <div class="c-top"><span class="c-nr">#${escapeHtml(c.container_nr)||'—'} ${c.container_name?'· Containernummer: '+escapeHtml(c.container_name):''}</span><span class="c-status ${c.status}">${c.status}${(c.status==='angefragt'&&c.wunschdatum&&!isNaN(new Date(c.wunschdatum).getTime()))?" zum "+new Date(c.wunschdatum).toLocaleDateString("de-DE",{weekday:"short",day:"2-digit",month:"2-digit"}):""}  </span></div>
        <div class="c-grid">
          <div class="c-item ci-standort"><div class="c-label">Standort</div><div class="c-val">${escapeHtml(c.standort)||'—'}</div></div>
          <div class="c-item ci-bauteil"><div class="c-label">Bauteil</div><div class="c-val">${escapeHtml(c.bauteil)||'—'}</div></div>
          <div class="c-item ci-material"><div class="c-label">Material / AVV</div><div class="c-val">${escapeHtml(c.material)||'—'}${c.avv_nummer?' <span style="color:var(--muted);font-size:13px">('+escapeHtml(c.avv_nummer)+')</span>':''}</div></div>
          <div class="c-item ci-groesse"><div class="c-label">Containergröße</div><div class="c-val">${escapeHtml(c.container_groesse)||'—'}</div></div>
          <div class="c-item ci-entsorger"><div class="c-label">Entsorger</div><div class="c-val">${escapeHtml(c.entsorger)||'—'}</div></div>
          <div class="c-item ci-transport"><div class="c-label">Transport</div><div class="c-val">${escapeHtml(c.transporteur)||'—'}</div></div>
          <div class="c-item ci-abfuhr"><div class="c-label">Abfuhr</div><div class="c-val">${formatDateDE(c.abfuhrdatum)||'—'}</div></div>
        </div>
        ${c.notiz && (ROLE==='superadmin' || ROLE==='admin') ? `<div class="c-notiz"><span class="c-notiz-tx"><span class="c-notiz-k">Notiz</span> ${escapeHtml(c.notiz)}</span>${ROLE==='superadmin'?`<button onclick="event.stopPropagation();deleteNotiz('${c.id}')" class="notiz-del" title="Notiz löschen">×</button>`:''}</div>` : ''}
        ${c.container_name?`<div style="margin-top:6px;font-size:12px;color:var(--muted-2)">Container: ${escapeHtml(c.container_name)}</div>`:''}
      </div>
      <div class="c-fotos${fotos.length?'':' is-empty'}">${fotosHtml}</div>
    </div>`;
  }
  if(totalFiltered > 50 && !window._showAll){
    html += '<div style="text-align:center;padding:16px"><button class="btn btn-ghost" onclick="window._showAll=true;renderList()">Alle ' + totalFiltered + ' Container anzeigen</button></div>';
  }
  if(!html) html = '<div style="text-align:center;color:var(--muted);padding:40px;font-size:14px">Keine Container</div>';
  document.getElementById('list').innerHTML = html;
}

function getNextContainerNr(){
  // Finde die hoechste existierende Nummer und nimm die naechste
  let max = 0;
  containers.forEach(c => {
    const nr = parseInt((c.container_nr||'').replace(/\D/g,''));
    if(!isNaN(nr) && nr > max) max = nr;
  });
  return String(max + 1);
}

function openNew(){
  closeAllModals();
  document.getElementById('modal-title').textContent = 'Neuer Container';
  document.getElementById('f-id').value = '';
  ['f-standort','f-material','f-avv','f-entsorger','f-transport','f-abfuhr','f-notiz','f-cname'].forEach(id=>document.getElementById(id).value='');
  ['f-groesse','f-bauteil','f-material-select'].forEach(id=>document.getElementById(id).selectedIndex=0);
  ['f-standort-sel','f-entsorger-sel','f-transport-sel'].forEach(id=>{var el=document.getElementById(id); if(el) el.value='';});
  document.getElementById('f-nr').value = getNextContainerNr();
  document.getElementById('f-status').value = 'aktiv';
  document.getElementById('f-foto1').value = '';
  document.getElementById('f-foto2').value = '';
  document.getElementById('fn1').textContent = '';
  document.getElementById('fn2').textContent = '';
  document.getElementById('foto-preview').innerHTML = '';
  document.getElementById('modal').classList.add('open');lockBodyScroll();
  document.querySelector('.modal-bg.open .modal').scrollTo(0,0);
  window.scrollTo(0,0);
}

// -- Detail-Ansicht --
let detailId = null;

function closeAllModals(){
  ['modal','detail-modal','tausch-modal','bestell-modal'].forEach(id=>{
    document.getElementById(id).classList.remove('open');
  });
  document.body.classList.remove('modal-open');
  document.body.style.top='';
  window.scrollTo(0,parseInt(document.body.dataset.scrollY||'0'));
}
function lockBodyScroll(){
  document.body.dataset.scrollY=window.scrollY;
  document.body.style.top='-'+window.scrollY+'px';
  document.body.classList.add('modal-open');
}

async function openDetail(id){
  closeAllModals();
  const c = containers.find(x=>x.id===id);
  if(!c) return;
  detailId = id;
  // Wunschdatum-Feld je Container frisch starten — sonst schleppt die SPA das Datum der letzten Anfrage mit (Bug: "immer Sa 25.07.")
  var rdEl=document.getElementById('req-date'); if(rdEl) rdEl.value='';
  setDateMins();
  // Volldaten nachladen: die Liste liefert log/Verlauf seit dem Backend-Cleanup nicht mehr mit
  try{
    const rf = await fetch('api/containers/'+id);
    if(rf.ok){ Object.assign(c, await rf.json()); }
  }catch(e){}
  document.getElementById('d-title').innerHTML = `<span style="color:var(--brand)">#${c.container_nr||'—'}</span> <span class="c-status ${c.status}" style="font-size:14px;vertical-align:middle;margin:0 10px">${c.status}</span>${c.container_name?'<span style="color:var(--muted);font-weight:500;font-size:15px">· Containernummer: '+c.container_name+'</span>':''}`;

  const fotoList = c.fotos||[];
  const fotos = fotoList.map((f,i)=>{
    const rotBtn = (ROLE==='admin'||ROLE==='superadmin'||ROLE==='worker') ? `<button onclick="event.stopPropagation();rotateFoto('${c.id}',${i})" class="btn btn-ghost btn-sm d-rot" style="display:flex;margin:6px auto 0">Drehen</button>` : '';
    return `<div style="display:inline-block;text-align:center"><img src="${f}" style="width:100%;max-width:220px;border-radius:2px;border:1px solid var(--border);cursor:pointer;min-height:44px" onclick="event.stopPropagation();openViewer(${JSON.stringify(fotoList)},${i})">${rotBtn}</div>`;
  }).join(' ');

  document.getElementById('d-body').innerHTML = `
    <div class="d-col-l">
    <div class="d-grid">
      <div class="d-cell g-ort"><div class="d-label">Standort</div><div class="d-val">${c.standort||'—'}</div></div>
      <div class="d-cell g-ort"><div class="d-label">Bauteil</div><div class="d-val">${c.bauteil||'—'}</div></div>
      <div class="d-cell g-abfall"><div class="d-label">Material</div><div class="d-val">${c.material||'—'}</div></div>
      <div class="d-cell g-abfall"><div class="d-label">AVV-Nummer</div><div class="d-val">${c.avv_nummer||'—'}</div></div>
      <div class="d-cell g-behaelter"><div class="d-label">Containergröße</div><div class="d-val">${c.container_groesse||'—'}</div></div>
      <div class="d-cell g-behaelter"><div class="d-label">Abfuhrdatum</div><div class="d-val">${formatDateDE(c.abfuhrdatum)||'—'}${ROLE==='superadmin'&&c.status==='abgeholt'?` <button onclick="editAbfuhrDatum('${c.id}','${c.abfuhrdatum||''}')" class="d-pen" title="Abfuhrdatum ändern" aria-label="Abfuhrdatum ändern"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l1-4.5L15.5 5 19 8.5 8.5 19z"/></svg></button>`:''}</div></div>
      <div class="d-cell g-logistik"><div class="d-label">Entsorger</div><div class="d-val">${c.entsorger||'—'}</div></div>
      <div class="d-cell g-logistik"><div class="d-label">Transporteur</div><div class="d-val">${c.transporteur||'—'}</div></div>
      ${ROLE!=='readonly' ? `
      <div class="d-cell g-nachweis"><div class="d-label">Verwogene Menge</div><div class="d-val">${c.gewicht_kg ? (c.gewicht_kg/1000).toLocaleString('de-DE',{minimumFractionDigits:2,maximumFractionDigits:3})+' t' : '—'}</div></div>
      <div class="d-cell g-nachweis"><div class="d-label">Wiegeschein</div><div class="d-val">${escapeHtml(c.wiegeschein_nr||'—')}${c.wiegeschein_datei?` <a href="/uploads/${c.wiegeschein_datei}" target="_blank" rel="noopener" style="color:var(--brand);font-size:13px">Beleg</a>`:''}</div></div>
      <div class="d-cell g-nachweis d-cell-wide"><div class="d-label">Verwertung / Beseitigung</div><div class="d-val">${c.verwertung_code ? escapeHtml(verwertungLabel(c.verwertung_code)) : '—'}</div></div>` : ''}
    </div>
    ${c.notiz && (ROLE==='superadmin' || ROLE==='admin') ? `<div class="d-cell" style="margin-bottom:14px"><div class="d-label" style="display:flex;align-items:center;justify-content:center;gap:8px">Notiz${ROLE==='superadmin'?` <button onclick="event.stopPropagation();deleteNotiz('${c.id}')" class="notiz-del" title="Notiz löschen">×</button>`:''}</div><div class="d-val">${c.notiz}</div></div>` : ''}
    <div style="margin-top:10px;font-size:12px;color:var(--muted-2,#9ca3af)">Erstellt: ${c.erstellt?new Date(c.erstellt).toLocaleString('de-DE'):''}</div>
    </div>
    <div class="d-col-r">
    ${fotos?`<div class="d-label">Fotos</div><div class="d-fotos">${fotos}</div>`:'<div style="color:var(--muted-2,#9ca3af);font-size:14px;text-align:center;padding:20px 0">Keine Fotos</div>'}
    </div>
  `;
  var logSlot = document.getElementById('d-log-slot');
  if(logSlot){
    logSlot.innerHTML = (ROLE==='superadmin' && c.log && c.log.length)
      ? '<div class="log-box"><div class="d-label" style="margin-bottom:10px">Verlauf ('+c.log.length+' Eintr\u00e4ge)</div><div class="log-items">'
        + c.log.map(function(l,i){ return '<div class="log-item"><span class="log-text">'+l+'</span><button class="log-del" data-cid="'+c.id+'" data-idx="'+i+'" title="Eintrag l\u00f6schen">\u00d7</button></div>'; }).join('')
        + '</div></div>'
      : '';
  }
  fillNachweisForms(c);
  document.getElementById('detail-modal').classList.add('open');lockBodyScroll();
}

function editAbfuhrDatum(containerId, currentDate){
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,14,12,0.62);z-index:200;display:flex;align-items:center;justify-content:center;padding:16px';
  overlay.innerHTML = `<div class="abfuhr-pop" style="background:var(--paper);color:var(--ink);border:1px solid var(--border-strong);border-radius:4px;padding:24px;width:min(320px,100%);box-shadow:none">
    <h3 style="margin:0 0 16px;color:var(--ink);font-size:18px;font-weight:600">Abfuhrdatum ändern</h3>
    <input type="date" id="edit-abfuhr-input" value="${currentDate}" style="width:100%;min-height:44px;padding:10px 12px;border:1px solid var(--border-strong);background:var(--paper-2);color:var(--ink);border-radius:2px;font-size:16px;margin-bottom:16px">
    <div style="display:flex;gap:10px">
      <button id="edit-abfuhr-cancel" class="btn btn-ghost" style="flex:1">Abbrechen</button>
      <button id="edit-abfuhr-save" class="btn btn-primary" style="flex:1">Speichern</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  document.getElementById('edit-abfuhr-cancel').onclick = function(){ overlay.remove(); };
  document.getElementById('edit-abfuhr-save').onclick = async function(){
    const newDate = document.getElementById('edit-abfuhr-input').value;
    const res = await fetch('api/containers/' + containerId, {
      method: 'PUT',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({abfuhrdatum: newDate, created_by: localStorage.getItem('cm_user')||'?'})
    });
    if(res.ok){
      overlay.remove();
      await loadContainers();
      openDetail(containerId);
    } else {
      alert('Fehler beim Speichern');
    }
  };
}

function closeDetail(){ closeAllModals(); detailId=null; }

function editFromDetail(){
  const editId = detailId;
  closeDetail();
  if(editId) openEdit(editId);
}

async function deleteFromDetail(){
  const delId = detailId;
  if(!delId) return;
  if(!confirm('Container wirklich loeschen?')) return;
  closeDetail();
  await fetch(`api/containers/${delId}`, {method:'DELETE'});
  loadContainers();
}

// -- Edit Modal --
function openEdit(id){
  closeAllModals();
  const c = containers.find(x=>x.id===id);
  if(!c) return;
  document.getElementById('modal-title').textContent = 'Container bearbeiten';
  document.getElementById('f-id').value = c.id;
  document.getElementById('f-nr').value = c.container_nr||'';
  document.getElementById('f-cname').value = c.container_name||'';
  document.getElementById('f-standort').value = c.standort||'';
  document.getElementById('f-bauteil').value = c.bauteil||'';
  document.getElementById('f-material').value = c.material||'';
  document.getElementById('f-avv').value = c.avv_nummer||'';
  document.getElementById('f-groesse').value = c.container_groesse||'';
  document.getElementById('f-entsorger').value = c.entsorger||'';
  document.getElementById('f-transport').value = c.transporteur||'';
  document.getElementById('f-abfuhr').value = c.abfuhrdatum||'';
  document.getElementById('f-status').value = c.status||'aktiv';
  document.getElementById('f-notiz').value = c.notiz||'';
  document.getElementById('foto-preview').innerHTML = (c.fotos||[]).map((f,i)=>fotoPreviewItem(c.id,f,i,'')).join('');
  document.getElementById('foto-hint').textContent = c.fotos?.length ? 'Neue Fotos ersetzen die vorhandenen' : '';
  document.getElementById('f-foto1').value = '';
  document.getElementById('f-foto2').value = '';
  document.getElementById('fn1').textContent = '';
  document.getElementById('fn2').textContent = '';
  document.getElementById('f-material-select').selectedIndex = 0;
  // Dropdowns auf den aktuellen Container-Wert vorwählen. Steht der Wert in der Liste, wird er angezeigt;
  // sonst bleibt das Dropdown leer und der Wert steht (weiterhin) im Textfeld daneben.
  var _pre = {'f-standort-sel': c.standort, 'f-entsorger-sel': c.entsorger, 'f-transport-sel': c.transporteur};
  Object.keys(_pre).forEach(id=>{var el=document.getElementById(id); if(el) el.value = _pre[id]||'';});
  document.getElementById('modal').classList.add('open');lockBodyScroll();
  document.querySelector('.modal-bg.open .modal').scrollTo(0,0);
  window.scrollTo(0,0);
}

function closeModal(){ closeAllModals(); }

let saving=false;
async function saveContainer(){
  if(saving) return;
  saving=true;
  document.querySelectorAll('.modal-btns .btn').forEach(b=>{b.disabled=true;b.style.opacity='0.5';});
  const saveBtn=document.querySelector('.modal-btns .btn-primary');
  const origText=saveBtn?saveBtn.textContent:'';
  if(saveBtn) saveBtn.textContent='WIRD GESPEICHERT...';
  try{
  const id = document.getElementById('f-id').value;
  const form = new FormData();
  form.append('container_nr', document.getElementById('f-nr').value);
  form.append('created_by', localStorage.getItem('cm_user')||'?');
  form.append('container_name', document.getElementById('f-cname').value);
  form.append('standort', document.getElementById('f-standort').value);
  form.append('bauteil', document.getElementById('f-bauteil').value);
  form.append('material', document.getElementById('f-material').value);
  form.append('avv_nummer', document.getElementById('f-avv').value);
  form.append('container_groesse', document.getElementById('f-groesse').value);
  form.append('entsorger', document.getElementById('f-entsorger').value);
  form.append('transporteur', document.getElementById('f-transport').value);
  form.append('abfuhrdatum', document.getElementById('f-abfuhr').value);
  form.append('notiz', document.getElementById('f-notiz').value);
  form.append('status', document.getElementById('f-status').value);

  const f1 = document.getElementById('f-foto1').files[0];
  const f2 = document.getElementById('f-foto2').files[0];
  if(f1) form.append('foto1', f1);
  if(f2) form.append('foto2', f2);

  if(id){
    // Update: Felder aktualisieren
    const data = {};
    for(const [k,v] of form.entries()){ if(k!=='foto1'&&k!=='foto2') data[k] = v; }
    // Wenn neue Fotos: alte ersetzen statt addieren
    if(f1 || f2) data._replace_fotos = true;
    await fetch(`api/containers/${id}`, {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)});
    if(f1 || f2){
      const fd = new FormData();
      if(f1) fd.append('foto1', f1);
      if(f2) fd.append('foto2', f2);
      await fetch(`api/containers/${id}/replace-fotos`, {method:'POST', body:fd});
    }
  } else {
    await fetch('api/containers', {method:'POST', body:form});
  }
  closeAllModals();
  await loadContainers();
  window.scrollTo(0,0);
  } finally {
    saving=false;
    document.querySelectorAll('.modal-btns .btn').forEach(b=>{b.disabled=false;b.style.opacity='1';});
    const saveBtn=document.querySelector('.modal-btns .btn-primary');
    if(saveBtn) saveBtn.textContent='SPEICHERN';
  }
}

// -- Listen vom Server (Container-Namen, Entsorger, Transporteure) --
let serverLists = {container_namen:[], entsorger:[], transporteure:[], standorte:[]};

async function loadServerLists(){
  try{
    const r = await fetch('api/lists');
    serverLists = await r.json();
  } catch(e){}
  fillDropdowns();
}

function removeFromList(listName, value){
  fetch('api/lists/'+listName+'/'+encodeURIComponent(value), {method:'DELETE'}).then(function(){
    loadServerLists();
  });
}

function fillDropdowns(){
  // Bestell-Modal Dropdowns
  var bsSel = document.getElementById("bestell-standort-sel");
  if(bsSel && serverLists.standorte) bsSel.innerHTML = "<option value=\"\">" + "W\u00e4hlen..." + "</option>" + serverLists.standorte.map(function(s){return "<option value=\""+s+"\">"+s+"</option>";}).join("");
  var beSel = document.getElementById("bestell-entsorger-sel");
  if(beSel && serverLists.entsorger) beSel.innerHTML = "<option value=\"\">" + "W\u00e4hlen..." + "</option>" + serverLists.entsorger.map(function(e){return "<option value=\""+e+"\">"+e+"</option>";}).join("");

  var eSel = document.getElementById("f-entsorger-sel");
  if(eSel) eSel.innerHTML = "<option value=\"\">" + "W\u00e4hlen..." + "</option>" + (serverLists.entsorger||[]).map(function(f){return "<option value=\""+f+"\">"+f+"</option>";}).join("");
  
  var tSel = document.getElementById("f-transport-sel");
  if(tSel) tSel.innerHTML = "<option value=\"\">" + "W\u00e4hlen..." + "</option>" + (serverLists.transporteure||[]).map(function(f){return "<option value=\""+f+"\">"+f+"</option>";}).join("");
  
  var sSel = document.getElementById("f-standort-sel");
  if(sSel) sSel.innerHTML = "<option value=\"\">" + "W\u00e4hlen..." + "</option>" + (serverLists.standorte||[]).map(function(s){return "<option value=\""+s+"\">"+s+"</option>";}).join("");

  // Admin: X-Buttons zum Entfernen
  function renderListTags(elId, listName, items){
    var el = document.getElementById(elId);
    if(!el || ROLE!=="admin") { if(el) el.innerHTML=""; return; }
    el.innerHTML = items.map(function(v){
      return "<span class=\"chip-list-item list-tag\">"+v+"<button type=\"button\" class=\"chip-del\" onclick=\"removeFromList(\x27"+listName+"\x27,\x27"+v+"\x27)\" title=\"Aus der Liste entfernen\" aria-label=\"Aus der Liste entfernen\">\u00d7</button></span>";
    }).join("");
  }
  renderListTags("standort-list", "standorte", serverLists.standorte||[]);
  renderListTags("entsorger-list", "entsorger", serverLists.entsorger||[]);
  renderListTags("transport-list", "transporteure", serverLists.transporteure||[]);
}

async function addToServerList(listName, promptText, inputId){
  const name = prompt(promptText);
  if(!name || !name.trim()) return;
  await fetch('api/lists/'+listName, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({value:name.trim()})});
  await loadServerLists();
  if(inputId) document.getElementById(inputId).value = name.trim();
}


loadServerLists();

// -- Firmen-Verwaltung (Server-basiert) --
function addFirma(type){
  const listName = type==='entsorger' ? 'entsorger' : 'transporteure';
  const promptText = type==='entsorger' ? 'Neuer Entsorger:' : 'Neuer Transporteur:';
  const inputId = type==='entsorger' ? 'f-entsorger' : 'f-transport';
  addToServerList(listName, promptText, inputId);
}

function showFileName(input, targetId){
  const name = input.files[0] ? input.files[0].name : '';
  document.getElementById(targetId).textContent = name;
}

// ── Material-Dropdowns aus zentralem API-Endpoint rendern ──
// Single Source of Truth: /api/materials (im Backend als MATERIAL_CATALOG)
async function renderMaterialSelects() {
  try {
    const cat = await (await fetch('/api/materials')).json();
    if (!Array.isArray(cat)) return;
    const buildOptions = () => {
      let html = '<option value="">Manuell eingeben...</option>'
               + '<option value="Leer|">Leer</option>';
      for (const grp of cat) {
        html += `<optgroup label="${grp.label}">`;
        for (const [mat, avv, display] of grp.items) {
          const text = display || mat;
          const escapedText = text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
          html += `<option value="${mat}|${avv}">${escapedText}</option>`;
        }
        html += '</optgroup>';
      }
      return html;
    };
    const html = buildOptions();
    for (const id of ['f-material-select', 'bestell-material']) {
      const sel = document.getElementById(id);
      if (sel) sel.innerHTML = html;
    }
  } catch (e) {
    // Falls API fehlschlägt: HTML-Fallback bleibt aktiv (statische Options im DOM)
    console.warn('Material-Catalog konnte nicht geladen werden:', e);
  }
}
document.addEventListener('DOMContentLoaded', renderMaterialSelects);

// Wunschdatum: keine Vergangenheit waehlbar (min = heute, lokal berechnet)
function todayIso(){
  var d=new Date();
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
function setDateMins(){
  try{
    var t=todayIso();
    ['req-date','bestell-date'].forEach(function(id){ var el=document.getElementById(id); if(el) el.min=t; });
  }catch(e){}
}
document.addEventListener('DOMContentLoaded', setDateMins);
// Tabs bleiben auf der Baustelle tagelang offen: min bei jeder Rueckkehr auffrischen
document.addEventListener('visibilitychange', function(){ if(!document.hidden) setDateMins(); });
// Am PC oeffnen Edge/Chrome den Kalender nur ueber das kleine Symbol rechts im Feld: ein Klick
// irgendwo ins Datumsfeld oeffnet ihn jetzt auch. Handys sowie Safari/Firefox tun das von selbst.
document.addEventListener('click', function(e){
  var el=e.target;
  if(!el || el.tagName!=='INPUT' || el.type!=='date' || el.disabled || el.readOnly) return;
  var uad=navigator.userAgentData;
  if(!uad || uad.mobile || typeof el.showPicker!=='function') return;
  try{ el.showPicker(); }catch(err){}
});

// Wunschdatum lesen: leer ist ok, Vergangenheit wird geblockt (Feld kann in lange offenen Tabs veralten)
function readWunschdatum(id){
  var el=document.getElementById(id);
  var v=(el&&el.value)||'';
  if(!v) return '';
  if(v<todayIso()){
    alert('Das gewünschte Datum ('+v.split('-').reverse().join('.')+') liegt in der Vergangenheit. Bitte neu wählen.');
    if(el){ el.value=''; el.min=todayIso(); }
    return null;
  }
  return v;
}

function selectMaterial(){
  const sel = document.getElementById('f-material-select');
  const val = sel.value;
  if(!val) return;
  const parts = val.split('|');
  document.getElementById('f-material').value = parts[0];
  document.getElementById('f-avv').value = parts[1] || '';
}



function handleExport(val){
  if(!val) return;
  if(val==='csv') exportCSV();
  else if(val.startsWith('pdf_')){
    const filter=val.replace('pdf_','');
    exportPDF(filter==='alle'?'alle':filter);
  }
}
function showView(view){
  document.getElementById('app').style.display='none';
  document.getElementById('requests-view').style.display='none';
  document.getElementById('users-view').style.display='none';
  if(view==='requests'){
    document.getElementById('requests-view').style.display='block';
    renderRequests();
  } else if(view==='users'){
    document.getElementById('users-view').style.display='block';
    loadUsers();
  } else {
    document.getElementById('app').style.display='block';
  }
  window.scrollTo(0,0);
}

async function deleteFotoEdit(containerId, fotoIdx){
  if(ROLE!=='superadmin') return;
  if(!confirm('Dieses Foto wirklich loeschen?')) return;
  const r = await fetch('api/containers/'+containerId+'/foto/'+fotoIdx, {method:'DELETE'});
  if(!r.ok){ alert('Fehler beim Loeschen'); return; }
  const d = await r.json();
  // Refresh local cache + re-render preview
  const c = containers.find(x=>x.id===containerId);
  if(c){ c.fotos = d.fotos || []; }
  document.getElementById('foto-preview').innerHTML = (c.fotos||[]).map((f,i)=>fotoPreviewItem(c.id,f,i,'?_r='+Date.now())).join('');
}

// Vorschau im Bearbeiten-Modal: Bild + ruhiger Haarlinien-Knopf darunter (Rose erst beim Überfahren)
function fotoPreviewItem(cid, f, i, bust){
  const delBtn = ROLE==='superadmin'
    ? `<button type="button" class="foto-del" onclick="deleteFotoEdit('${cid}',${i})" title="Foto löschen" aria-label="Foto ${i+1} löschen"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/></svg><span>Löschen</span></button>`
    : '';
  return `<div class="foto-prev-item"><img src="${fixFotoUrl(f)}${bust}" alt="Foto ${i+1}">${delBtn}</div>`;
}

async function rotateFoto(containerId, fotoIdx){
  const r = await fetch('api/containers/'+containerId+'/rotate/'+fotoIdx, {method:'POST'});
  if(!r.ok){ alert('Drehen fehlgeschlagen: HTTP '+r.status); return; }
  // Cache umgehen: alle <img>-Tags die zu diesem Container gehören mit neuem Timestamp aktualisieren
  const cb = '?_r='+Date.now();
  document.querySelectorAll('img').forEach(img => {
    if(img.src && img.src.includes(containerId)){
      const cleanSrc = img.src.split('?')[0];
      img.src = cleanSrc + cb;
    }
  });
  // Auch im containers-State updaten damit nächste Renders das frische Bild zeigen
  const c = containers.find(x => x.id === containerId);
  if(c && c.fotos){
    c.fotos = c.fotos.map(u => u.split('?')[0] + cb);
  }
  // Re-Render der Liste
  renderList();
  // Detail neu laden
  setTimeout(()=>openDetail(containerId), 200);
}

// Downloads via window.open: kein Token mehr in der URL — Auth läuft über das Session-Cookie.
function exportCSV(){ window.open('api/export/csv'); }
function exportPDF(filter){
  if(!filter) return;
  window.open('api/export/print'+(filter!=='alle'?'?status='+encodeURIComponent(filter):''));
}

// ── Anfragen (Facharbeiter) ──
function requestAction(type){
  const c = containers.find(x=>x.id===detailId);
  if(!c) return;

  if(type==='tauschen'){
    document.getElementById('tausch-modal').classList.add('open');lockBodyScroll();
    return;
  }
  let notiz = '';
  let neue_groesse = '';

  var wdReq=readWunschdatum('req-date');
  if(wdReq===null) return;

  fetch('api/action', {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      container_id:detailId,
      action:'anfrage',
      anfrage_typ:type,
      neue_groesse:neue_groesse,
      notiz:notiz,
      wunschdatum:wdReq,
      user:localStorage.getItem('cm_user')||'?'
    })
  }).then(r=>r.json()).then(d=>{
    if(d.status==='ok'){
      closeDetail();
      loadContainers();
    } else if(d.error){ alert(d.error); }
  });
}

// ── Anfragen-Benachrichtigung für Admin ──
let lastRequestCheck = 0;
async function checkRequests(){
  if(ROLE !== 'admin' && ROLE !== 'superadmin') return;
  try{
    const r = await fetch('api/requests');
    const reqs = await r.json();
    const pending = reqs.filter(rq=>rq.status==='pending'||rq.status==='seen');
    const badge = document.getElementById('req-badge');
    if(badge){
      badge.textContent = pending.length;
      badge.style.display = pending.length > 0 ? 'inline-flex' : 'none';
    }
  }catch(e){}
}

// Check alle 30 Sekunden
let reqFilter = '';
function filterReqs(f){ reqFilter=f; renderRequests(); }

async function renderRequests(){
  if(ROLE!=='admin'&&ROLE!=='superadmin') return;
  var el = document.getElementById('req-list');
  if(!el) return;
  try{
    var r = await fetch('api/requests');
    var reqs = await r.json();
    if(!Array.isArray(reqs)) reqs = [];
    var allReqs = reqs.slice();   // ungefiltert fuer die Tausch-Vorlage (Filter/slice unten sind nur Anzeige)
    // Badge gleich mitaktualisieren -> kein zweiter Fetch via checkRequests nötig
    var badge = document.getElementById('req-badge');
    if(badge){ var np = reqs.filter(function(rq){return rq.status==='pending';}).length; badge.textContent = np; badge.style.display = np>0 ? 'inline-flex' : 'none'; }
    if(reqFilter) reqs = reqs.filter(function(rq){return rq.status===reqFilter;});
    reqs = reqs.slice(-30);
    if(!reqs.length){
      el.innerHTML='<div style="color:var(--muted);font-size:13px;padding:10px">Keine Anfragen</div>';
      return;
    }
    var html='';
    var typLabels={abbestellen:'Abtransport',tauschen:'Tausch',abfahren:'Leer abfahren',bestellen:'Bestellung'};
    var cById={}; containers.forEach(function(x){cById[x.id]=x;});   // O(1)-Lookup statt find pro Anfrage
    reqs.forEach(function(rq){
      var c = cById[rq.container_id];
      var name = c ? '#'+escapeHtml(c.container_nr)+' '+escapeHtml(c.container_name||'') : (rq.anfrage_typ==='bestellen' ? 'Neue Bestellung' : 'Container entfernt');
      var typ = typLabels[rq.anfrage_typ]||escapeHtml(rq.anfrage_typ||'Anfrage');
      var tausch = rq.neue_groesse ? ' → '+escapeHtml(rq.neue_groesse) : '';
      var wdatum = '';
      if(rq.wunschdatum){var wd=new Date(rq.wunschdatum); wdatum = isNaN(wd.getTime()) ? ' zum '+escapeHtml(rq.wunschdatum) : ' zum '+wd.toLocaleDateString('de-DE',{weekday:'short',day:'2-digit',month:'2-digit'});}
      // Statusfarben aus dem Design-System (dark-theme-sicher)
      var statusCol = rq.status==='pending'?'var(--amber)':rq.status==='approved'?'var(--sage)':'var(--muted)';
      var statusText = rq.status==='pending'?'OFFEN':rq.status==='approved'?'GENEHMIGT':'GESEHEN';
      var date = ''; var cd=new Date(rq.created); if(!isNaN(cd.getTime())) date=cd.toLocaleString('de-DE',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
      var btns = '';
      if(rq.status==='pending'){
        btns='<button class="btn btn-primary btn-sm" onclick="event.stopPropagation();approveReq(\''+rq.id+'\')" title="Genehmigen" aria-label="Genehmigen">✓</button>';
      }
      btns+='<button class="btn btn-ghost btn-sm" onclick="event.stopPropagation();deleteReq(\''+rq.id+'\')" title="Anfrage löschen" aria-label="Anfrage löschen"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 7h15"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l1 13h9l1-13"/></svg></button>';
      // Klick auf die Karte oeffnet direkt die Container-Vollansicht (gleiches Detail wie bei den Container-Karten, kein View-Wechsel)
      var cardClick = rq.container_id ? ' onclick="openReqDetail(\''+rq.container_id+'\')" ' : ' ';
      html+='<div'+cardClick+'style="background:var(--paper);border:1px solid var(--border);border-left:3px solid '+statusCol+';border-radius:2px;padding:18px 22px;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px'+(rq.container_id?';cursor:pointer':'')+'">';
      html+='<div style="flex:1;min-width:200px">';
      html+='<div style="font-size:20px;font-weight:700;color:var(--ink)">'+typ+tausch+wdatum+'</div>';
      html+='<div style="font-size:16px;color:var(--muted);margin-top:4px">'+(rq.container_id?'<span style="color:var(--brand);text-decoration:underline;font-weight:600">'+name+'</span>':''+name+'')+' · von <strong>'+escapeHtml(rq.user||'?')+'</strong> · '+date+'</div>';
      if(rq.notiz) html+='<div style="font-size:15px;color:var(--ink-2);margin-top:6px"><span class="c-notiz-k">Notiz</span> '+escapeHtml(rq.notiz)+'</div>';
      html+='</div>';
      html+='<div style="display:flex;gap:8px;align-items:center">';
      html+='<span style="font-size:15px;font-weight:700;color:'+statusCol+'">'+statusText+'</span>';
      html+=btns;
      html+='</div></div>';
    });
    el.innerHTML=html;
    updateTauschVorlage(allReqs);
  }catch(e){
    el.innerHTML='<div style="color:var(--rose);font-size:12px">Fehler: '+escapeHtml(e.message)+'</div>';
  }
}

// ── Tausch-Vorlage: fester Text, generiert aus den offenen Anfragen ──
var _tauschVorlageLast = '';
var _tauschVorlageReqs = [];
var _tauschChkTouched = {};   // je Partner-Haken: Handentscheidung schlaegt Automatik
// Partner-Katalog fuer die Anhak-Liste. auto: wann der Haken von selbst gesetzt wird.
// match: greift, wenn die Firma bei den gelisteten Containern als Transporteur/Entsorger steht.
var TAUSCH_MENTIONS = [
  // Beispiele — an die eigenen Partner anpassen.
  {id:'dispo',   label:'@Disposition (Transporte)',                       line:'@Disposition – Bitte Transporte für die Container einplanen.', always:true},
  {id:'begleit', label:'@Entsorgungsfachbetrieb (Begleitscheine, bei Asbest)', line:'@Entsorgungsfachbetrieb – Bitte Begleitscheine einpflegen.',  asbest:true},
  {id:'muster',  label:'Muster Containerdienst GmbH',                     line:'@Muster Containerdienst GmbH – Bitte Transporte einplanen.',   match:/muster/i}
];
function _tauschSammeln(reqs){
  var cById={}; containers.forEach(function(x){cById[x.id]=x;});
  var pending = reqs.filter(function(rq){return rq.status==='pending';});
  // Transport-Anfragen (tauschen/abbestellen/abfahren) mit Container, je Container nur einmal
  var seen={}, transporte=[];
  pending.forEach(function(rq){
    if(['tauschen','abbestellen','abfahren'].indexOf(rq.anfrage_typ)<0) return;
    var c=cById[rq.container_id]; if(!c||seen[c.id]) return;
    seen[c.id]=1; transporte.push(c);
  });
  // Bestellungen: "Bitte zusaetzlich ... liefern lassen" (Standort steht in der Notiz)
  var bestellungen = pending.filter(function(rq){return rq.anfrage_typ==='bestellen';});
  return {transporte:transporte, bestellungen:bestellungen};
}
function buildTauschVorlage(reqs){
  var g=_tauschSammeln(reqs);
  var transporte=g.transporte, bestellungen=g.bestellungen;
  if(!transporte.length && !bestellungen.length) return '';

  var t = 'Guten Tag zusammen,\n\n';
  t += 'die folgenden Container können ab sofort getauscht werden.\n\n';
  // Anhak-Liste: Erwaehnungen nur wenn angehakt
  var mentions='';
  TAUSCH_MENTIONS.forEach(function(m){
    var chk=document.getElementById('tausch-chk-'+m.id);
    if(chk&&chk.checked) mentions += m.line+'\n';
  });
  t += mentions;
  if(!mentions) t = t.slice(0,-1);   // keine Leerzeile-Doppelung wenn alles abgehakt

  // Nach Standort gruppieren (feste, sortierte Reihenfolge)
  var standorte={};
  transporte.forEach(function(c){
    var s=(c.standort||'Ohne Standort');
    (standorte[s]=standorte[s]||[]).push(c);
  });
  Object.keys(standorte).sort().forEach(function(s){
    t += '\n\nStandort: '+s+'\n\n';
    standorte[s].forEach(function(c){
      var nr = c.container_name || c.container_nr || '?';
      t += '• '+nr+' – '+(c.material||'Material unbekannt')+' – '+(c.container_groesse||'Größe unbekannt')+'\n';
    });
  });

  bestellungen.forEach(function(rq){
    var standort=''; var m=/Standort:\s*([^\/]+)/.exec(rq.notiz||''); if(m) standort=m[1].trim();
    t += '\nBitte zusätzlich noch '+(rq.neue_groesse||'einen Container')+(standort?' an '+standort:'')+' liefern lassen.\n';
  });

  t += '\nDanke';
  return t;
}
function updateTauschVorlage(reqs){
  var wrap=document.getElementById('tausch-vorlage-wrap');
  var ta=document.getElementById('tausch-vorlage');
  if(!wrap||!ta) return;
  _tauschVorlageReqs = reqs;
  // Haken-Liste einmalig aufbauen, danach nur Automatik-Defaults nachziehen
  var list=document.getElementById('tausch-chk-list');
  if(list && !list.children.length){
    TAUSCH_MENTIONS.forEach(function(m){
      var lb=document.createElement('label');
      lb.style.cssText='display:flex;align-items:center;gap:7px;cursor:pointer';
      lb.innerHTML='<input type="checkbox" id="tausch-chk-'+m.id+'" onchange="tauschChkChanged(\''+m.id+'\')"> '+m.label;
      list.appendChild(lb);
    });
  }
  var g=_tauschSammeln(reqs);
  var hatAsbest=g.transporte.some(function(c){
    return /asbest/i.test((c.material||'').replace(/asbest\s*-?\s*frei/gi,''));
  });
  var firmen=g.transporte.map(function(c){return (c.transporteur||'')+' '+(c.entsorger||'');}).join(' | ');
  // Automatik: "always" immer, "asbest" bei Asbest, Partner wenn ihre Firma bei den Containern steht.
  // Handentscheidung (touched) schlaegt Automatik.
  TAUSCH_MENTIONS.forEach(function(m){
    if(_tauschChkTouched[m.id]) return;
    var chk=document.getElementById('tausch-chk-'+m.id);
    if(!chk) return;
    if(m.always) chk.checked=true;
    else if(m.asbest) chk.checked=hatAsbest;
    else if(m.match) chk.checked=m.match.test(firmen);
  });
  var text=buildTauschVorlage(reqs);
  if(!text){ wrap.style.display='none'; _tauschVorlageLast=''; return; }
  wrap.style.display='block';
  // Handanpassungen nicht ueberschreiben, solange sich die Datenlage nicht geaendert hat
  if(text!==_tauschVorlageLast || ta.value===_tauschVorlageLast){ ta.value=text; }
  _tauschVorlageLast=text;
}
function tauschChkChanged(id){
  if(id) _tauschChkTouched[id] = true;
  var ta=document.getElementById('tausch-vorlage');
  var text=buildTauschVorlage(_tauschVorlageReqs);
  if(ta && text){ ta.value=text; _tauschVorlageLast=text; }
}
function copyTauschVorlage(){
  var ta=document.getElementById('tausch-vorlage'); if(!ta) return;
  var done=function(){ var b=document.getElementById('tausch-copy-btn'); if(b){ b.textContent='✓ Kopiert'; setTimeout(function(){b.textContent='Kopieren';},1800);} };
  if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(ta.value).then(done).catch(function(){ ta.select(); document.execCommand('copy'); done(); }); }
  else { ta.select(); document.execCommand('copy'); done(); }
}

// Container-Vollansicht direkt aus der Anfragen-Liste (nutzt das vorhandene Detail — kein eigenes CSS noetig)
async function openReqDetail(containerId){
  if(!containerId) return;
  if(!containers.find(function(x){return x.id===containerId;})){
    // Container nicht in der geladenen Liste (z.B. Superadmin auf fremder Baustelle): einzeln nachladen
    try{
      var rf = await fetch('api/containers/'+containerId);
      if(rf.ok){ containers.push(await rf.json()); }
    }catch(e){}
  }
  openDetail(containerId);
}

function approveReq(id){
  fetch('api/requests/'+id+'/approve',{method:'POST'}).then(r=>r.json()).then(d=>{
    if(d.status==='ok'){renderRequests();loadContainers();checkRequests();}
  });
}
function deleteReq(id){
  fetch('api/requests/'+id+'/delete',{method:'POST'}).then(r=>r.json()).then(d=>{
    if(d.status==='ok'){renderRequests();checkRequests();}
  });
}

// renderRequests aktualisiert Liste UND Badge in EINEM Fetch; pausiert bei inaktivem Tab
setInterval(()=>{ if(!document.hidden) renderRequests(); }, 25000);

// ── Heartbeat + Online-Status ──
function sendHeartbeat(){
  const token=localStorage.getItem('cm_token');
  const user=localStorage.getItem('cm_user');
  if(token)fetch('api/heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,user:user||''})}).catch(()=>{});
}
sendHeartbeat();
setInterval(sendHeartbeat, 30000);

async function renderOnline(){
  if(ROLE!=='superadmin') return;
  try{
    const r=await fetch('api/online');
    const users=await r.json();
    let el=document.getElementById('online-users');
    if(!el) return;
    if(!users.length){el.innerHTML='';return;}
    const dots=users.map(u=>{
      const dotCol=u.online?'var(--sage)':'var(--muted-2)';
      const txtCol=u.online?'var(--ink-2)':'var(--muted)';
      return `<span style="display:inline-flex;align-items:center;gap:4px;font-size:12px;color:${txtCol}"><span style="width:7px;height:7px;border-radius:50%;background:${dotCol};display:inline-block"></span>${u.user} <span style="font-size:12px;color:var(--muted-2)">${u.ago}</span></span>`;
    }).join('  ');
    el.innerHTML=dots;
  }catch(e){}
}
renderOnline();
setInterval(renderOnline, 15000);

// ── Container-Aktionen ──
function containerAction(action){
  const c = containers.find(x=>x.id===detailId);
  if(!c) return;

  if(action==='tauschen'){
    document.getElementById('tausch-modal').classList.add('open');lockBodyScroll();
    return;
  }
  if(action==='bestellen'){
    var bdEl=document.getElementById('bestell-date'); if(bdEl) bdEl.value='';
    setDateMins();
    document.getElementById('bestell-modal').classList.add('open');lockBodyScroll();
    return;
  }

  const msgs = {
    'abbestellen': `Container #${c.container_nr} ${c.container_name||''} abbestellen.\n\nMaterial: ${c.material||'—'}\nAVV: ${c.avv_nummer||'—'}\nGröße: ${c.container_groesse||'—'}\nStandort: ${c.standort||'—'} / ${c.bauteil||'—'}`,
    'abgeholt': `Container #${c.container_nr} ${c.container_name||''} als abgeholt markieren.`,
    'abfahren': `Container #${c.container_nr} ${c.container_name||''} abfahren (leer mitnehmen).\n\nGröße: ${c.container_groesse||'—'}\nStandort: ${c.standort||'—'} / ${c.bauteil||'—'}`,
  };

  // Sicherheitsabfrage vor direkter Admin-Aktion (war vorbereitet, aber nie verdrahtet)
  if(msgs[action] && !confirm(msgs[action])) return;

  fetch('api/action', {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({container_id:detailId, action:action, user:localStorage.getItem('cm_user')||'?', wunschdatum:''})
  }).then(r=>r.json()).then(d=>{
    if(d.status==='ok'){
      closeDetail();
      loadContainers();
    }
  });
}

function sendTausch(){
  const c = containers.find(x=>x.id===detailId);
  if(!c) return;
  const groesse = document.getElementById('tausch-groesse').value;
  const notiz = document.getElementById('tausch-notiz').value;
  var wdTausch=readWunschdatum('req-date');
  if(wdTausch===null) return;

  fetch('api/action', {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({container_id:detailId, action:'anfrage', anfrage_typ:'tauschen', neue_groesse:groesse, notiz:notiz, wunschdatum:wdTausch, user:localStorage.getItem('cm_user')||'?'})
  }).then(r=>r.json()).then(d=>{
    closeAllModals();   // schließt Modal UND hebt den Body-Scroll-Lock auf
    if(d.status==='ok'){ loadContainers(); }
    else if(d.error){ alert(d.error); }
  }).catch(()=>{ closeAllModals(); });
}

function sendBestellung(){
  var groesse = document.getElementById('bestell-groesse').value;
  var material = document.getElementById('bestell-material-text').value || document.getElementById('bestell-material').value.split('|')[0];
  var standort = document.getElementById('bestell-standort').value;
  var bauteil = document.getElementById('bestell-bauteil').value;
  if(!groesse){return;}
  var wdBestell=readWunschdatum('bestell-date');
  if(wdBestell===null) return;
  fetch('api/action', {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'anfrage', anfrage_typ:'bestellen', neue_groesse:groesse, notiz:'Material: '+material+' / Standort: '+standort+' / Bauteil: '+bauteil, wunschdatum:wdBestell, user:localStorage.getItem('cm_user')||'?', container_id:''})
  }).then(r=>r.json()).then(d=>{
    closeAllModals();   // schließt Modal UND hebt den Body-Scroll-Lock auf
    if(d.status!=='ok'&&d.error){ alert(d.error); }
  }).catch(()=>{ closeAllModals(); });
}

// ── User Management (superadmin) ──
let editingUser=null;
const ROLE_LABELS={superadmin:'Superadmin',admin:'Admin',worker:'Facharbeiter',driver:'Fahrer',readonly:'Nur Lesen',waage:'Waage',stoffstrom:'Stoffstrom'};
// Rollen sind kein Status: keine Signalfarben, nur Grauton (Leitung in Tinte, übrige gedämpft)
const ROLE_COLORS={superadmin:'var(--ink)',admin:'var(--ink)',worker:'var(--muted)',driver:'var(--muted)',readonly:'var(--muted)',waage:'var(--muted)',stoffstrom:'var(--muted)'};

async function loadUsers(){
  if(ROLE!=='superadmin') return;
  loadActivity();
  const token=localStorage.getItem('cm_token');
  try{
    const r=await fetch('api/users');
    const users=await r.json();
    const el=document.getElementById('users-list');
    if(!el) return;
    if(!users.length){el.innerHTML='<div style="color:var(--muted);padding:20px;text-align:center">Keine User</div>';return;}
    el.innerHTML=users.map(u=>{
      const col=ROLE_COLORS[u.role]||'var(--muted)';
      const ls=u.last_seen;
      let agoText='Noch nie online';
      let online=false;
      if(ls){
        try{
          const d=new Date(ls);
          const ago=Math.floor((Date.now()-d.getTime())/1000);
          if(ago<120){agoText='jetzt online';online=true;}
          else if(ago<3600)agoText='vor '+Math.floor(ago/60)+' Min';
          else if(ago<86400)agoText='vor '+Math.floor(ago/3600)+' Std';
          else agoText=d.toLocaleString('de-DE',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
        }catch(e){}
      }
      const isSelf=u.name.toLowerCase()===(localStorage.getItem('cm_user')||'').toLowerCase();
      return `<div class="user-row${online?' is-online':''}">
        <span class="ur-dot" style="background:${online?'var(--sage)':'var(--muted-2)'}" title="${online?'online':'offline'}"></span>
        <span class="ur-name">${u.name}${isSelf?' <em>(Du)</em>':''}</span>
        <span class="ur-role" style="color:${col}">${ROLE_LABELS[u.role]||u.role}</span>
        <span class="ur-ago${online?' on':''}">${agoText}</span>
        <span class="ur-actions">
          <button class="btn btn-ghost btn-sm" onclick="openEditUser('${u.name}','${u.role}')">Bearbeiten</button>
          ${u.role!=='superadmin'?'<button class="btn btn-danger btn-sm" onclick="deleteUser(\''+u.name+'\')">Löschen</button>':''}
        </span>
      </div>`;
    }).join('');
  }catch(e){console.error(e);}
}

function openAddUser(){
  editingUser=null;
  document.getElementById('user-modal-title').textContent='Neuer User';
  document.getElementById('um-name').value='';
  document.getElementById('um-name').readOnly=false;
  document.getElementById('um-pw').value='';
  document.getElementById('um-role').value='worker';
  document.getElementById('user-modal').classList.add('open');
}

function openEditUser(name,role){
  editingUser=name;
  document.getElementById('user-modal-title').textContent='User bearbeiten: '+name;
  document.getElementById('um-name').value=name;
  document.getElementById('um-name').readOnly=true;
  document.getElementById('um-pw').value='';
  document.getElementById('um-role').value=role;
  document.getElementById('user-modal').classList.add('open');
}

async function saveUser(){
  const token=localStorage.getItem('cm_token');
  const name=document.getElementById('um-name').value.trim();
  const pw=document.getElementById('um-pw').value;
  const role=document.getElementById('um-role').value;
  if(!name){return;}
  if(editingUser){
    const body={token,role};
    if(pw)body.password=pw;
    await fetch('api/users/'+encodeURIComponent(editingUser),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  } else {
    if(!pw){return;}
    await fetch('api/users',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,name,password:pw,role})});
  }
  document.getElementById('user-modal').classList.remove('open');
  loadUsers();
}

async function deleteUser(name){
  if(!confirm('User "'+name+'" wirklich löschen?'))return;
  const token=localStorage.getItem('cm_token');
  await fetch('api/users/'+encodeURIComponent(name),{method:'DELETE'});
  loadUsers();
}

// Pull-to-Refresh (nur wenn kein Modal offen)
let pullStart=0,pulling=false;
(function(){
  // Refresh-Bar oben
  const bar=document.createElement('div');
  bar.id='ptr-bar';
  bar.style.cssText='position:fixed;top:0;left:0;width:100%;height:3px;background:linear-gradient(90deg,var(--brand),var(--muted-2),var(--brand));background-size:200% 100%;z-index:9999;opacity:0;transition:opacity 0.3s;pointer-events:none';
  bar.innerHTML='<style>#ptr-bar.active{opacity:1;animation:ptr-slide 0.8s linear infinite}@keyframes ptr-slide{0%{background-position:200% 0}100%{background-position:-200% 0}}</style>';
  document.body.appendChild(bar);
})();
function isModalOpen(){
  return ['modal','detail-modal','tausch-modal','bestell-modal'].some(function(id){
    var el=document.getElementById(id);
    return el&&el.classList.contains('open');
  });
}
window.addEventListener('touchstart',function(e){
  if(window.scrollY===0 && !isModalOpen()) pullStart=e.touches[0].clientY;
  else pullStart=0;
},{passive:true});
window.addEventListener('touchmove',function(e){
  if(pullStart>0 && !isModalOpen() && e.touches[0].clientY-pullStart>80 && !pulling){
    pulling=true;
    document.getElementById('ptr-bar').classList.add('active');
  }
},{passive:true});
window.addEventListener('touchend',function(){
  if(pulling){
    pulling=false;
    loadContainers().then(function(){
      document.getElementById('ptr-bar').classList.remove('active');
    });
  }
  pullStart=0;
},{passive:true});

// Viewer: Touch Swipe
(function(){
  var vimg=document.getElementById('viewer-img');
  if(!vimg) return;
  var sx=0;
  vimg.addEventListener('touchstart',function(e){sx=e.touches[0].clientX;},{passive:true});
  vimg.addEventListener('touchend',function(e){
    var dx=sx-e.changedTouches[0].clientX;
    if(Math.abs(dx)>40){
      if(dx>0) viewerNext();
      else viewerPrev();
    }
  },{passive:true});
})();


// Notiz löschen (nur Superadmin)
window.deleteNotiz = async function(containerId) {
  if (typeof ROLE === 'undefined' || ROLE !== 'superadmin') {
    alert('Nur Superadmin kann Notizen löschen.');
    return;
  }
  if (!confirm('Notiz endgültig löschen?')) return;
  const user = localStorage.getItem('cm_user') || '?';
  try {
    const r = await fetch('api/containers/' + containerId, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notiz: '', created_by: user })
    });
    if (!r.ok) {
      alert('Fehler HTTP ' + r.status + ': ' + (await r.text()));
      return;
    }
    await r.json();
    if (typeof containers !== 'undefined') {
      const c = containers.find(x => x.id === containerId);
      if (c) c.notiz = '';
    }
    if (typeof renderList === 'function') renderList();
    if (typeof detailId !== 'undefined' && detailId === containerId && typeof openDetail === 'function') {
      openDetail(containerId);
    }
  } catch (e) {
    alert('Netzwerkfehler: ' + e.message);
  }
};






// === LOG-ITEM DELETE (superadmin, pro Eintrag, event delegation) ===
window.deleteLogItem = async function(containerId, itemIdx) {
  if (typeof ROLE === 'undefined' || ROLE !== 'superadmin') {
    alert('Nur Superadmin kann Verlaufseinträge löschen.');
    return;
  }
  if (!confirm('Diesen Verlaufseintrag löschen?')) return;
  const tok = localStorage.getItem('cm_token');
  const user = localStorage.getItem('cm_user') || '?';
  const c = (typeof containers !== 'undefined') ? containers.find(x => x.id === containerId) : null;
  if (!c) { alert('Container im lokalen State nicht gefunden'); return; }
  const newLog = (c.log || []).slice();
  if (itemIdx < 0 || itemIdx >= newLog.length) { alert('Ungültiger Index'); return; }
  newLog.splice(itemIdx, 1);
  try {
    const r = await fetch('api/containers/' + containerId, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ log: newLog, created_by: user, token: tok })
    });
    if (!r.ok) {
      const txt = await r.text();
      alert('Fehler HTTP ' + r.status + ': ' + txt);
      return;
    }
    c.log = newLog;
    if (typeof detailId !== 'undefined' && detailId === containerId && typeof openDetail === 'function') {
      openDetail(containerId);
    }
    if (typeof renderList === 'function') renderList();
  } catch (e) {
    console.error('[deleteLogItem]', e);
    alert('Netzwerkfehler: ' + e.message);
  }
};

// Event delegation — einmal für alle .log-del Buttons
document.addEventListener('click', function(ev) {
  const btn = ev.target.closest('.log-del');
  if (!btn) return;
  ev.preventDefault();
  ev.stopPropagation();
  const cid = btn.getAttribute('data-cid');
  const idx = parseInt(btn.getAttribute('data-idx'), 10);
  if (cid && !isNaN(idx)) window.deleteLogItem(cid, idx);
});
// === END ===



// === LOGIN HISTORY ===
function escapeHtml(s){
  return String(s==null?'':s).replace(/[&<>"']/g, function(ch){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch];
  });
}
window.renderLoginHistory = async function() {
  const tok = localStorage.getItem('cm_token');
  if (!tok || ROLE !== 'superadmin') return;
  try {
    const r = await fetch('api/login-history');
    if (!r.ok) {
      const errEl = document.getElementById('lh-list');
      if (errEl) errEl.innerHTML = '<div style="color:var(--muted);padding:12px">Fehler beim Laden: HTTP ' + r.status + '</div>';
      return;
    }
    const d = await r.json();
    const el = document.getElementById('lh-list');
    const meta = document.getElementById('lh-meta');
    if (!el) return;
    if (!d.events || d.events.length === 0) {
      el.innerHTML = '<div style="color:var(--muted);padding:12px">Keine Anmeldungen aufgezeichnet</div>';
      if (meta) meta.textContent = '0 Einträge';
      return;
    }
    if (meta) meta.textContent = d.events.length + ' Einträge · letzte 100';
    el.innerHTML = d.events.map(function(ev) {
      var t = ev.logged_in_at || '';
      var whenText = t;
      try {
        var dt = new Date(t);
        whenText = dt.toLocaleString('de-DE', {
          day: '2-digit', month: '2-digit', year: '2-digit',
          hour: '2-digit', minute: '2-digit'
        });
      } catch(e){}
      var uaShort = (ev.user_agent || '').replace(/Mozilla\/\d\.\d \(/, '').replace(/\)\s.*$/, ')').substring(0, 60);
      return '<div class="lh-row">' +
        '<span class="lh-when">' + escapeHtml(whenText) + '</span>' +
        '<span class="lh-user">' + escapeHtml(ev.user || '?') + '</span>' +
        '<span class="lh-role">' + escapeHtml(ev.role || '') + '</span>' +
        '<span class="lh-ip">' + escapeHtml(ev.ip || '—') + '</span>' +
        '<span class="lh-ua" title="' + escapeHtml(ev.user_agent || '') + '">' + escapeHtml(uaShort) + '</span>' +
        '</div>';
    }).join('');
  } catch (e) {
    console.error('[renderLoginHistory]', e);
    const el = document.getElementById('lh-list');
    if (el) el.innerHTML = '<div style="color:var(--rose);padding:12px">Netzwerkfehler: ' + e.message + '</div>';
  }
};

// Hook: wenn users-view aktiviert wird, auch Login-History laden
(function(){
  if (typeof showView === 'function') {
    const orig = showView;
    window.showView = function(v) {
      orig(v);
      if (v === 'users' && typeof window.renderLoginHistory === 'function') {
        window.renderLoginHistory();
      }
    };
  }
})();
// === END ===


// ── Site-Switcher (Multi-Tenant) ──

async function refreshSiteIndicators(){
  // Setzt aktuellen Site-Namen in Topbar, Section-Sub und Footer
  var token = localStorage.getItem('cm_token');
  if(!token) return;
  try{
    var r = await fetch('/api/me/sites', {credentials:'include'});
    if(!r.ok) return;
    var d = await r.json();
    var activeSite = d.sites.find(s => s.id === d.active_site_id);
    var name = activeSite ? activeSite.name : (localStorage.getItem('cm_active_site_name') || 'Baustelle');
    var el1 = document.getElementById('app-current-site');
    var el2 = document.getElementById('app-current-site-sub');
    var el3 = document.getElementById('app-current-site-footer');
    if(el1) el1.textContent = name;
    if(el2) el2.textContent = name + ' · Schadstoffsanierung';
    if(el3) el3.textContent = name;
    // Switch-Button anzeigen wenn > 1 Site
    var btn = document.getElementById('site-switch-btn');
    if(btn) btn.style.display = (d.sites.length > 1 || (localStorage.getItem('cm_role') === 'superadmin')) ? 'inline-flex' : 'none';
  }catch(e){
    console.warn('Site-Indicators fehlerhaft:', e);
  }
}

async function openSiteSwitcher(){
  var modal = document.getElementById('site-switch-modal');
  if(!modal) return;
  modal.classList.add('open');
  var listEl = document.getElementById('site-switch-list');
  listEl.innerHTML = '<span style="color:var(--muted)">Lädt …</span>';
  try{
    // Superadmin: alle Sites zeigen
    var role = localStorage.getItem('cm_role') || 'readonly';
    var endpoint = (role === 'superadmin') ? '/api/sites/all' : '/api/me/sites';
    var r = await fetch(endpoint, {credentials:'include'});
    var d = await r.json();
    var sites = (role === 'superadmin') ? d.filter(s => s.active) : d.sites;
    var activeSiteId = (role === 'superadmin') ? localStorage.getItem('cm_active_site') : d.active_site_id;
    if(!sites.length){listEl.innerHTML = '<span style="color:var(--muted)">Keine weiteren Baustellen verfügbar.</span>';return;}
    listEl.innerHTML = sites.map(s => {
      var isActive = s.id === activeSiteId;
      return '<button class="site-switch-item" '+(isActive?'data-active="1"':'')+' onclick="switchToSite(\''+s.id+'\')" style="text-align:left;padding:12px 16px;min-height:56px;border:1px solid '+(isActive?'var(--border-strong)':'var(--border)')+';border-radius:2px;background:'+(isActive?'var(--paper-2)':'var(--paper)')+';color:var(--ink);cursor:'+(isActive?'default':'pointer')+';display:flex;justify-content:space-between;align-items:center">'
        + '<div><strong>'+s.name+'</strong><div style="font-size:12px;color:var(--muted,#888)">'+(s.customer||'')+'</div></div>'
        + (isActive ? '<span style="color:var(--accent,var(--brand));font-size:13px">✓ aktiv</span>' : '<span style="font-size:18px">→</span>')
        + '</button>';
    }).join('');
  }catch(e){
    listEl.innerHTML = '<span style="color:var(--rose)">Fehler: '+escapeHtml(e.message)+'</span>';
  }
}

async function switchToSite(siteId){
  if(siteId === localStorage.getItem('cm_active_site')) return;
  try{
    var r = await fetch('/api/auth/switch-site', {method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include', body:JSON.stringify({site_id:siteId})});
    var d = await r.json();
    if(r.ok){
      localStorage.setItem('cm_active_site', d.active_site_id);
      localStorage.setItem('cm_active_site_name', d.active_site_name);
      location.reload();
    }else{
      alert(d.detail || 'Wechsel fehlgeschlagen');
    }
  }catch(e){
    alert('Fehler: '+e.message);
  }
}

// Beim App-Boot: Site-Indicators aktualisieren
document.addEventListener('DOMContentLoaded', function(){
  if(localStorage.getItem('cm_token')) refreshSiteIndicators();
});

// ── Admin-Panel: Zugriffe verwalten ──

async function openAccessModal(){
  var modal = document.getElementById('access-modal');
  if(!modal) return;
  modal.classList.add('open');
  document.getElementById('add-access-form').style.display = 'none';

  // Site-Picker befüllen — Superadmin sieht alle Sites, sonst nur die aktive
  var picker = document.getElementById('access-site-picker');
  var role = localStorage.getItem('cm_role') || 'readonly';
  try{
    var endpoint = (role === 'superadmin') ? '/api/sites/all' : '/api/me/sites';
    var r = await fetch(endpoint, {credentials:'include'});
    var d = await r.json();
    var sites = (role === 'superadmin') ? d.filter(s => s.active) : d.sites;
    picker.innerHTML = sites.map(s => '<option value="'+s.id+'">'+s.name+'</option>').join('');
    var activeSite = (role === 'superadmin') ? localStorage.getItem('cm_active_site') : d.active_site_id;
    if(activeSite) picker.value = activeSite;
    await loadAccessList();
  }catch(e){
    document.getElementById('access-list-tbody').innerHTML = '<tr><td colspan="5" style="padding:14px;color:var(--muted,#888)">Fehler: '+e.message+'</td></tr>';
  }
}

async function loadAccessList(){
  var site_id = document.getElementById('access-site-picker').value;
  if(!site_id) return;
  var tbody = document.getElementById('access-list-tbody');
  tbody.innerHTML = '<tr><td colspan="5" style="padding:14px;text-align:center;color:var(--muted,#888)">Lade …</td></tr>';
  try{
    var r = await fetch('/api/access?site_id='+encodeURIComponent(site_id), {credentials:'include'});
    if(!r.ok){var e = await r.json(); throw new Error(e.detail||r.statusText);}
    var d = await r.json();
    if(!d.users.length){tbody.innerHTML='<tr><td colspan="5" style="padding:20px;text-align:center;color:var(--muted,#888)">Niemand hat Zugriff auf diese Baustelle.</td></tr>';return;}
    tbody.innerHTML = d.users.map(u => {
      var grantedAt = u.granted_at ? new Date(u.granted_at).toLocaleDateString('de-DE') : '—';
      return '<tr style="border-bottom:1px solid rgba(0,0,0,0.04)">'
        + '<td style="padding:8px"><strong>'+u.user+'</strong></td>'
        + '<td style="padding:8px"><span style="display:inline-block;padding:2px 8px;background:rgba(var(--brand-rgb),0.08);border-radius:2px;font-size:12px">'+u.role_in_site+'</span></td>'
        + '<td style="padding:8px">'+(u.is_primary?'✓':'—')+'</td>'
        + '<td style="padding:8px;color:var(--muted,#888);font-size:12px">'+(u.granted_by||'—')+' / '+grantedAt+'</td>'
        + '<td style="padding:8px;text-align:right">'
          + (u.is_primary ? '<span style="color:var(--muted,#888);font-size:12px">geschützt</span>' :
             '<button onclick="revokeAccess(\''+u.user+'\',\''+d.site_id+'\')" style="padding:4px 10px;background:none;border:1px solid var(--rose);color:var(--rose);border-radius:2px;cursor:pointer;font-size:12px">Entziehen</button>')
        + '</td></tr>';
    }).join('');
  }catch(e){
    tbody.innerHTML = '<tr><td colspan="5" style="padding:14px;color:var(--muted,#888)">Fehler: '+e.message+'</td></tr>';
  }
}

function showAddAccessForm(){
  document.getElementById('add-access-form').style.display = 'block';
  document.getElementById('access-new-user').focus();
  document.getElementById('access-add-feedback').textContent = '';
}

async function grantAccess(){
  var site_id = document.getElementById('access-site-picker').value;
  var user = document.getElementById('access-new-user').value.trim();
  var role = document.getElementById('access-new-role').value;
  var fb = document.getElementById('access-add-feedback');
  if(!user){fb.textContent = 'User-Name eingeben'; fb.style.color = 'var(--rose)'; return;}
  try{
    var r = await fetch('/api/access', {method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include', body:JSON.stringify({user:user, site_id:site_id, role:role})});
    var d = await r.json();
    if(r.ok){
      fb.textContent = '✓ Zugriff für '+user+' gewährt'; fb.style.color = 'var(--accent,var(--brand))';
      document.getElementById('access-new-user').value = '';
      await loadAccessList();
      setTimeout(() => {document.getElementById('add-access-form').style.display='none';fb.textContent='';}, 1500);
    }else{
      fb.textContent = '✗ '+(d.detail||r.statusText); fb.style.color = 'var(--rose)';
    }
  }catch(e){
    fb.textContent = '✗ '+e.message; fb.style.color = 'var(--rose)';
  }
}

async function revokeAccess(user, site_id){
  if(!confirm('Zugriff für '+user+' auf diese Baustelle entziehen?')) return;
  try{
    var r = await fetch('/api/access/'+encodeURIComponent(user)+'/'+encodeURIComponent(site_id), {method:'DELETE', credentials:'include'});
    if(r.ok){
      await loadAccessList();
    }else{
      var d = await r.json();
      alert(d.detail || 'Fehler');
    }
  }catch(e){
    alert('Fehler: '+e.message);
  }
}

// ── Superadmin: Baustellen verwalten ──

async function openSitesModal(){
  var modal = document.getElementById('sites-modal');
  if(!modal) return;
  modal.classList.add('open');
  document.getElementById('add-site-form').style.display = 'none';
  await loadSitesList();
}

async function loadSitesList(){
  var tbody = document.getElementById('sites-list-tbody');
  tbody.innerHTML = '<tr><td colspan="6" style="padding:14px;text-align:center">Lade …</td></tr>';
  try{
    var r = await fetch('/api/sites/all', {credentials:'include'});
    if(!r.ok){var e = await r.json(); throw new Error(e.detail||r.statusText);}
    var sites = await r.json();
    if(!sites.length){tbody.innerHTML='<tr><td colspan="6" style="padding:20px;text-align:center;color:var(--muted,#888)">Keine Baustellen.</td></tr>';return;}
    tbody.innerHTML = sites.map(s => {
      return '<tr style="border-bottom:1px solid rgba(0,0,0,0.04);'+(s.active?'':'opacity:0.45')+'">'
        + '<td style="padding:8px"><code style="font-size:12px">'+s.id+'</code></td>'
        + '<td style="padding:8px"><strong>'+s.name+'</strong></td>'
        + '<td style="padding:8px">'+(s.customer||'—')+'</td>'
        + '<td style="padding:8px;color:var(--muted,#888);font-size:12px">'+(s.address||'—')+'</td>'
        + '<td style="padding:8px;text-align:center">'+(s.active?'✓':'archiviert')+'</td>'
        + '<td style="padding:8px;text-align:right">'
          + (s.active
             ? '<button onclick="archiveSite(\''+s.id+'\')" style="padding:4px 10px;background:none;border:1px solid var(--border,#ccc);color:var(--muted,#666);border-radius:2px;cursor:pointer;font-size:12px">Archivieren</button>'
             : '<button onclick="reactivateSite(\''+s.id+'\')" style="padding:4px 10px;background:none;border:1px solid var(--accent,var(--brand));color:var(--accent,var(--brand));border-radius:2px;cursor:pointer;font-size:12px">Reaktivieren</button>')
        + '</td></tr>';
    }).join('');
  }catch(e){
    tbody.innerHTML = '<tr><td colspan="6" style="padding:14px;color:var(--muted,#888)">Fehler: '+e.message+'</td></tr>';
  }
}

function showAddSiteForm(){
  document.getElementById('add-site-form').style.display = 'block';
  document.getElementById('site-new-id').focus();
  document.getElementById('site-add-feedback').textContent = '';
}

async function createSite(){
  var id = document.getElementById('site-new-id').value.trim().toLowerCase();
  var name = document.getElementById('site-new-name').value.trim();
  var customer = document.getElementById('site-new-customer').value.trim();
  var address = document.getElementById('site-new-address').value.trim();
  var fb = document.getElementById('site-add-feedback');
  if(!id || !name){fb.textContent='ID und Name sind Pflicht'; fb.style.color='var(--rose)'; return;}
  if(!/^[a-z0-9-]+$/.test(id)){fb.textContent='ID darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten'; fb.style.color='var(--rose)'; return;}
  try{
    var r = await fetch('/api/sites', {method:'POST', headers:{'Content-Type':'application/json'}, credentials:'include', body:JSON.stringify({id, name, customer, address})});
    var d = await r.json();
    if(r.ok){
      fb.textContent = '✓ Baustelle "'+name+'" angelegt'; fb.style.color='var(--accent,var(--brand))';
      ['site-new-id','site-new-name','site-new-customer','site-new-address'].forEach(i => document.getElementById(i).value='');
      await loadSitesList();
      setTimeout(() => {document.getElementById('add-site-form').style.display='none';fb.textContent='';}, 1500);
    }else{
      fb.textContent='✗ '+(d.detail||r.statusText); fb.style.color='var(--rose)';
    }
  }catch(e){
    fb.textContent='✗ '+e.message; fb.style.color='var(--rose)';
  }
}

async function archiveSite(siteId){
  if(!confirm('Diese Baustelle archivieren? Sie verschwindet aus dem Login-Dropdown, bestehende Daten bleiben.')) return;
  try{
    var r = await fetch('/api/sites/'+encodeURIComponent(siteId), {method:'PUT', headers:{'Content-Type':'application/json'}, credentials:'include', body:JSON.stringify({active:0})});
    if(r.ok) await loadSitesList(); else alert((await r.json()).detail||'Fehler');
  }catch(e){alert('Fehler: '+e.message);}
}
async function reactivateSite(siteId){
  try{
    var r = await fetch('/api/sites/'+encodeURIComponent(siteId), {method:'PUT', headers:{'Content-Type':'application/json'}, credentials:'include', body:JSON.stringify({active:1})});
    if(r.ok) await loadSitesList(); else alert((await r.json()).detail||'Fehler');
  }catch(e){alert('Fehler: '+e.message);}
}

// ═══ Verwaltung-Dropdown (Nav) ═══
// Menü wird beim Öffnen an <body> gehängt (Portal): der Header hat backdrop-filter
// und wird sonst zum Containing Block für position:fixed → Bottom-Sheet klebte oben.
var _ddMenu = null, _ddHome = null;
function toggleNavDropdown(ev, btn){
  ev.stopPropagation();
  var dd = btn.closest('.nav-dropdown');
  var wasOpen = dd.classList.contains('open');
  closeNavDropdowns();
  if(wasOpen) return;
  dd.classList.add('open');
  var bd = document.createElement('div');
  bd.className = 'nav-dd-backdrop';
  bd.addEventListener('click', closeNavDropdowns);
  bd.addEventListener('touchstart', function(e){ e.preventDefault(); closeNavDropdowns(); }, {passive:false});
  document.body.appendChild(bd);
  var menu = dd.querySelector('.nav-dd-menu');
  _ddMenu = menu; _ddHome = dd;
  document.body.appendChild(menu);
  menu.classList.add('open');
  if(window.innerWidth > 640){
    var r = btn.getBoundingClientRect();
    var w = 230;
    var left = Math.min(Math.max(8, r.right - w), Math.max(8, window.innerWidth - w - 8));
    menu.style.top = (r.bottom + 6) + 'px';
    menu.style.left = left + 'px';
  } else {
    menu.style.top = '';
    menu.style.left = '';
  }
}
function closeNavDropdowns(){
  if(_ddMenu){
    _ddMenu.classList.remove('open');
    if(_ddHome) _ddHome.appendChild(_ddMenu);
    _ddMenu = null; _ddHome = null;
  }
  document.querySelectorAll('.nav-dropdown.open').forEach(function(d){ d.classList.remove('open'); });
  document.querySelectorAll('.nav-dd-backdrop').forEach(function(b){ b.remove(); });
}
document.addEventListener('click', function(e){
  if(!e.target.closest('.nav-dropdown') && !e.target.closest('.nav-dd-menu')) closeNavDropdowns();
});
window.addEventListener('resize', function(){ if(window.innerWidth > 640) closeNavDropdowns(); });
window.addEventListener('scroll', function(){ if(window.innerWidth > 640) closeNavDropdowns(); }, true);

// ═══ Online-Leiste ein-/ausblenden (Verwaltungs-Dropdown) ═══
function toggleOnlineBar(){
  var el = document.getElementById('online-users');
  if(!el) return;
  var on = el.classList.toggle('show');
  try{ localStorage.setItem('cm_show_online', on ? '1' : '0'); }catch(e){}
}
(function(){
  try{
    if(localStorage.getItem('cm_show_online') === '1'){
      var el = document.getElementById('online-users');
      if(el) el.classList.add('show');
    }
  }catch(e){}
})();


// ═══ Aktivität & Geräte (Benutzerverwaltung, superadmin) ═══
async function loadActivity(){
  var panel = document.getElementById('activity-panel');
  if(!panel) return;
  try{
    var r = await fetch('/api/activity', {credentials:'include'});
    if(!r.ok){ panel.innerHTML=''; return; }
    var d = await r.json();
    var fmtDauer = function(m){
      if(m === null || m === undefined) return '';
      if(m < 1) return '&lt; 1 Min';
      if(m < 60) return m + ' Min';
      return (m/60).toFixed(1).replace('.', ',') + ' Std';
    };
    var userRows = d.users.map(function(u){
      var dot = u.online ? 'var(--sage)' : 'var(--muted-2)';
      var dauer = fmtDauer(u.session_minutes);
      var devs = (u.geraete||[]).map(function(g){
        return '<span class="act-chip">'+escapeHtml(g.device)+' <em>×'+g.count+'</em></span>';
      }).join('');
      return '<div class="act-row">'+
        '<span class="act-dot" style="background:'+dot+'"></span>'+
        '<span class="act-user">'+escapeHtml(u.user)+'</span>'+
        '<span class="act-ago'+(u.online?' on':'')+'">'+escapeHtml(u.ago)+'</span>'+
        (dauer ? '<span class="act-dauer" title="Dauer der letzten Sitzung">'+dauer+'</span>' : '')+
        '<span class="act-devs">'+(devs||'<span class="act-chip act-chip-empty">keine Gerätedaten</span>')+'</span>'+
      '</div>';
    }).join('');
    var totalChips = (d.geraete_gesamt||[]).map(function(g){
      return '<span class="act-chip">'+escapeHtml(g.device)+' <em>'+Math.round(g.anteil*100)+'%</em></span>';
    }).join('');
    panel.innerHTML =
      '<div class="act-panel">'+
        '<div class="act-head">Aktivität &amp; Geräte <span class="act-head-sub">wer ist online, wie lange, womit</span></div>'+
        userRows+
        (totalChips ? '<div class="act-total"><span class="act-total-label">Geräte gesamt (letzte Logins):</span> '+totalChips+
          '<span class="act-total-hint">→ dafür lohnt sich Optimierung</span></div>' : '')+
      '</div>';
  }catch(e){ panel.innerHTML=''; }
}



// ═══ KrWG-Register: Verwiegung, Verwertung, Entsorger (§ 49) ═══
const VERWERTUNG_CODES = [
  ['R1','R1 · Energetische Verwertung (Brennstoff)'],
  ['R3','R3 · Recycling organischer Stoffe'],
  ['R4','R4 · Recycling von Metallen'],
  ['R5','R5 · Recycling anorganischer Stoffe (z. B. Bauschutt)'],
  ['R12','R12 · Austausch zur Vorbereitung der Verwertung'],
  ['R13','R13 · Zwischenlagerung vor Verwertung'],
  ['D1','D1 · Deponierung'],
  ['D5','D5 · Sonderdeponie (gefährliche Abfälle)'],
  ['D9','D9 · Chemisch-physikalische Behandlung'],
  ['D12','D12 · Dauerlagerung (Untertage)'],
  ['D13','D13 · Vermengen vor Beseitigung'],
  ['D15','D15 · Zwischenlagerung vor Beseitigung'],
];
function verwertungLabel(code){
  var hit = VERWERTUNG_CODES.find(function(x){ return x[0] === code; });
  return hit ? hit[1] : code;
}
function fillNachweisForms(c){
  var g = document.getElementById('vw-gewicht');
  var s = document.getElementById('vw-schein');
  if(g) g.value = c.gewicht_kg || '';
  if(s) s.value = c.wiegeschein_nr || '';
  var f = document.getElementById('vw-datei');
  if(f) f.value = '';
  var sel = document.getElementById('sv-code');
  if(sel){
    sel.innerHTML = '<option value="">Verfahren wählen …</option>' +
      VERWERTUNG_CODES.map(function(x){ return '<option value="'+x[0]+'">'+x[1]+'</option>'; }).join('');
    sel.value = c.verwertung_code || '';
  }
}
async function saveVerwiegung(){
  if(!detailId) return;
  var g = parseFloat(document.getElementById('vw-gewicht').value);
  if(!g || g <= 0){ alert('Bitte Gewicht in kg eingeben.'); return; }
  var schein = document.getElementById('vw-schein').value.trim();
  try{
    var r = await fetch('api/containers/'+detailId+'/verwiegung', {method:'POST',
      headers:{'Content-Type':'application/json'}, credentials:'include',
      body: JSON.stringify({gewicht_kg: g, wiegeschein_nr: schein})});
    if(!r.ok){ alert((await r.json()).error || 'Fehler beim Speichern'); return; }
    var fileEl = document.getElementById('vw-datei');
    if(fileEl && fileEl.files && fileEl.files[0]){
      var fd = new FormData();
      fd.append('file', fileEl.files[0]);
      var ru = await fetch('api/containers/'+detailId+'/wiegeschein-upload', {method:'POST', credentials:'include', body: fd});
      if(!ru.ok){ alert('Verwiegung gespeichert, aber Beleg-Upload fehlgeschlagen: ' + ((await ru.json()).error || '')); }
    }
    await loadContainers();
    openDetail(detailId);
  }catch(e){ alert('Fehler: ' + e.message); }
}
async function saveVerwertung(){
  if(!detailId) return;
  var code = document.getElementById('sv-code').value;
  if(!code){ alert('Bitte ein Verfahren wählen.'); return; }
  try{
    var r = await fetch('api/containers/'+detailId+'/verwertung', {method:'POST',
      headers:{'Content-Type':'application/json'}, credentials:'include',
      body: JSON.stringify({code: code})});
    if(!r.ok){ alert((await r.json()).error || 'Fehler beim Speichern'); return; }
    await loadContainers();
    openDetail(detailId);
  }catch(e){ alert('Fehler: ' + e.message); }
}

// ── Entsorger-Stammdaten ──
function openEntsorgerModal(){
  document.getElementById('entsorger-modal').classList.add('open');
  resetEntsorgerForm();
  loadEntsorger();
}
async function loadEntsorger(){
  var el = document.getElementById('ent-list');
  el.innerHTML = '<span style="color:var(--muted)">Lädt …</span>';
  try{
    var all = (localStorage.getItem('cm_role') === 'superadmin') ? '?all=1' : '';
    var r = await fetch('/api/entsorger' + all, {credentials:'include'});
    var list = await r.json();
    if(!list.length){ el.innerHTML = '<div style="color:var(--muted);padding:10px 0">Noch keine Entsorger angelegt.</div>'; return; }
    el.innerHTML = '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13px">'
      + '<thead><tr>'
      + ['Name','Entsorger-Nr.','Anlagen-Nr.','Ort','Kontakt',''].map(function(h){return '<th style="text-align:left;padding:6px 8px;color:var(--muted);font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;white-space:nowrap">'+h+'</th>';}).join('')
      + '</tr></thead><tbody>'
      + list.map(function(e){
          return '<tr style="border-top:1px solid var(--border)'+(e.aktiv?'':';opacity:.5')+'">'
            + '<td style="padding:7px 8px;font-weight:600;color:var(--ink)">'+escapeHtml(e.name)+(e.aktiv?'':' <span style="font-size:12px;font-weight:500;color:var(--muted)">(deaktiviert)</span>')+'</td>'
            + '<td style="padding:7px 8px;font-family:var(--font-mono)">'+escapeHtml(e.entsorgernummer||'—')+'</td>'
            + '<td style="padding:7px 8px;font-family:var(--font-mono)">'+escapeHtml(e.anlagennummer||'—')+'</td>'
            + '<td style="padding:7px 8px;color:var(--muted)">'+escapeHtml(e.plz_ort||'—')+'</td>'
            + '<td style="padding:7px 8px;color:var(--muted)">'+escapeHtml(e.ansprechpartner||e.telefon||'—')+'</td>'
            + '<td style="padding:7px 8px;text-align:right;white-space:nowrap">'
            + '<button class="btn btn-ghost btn-sm" onclick=\'editEntsorger('+JSON.stringify(e).replace(/'/g,"&#39;")+')\'>Bearbeiten</button> '
            + '<button class="btn btn-ghost btn-sm" onclick="toggleEntsorger(\''+e.id+'\','+(e.aktiv?0:1)+')">'+(e.aktiv?'Deaktivieren':'Aktivieren')+'</button>'
            + '</td></tr>';
        }).join('')
      + '</tbody></table></div>';
  }catch(e){ el.innerHTML = '<div style="color:var(--rose)">Fehler beim Laden.</div>'; }
}
function editEntsorger(e){
  document.getElementById('ent-form-title').textContent = 'Entsorger bearbeiten: ' + e.name;
  document.getElementById('ent-id').value = e.id;
  document.getElementById('ent-name').value = e.name || '';
  document.getElementById('ent-enr').value = e.entsorgernummer || '';
  document.getElementById('ent-anr').value = e.anlagennummer || '';
  document.getElementById('ent-strasse').value = e.strasse || '';
  document.getElementById('ent-ort').value = e.plz_ort || '';
  document.getElementById('ent-ap').value = e.ansprechpartner || '';
  document.getElementById('ent-tel').value = e.telefon || '';
  document.getElementById('ent-mail').value = e.email || '';
  document.getElementById('ent-notiz').value = e.notiz || '';
}
function resetEntsorgerForm(){
  document.getElementById('ent-form-title').textContent = 'Neuen Entsorger anlegen';
  ['ent-id','ent-name','ent-enr','ent-anr','ent-strasse','ent-ort','ent-ap','ent-tel','ent-mail','ent-notiz']
    .forEach(function(id){ var el = document.getElementById(id); if(el) el.value = ''; });
}
async function saveEntsorger(){
  var id = document.getElementById('ent-id').value;
  var body = {
    name: document.getElementById('ent-name').value.trim(),
    entsorgernummer: document.getElementById('ent-enr').value.trim(),
    anlagennummer: document.getElementById('ent-anr').value.trim(),
    strasse: document.getElementById('ent-strasse').value.trim(),
    plz_ort: document.getElementById('ent-ort').value.trim(),
    ansprechpartner: document.getElementById('ent-ap').value.trim(),
    telefon: document.getElementById('ent-tel').value.trim(),
    email: document.getElementById('ent-mail').value.trim(),
    notiz: document.getElementById('ent-notiz').value.trim(),
  };
  if(!body.name){ alert('Name ist Pflicht.'); return; }
  try{
    var r = await fetch(id ? '/api/entsorger/'+id : '/api/entsorger', {
      method: id ? 'PUT' : 'POST',
      headers:{'Content-Type':'application/json'}, credentials:'include',
      body: JSON.stringify(body)});
    if(!r.ok){ alert((await r.json()).error || 'Fehler'); return; }
    resetEntsorgerForm();
    loadEntsorger();
  }catch(e){ alert('Fehler: ' + e.message); }
}
async function toggleEntsorger(id, aktiv){
  try{
    await fetch('/api/entsorger/'+id, {method:'PUT', headers:{'Content-Type':'application/json'},
      credentials:'include', body: JSON.stringify({aktiv: aktiv})});
    loadEntsorger();
  }catch(e){}
}

// ═══ Landing-CTAs: sauber positioniertes Scrollen (mobil/iPad) ═══
document.addEventListener('DOMContentLoaded', function(){
  document.querySelectorAll('a.lg2-cta[href="#lg2-login"]').forEach(function(a){
    a.addEventListener('click', function(e){
      var t = document.getElementById('lg2-login');
      if(t){ e.preventDefault(); t.scrollIntoView({behavior:'smooth', block:'center'}); }
    });
  });
  document.querySelectorAll('a.lg2-cta-ghost[href="#lg2-features"]').forEach(function(a){
    a.addEventListener('click', function(e){
      var t = document.getElementById('lg2-features');
      if(t){ e.preventDefault(); t.scrollIntoView({behavior:'smooth', block:'start'}); }
    });
  });
});

// ═══ Verwaltungs-Modal (ersetzt das Dropdown) ═══
function openVerwaltungModal(){
  var m = document.getElementById('verwaltung-modal');
  if(m){ m.classList.add('open'); if(typeof lockBodyScroll==='function') lockBodyScroll(); }
}
function closeVerwaltung(){
  var m = document.getElementById('verwaltung-modal');
  if(m){ m.classList.remove('open'); if(typeof unlockBodyScroll==='function') unlockBodyScroll(); }
}
