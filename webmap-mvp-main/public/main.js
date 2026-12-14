// main.js — WebGIS Depot Air Isi Ulang Kec. Kaliwates
'use strict';

const API = '/api';

// ============================================================
// 1. MAP INIT
// ============================================================
const map = L.map('map').setView([-8.172, 113.700], 13);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(map);

// ============================================================
// 2. BASE LAYERS (existing, unchanged)
// ============================================================
const LAYERS = {
  wilayah:    { label: 'Wilayah Administrasi', style: { color: '#08519c', weight: 2, fillOpacity: 0.1 }, isPolygon: true },
  perumahan:  { label: 'Perumahan',            style: { color: '#e6550d', weight: 1.5, fillOpacity: 0.3 }, isPolygon: true },
  jalan:      { label: 'Jaringan Jalan',       style: { color: '#525252', weight: 1.5 }, isPolygon: false },
  depot:      { label: 'Depot Air Minum',      style: { color: '#2b8cbe' }, radius: 7, isPolygon: false },
};

const layerGroups = {};
const visible     = {};
const overlays    = {};
const layerControl = L.control.layers(null, overlays, { collapsed: false }).addTo(map);

for (const key of Object.keys(LAYERS)) {
  layerGroups[key] = L.layerGroup();
  overlays[LAYERS[key].label] = layerGroups[key];
  layerControl.addOverlay(layerGroups[key], LAYERS[key].label);
  visible[key] = false;
}

// Legend
const legendDiv = L.DomUtil.create('div', 'legend');
document.body.appendChild(legendDiv);
function renderLegend() {
  legendDiv.innerHTML = '<strong>Layer Peta</strong>';
  for (const k of Object.keys(LAYERS)) {
    const cfg = LAYERS[k];
    const col = cfg.style.color || '#333';
    legendDiv.innerHTML += `<div class="item"><div class="sw" style="background:${col}"></div>${cfg.label}</div>`;
  }
}
renderLegend();

function bindPopupAuto(feature, layer) {
  if (!feature?.properties) return;
  const props = feature.properties;
  let html = '<div style="max-height:180px;overflow-y:auto">';
  for (const k of Object.keys(props)) {
    if (props[k] !== null) html += `<b>${k}</b>: ${props[k]}<br>`;
  }
  html += '</div>';
  layer.bindPopup(html);
}

// Load polygon layers on start
async function loadPolygonLayer(key) {
  try {
    const r = await fetch(`${API}/${key}`);
    if (!r.ok) throw new Error(r.status);
    const gj = await r.json();
    const layer = L.geoJSON(gj, { style: LAYERS[key].style, onEachFeature: bindPopupAuto });
    layerGroups[key].addLayer(layer);
    if (key === 'wilayah') {
      layerGroups[key].addTo(map);
      visible[key] = true;
      try { map.fitBounds(layer.getBounds()); } catch (_) {}
    }
  } catch (e) { console.error('Load polygon error:', key, e); }
}

async function loadBBoxLayer(key) {
  const cfg = LAYERS[key];
  const b = map.getBounds();
  const url = `${API}/${key}/bbox?xmin=${b.getWest()}&ymin=${b.getSouth()}&xmax=${b.getEast()}&ymax=${b.getNorth()}`;
  try {
    const r = await fetch(url);
    if (!r.ok) return;
    const gj = await r.json();
    layerGroups[key].clearLayers();
    if (!gj?.features?.length) return;
    const layer = L.geoJSON(gj, {
      style: cfg.style,
      pointToLayer: (f, ll) => L.circleMarker(ll, {
        radius: cfg.radius || 6, color: cfg.style.color,
        fillColor: cfg.style.color, fillOpacity: 0.85, weight: 1
      }),
      onEachFeature: bindPopupAuto
    });
    layerGroups[key].addLayer(layer);
  } catch (e) { console.error('BBox error:', key, e); }
}

loadPolygonLayer('wilayah');
loadPolygonLayer('perumahan');

