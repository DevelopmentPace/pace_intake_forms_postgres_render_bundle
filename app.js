(() => {
  const API_BASE = '/api/forms';
  const PAGES = ['injury', 'decline', 'records', 'setup'];
  const STATUS_OPTIONS = ['New', 'In Review', 'Needs Employee Input', 'Completed'];

  let cachedRecords = [];
  let activeModalId = null;

  const INJURY_SECTIONS = [
    { label: 'Employee information', fields: ['Employee Name', 'Department', 'Position', 'Hire Date'] },
    { label: 'Incident timing', fields: ['Injury Date', 'Time', 'AM/PM', 'Date Reported'] },
    {
      label: 'Incident details',
      fields: [
        { k: 'Location of Accident', full: true },
        { k: 'Describe Injury and Treatment', full: true },
        { k: 'Accident Description', full: true },
      ],
    },
    { label: 'Contributing factors', fields: ['Contributing Cause 1', 'Contributing Cause 2', { k: 'Witnesses', full: true }] },
    { label: 'Signatures', fields: ['Employee Title', 'Employee Signature Date', 'Supervisor Title', 'Supervisor Signature Date'] },
  ];

  const DECLINE_SECTIONS = [
    { label: 'Employee information', fields: ['Employee Name', 'Employee Title', 'Injury Date'] },
    { label: 'HR representative', fields: ['HR Rep Name', 'HR Rep Title', 'Services Offered Date', 'HR Signature Date'] },
    { label: 'Injury description', fields: [{ k: 'Injury Description', full: true }] },
    { label: 'Acknowledgment', fields: ['Acknowledged'] },
  ];

  const esc = (value) =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  async function fetchJSON(url, options = {}) {
    const config = {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    };

    const res = await fetch(url, config);
    if (!res.ok) {
      let message = `Request failed (${res.status})`;
      try {
        const body = await res.json();
        if (body?.error) message = body.error;
      } catch {
        // ignore parse errors
      }
      throw new Error(message);
    }

    if (res.status === 204) return null;
    return res.json();
  }

  function showToast(msg, type = '') {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = `show ${type}`;
    setTimeout(() => {
      t.className = '';
    }, 3500);
  }

  function switchPage(name) {
    document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));

    const page = document.getElementById(`page-${name}`);
    if (!page) return;

    page.classList.add('active');
    const nav = document.querySelectorAll('.nav-btn')[PAGES.indexOf(name)];
    if (nav) nav.classList.add('active');

    if (name === 'records') {
      renderRecords();
    }
  }

  function getFormDataPayload(form, formType) {
    const payload = {
      formType: formType === 'injury' ? 'InjuryReport' : 'DeclineToTreat',
    };

    new FormData(form).forEach((value, key) => {
      if (key === 'Acknowledged') {
        payload[key] = value === 'on' ? 'Yes' : 'No';
      } else {
        payload[key] = value;
      }
    });

    return payload;
  }

  async function submitForm(e, formType) {
    e.preventDefault();

    const form = e.target;
    const btn = form.querySelector('.btn-submit');
    const defaultLabel = formType === 'injury' ? 'Submit Injury Report' : 'Submit Decline Form';

    btn.disabled = true;
    btn.textContent = 'Submitting...';

    try {
      const payload = getFormDataPayload(form, formType);
      await fetchJSON(API_BASE, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      document.getElementById(`${formType}-form-wrap`).style.display = 'none';
      document.getElementById(`${formType}-success`).style.display = 'block';
      await refreshRecords(false);
    } catch (error) {
      showToast(`Could not submit form: ${error.message}`, 'error');
      btn.disabled = false;
      btn.textContent = defaultLabel;
    }
  }

  function resetForm(formType) {
    const form = document.getElementById(`form-${formType}`);
    form.reset();

    document.getElementById(`${formType}-form-wrap`).style.display = 'block';
    document.getElementById(`${formType}-success`).style.display = 'none';

    const btn = form.querySelector('.btn-submit');
    btn.disabled = false;
    btn.textContent = formType === 'injury' ? 'Submit Injury Report' : 'Submit Decline Form';

    const today = new Date().toISOString().split('T')[0];
    document
      .querySelectorAll(`#form-${formType} input[name="Employee Signature Date"], #form-${formType} input[name="Date Reported"]`)
      .forEach((el) => {
        el.value = today;
      });
  }

  async function refreshRecords(showErrorToast = true) {
    try {
      cachedRecords = await fetchJSON(API_BASE);
    } catch (error) {
      cachedRecords = [];
      if (showErrorToast) {
        showToast(`Could not load records: ${error.message}`, 'error');
      }
    }
  }

  function getFilteredRecords() {
    const query = (document.getElementById('records-search')?.value || '').toLowerCase().trim();
    const typeFilter = document.getElementById('records-filter')?.value || 'all';

    let records = [...cachedRecords];
    if (typeFilter !== 'all') {
      records = records.filter((r) => r.formType === typeFilter);
    }

    if (query) {
      records = records.filter((r) => JSON.stringify(r).toLowerCase().includes(query));
    }

    return records;
  }

  function statusDropdown(record) {
    return `<select onchange="event.stopPropagation();updateRecordStatus('${esc(record._id)}', this.value)">
      ${STATUS_OPTIONS.map((status) => `<option value="${esc(status)}" ${record.status === status ? 'selected' : ''}>${esc(status)}</option>`).join('')}
    </select>`;
  }

  async function renderRecords() {
    if (!cachedRecords.length) {
      await refreshRecords(false);
    }

    const records = getFilteredRecords();
    const tbody = document.getElementById('records-tbody');
    const empty = document.getElementById('records-empty');
    const tableWrap = document.getElementById('records-table-wrap');

    if (!records.length) {
      empty.style.display = 'block';
      tableWrap.style.display = 'none';
      return;
    }

    empty.style.display = 'none';
    tableWrap.style.display = 'block';

    tbody.innerHTML = records
      .map((r) => {
        const badge =
          r.formType === 'InjuryReport'
            ? '<span class="type-badge injury">Injury Report</span>'
            : '<span class="type-badge decline">Decline to Treat</span>';

        return `<tr onclick="openModal('${esc(r._id)}')">
          <td>${badge}</td>
          <td><strong>${esc(r['Employee Name'] || '—')}</strong></td>
          <td>${esc(r['Injury Date'] || '—')}</td>
          <td style="color:var(--muted)">${esc((r.createdAt || r.Timestamp || '').replace('T', ' ').slice(0, 16) || '—')}</td>
          <td>
            <div style="display:flex;gap:8px;align-items:center;justify-content:flex-end;">
              ${statusDropdown(r)}
              <button class="btn-view-row" onclick="event.stopPropagation();openModal('${esc(r._id)}')">View</button>
              <button class="btn-view-row" onclick="event.stopPropagation();downloadRecordPDF('${esc(r._id)}')">PDF</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  async function updateRecordStatus(id, status) {
    try {
      await fetchJSON(`${API_BASE}/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      await refreshRecords(false);
      await renderRecords();
      showToast(`Status updated to ${status}`, '');
    } catch (error) {
      showToast(`Status update failed: ${error.message}`, 'error');
    }
  }

  function sectionsFor(record) {
    return record.formType === 'InjuryReport' ? INJURY_SECTIONS : DECLINE_SECTIONS;
  }

  function fieldInput(key, value, full = false) {
    const safeVal = esc(value || '');
    const keyToken = encodeURIComponent(key);
    if (full) {
      return `<textarea class="modal-input" data-key="${keyToken}" rows="3">${safeVal}</textarea>`;
    }

    return `<input class="modal-input" data-key="${keyToken}" value="${safeVal}">`;
  }

  function buildEditableBody(record) {
    const sections = sectionsFor(record);

    let html = `<div class="modal-section">
      <div class="modal-section-label">HR Workflow</div>
      <div class="modal-fields">
        <div class="modal-field full">
          <div class="modal-field-label">Status</div>
          <select id="modal-status">
            ${STATUS_OPTIONS.map((s) => `<option value="${esc(s)}" ${record.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
          </select>
        </div>
        <div class="modal-field full">
          <div class="modal-field-label">HR Notes</div>
          <textarea id="modal-hr-notes" rows="3">${esc(record.hrNotes || '')}</textarea>
        </div>
      </div>
    </div>`;

    sections.forEach((section) => {
      html += `<div class="modal-section"><div class="modal-section-label">${esc(section.label)}</div><div class="modal-fields">`;
      section.fields.forEach((f) => {
        const key = typeof f === 'string' ? f : f.k;
        const full = typeof f === 'object' && Boolean(f.full);
        html += `<div class="modal-field${full ? ' full' : ''}">
          <div class="modal-field-label">${esc(key)}</div>
          ${fieldInput(key, record[key] || '', full)}
        </div>`;
      });
      html += '</div></div>';
    });

    return html;
  }

  function openModal(id) {
    const record = cachedRecords.find((r) => r._id === id);
    if (!record) {
      showToast('Record not found', 'error');
      return;
    }

    activeModalId = id;
    document.getElementById('modal-tag').textContent = record.formType === 'InjuryReport' ? 'Injury Report' : 'Decline to Treat';
    document.getElementById('modal-title').textContent = record['Employee Name'] || 'Unnamed';
    document.getElementById('modal-sub').textContent = `Created ${new Date(record.createdAt || record.Timestamp || Date.now()).toLocaleString()}`;
    document.getElementById('modal-body').innerHTML = buildEditableBody(record);
    document.getElementById('modal-overlay').style.display = 'flex';
  }

  function closeModal(e) {
    if (e.target === document.getElementById('modal-overlay')) {
      document.getElementById('modal-overlay').style.display = 'none';
    }
  }

  async function deleteRecord() {
    if (!activeModalId) return;
    if (!confirm('Delete this record? This cannot be undone.')) return;

    try {
      await fetchJSON(`${API_BASE}/${activeModalId}`, { method: 'DELETE' });
      document.getElementById('modal-overlay').style.display = 'none';
      activeModalId = null;
      await refreshRecords(false);
      await renderRecords();
      showToast('Record deleted', '');
    } catch (error) {
      showToast(`Delete failed: ${error.message}`, 'error');
    }
  }

  async function saveRecordEdits() {
    if (!activeModalId) return;

    const payload = {
      status: document.getElementById('modal-status').value,
      hrNotes: document.getElementById('modal-hr-notes').value,
    };

    document.querySelectorAll('.modal-input').forEach((el) => {
      const key = decodeURIComponent(el.dataset.key);
      payload[key] = el.value;
    });

    try {
      await fetchJSON(`${API_BASE}/${activeModalId}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      await refreshRecords(false);
      await renderRecords();
      openModal(activeModalId);
      showToast('Record updated', '');
    } catch (error) {
      showToast(`Save failed: ${error.message}`, 'error');
    }
  }

  function exportAllCSV() {
    const records = getFilteredRecords();
    if (!records.length) {
      showToast('No records to export.', '');
      return;
    }

    const skip = new Set(['_id']);
    const keys = [...new Set(records.flatMap((r) => Object.keys(r).filter((k) => !skip.has(k))))];
    const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [keys.map(csvEsc).join(','), ...records.map((r) => keys.map((k) => csvEsc(r[k])).join(','))];

    const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `PACE_Records_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  }

  function downloadRecordPDF(id) {
    const link = document.createElement('a');
    link.href = `${API_BASE}/${id}/pdf`;
    link.download = `PACE_Report_${id.slice(0, 8)}.pdf`;
    link.click();
  }

  function saveWebhook() {
    const statusEl = document.getElementById('webhook-status');
    if (statusEl) {
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = 'Backend API is active. Google webhook step is optional now.';
    }
    showToast('Backend mode is active. Data is saved to server storage.', '');
  }

  function addSaveButtonIfMissing() {
    const footer = document.querySelector('.modal-footer');
    if (!footer) return;
    
    if (!document.getElementById('btn-save-record')) {
      const btn = document.createElement('button');
      btn.id = 'btn-save-record';
      btn.className = 'btn-submit';
      btn.textContent = 'Save updates';
      btn.style.padding = '9px 16px';
      btn.onclick = saveRecordEdits;
      footer.prepend(btn);
    }

    if (!document.getElementById('btn-download-pdf')) {
      const downloadBtn = document.createElement('button');
      downloadBtn.id = 'btn-download-pdf';
      downloadBtn.className = 'btn-submit';
      downloadBtn.textContent = 'Download PDF';
      downloadBtn.style.padding = '9px 16px';
      downloadBtn.style.backgroundColor = 'var(--success)';
      downloadBtn.onclick = (e) => {
        e.preventDefault();
        if (activeModalId) downloadRecordPDF(activeModalId);
      };
      footer.prepend(downloadBtn);
    }
  }

  window.switchPage = switchPage;
  window.submitForm = submitForm;
  window.resetForm = resetForm;
  window.renderRecords = renderRecords;
  window.openModal = openModal;
  window.closeModal = closeModal;
  window.deleteRecord = deleteRecord;
  window.downloadRecordPDF = downloadRecordPDF;
  window.exportAllCSV = exportAllCSV;
  window.saveWebhook = saveWebhook;
  window.updateRecordStatus = updateRecordStatus;

  window.addEventListener('DOMContentLoaded', async () => {
    addSaveButtonIfMissing();

    const today = new Date().toISOString().split('T')[0];
    document.querySelectorAll('input[name="Employee Signature Date"], input[name="Date Reported"]').forEach((el) => {
      if (!el.value) el.value = today;
    });

    const pageSub = document.querySelector('#page-records .page-sub');
    if (pageSub) {
      pageSub.textContent = 'All form submissions are stored in backend storage. HR can review, edit, and update status.';
    }

    await refreshRecords(false);
    renderRecords();
  });
})();
