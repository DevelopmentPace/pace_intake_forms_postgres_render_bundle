import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import PDFDocument from 'pdfkit';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'forms.json');
const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = (process.env.DATABASE_URL || '').trim();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const STATUS_OPTIONS = new Set(['New', 'In Review', 'Needs Employee Input', 'Completed']);

function toClientRecord(record) {
  return {
    _id: record.id,
    formType: record.formType,
    status: record.status,
    hrNotes: record.hrNotes || '',
    Timestamp: record.createdAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...record.formData,
  };
}

function parsePath(url) {
  const u = new URL(url, 'http://localhost');
  return { pathname: u.pathname, searchParams: u.searchParams };
}

function json(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function badRequest(res, message) {
  return json(res, 400, { error: message });
}

async function parseBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};

  const raw = Buffer.concat(chunks).toString('utf-8');
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON body');
  }
}

function normalizeIncomingFormData(body) {
  const formData = {};
  for (const [key, value] of Object.entries(body || {})) {
    if (['_id', 'id', 'formType', 'status', 'hrNotes', 'Timestamp', 'createdAt', 'updatedAt'].includes(key)) continue;
    formData[key] = value;
  }
  return formData;
}

class FileStore {
  async ensureReady() {
    await fs.mkdir(DATA_DIR, { recursive: true });
    try {
      await fs.access(DATA_FILE);
    } catch {
      await fs.writeFile(DATA_FILE, '[]', 'utf-8');
    }
  }

  async readRecords() {
    await this.ensureReady();
    const raw = await fs.readFile(DATA_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  }

  async writeRecords(records) {
    await fs.writeFile(DATA_FILE, JSON.stringify(records, null, 2), 'utf-8');
  }

  async list({ type, status, q }) {
    let records = await this.readRecords();
    if (type && type !== 'all') records = records.filter((r) => r.formType === type);
    if (status && status !== 'all') records = records.filter((r) => r.status === status);
    if (q) records = records.filter((r) => JSON.stringify(toClientRecord(r)).toLowerCase().includes(q));
    records.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return records;
  }

  async create(body) {
    const now = new Date().toISOString();
    const record = {
      id: crypto.randomUUID(),
      formType: body.formType,
      status: 'New',
      hrNotes: '',
      createdAt: now,
      updatedAt: now,
      formData: normalizeIncomingFormData(body),
    };

    const records = await this.readRecords();
    records.push(record);
    await this.writeRecords(records);
    return record;
  }

  async getById(id) {
    const records = await this.readRecords();
    return records.find((r) => r.id === id) || null;
  }

  async update(id, body) {
    const records = await this.readRecords();
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) return null;

    const existing = records[idx];
    const nextStatus = body.status || existing.status;
    if (!STATUS_OPTIONS.has(nextStatus)) {
      const err = new Error('Invalid status value');
      err.code = 'BAD_STATUS';
      throw err;
    }

    records[idx] = {
      ...existing,
      status: nextStatus,
      hrNotes: typeof body.hrNotes === 'string' ? body.hrNotes : existing.hrNotes,
      formData: {
        ...existing.formData,
        ...normalizeIncomingFormData(body),
      },
      updatedAt: new Date().toISOString(),
    };

    await this.writeRecords(records);
    return records[idx];
  }

  async delete(id) {
    const records = await this.readRecords();
    const next = records.filter((r) => r.id !== id);
    if (next.length === records.length) return false;
    await this.writeRecords(next);
    return true;
  }
}

class PostgresStore {
  constructor() {
    const sslEnabled = process.env.DATABASE_SSL === 'true';
    this.pool = new Pool({
      connectionString: DATABASE_URL,
      ssl: sslEnabled ? { rejectUnauthorized: false } : undefined,
    });
  }