map.on('overlayadd', e => {
  const key = keyByLabel(e.name);
  if (!key) return;
  visible[key] = true;
  if (!LAYERS[key].isPolygon) loadBBoxLayer(key);
});
map.on('overlayremove', e => {
  const key = keyByLabel(e.name);
  if (!key) return;
  visible[key] = false;
  if (!LAYERS[key].isPolygon) layerGroups[key].clearLayers();
});
let moveTimer = null;
map.on('moveend', () => {
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    for (const k of Object.keys(LAYERS))
      if (visible[k] && !LAYERS[k].isPolygon) loadBBoxLayer(k);
  }, 250);
});

function keyByLabel(label) {
  for (const k of Object.keys(LAYERS)) if (LAYERS[k].label === label) return k;
  return null;
}

// ============================================================
// 3. SIDEBAR NAV
// ============================================================
const sidebar = document.getElementById('sidebar');
const sidebarToggle = document.getElementById('sidebar-toggle');
const sidebarClose  = document.getElementById('sidebar-close');

sidebarToggle.addEventListener('click', () => sidebar.classList.toggle('open'));
sidebarClose.addEventListener('click',  () => sidebar.classList.remove('open'));

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const panelId = btn.dataset.panel;
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('panel-' + panelId).classList.add('active');
    sidebar.classList.add('open');
    // auto-load some panels
    if (panelId === 'crud') loadCrudList();
    if (panelId === 'kelurahan') loadKelurahanChart();
    if (panelId === 'spasial') loadSpasial('perumahan-luas');
  });
});

// Tab buttons inside spasial panel
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    loadSpasial(btn.dataset.tab);
  });
});

// ============================================================
// 4. CRUD DEPOT
// ============================================================
let wilayahList = [];
let crudPickMode = false;
let editingId = null;
let crudMarker = null;
const depotMarkers = {}; // id_depot -> marker

async function loadWilayahOptions() {
  if (wilayahList.length) return;
  const r = await fetch(`${API}/crud/wilayah`);
  wilayahList = await r.json();
  const sel = document.getElementById('f-wilayah');
  for (const w of wilayahList) {
    const o = document.createElement('option');
    o.value = w.id_wilayah;
    o.textContent = w.nama_kelurahan;
    sel.appendChild(o);
  }
}

async function loadCrudList() {
  const wrap = document.getElementById('crud-list-wrap');
  wrap.innerHTML = '<p class="hint">Memuat…</p>';
  try {
    const r = await fetch(`${API}/crud/depot`);
    const data = await r.json();
    if (!data.length) { wrap.innerHTML = '<p class="hint">Belum ada depot.</p>'; return; }
    wrap.innerHTML = '';
    for (const d of data) {
      const div = document.createElement('div');
      div.className = 'depot-item';
      div.innerHTML = `
        <strong>${d.nama_depot}</strong>
        <small>📍 ${d.nama_kelurahan || '-'}</small>
        <small>📞 ${d.no_telp || '-'}</small>
        <small style="font-size:11px;color:#aaa">${d.alamat || '-'}</small>
        <div class="item-actions">
          <button class="btn-edit" onclick="openEditForm(${d.id_depot})">✏️ Edit</button>
          <button class="btn-danger" onclick="deleteDepot(${d.id_depot}, '${d.nama_depot.replace(/'/g,"\\'")}')">🗑️ Hapus</button>
        </div>`;
      wrap.appendChild(div);
    }
  } catch (e) {
    wrap.innerHTML = `<p style="color:red">Error: ${e.message}</p>`;
  }
}

document.getElementById('btn-add-depot').addEventListener('click', () => {
  editingId = null;
  document.getElementById('form-title').textContent = 'Tambah Depot';
  document.getElementById('depot-form').reset();
  document.getElementById('f-id').value = '';
  document.getElementById('crud-form-wrap').style.display = 'block';
  document.getElementById('panel-crud').scrollTop = 0;
  loadWilayahOptions();
  startPickMode();
});

document.getElementById('btn-form-cancel').addEventListener('click', cancelForm);

function startPickMode() {
  crudPickMode = true;
  map.getContainer().style.cursor = 'crosshair';
}
function stopPickMode() {
  crudPickMode = false;
  map.getContainer().style.cursor = '';
}

