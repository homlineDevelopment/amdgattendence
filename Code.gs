/**
 * AMDG Staff & Intern Management Portal (Google Apps Script web app)
 *
 * Access: Google Workspace (domain) sign-in only.
 * Data:   Google Sheet "AMDG Staff Database" (one row per person, rows are never deleted).
 * Files:  Google Drive folder "AMDG Staff Portal" with "Photos" and "ID Cards" subfolders.
 */

// ---- CONFIGURATION (edit before running setup) ------------------------------
const ADMIN_EMAILS = ['admin@yourdomain.org']; // Full-access admin accounts (same Workspace domain)
const ORG_NAME = 'AMDG';
const BRAND_COLOR = '#1F3A5F';                  // Placeholder navy; replace with official brand colour
// ID card size: 54 mm x 85.6 mm (portrait), converted to points (72 pt per inch)
const CARD_W = 54 / 25.4 * 72;
const CARD_H = 85.6 / 25.4 * 72;

// ---- DATA MODEL --------------------------------------------------------------
const SHEET_NAME = 'Staff';
const FIELDS = [
  { key: 'id', h: 'ID' },
  { key: 'photoId', h: 'Photo File ID' },
  { key: 'name', h: 'Full Name' },
  { key: 'address', h: 'Address' },
  { key: 'mobile', h: 'Mobile Number' },
  { key: 'email', h: 'Email' },
  { key: 'joinDate', h: 'Join Date' },
  { key: 'position', h: 'Position' },
  { key: 'role', h: 'Role' },
  { key: 'department', h: 'Department' },
  { key: 'exitDate', h: 'Exit Date' },
  { key: 'exitReason', h: 'Reason for Exit' },
  { key: 'notes', h: 'Admin Notes' },
  { key: 'status', h: 'Status' },
  { key: 'cardId', h: 'ID Card File ID' },
  { key: 'createdAt', h: 'Created At' },
  { key: 'updatedAt', h: 'Updated At' }
];
const POSITIONS = ['Staff', 'Internship'];
const STATUSES = ['Active', 'Disabled', 'Exited'];

// ---- ONE-TIME SETUP ----------------------------------------------------------
/** Run once from the Apps Script editor (select "setup", then Run). */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('SHEET_ID')) {
    Logger.log('Already set up.');
    return;
  }
  const ss = SpreadsheetApp.create('AMDG Staff Database');
  const sh = ss.getActiveSheet();
  sh.setName(SHEET_NAME);
  sh.appendRow(FIELDS.map(f => f.h));
  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, FIELDS.length).setFontWeight('bold');

  const root = DriveApp.createFolder('AMDG Staff Portal');
  const photos = root.createFolder('Photos');
  const cards = root.createFolder('ID Cards');
  DriveApp.getFileById(ss.getId()).moveTo(root);

  props.setProperties({
    SHEET_ID: ss.getId(),
    PHOTO_FOLDER: photos.getId(),
    CARD_FOLDER: cards.getId()
  });
  Logger.log('Setup complete. Database: ' + ss.getUrl());
}

// ---- WEB APP ENTRY -----------------------------------------------------------
function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('AMDG Staff Portal')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ---- INTERNAL HELPERS --------------------------------------------------------
function prop_(key) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  if (!v) throw new Error('Setup has not been run. Run setup() in the Apps Script editor first.');
  return v;
}

function sheet_() {
  return SpreadsheetApp.openById(prop_('SHEET_ID')).getSheetByName(SHEET_NAME);
}

function fmtDate_(d) {
  return d instanceof Date ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd') : String(d || '');
}

function toDate_(s) {
  return s ? new Date(s + 'T00:00:00') : '';
}

function readStaff_() {
  const sh = sheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, FIELDS.length).getValues();
  return vals.map((r, i) => {
    const o = { row: i + 2 };
    FIELDS.forEach((f, j) => {
      const v = r[j];
      o[f.key] = (f.key.endsWith('Date') || f.key.endsWith('At')) ? fmtDate_(v) : String(v);
    });
    return o;
  });
}

function findStaff_(id) {
  const s = readStaff_().find(r => r.id === id);
  if (!s) throw new Error('Staff record not found.');
  return s;
}

function nextId_(rows) {
  const max = rows.reduce((m, r) => Math.max(m, parseInt(String(r.id).replace(/\D/g, ''), 10) || 0), 0);
  return ORG_NAME + '-' + String(max + 1).padStart(4, '0');
}

