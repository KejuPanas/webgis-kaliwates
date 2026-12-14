// server.js
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Postgres pool using .env
const pool = new Pool({
  user: process.env.PGUSER || 'postgres',
  host: process.env.PGHOST || 'localhost',
  database: process.env.PGDATABASE || 'uas',
  password: process.env.PGPASSWORD || 'admin123',
  port: Number(process.env.PGPORT || 5433),
  max: 20,
  idleTimeoutMillis: 30000,
});

// test DB connection once on start
pool.query('SELECT 1')
  .then(() => console.log('Connected to Postgres'))
  .catch(err => console.error('Postgres connection error', err.message));

// canonical layer keys -> exact table names in Postgres
const LAYERS = {
  jalan:    { table: 'public.jalan',                 geom: 'geom' },
  depot:    { table: 'public.depot',                 geom: 'geom' },
  wilayah:  { table: 'public.wilayah_administrasi',  geom: 'geom' },
  perumahan:{ table: 'public.perumahan',              geom: 'geom' },
};

// --- Helpers ---
async function fullLayerGeoJSON(table, geom) {
  const sql = `
    SELECT json_build_object(
      'type','FeatureCollection',
      'features', COALESCE(json_agg(feature),'[]'::json)
    ) AS fc
    FROM (
      SELECT json_build_object(
        'type','Feature',
        'geometry', ST_AsGeoJSON(ST_Transform(${geom}, 4326))::json,
        'properties', to_jsonb(t) - '${geom}'
      ) AS feature
      FROM ${table} t
    ) s;
  `;
  const { rows } = await pool.query(sql);
  return rows[0].fc;
}

async function bboxLayerGeoJSON(table, geom, xmin, ymin, xmax, ymax, limit = 10000) {
  const sql = `
    SELECT json_build_object(
      'type','FeatureCollection',
      'features', COALESCE(json_agg(feature),'[]'::json)
    ) AS fc
    FROM (
      SELECT json_build_object(
        'type','Feature',
        'geometry', ST_AsGeoJSON(ST_Transform(${geom}, 4326))::json,
        'properties', to_jsonb(t) - '${geom}'
      ) AS feature
      FROM ${table} t
      WHERE t.${geom} && ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,4326), ST_SRID(t.${geom}))
        AND ST_Intersects(t.${geom}, ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,4326), ST_SRID(t.${geom})))
      LIMIT $5
    ) s;
  `;
  const { rows } = await pool.query(sql, [xmin, ymin, xmax, ymax, limit]);
  return rows[0].fc;
}

// ============================================================
// EXISTING layer routes (unchanged)
// ============================================================
app.get('/api/layers', (req, res) => {
  res.json(Object.keys(LAYERS));
});