map.on('click', e => {
  if (!crudPickMode) return;
  const { lat, lng } = e.latlng;
  document.getElementById('f-lat').value = lat.toFixed(7);
  document.getElementById('f-lng').value = lng.toFixed(7);
  if (crudMarker) map.removeLayer(crudMarker);
  crudMarker = L.marker([lat, lng]).addTo(map).bindPopup('Lokasi depot baru').openPopup();
  stopPickMode();
});

document.getElementById('depot-form').addEventListener('submit', async e => {
  e.preventDefault();
  const payload = {
    nama_depot: document.getElementById('f-nama').value.trim(),
    alamat:     document.getElementById('f-alamat').value.trim(),
    no_telp:    document.getElementById('f-telp').value.trim(),
    id_wilayah: document.getElementById('f-wilayah').value || null,
    lat: parseFloat(document.getElementById('f-lat').value),
    lng: parseFloat(document.getElementById('f-lng').value),
  };
  try {
    let res;
    if (editingId) {
      res = await fetch(`${API}/crud/depot/${editingId}`, { method: 'PUT', headers: {'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    } else {
      res = await fetch(`${API}/crud/depot`, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    }
    const data = await res.json();
    if (!res.ok) { alert('Error: ' + data.error); return; }
    alert(editingId ? 'Depot berhasil diperbarui!' : 'Depot berhasil ditambahkan!');
    cancelForm();
    loadCrudList();
    // Reload depot layer
    layerGroups.depot.clearLayers();
    if (visible.depot) loadBBoxLayer('depot');
  } catch (err) {
    alert('Gagal menyimpan: ' + err.message);
  }
});

window.openEditForm = async function(id) {
  try {
    const r = await fetch(`${API}/crud/depot/${id}`);
    const d = await r.json();
    editingId = id;
    document.getElementById('form-title').textContent = 'Edit Depot';
    document.getElementById('f-id').value = id;
    document.getElementById('f-nama').value = d.nama_depot || '';
    document.getElementById('f-alamat').value = d.alamat || '';
    document.getElementById('f-telp').value = d.no_telp || '';
    document.getElementById('f-lat').value = d.lat;
    document.getElementById('f-lng').value = d.lng;
    await loadWilayahOptions();
    document.getElementById('f-wilayah').value = d.id_wilayah || '';
    document.getElementById('crud-form-wrap').style.display = 'block';
    document.getElementById('panel-crud').scrollTop = 0;
    if (crudMarker) map.removeLayer(crudMarker);
    crudMarker = L.marker([d.lat, d.lng]).addTo(map).bindPopup(`Edit: ${d.nama_depot}`).openPopup();
    map.setView([d.lat, d.lng], 16);
    startPickMode();
  } catch (e) {
    alert('Gagal memuat data depot: ' + e.message);
  }
};

window.deleteDepot = async function(id, nama) {
  if (!confirm(`Hapus depot "${nama}"?\nAksi ini tidak dapat dibatalkan.`)) return;
  try {
    const r = await fetch(`${API}/crud/depot/${id}`, { method: 'DELETE' });
    const d = await r.json();
    if (!r.ok) { alert('Error: ' + d.error); return; }
    alert(d.message);
    loadCrudList();
    layerGroups.depot.clearLayers();
    if (visible.depot) loadBBoxLayer('depot');
  } catch (e) {
    alert('Gagal menghapus: ' + e.message);
  }
};

function cancelForm() {
  document.getElementById('crud-form-wrap').style.display = 'none';
  document.getElementById('depot-form').reset();
  stopPickMode();
  if (crudMarker) { map.removeLayer(crudMarker); crudMarker = null; }
  editingId = null;
}

// ============================================================
// 5. PENCARIAN DEPOT TERDEKAT
// ============================================================
let userLocMarker   = null;
let nearestMarkers  = [];
let clickLocMode    = false;

document.getElementById('btn-gps').addEventListener('click', () => {
  const infoDiv = document.getElementById('nearest-loc-info');
  infoDiv.style.display = 'block';
  infoDiv.textContent = '⏳ Mendapatkan lokasi GPS…';
  if (!navigator.geolocation) { infoDiv.textContent = '❌ GPS tidak didukung browser ini.'; return; }
  navigator.geolocation.getCurrentPosition(
    pos => {
      const { latitude: lat, longitude: lng } = pos.coords;
      infoDiv.innerHTML = `✅ Lokasi GPS: <b>${lat.toFixed(6)}, ${lng.toFixed(6)}</b>`;
      setUserLocation(lat, lng);
      findNearest(lat, lng);
    },
    err => { infoDiv.textContent = '❌ Gagal mendapatkan GPS: ' + err.message; }
  );
});

document.getElementById('btn-click-map').addEventListener('click', () => {
  clickLocMode = true;
  map.getContainer().style.cursor = 'crosshair';
  const infoDiv = document.getElementById('nearest-loc-info');
  infoDiv.style.display = 'block';
  infoDiv.textContent = '🗺️ Klik pada peta untuk menentukan lokasi Anda…';
});

map.on('click', e => {
  if (!clickLocMode) return;
  clickLocMode = false;
  map.getContainer().style.cursor = '';
  const { lat, lng } = e.latlng;
  const infoDiv = document.getElementById('nearest-loc-info');
  infoDiv.innerHTML = `✅ Lokasi dipilih: <b>${lat.toFixed(6)}, ${lng.toFixed(6)}</b>`;
  setUserLocation(lat, lng);
  findNearest(lat, lng);
});

function setUserLocation(lat, lng) {
  if (userLocMarker) map.removeLayer(userLocMarker);
  userLocMarker = L.circleMarker([lat, lng], {
    radius: 10, color: '#d93025', fillColor: '#d93025', fillOpacity: 0.9, weight: 2
  }).addTo(map).bindPopup('📍 Lokasi Anda').openPopup();
  map.setView([lat, lng], 15);
}

async function findNearest(lat, lng) {
  const resultDiv = document.getElementById('nearest-result');
  resultDiv.innerHTML = '<p class="hint">⏳ Mencari depot terdekat…</p>';
  for (const m of nearestMarkers) map.removeLayer(m);
  nearestMarkers = [];
  try {
    const r = await fetch(`${API}/analisis/depot-terdekat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lng, limit: 5 })
    });
    const data = await r.json();
    if (!data.length) { resultDiv.innerHTML = '<p>Tidak ada depot ditemukan.</p>'; return; }

    resultDiv.innerHTML = `<p style="margin-bottom:6px;font-weight:600">5 Depot Terdekat:</p>`;
    data.forEach((d, i) => {
      const m = L.circleMarker([d.lat, d.lng], {
        radius: 9, color: '#fbbc04', fillColor: '#fbbc04', fillOpacity: 0.9, weight: 2
      }).addTo(map)
        .bindPopup(`<b>${i + 1}. ${d.nama_depot}</b><br>${d.alamat || '-'}<br><b>Jarak: ${d.jarak_meter} m</b>`);
      nearestMarkers.push(m);
      const item = document.createElement('div');
      item.className = 'near-item';
      item.innerHTML = `
        <span class="rank">${i + 1}.</span>
        <span class="dist">${Number(d.jarak_meter).toLocaleString('id-ID')} m</span>
        <b>${d.nama_depot}</b><br>
        <small>📍 ${d.nama_kelurahan || '-'}</small><br>
        <small>${d.alamat || '-'}</small>`;
      resultDiv.appendChild(item);
    });
  } catch (e) {
    resultDiv.innerHTML = `<p style="color:red">Error: ${e.message}</p>`;
  }
}

// ============================================================
// 6. ANALISIS BUFFER
// ============================================================
let bufferLayer = null;

document.getElementById('btn-show-buffer').addEventListener('click', async () => {
  const radius = parseFloat(document.getElementById('buffer-radius').value) || 500;
  const infoDiv = document.getElementById('buffer-info');
  infoDiv.style.display = 'block';
  infoDiv.textContent = `⏳ Memuat buffer ${radius} m…`;
  if (bufferLayer) { map.removeLayer(bufferLayer); bufferLayer = null; }
  try {
    const r = await fetch(`${API}/analisis/buffer-depot?radius=${radius}`);
    const gj = await r.json();
    bufferLayer = L.geoJSON(gj, {
      style: { color: '#9b59b6', weight: 2, fillColor: '#9b59b6', fillOpacity: 0.2 },
      onEachFeature: (f, l) => {
        const p = f.properties;
        l.bindPopup(`<b>${p.nama_depot}</b><br>Radius: ${p.radius_m} m<br>Kelurahan: ${p.nama_kelurahan || '-'}`);
      }
    }).addTo(map);
    infoDiv.innerHTML = `✅ Buffer <b>${radius} m</b> ditampilkan untuk <b>${gj.features.length}</b> depot.`;
  } catch (e) {
    infoDiv.innerHTML = `<span style="color:red">Error: ${e.message}</span>`;
  }
});

document.getElementById('btn-hide-buffer').addEventListener('click', () => {
  if (bufferLayer) { map.removeLayer(bufferLayer); bufferLayer = null; }
  document.getElementById('buffer-info').style.display = 'none';
});

// ============================================================
// 7. JANGKAUAN PERUMAHAN
// ============================================================
let coverageLayer = null;

document.getElementById('btn-show-coverage').addEventListener('click', async () => {
  const radius = parseFloat(document.getElementById('cov-radius').value) || 500;
  const sumDiv = document.getElementById('coverage-summary');
  sumDiv.style.display = 'none';
  if (coverageLayer) { map.removeLayer(coverageLayer); coverageLayer = null; }
  try {
    const r = await fetch(`${API}/analisis/jangkauan-perumahan?radius=${radius}`);
    const gj = await r.json();
    coverageLayer = L.geoJSON(gj, {
      style: f => ({
        color:       f.properties.status === 'Terjangkau' ? '#27ae60' : '#e74c3c',
        fillColor:   f.properties.status === 'Terjangkau' ? '#27ae60' : '#e74c3c',
        weight: 1.5, fillOpacity: 0.45
      }),
      onEachFeature: (f, l) => {
        const p = f.properties;
        l.bindPopup(`<b>${p.name || '-'}</b><br>Status: <b>${p.status}</b><br>Radius: ${radius} m`);
      }
    }).addTo(map);

    const rk = gj.ringkasan;
    sumDiv.style.display = 'block';
    sumDiv.innerHTML = `
      <p style="font-weight:600;margin-bottom:6px">Hasil Analisis (radius ${radius} m)</p>
      <div class="summary-box">
        <div class="summary-card"><div class="val" style="color:#27ae60">${rk.terjangkau}</div><div class="lbl">Terjangkau</div></div>
        <div class="summary-card"><div class="val" style="color:#e74c3c">${rk.tidak_terjangkau}</div><div class="lbl">Tidak Terjangkau</div></div>
        <div class="summary-card"><div class="val">${rk.total}</div><div class="lbl">Total</div></div>
      </div>
      <p class="hint" style="margin-top:8px">🟢 Hijau = Terjangkau &nbsp; 🔴 Merah = Tidak Terjangkau</p>`;
  } catch (e) {
    sumDiv.style.display = 'block';
    sumDiv.innerHTML = `<span style="color:red">Error: ${e.message}</span>`;
  }
});

document.getElementById('btn-hide-coverage').addEventListener('click', () => {
  if (coverageLayer) { map.removeLayer(coverageLayer); coverageLayer = null; }
  document.getElementById('coverage-summary').style.display = 'none';
});

// ============================================================
// 8. STATISTIK KELURAHAN
// ============================================================
let kelChart = null;

document.getElementById('btn-load-kel').addEventListener('click', loadKelurahanChart);

async function loadKelurahanChart() {
  const resultDiv = document.getElementById('kel-result');
  resultDiv.innerHTML = '<p class="hint">⏳ Memuat…</p>';
  try {
    const r = await fetch(`${API}/analisis/statistik-kelurahan`);
    const data = await r.json();

    // Table
    let html = `<table><thead><tr><th>#</th><th>Kelurahan</th><th>Kecamatan</th><th>Jumlah Depot</th></tr></thead><tbody>`;
    data.forEach((d, i) => {
      html += `<tr><td>${i + 1}</td><td>${d.nama_kelurahan}</td><td>${d.nama_kecamatan}</td><td>${d.jumlah_depot}</td></tr>`;
    });
    html += '</tbody></table>';
    html += '<div id="kel-chart-wrap"><canvas id="kel-chart" height="220"></canvas></div>';
    resultDiv.innerHTML = html;

    // Chart
    if (kelChart) { kelChart.destroy(); kelChart = null; }
    const ctx = document.getElementById('kel-chart').getContext('2d');
    kelChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.map(d => d.nama_kelurahan),
        datasets: [{
          label: 'Jumlah Depot',
          data: data.map(d => parseInt(d.jumlah_depot)),
          backgroundColor: '#1a73e8',
          borderRadius: 4,
        }]
      },
      options: {
        responsive: true,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, ticks: { stepSize: 1 } },
          x: { ticks: { font: { size: 10 } } }
        }
      }
    });
  } catch (e) {
    resultDiv.innerHTML = `<p style="color:red">Error: ${e.message}</p>`;
  }
}