  async ensureReady() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS forms (
        id TEXT PRIMARY KEY,
        form_type TEXT NOT NULL,
        status TEXT NOT NULL,
        hr_notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        form_data JSONB NOT NULL
      );
    `);
    await this.pool.query('CREATE INDEX IF NOT EXISTS idx_forms_type ON forms(form_type);');
    await this.pool.query('CREATE INDEX IF NOT EXISTS idx_forms_status ON forms(status);');
    await this.pool.query('CREATE INDEX IF NOT EXISTS idx_forms_updated_at ON forms(updated_at DESC);');
  }

  rowToRecord(row) {
    return {
      id: row.id,
      formType: row.form_type,
      status: row.status,
      hrNotes: row.hr_notes || '',
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      formData: row.form_data || {},
    };
  }

  async list({ type, status, q }) {
    const where = [];
    const values = [];

    if (type && type !== 'all') {
      values.push(type);
      where.push(`form_type = $${values.length}`);
    }

    if (status && status !== 'all') {
      values.push(status);
      where.push(`status = $${values.length}`);
    }

    if (q) {
      values.push(`%${q}%`);
      where.push(`LOWER(COALESCE(form_data::text, '')) LIKE $${values.length}`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sql = `
      SELECT id, form_type, status, hr_notes, created_at, updated_at, form_data
      FROM forms
      ${whereSql}
      ORDER BY updated_at DESC;
    `;

    const result = await this.pool.query(sql, values);
    return result.rows.map((row) => this.rowToRecord(row));
  }

  async create(body) {
    const record = {
      id: crypto.randomUUID(),
      formType: body.formType,
      status: 'New',
      hrNotes: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      formData: normalizeIncomingFormData(body),
    };

    await this.pool.query(
      `
      INSERT INTO forms (id, form_type, status, hr_notes, created_at, updated_at, form_data)
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb);
      `,
      [record.id, record.formType, record.status, record.hrNotes, record.createdAt, record.updatedAt, JSON.stringify(record.formData)]
    );

    return record;
  }

  async getById(id) {
    const result = await this.pool.query(
      `
      SELECT id, form_type, status, hr_notes, created_at, updated_at, form_data
      FROM forms
      WHERE id = $1;
      `,
      [id]
    );

    if (!result.rows.length) return null;
    return this.rowToRecord(result.rows[0]);
  }

  async update(id, body) {
    const existing = await this.getById(id);
    if (!existing) return null;

    const nextStatus = body.status || existing.status;
    if (!STATUS_OPTIONS.has(nextStatus)) {
      const err = new Error('Invalid status value');
      err.code = 'BAD_STATUS';
      throw err;
    }

    const updatedRecord = {
      ...existing,
      status: nextStatus,
      hrNotes: typeof body.hrNotes === 'string' ? body.hrNotes : existing.hrNotes,
      formData: {
        ...existing.formData,
        ...normalizeIncomingFormData(body),
      },
      updatedAt: new Date().toISOString(),
    };

    await this.pool.query(
      `
      UPDATE forms
      SET status = $2,
          hr_notes = $3,
          updated_at = $4,
          form_data = $5::jsonb
      WHERE id = $1;
      `,
      [id, updatedRecord.status, updatedRecord.hrNotes, updatedRecord.updatedAt, JSON.stringify(updatedRecord.formData)]
    );

    return updatedRecord;
  }

  async delete(id) {
    const result = await this.pool.query('DELETE FROM forms WHERE id = $1;', [id]);
    return result.rowCount > 0;
  }
}

function createStore() {
  if (DATABASE_URL) {
    return new PostgresStore();
  }
  return new FileStore();
}

const store = createStore();

function generatePDF(record) {
  const doc = new PDFDocument({ margin: 50 });
  const clientRecord = toClientRecord(record);
  const isInjury = clientRecord.formType === 'InjuryReport';

  // Define sections based on form type
  const INJURY_SECTIONS = [
    { label: 'Employee information', fields: ['Employee Name', 'Department', 'Position', 'Hire Date'] },
    { label: 'Incident timing', fields: ['Injury Date', 'Time', 'AM/PM', 'Date Reported'] },
    {
      label: 'Incident details',
      fields: ['Location of Accident', 'Describe Injury and Treatment', 'Accident Description'],
    },
    { label: 'Contributing factors', fields: ['Contributing Cause 1', 'Contributing Cause 2', 'Witnesses'] },
    { label: 'Signatures', fields: ['Employee Title', 'Employee Signature Date', 'Supervisor Title', 'Supervisor Signature Date'] },
  ];

  const DECLINE_SECTIONS = [
    { label: 'Employee information', fields: ['Employee Name', 'Employee Title', 'Injury Date'] },
    { label: 'HR representative', fields: ['HR Rep Name', 'HR Rep Title', 'Services Offered Date', 'HR Signature Date'] },
    { label: 'Injury description', fields: ['Injury Description'] },
    { label: 'Acknowledgment', fields: ['Acknowledged'] },
  ];

  const sections = isInjury ? INJURY_SECTIONS : DECLINE_SECTIONS;

  // Color scheme
  const colors = {
    accent: '#2E5FA3',
    accentLight: '#EBF0FA',
    ink: '#1A1714',
    muted: '#6B6560',
    border: '#D8D2C8',
    success: '#1A5C35',
    white: '#FFFFFF',
  };

  // Helper function to draw a table row
  function drawTableRow(y, key, value, isHeader = false) {
    const colWidth = 220;
    const startX = 50;
    const lineHeight = 20;

    if (isHeader) {
      // Header row with accent color
      doc.rect(startX, y, colWidth, lineHeight).fill(colors.accent);
      doc.rect(startX + colWidth, y, colWidth, lineHeight).fill(colors.accent);

      doc.fillColor(colors.white).fontSize(10).font('Helvetica-Bold');
      doc.text('Field', startX + 5, y + 4, { width: colWidth - 10, height: lineHeight });
      doc.text('Value', startX + colWidth + 5, y + 4, { width: colWidth - 10, height: lineHeight });
      doc.fillColor(colors.ink);
    } else {
      // Data row with alternating background
      const bgColor = (Math.floor((y - 50) / lineHeight) % 2 === 0) ? colors.accentLight : colors.white;
      doc.rect(startX, y, colWidth, lineHeight).fill(bgColor);
      doc.rect(startX + colWidth, y, colWidth, lineHeight).fill(bgColor);

      // Border lines
      doc.strokeColor(colors.border).lineWidth(0.5);
      doc.moveTo(startX, y).lineTo(startX + colWidth * 2, y).stroke();
      doc.moveTo(startX, y + lineHeight).lineTo(startX + colWidth * 2, y + lineHeight).stroke();
      doc.moveTo(startX + colWidth, y).lineTo(startX + colWidth, y + lineHeight).stroke();

      // Text
      doc.fillColor(colors.ink).fontSize(9).font('Helvetica');
      doc.text(key, startX + 5, y + 4, { width: colWidth - 10, height: lineHeight });

      const displayValue = value ? String(value).substring(0, 80) : 'Not provided';
      const valueColor = value ? colors.ink : colors.muted;
      doc.fillColor(valueColor).fontSize(9).font('Helvetica');
      doc.text(displayValue, startX + colWidth + 5, y + 4, { width: colWidth - 10, height: lineHeight });
    }

    return y + lineHeight;
  }

  // Title
  doc.fillColor(colors.accent).fontSize(24).font('Helvetica-Bold').text('PACE', { align: 'center' });
  doc.fillColor(colors.ink).fontSize(16).font('Helvetica-Bold').text('Incident Report', { align: 'center' });
  doc.moveDown(0.3);
  doc.fontSize(10).font('Helvetica').fillColor(colors.muted).text(`Form Type: ${clientRecord.formType}`, { align: 'center' });
  doc.moveDown(1);

  // Report Info Section
  doc.fontSize(12).font('Helvetica-Bold').fillColor(colors.success).text('Report Information', { underline: true });
  doc.moveDown(0.3);

  let currentY = doc.y;
  currentY = drawTableRow(currentY, 'Employee', clientRecord['Employee Name'] || 'N/A');
  currentY = drawTableRow(currentY, 'Status', clientRecord.status);
  currentY = drawTableRow(currentY, 'Created', new Date(clientRecord.createdAt).toLocaleString());
  currentY = drawTableRow(currentY, 'Last Updated', new Date(clientRecord.updatedAt).toLocaleString());
  if (clientRecord.hrNotes) {
    currentY = drawTableRow(currentY, 'HR Notes', clientRecord.hrNotes);
  }

  doc.y = currentY + 5;
  doc.moveDown(0.5);

  // Form Data organized by sections
  sections.forEach((section) => {
    doc.fontSize(12).font('Helvetica-Bold').fillColor(colors.success).text(section.label, { underline: true });
    doc.moveDown(0.3);

    let sectionY = doc.y;
    let isFirstRow = true;

    section.fields.forEach((fieldName) => {
      const value = clientRecord[fieldName] || '';
      if (isFirstRow) {
        sectionY = drawTableRow(sectionY, 'Field', 'Value', true);
        isFirstRow = false;
      }
      sectionY = drawTableRow(sectionY, fieldName, value);
    });

    doc.y = sectionY + 5;
    doc.moveDown(0.5);
  });

  doc.end();
  return doc;
}

async function handleApi(req, res, pathname, searchParams) {
  if (pathname === '/api/health' && req.method === 'GET') {
    return json(res, 200, {
      ok: true,
      now: new Date().toISOString(),
      storage: DATABASE_URL ? 'postgres' : 'file',
    });
  }

  if (pathname === '/api/forms' && req.method === 'GET') {
    const type = searchParams.get('type');
    const status = searchParams.get('status');
    const q = (searchParams.get('q') || '').toLowerCase().trim();
    const records = await store.list({ type, status, q });
    return json(res, 200, records.map(toClientRecord));
  }

  if (pathname === '/api/forms' && req.method === 'POST') {
    const body = await parseBody(req);
    if (!['InjuryReport', 'DeclineToTreat'].includes(body.formType)) {
      return badRequest(res, 'formType must be InjuryReport or DeclineToTreat');
    }

    const created = await store.create(body);
    return json(res, 201, toClientRecord(created));
  }

  if (pathname.startsWith('/api/forms/') && req.method === 'GET') {
    // Handle PDF download
    if (pathname.includes('/pdf')) {
      const id = pathname.split('/').slice(3, -1).join('/') || pathname.split('/').pop().replace('/pdf', '');
      const idMatch = pathname.match(/\/api\/forms\/([^/]+)\/pdf/);
      if (!idMatch) return json(res, 400, { error: 'Invalid path' });
      const recordId = idMatch[1];
      
      const found = await store.getById(recordId);
      if (!found) return json(res, 404, { error: 'Record not found' });
      
      const fileName = `PACE_Report_${found.id.slice(0, 8)}_${new Date().toISOString().slice(0, 10)}.pdf`;
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${fileName}"`,
      });
      
      const pdfDoc = generatePDF(found);
      pdfDoc.pipe(res);
      return;
    }

    const id = pathname.split('/').pop();
    const found = await store.getById(id);
    if (!found) return json(res, 404, { error: 'Record not found' });
    return json(res, 200, toClientRecord(found));
  }

  if (pathname.startsWith('/api/forms/') && req.method === 'PUT') {
    const id = pathname.split('/').pop();
    const body = await parseBody(req);

    try {
      const updated = await store.update(id, body);
      if (!updated) return json(res, 404, { error: 'Record not found' });
      return json(res, 200, toClientRecord(updated));
    } catch (error) {
      if (error.code === 'BAD_STATUS') return badRequest(res, error.message);
      throw error;
    }
  }

  if (pathname.startsWith('/api/forms/') && req.method === 'DELETE') {
    const id = pathname.split('/').pop();
    const deleted = await store.delete(id);
    if (!deleted) return json(res, 404, { error: 'Record not found' });
    res.writeHead(204);
    return res.end();
  }

  return json(res, 404, { error: 'Not found' });
}

function safeJoin(baseDir, reqPath) {
  const target = path.normalize(path.join(baseDir, reqPath));
  if (!target.startsWith(baseDir)) return null;
  return target;
}

async function serveStatic(req, res, pathname) {
  const relPath = pathname === '/' ? 'pace_intake_forms.html' : pathname.slice(1);
  const filePath = safeJoin(__dirname, relPath);
  if (!filePath) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  try {
    const st = await fs.stat(filePath);
    if (!st.isFile()) throw new Error('Not a file');

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(filePath);

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': data.length,
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const server = createServer(async (req, res) => {
  try {
    const { pathname, searchParams } = parsePath(req.url || '/');
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname, searchParams);
    return await serveStatic(req, res, pathname);
  } catch (error) {
    console.error(error);
    return json(res, 500, { error: 'Internal server error' });
  }
});

await store.ensureReady();
server.listen(PORT, () => {
  const mode = DATABASE_URL ? 'Postgres' : 'File (data/forms.json)';
  console.log(`PACE forms app running at http://localhost:${PORT} using ${mode}`);
});