app.get('/api/:layer', async (req, res) => {
  try {
    const key = req.params.layer;
    if (!LAYERS[key]) return res.status(404).json({ error: 'Layer not found' });
    const { table, geom } = LAYERS[key];
    const fc = await fullLayerGeoJSON(table, geom);
    return res.json(fc);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/:layer/bbox', async (req, res) => {
  try {
    const key = req.params.layer;
    if (!LAYERS[key]) return res.status(404).json({ error: 'Layer not found' });
    const xmin = parseFloat(req.query.xmin);
    const ymin = parseFloat(req.query.ymin);
    const xmax = parseFloat(req.query.xmax);
    const ymax = parseFloat(req.query.ymax);
    const limit = Math.min(50000, parseInt(req.query.limit || '10000', 10));
    if ([xmin, ymin, xmax, ymax].some(v => Number.isNaN(v)))
      return res.status(400).json({ error: 'Invalid bbox parameters' });
    const { table, geom } = LAYERS[key];
    const fc = await bboxLayerGeoJSON(table, geom, xmin, ymin, xmax, ymax, limit);
    return res.json(fc);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// FEATURE 1: CRUD Depot
// ============================================================

// GET all depots (list for forms/tables)
app.get('/api/crud/depot', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT d.id_depot, d.nama_depot, d.alamat, d.no_telp, d.id_wilayah,
             w.nama_kelurahan,
             ST_X(ST_Transform(d.geom, 4326)) AS lng,
             ST_Y(ST_Transform(d.geom, 4326)) AS lat
      FROM public.depot d
      LEFT JOIN public.wilayah_administrasi w ON d.id_wilayah = w.id_wilayah
      ORDER BY d.id_depot
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// GET single depot by id
app.get('/api/crud/depot/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { rows } = await pool.query(`
      SELECT d.id_depot, d.nama_depot, d.alamat, d.no_telp, d.id_wilayah,
             w.nama_kelurahan,
             ST_X(ST_Transform(d.geom, 4326)) AS lng,
             ST_Y(ST_Transform(d.geom, 4326)) AS lat
      FROM public.depot d
      LEFT JOIN public.wilayah_administrasi w ON d.id_wilayah = w.id_wilayah
      WHERE d.id_depot = $1
    `, [id]);
    if (!rows.length) return res.status(404).json({ error: 'Depot tidak ditemukan' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// POST create new depot
// body: { nama_depot, alamat, no_telp, id_wilayah, lat, lng }
app.post('/api/crud/depot', async (req, res) => {
  try {
    const { nama_depot, alamat, no_telp, id_wilayah, lat, lng } = req.body;
    if (!nama_depot || lat == null || lng == null)
      return res.status(400).json({ error: 'nama_depot, lat, lng wajib diisi' });
    const { rows } = await pool.query(`
      INSERT INTO public.depot (nama_depot, alamat, no_telp, id_wilayah, geom)
      VALUES ($1, $2, $3, $4, ST_Transform(ST_SetSRID(ST_MakePoint($5, $6), 4326), 32749))
      RETURNING id_depot, nama_depot, alamat, no_telp, id_wilayah
    `, [nama_depot, alamat || null, no_telp || null, id_wilayah || null, lng, lat]);
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// PUT update depot
// body: { nama_depot, alamat, no_telp, id_wilayah, lat, lng }
app.put('/api/crud/depot/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { nama_depot, alamat, no_telp, id_wilayah, lat, lng } = req.body;
    if (!nama_depot || lat == null || lng == null)
      return res.status(400).json({ error: 'nama_depot, lat, lng wajib diisi' });
    const { rows } = await pool.query(`
      UPDATE public.depot
      SET nama_depot = $1,
          alamat     = $2,
          no_telp    = $3,
          id_wilayah = $4,
          geom       = ST_Transform(ST_SetSRID(ST_MakePoint($5, $6), 4326), 32749)
      WHERE id_depot = $7
      RETURNING id_depot, nama_depot, alamat, no_telp, id_wilayah
    `, [nama_depot, alamat || null, no_telp || null, id_wilayah || null, lng, lat, id]);
    if (!rows.length) return res.status(404).json({ error: 'Depot tidak ditemukan' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE depot
app.delete('/api/crud/depot/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { rowCount } = await pool.query('DELETE FROM public.depot WHERE id_depot = $1', [id]);
    if (!rowCount) return res.status(404).json({ error: 'Depot tidak ditemukan' });
    res.json({ success: true, message: `Depot id ${id} berhasil dihapus` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// GET wilayah list (for form dropdown)
app.get('/api/crud/wilayah', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT id_wilayah, nama_kelurahan, nama_kecamatan
      FROM public.wilayah_administrasi
      ORDER BY nama_kelurahan
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// FEATURE 2: Pencarian Depot Terdekat
// body: { lat, lng, limit }  (lat/lng dalam WGS84/4326)
// ============================================================
app.post('/api/analisis/depot-terdekat', async (req, res) => {
  try {
    const { lat, lng, limit: lim } = req.body;
    if (lat == null || lng == null)
      return res.status(400).json({ error: 'lat dan lng wajib diisi' });
    const n = Math.min(parseInt(lim) || 5, 20);
    const { rows } = await pool.query(`
      SELECT d.id_depot, d.nama_depot, d.alamat, d.no_telp,
             w.nama_kelurahan,
             ST_X(ST_Transform(d.geom, 4326)) AS lng,
             ST_Y(ST_Transform(d.geom, 4326)) AS lat,
             ROUND(ST_Distance(
               d.geom,
               ST_Transform(ST_SetSRID(ST_MakePoint($1, $2), 4326), 32749)
             )::numeric, 2) AS jarak_meter
      FROM public.depot d
      LEFT JOIN public.wilayah_administrasi w ON d.id_wilayah = w.id_wilayah
      ORDER BY d.geom <-> ST_Transform(ST_SetSRID(ST_MakePoint($1, $2), 4326), 32749)
      LIMIT $3
    `, [lng, lat, n]);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// FEATURE 3: Analisis Buffer Depot
// query: ?radius=500
// ============================================================
app.get('/api/analisis/buffer-depot', async (req, res) => {
  try {
    const radius = Math.min(parseFloat(req.query.radius) || 500, 5000);
    const { rows } = await pool.query(`
      SELECT json_build_object(
        'type','FeatureCollection',
        'features', COALESCE(json_agg(feature),'[]'::json)
      ) AS fc
      FROM (
        SELECT json_build_object(
          'type','Feature',
          'geometry', ST_AsGeoJSON(ST_Transform(ST_Buffer(d.geom, $1), 4326))::json,
          'properties', json_build_object(
            'id_depot',    d.id_depot,
            'nama_depot',  d.nama_depot,
            'radius_m',    $1,
            'nama_kelurahan', w.nama_kelurahan
          )
        ) AS feature
        FROM public.depot d
        LEFT JOIN public.wilayah_administrasi w ON d.id_wilayah = w.id_wilayah
      ) s;
    `, [radius]);
    res.json(rows[0].fc);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// FEATURE 4: Analisis Jangkauan Perumahan
// query: ?radius=500
// ============================================================
app.get('/api/analisis/jangkauan-perumahan', async (req, res) => {
  try {
    const radius = Math.min(parseFloat(req.query.radius) || 500, 5000);
    const { rows } = await pool.query(`
      SELECT json_build_object(
        'type','FeatureCollection',
        'features', COALESCE(json_agg(feature),'[]'::json)
      ) AS fc
      FROM (
        SELECT json_build_object(
          'type','Feature',
          'geometry', ST_AsGeoJSON(ST_Transform(p.geom, 4326))::json,
          'properties', json_build_object(
            'id_perumahan', p.id_perumahan,
            'name',         p.name,
            'fclass',       p.fclass,
            'status',       CASE WHEN covered.id_perumahan IS NOT NULL
                                 THEN 'Terjangkau' ELSE 'Tidak Terjangkau' END
          )
        ) AS feature
        FROM public.perumahan p
        LEFT JOIN (
          SELECT DISTINCT p2.id_perumahan
          FROM public.perumahan p2
          JOIN public.depot d ON ST_Intersects(p2.geom, ST_Buffer(d.geom, $1))
        ) covered ON p.id_perumahan = covered.id_perumahan
      ) s;
    `, [radius]);
    // also return counts
    const { rows: counts } = await pool.query(`
      SELECT
        SUM(CASE WHEN covered.id_perumahan IS NOT NULL THEN 1 ELSE 0 END) AS terjangkau,
        SUM(CASE WHEN covered.id_perumahan IS NULL     THEN 1 ELSE 0 END) AS tidak_terjangkau,
        COUNT(*) AS total
      FROM public.perumahan p
      LEFT JOIN (
        SELECT DISTINCT p2.id_perumahan
        FROM public.perumahan p2
        JOIN public.depot d ON ST_Intersects(p2.geom, ST_Buffer(d.geom, $1))
      ) covered ON p.id_perumahan = covered.id_perumahan
    `, [radius]);
    const fc = rows[0].fc;
    fc.ringkasan = counts[0];
    res.json(fc);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// FEATURE 5: Statistik Depot per Kelurahan
// ============================================================
app.get('/api/analisis/statistik-kelurahan', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT w.id_wilayah, w.nama_kelurahan, w.nama_kecamatan,
             COUNT(d.id_depot) AS jumlah_depot
      FROM public.wilayah_administrasi w
      LEFT JOIN public.depot d ON d.id_wilayah = w.id_wilayah
      GROUP BY w.id_wilayah, w.nama_kelurahan, w.nama_kecamatan
      ORDER BY jumlah_depot DESC, w.nama_kelurahan
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// FEATURE 6: Statistik Spasial Tambahan
//   - luas perumahan (m²)
//   - panjang jalan (m)
//   - jarak depot ke jalan terdekat (m)
// ============================================================

// Luas perumahan
app.get('/api/analisis/luas-perumahan', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT id_perumahan, name, fclass,
             ROUND(ST_Area(geom)::numeric, 2) AS luas_m2,
             ROUND((ST_Area(geom)/10000.0)::numeric, 4) AS luas_ha
      FROM public.perumahan
      ORDER BY luas_m2 DESC
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Panjang jalan
app.get('/api/analisis/panjang-jalan', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT kelas_jalan,
             COUNT(*)                                        AS jumlah_ruas,
             ROUND(SUM(ST_Length(geom))::numeric, 2)        AS total_panjang_m,
             ROUND((SUM(ST_Length(geom))/1000.0)::numeric, 3) AS total_panjang_km
      FROM public.jalan
      GROUP BY kelas_jalan
      ORDER BY total_panjang_m DESC
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Jarak depot ke jalan terdekat
app.get('/api/analisis/depot-ke-jalan', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT d.id_depot, d.nama_depot, d.alamat,
             j.nama_jalan    AS jalan_terdekat,
             j.kelas_jalan,
             ROUND(ST_Distance(d.geom, j.geom)::numeric, 2) AS jarak_m
      FROM public.depot d
      CROSS JOIN LATERAL (
        SELECT nama_jalan, kelas_jalan, geom
        FROM public.jalan
        ORDER BY d.geom <-> geom
        LIMIT 1
      ) j
      ORDER BY d.id_depot
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// Health check & fallback
// ============================================================
app.get('/health', (req, res) => res.json({ ok: true }));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`Server listening on http://localhost:${PORT}`));