function toRow_(rec) {
  return FIELDS.map(f => {
    const v = rec[f.key];
    if (v === undefined || v === null || v === '') return '';
    if (f.key === 'joinDate' || f.key === 'exitDate') return toDate_(String(v));
    if (f.key === 'createdAt' || f.key === 'updatedAt') return v instanceof Date ? v : new Date(v);
    return String(v);
  });
}

function writeStaff_(row, rec) {
  sheet_().getRange(row, 1, 1, FIELDS.length).setValues([toRow_(rec)]);
}

function trashQuietly_(fileId) {
  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) { /* already gone */ }
}

/** Identifies the signed-in Workspace user and enforces access. */
function currentUser_() {
  const email = (Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!email) throw new Error('Could not identify you. Sign in with your organisation Google account.');
  const isAdmin = ADMIN_EMAILS.map(e => e.toLowerCase()).includes(email);
  const staff = readStaff_().find(s => s.email.toLowerCase() === email) || null;
  if (!isAdmin && (!staff || staff.status !== 'Active')) {
    throw new Error('Access denied. Your account is not active. Please contact the administrator.');
  }
  return { email: email, isAdmin: isAdmin, staff: staff };
}

function requireAdmin_() {
  const u = currentUser_();
  if (!u.isAdmin) throw new Error('Admins only.');
  return u;
}

function canView_(u, id) {
  return u.isAdmin || (u.staff && u.staff.id === id);
}

// ---- API (called from the page via google.script.run) -----------------------

/** Session info for the signed-in user. */
function getSession() {
  return currentUser_();
}

/** Admin: list staff and interns. filter: All | Staff | Internship | Active | Disabled | Exited */
function listStaff(filter, query) {
  requireAdmin_();
  let rows = readStaff_();
  if (POSITIONS.includes(filter)) rows = rows.filter(r => r.position === filter);
  else if (STATUSES.includes(filter)) rows = rows.filter(r => r.status === filter);
  const q = (query || '').trim().toLowerCase();
  if (q) rows = rows.filter(r => [r.id, r.name, r.email].some(x => String(x).toLowerCase().includes(q)));
  return rows;
}

/** Admin, or the staff member themselves. */
function getStaff(id) {
  const u = currentUser_();
  if (!canView_(u, id)) throw new Error('Not allowed.');
  return findStaff_(id);
}

/** Photo as a data URL ('' if none). */
function getPhoto(id) {
  const u = currentUser_();
  if (!canView_(u, id)) throw new Error('Not allowed.');
  const s = findStaff_(id);
  if (!s.photoId) return '';
  const b = DriveApp.getFileById(s.photoId).getBlob();
  return 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes());
}

/** Admin: create (no id) or update (with id) a staff/intern record. Returns the ID. */
function saveStaff(d) {
  requireAdmin_();
  const name = (d.name || '').trim();
  const email = (d.email || '').trim().toLowerCase();
  if (!name) throw new Error('Full name is required.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.');
  if (!d.joinDate) throw new Error('Join date is required.');
  if (!POSITIONS.includes(d.position)) throw new Error('Position must be Staff or Internship.');

  const rows = readStaff_();
  if (rows.some(r => r.email.toLowerCase() === email && r.id !== d.id)) {
    throw new Error('Another record already uses this email.');
  }
  const fields = {
    name: name,
    email: email,
    address: (d.address || '').trim(),
    mobile: (d.mobile || '').trim(),
    joinDate: d.joinDate,
    position: d.position,
    role: (d.role || '').trim(),
    department: (d.department || '').trim(),
    notes: (d.notes || '').trim()
  };
  const now = new Date();

  if (d.id) {
    const cur = findStaff_(d.id);
    writeStaff_(cur.row, Object.assign({}, cur, fields, { updatedAt: now }));
    return d.id;
  }
  const id = nextId_(rows);
  const rec = Object.assign({
    id: id, status: 'Active', photoId: '', cardId: '',
    exitDate: '', exitReason: '', createdAt: now, updatedAt: now
  }, fields);
  sheet_().appendRow(toRow_(rec));
  return id;
}

/**
 * Admin: change status.
 * Active   = access on (clears exit details)
 * Disabled = access blocked, record kept
 * Exited   = access blocked, exit date required, record kept
 */