// ============================================================
// 9. STATISTIK SPASIAL
// ============================================================
async function loadSpasial(tab) {
  const resultDiv = document.getElementById('spasial-result');
  resultDiv.innerHTML = '<p class="hint">⏳ Memuat…</p>';
  try {
    if (tab === 'perumahan-luas') {
      const r = await fetch(`${API}/analisis/luas-perumahan`);
      const data = await r.json();
      let html = `<p style="font-size:12px;color:#888;margin-bottom:4px">Luas polygon perumahan menggunakan ST_Area (EPSG:32749, satuan m²)</p>`;
      html += `<table><thead><tr><th>#</th><th>Nama</th><th>Luas (m²)</th><th>Luas (ha)</th></tr></thead><tbody>`;
      data.forEach((d, i) => {
        html += `<tr><td>${i + 1}</td><td>${d.name || '-'}</td><td>${Number(d.luas_m2).toLocaleString('id-ID')}</td><td>${d.luas_ha}</td></tr>`;
      });
      html += '</tbody></table>';
      resultDiv.innerHTML = html;

    } else if (tab === 'jalan-panjang') {
      const r = await fetch(`${API}/analisis/panjang-jalan`);
      const data = await r.json();
      let html = `<p style="font-size:12px;color:#888;margin-bottom:4px">Total panjang jalan per kelas menggunakan ST_Length (EPSG:32749, satuan meter)</p>`;
      html += `<table><thead><tr><th>#</th><th>Kelas Jalan</th><th>Ruas</th><th>Total (m)</th><th>Total (km)</th></tr></thead><tbody>`;
      data.forEach((d, i) => {
        html += `<tr><td>${i + 1}</td><td>${d.kelas_jalan || '-'}</td><td>${d.jumlah_ruas}</td><td>${Number(d.total_panjang_m).toLocaleString('id-ID')}</td><td>${d.total_panjang_km}</td></tr>`;
      });
      html += '</tbody></table>';
      resultDiv.innerHTML = html;

    } else if (tab === 'depot-jalan') {
      const r = await fetch(`${API}/analisis/depot-ke-jalan`);
      const data = await r.json();
      let html = `<p style="font-size:12px;color:#888;margin-bottom:4px">Jarak terdekat setiap depot ke ruas jalan menggunakan ST_Distance (bukan routing, jarak lurus geometri)</p>`;
      html += `<table><thead><tr><th>#</th><th>Nama Depot</th><th>Jalan Terdekat</th><th>Kelas</th><th>Jarak (m)</th></tr></thead><tbody>`;
      data.forEach((d, i) => {
        html += `<tr><td>${i + 1}</td><td>${d.nama_depot}</td><td>${d.jalan_terdekat || '-'}</td><td>${d.kelas_jalan || '-'}</td><td>${Number(d.jarak_m).toLocaleString('id-ID')}</td></tr>`;
      });
      html += '</tbody></table>';
      resultDiv.innerHTML = html;
    }
  } catch (e) {
    resultDiv.innerHTML = `<p style="color:red">Error: ${e.message}</p>`;
  }
}