function setStatus(id, status, exitDate, reason) {
  requireAdmin_();
  if (!STATUSES.includes(status)) throw new Error('Invalid status.');
  const cur = findStaff_(id);
  const rec = Object.assign({}, cur, { status: status, updatedAt: new Date() });
  if (status === 'Exited') {
    if (!exitDate) throw new Error('Exit date is required.');
    rec.exitDate = exitDate;
    rec.exitReason = (reason || '').trim();
  }
  if (status === 'Active') {
    rec.exitDate = '';
    rec.exitReason = '';
  }
  writeStaff_(cur.row, rec);
  return true;
}

/** Admin: upload or replace a profile photo (JPG or PNG, resized on the client). */
function uploadPhoto(id, base64, mime, filename) {
  requireAdmin_();
  if (['image/jpeg', 'image/png'].indexOf(mime) === -1) throw new Error('Photo must be JPG or PNG.');
  const cur = findStaff_(id);
  const ext = mime === 'image/png' ? 'png' : 'jpg';
  const blob = Utilities.newBlob(Utilities.base64Decode(base64), mime, 'photo-' + id + '.' + ext);
  const file = DriveApp.getFolderById(prop_('PHOTO_FOLDER')).createFile(blob);
  if (cur.photoId) trashQuietly_(cur.photoId);
  writeStaff_(cur.row, Object.assign({}, cur, { photoId: file.getId(), updatedAt: new Date() }));
  return true;
}

/**
 * Admin: (re)generate the PDF ID card for an active staff member.
 * Builds a Google Doc at 54 x 85.6 mm, exports it as PDF, shares the PDF with the staff member.
 */
function makeIdCard(id) {
  requireAdmin_();
  const s = findStaff_(id);
  if (s.status !== 'Active') throw new Error('ID cards can only be generated for active staff.');

  const doc = DocumentApp.create('ID-' + s.id);
  const body = doc.getBody();
  body.setPageWidth(CARD_W);
  body.setPageHeight(CARD_H);
  body.setMarginTop(10);
  body.setMarginBottom(10);
  body.setMarginLeft(10);
  body.setMarginRight(10);
  body.clear();

  const C = DocumentApp.HorizontalAlignment.CENTER;
  body.appendParagraph(ORG_NAME).setAlignment(C).setBold(true).setFontSize(16)
    .setForegroundColor(BRAND_COLOR).setSpacingAfter(0);
  body.appendParagraph('Staff & Intern ID Card').setAlignment(C).setFontSize(7).setSpacingAfter(4);

  if (s.photoId) {
    const p = body.appendParagraph('').setAlignment(C).setSpacingAfter(2);
    p.appendInlineImage(DriveApp.getFileById(s.photoId).getBlob()).setWidth(80).setHeight(96);
  }
  body.appendParagraph(s.name).setAlignment(C).setBold(true).setFontSize(12).setSpacingAfter(0);
  body.appendParagraph(s.position + (s.role ? ' · ' + s.role : '')).setAlignment(C).setFontSize(9).setSpacingAfter(0);
  body.appendParagraph(s.department || '').setAlignment(C).setFontSize(9).setSpacingAfter(0);
  body.appendParagraph('ID: ' + s.id).setAlignment(C).setBold(true).setFontSize(9).setSpacingAfter(0);
  body.appendParagraph('Joined: ' + s.joinDate).setAlignment(C).setFontSize(8);
  doc.saveAndClose();

  const pdf = DriveApp.getFileById(doc.getId()).getAs('application/pdf').setName('AMDG-ID-' + s.id + '.pdf');
  const file = DriveApp.getFolderById(prop_('CARD_FOLDER')).createFile(pdf);
  DriveApp.getFileById(doc.getId()).setTrashed(true);
  if (s.cardId) trashQuietly_(s.cardId);
  try { file.addViewer(s.email); } catch (e) { /* staff can still be given access by admin */ }

  writeStaff_(s.row, Object.assign({}, s, { cardId: file.getId(), updatedAt: new Date() }));
  return { name: file.getName(), url: file.getDownloadUrl() };
}

/** Admin, or the staff member: link to the current ID card PDF (null if none yet). */
function getCard(id) {
  const u = currentUser_();
  if (!canView_(u, id)) throw new Error('Not allowed.');
  const s = findStaff_(id);
  if (!s.cardId) return null;
  const f = DriveApp.getFileById(s.cardId);
  return { name: f.getName(), url: f.getDownloadUrl() };
}
