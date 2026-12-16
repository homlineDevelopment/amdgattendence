// Staff records, photos, ID cards, passwords and the audit log: the business rules.
// Port of the staff parts of rust/src/model.rs. Payments, salary and departments are in pay.ts.

import { decryptAadhaar, encryptAadhaar, hashAadhaar, maskAadhaar, requireAadhaar } from "./aadhaar.js";
import { hashPassword, randomPassword, verifyCode, verifyPassword } from "./auth.js";
import { buildCard } from "./card.js";
import type { AppContext } from "./context.js";
import {
  auditList,
  auditPut,
  findStaff,
  rateInsert,
  staffAll,
  staffGet,
  staffInsertNew,
  staffSetFile,
  staffUpdate,
  tx,
} from "./db.js";
import { bail } from "./errors.js";
import { setSalary } from "./salary.js";
import { isDate, todayIst } from "./time.js";
import type { AuditRow, Staff } from "./types.js";

export const POSITIONS = ["Staff", "Internship"];
export const STATUSES = ["Active", "Disabled", "Exited"];
const MIN_PASSWORD_LEN = 8;
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024;

const now = (): string => new Date().toISOString();

/** Form posted by the add/edit page (JSON). Every field is optional in the request. */
export interface StaffForm {
  id: string;
  name: string;
  email: string;
  mobile: string;
  dob: string;
  address: string;
  join_date: string;
  position: string;
  role: string;
  department: string;
  notes: string;
  daily_rate: number;
  password: string; // blank on create = random password; blank on edit = keep current
  aadhaar: string; // 12 digits (spaces allowed); blank = none on create, keep the saved one on edit
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const int = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0);

export function parseStaffForm(body: unknown): StaffForm {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  return {
    id: str(b.id),
    name: str(b.name),
    email: str(b.email),
    mobile: str(b.mobile),
    dob: str(b.dob),
    address: str(b.address),
    join_date: str(b.join_date),
    position: str(b.position),
    role: str(b.role),
    department: str(b.department),
    notes: str(b.notes),
    daily_rate: int(b.daily_rate),
    password: str(b.password),
    aadhaar: str(b.aadhaar),
  };
}

export interface Saved {
  id: string;
  card_error: string | null;
  generated_password: string | null;
}

export interface StatusForm {
  status: string;
  exit_date: string;
  reason: string;
}

export function parseStatusForm(body: unknown): StatusForm {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  return { status: str(b.status), exit_date: str(b.exit_date), reason: str(b.reason) };
}

/** Filters shared by the staff list and the reports. "All" or empty means no filter. */
export interface Filters {
  position: string;
  department: string;
  status: string;
  q: string;
}

export const noFilters = (): Filters => ({ position: "", department: "", status: "", q: "" });

/** True if a staff record matches the filters. */
export function matches(s: Staff, f: Filters): boolean {
  const pick = (v: string): boolean => v !== "" && v !== "All";
  if (pick(f.position) && s.position !== f.position) return false;
  if (pick(f.department) && s.department.toLowerCase() !== f.department.toLowerCase()) return false;
  if (pick(f.status) && s.status !== f.status) return false;
  const term = f.q.trim().toLowerCase();
  if (term !== "" && ![s.id, s.name, s.email].some((x) => x.toLowerCase().includes(term))) return false;
  return true;
}

/** The fields of a record that the audit log keeps. Never the password. */
export function snapshot(s: Staff): string {
  return JSON.stringify({
    name: s.name,
    email: s.email,
    mobile: s.mobile,
    dob: s.dob,
    join_date: s.join_date,
    position: s.position,
    role: s.role,
    department: s.department,
    address: s.address,
    notes: s.notes,
    daily_rate: s.daily_rate,
    status: s.status,
    exit_date: s.exit_date,
    exit_reason: s.exit_reason,
    deleted_at: s.deleted_at,
    aadhaar: maskAadhaar(s.aadhaar_last4), // never the number itself
  });
}

// ---------- ID card links ----------

export function verifyUrl(ctx: AppContext, id: string): string {
  return `${ctx.cfg.publicUrl.replace(/\/+$/, "")}/verify/${id}?t=${verifyCode(ctx.cfg.sessionSecret, id)}`;
}

/** The live staff record if the check code in a card's QR link is correct. */
export async function verifyCard(ctx: AppContext, id: string, code: string): Promise<Staff | null> {
  if (code !== verifyCode(ctx.cfg.sessionSecret, id)) return null;
  const s = await staffGet(ctx.sql, id);
  return s && s.deleted_at === "" ? s : null;
}

// ---------- staff records ----------

export const all = (ctx: AppContext): Promise<Staff[]> => staffAll(ctx.sql);

export const find = (ctx: AppContext, id: string): Promise<Staff> => findStaff(ctx.sql, id);

/** Admin list. `filter` is a position, a status, "Deleted" (deleted records only), or "All" (live records only). */
export async function list(ctx: AppContext, filter: string, q: string): Promise<Staff[]> {
  const deletedView = filter === "Deleted";
  const f = { ...noFilters(), q };
  if (POSITIONS.includes(filter)) f.position = filter;
  else if (STATUSES.includes(filter)) f.status = filter;
  return (await all(ctx)).filter((s) => (s.deleted_at !== "") === deletedView && matches(s, f));
}

/** Builds the ID card (with photo and QR code) and stores it. Only live, Active staff get cards. */
export async function issueCard(ctx: AppContext, id: string): Promise<void> {
  const s = await find(ctx, id);
  if (s.status !== "Active" || s.deleted_at !== "") return;
  const photo = s.photo_id === "" ? null : await ctx.files.get(s.photo_id);
  const pdf = await buildCard(s, photo, verifyUrl(ctx, s.id));
  const key = `cards/${s.id}-${Date.now()}.pdf`;
  await ctx.files.put(key, pdf, "application/pdf");
  await staffSetFile(ctx.sql, s.id, "card_id", key, now());
  if (s.card_id !== "") await ctx.files.remove(s.card_id).catch(() => undefined);
}

const cardError = (ctx: AppContext, id: string): Promise<string | null> =>
  issueCard(ctx, id).then(
    () => null,
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );

/** Creates or updates a record, then rebuilds its card. `actor` is who made the change (for the audit log). */
export async function save(ctx: AppContext, f: StaffForm, actor: string): Promise<Saved> {
  const name = f.name.trim();
  const email = f.email.trim().toLowerCase();
  if (name === "") bail("Full name is required.");
  const domain = email.split("@").pop() ?? "";
  if (!(email.includes("@") && domain.includes(".") && !email.includes(" "))) bail("Enter a valid email address.");
  if (!isDate(f.join_date)) bail("Join date is required.");
  if (f.dob !== "" && !isDate(f.dob)) bail("Date of birth must be a valid date.");
  if (!POSITIONS.includes(f.position)) bail("Position must be Staff or Internship.");
  if (f.daily_rate < 0) bail("Daily pay rate cannot be negative.");

  const existing = await all(ctx);
  if (existing.some((r) => r.email.toLowerCase() === email && r.id !== f.id)) bail("Another record already uses this email.");
  if (f.password !== "" && Buffer.byteLength(f.password) < MIN_PASSWORD_LEN) {
    bail(`Password must be at least ${MIN_PASSWORD_LEN} characters.`);
  }

  // An Aadhaar number is validated, checked for duplicates and encrypted; it is never kept in plain text.
  let aadhaar: { enc: string; last4: string; hash: string } | null = null;
  if (f.aadhaar.trim() !== "") {
    const digits = requireAadhaar(f.aadhaar);
    const hash = hashAadhaar(ctx.cfg.aadhaarKey, digits);
    if (existing.some((r) => r.aadhaar_hash === hash && r.id !== f.id)) bail("Another record already uses this Aadhaar number.");
    aadhaar = { enc: encryptAadhaar(ctx.cfg.aadhaarKey, digits), last4: digits.slice(-4), hash };
  }

  // New record with no password: a random one, shown to the admin once.
  let generated: string | null = null;
  let newHash: string | null = null;
  if (f.password !== "") newHash = await hashPassword(f.password);
  else if (f.id === "") {
    generated = randomPassword();
    newHash = await hashPassword(generated);
  }

  const apply = (s: Staff): void => {
    s.name = name;
    s.email = email;
    s.address = f.address.trim();
    s.mobile = f.mobile.trim();
    s.dob = f.dob;
    s.join_date = f.join_date;
    s.position = f.position;
    s.role = f.role.trim();
    s.department = f.department.trim();
    s.notes = f.notes.trim();
    if (aadhaar) {
      s.aadhaar_enc = aadhaar.enc;
      s.aadhaar_last4 = aadhaar.last4;
      s.aadhaar_hash = aadhaar.hash;
    }
  };

  let id: string;
  if (f.id !== "") {
    const cur = await find(ctx, f.id);
    if (cur.deleted_at !== "") bail("This record is deleted. Restore it before changing it.");
    const before = snapshot(cur);
    const rateBefore = cur.daily_rate;
    const emailChanged = cur.email.toLowerCase() !== email;
    apply(cur);
    if (newHash !== null) cur.password_hash = newHash;
    // A new password or a new email signs out the old cookies.
    if (newHash !== null || emailChanged) cur.session_version += 1;
    cur.updated_at = now();
    const after = snapshot(cur);
    const reason = newHash !== null ? "password set by admin" : "";
    await tx(ctx.sql, async (q) => {
      await staffUpdate(q, cur);
      await auditPut(q, actor, "update", cur.id, reason, before, after);
    });
    // A changed pay rate goes through the rate history, so it is never lost.
    if (f.daily_rate !== rateBefore) await setSalary(ctx, f.id, todayIst(), f.daily_rate, "Edited in staff form", actor);
    id = f.id;
  } else {
    const ts = now();
    const s: Staff = {
      id: "",
      photo_id: "",
      name: "",
      address: "",
      mobile: "",
      email: "",
      join_date: "",
      position: "",
      role: "",
      department: "",
      exit_date: "",
      exit_reason: "",
      notes: "",
      status: "Active",
      card_id: "",
      password_hash: newHash ?? "",
      created_at: ts,
      updated_at: ts,
      dob: "",
      daily_rate: f.daily_rate,
      deleted_at: "",
      session_version: 0,
      aadhaar_enc: "",
      aadhaar_last4: "",
      aadhaar_hash: "",
    };
    apply(s);
    id = await tx(ctx.sql, async (q) => {
      const { id: _drop, ...row } = s;
      const newId = await staffInsertNew(q, row);
      const made = await staffGet(q, newId);
      await auditPut(q, actor, "create", newId, "", "", made ? snapshot(made) : "");
      await rateInsert(q, {
        staff_id: newId,
        effective_from: s.join_date,
        daily_rate: s.daily_rate,
        reason: "Starting rate",
        actor,
        created_at: now(),
      });
      return newId;
    });
  }

  return { id, card_error: await cardError(ctx, id), generated_password: generated };
}

/** Gives an account a new random password and signs out its existing sessions. Returns the password, to show the admin once. */
export async function resetPassword(ctx: AppContext, id: string, actor: string): Promise<string> {
  const s = await find(ctx, id);
  const pw = randomPassword();
  s.password_hash = await hashPassword(pw);
  s.session_version += 1;
  s.updated_at = now();
  await tx(ctx.sql, async (q) => {
    await staffUpdate(q, s);
    await auditPut(q, actor, "password", id, "password reset by admin");
  });
  return pw;
}

/**
 * A staff member changes their own password. Their other sessions stop working. Returns the new session
 * version, so the caller can issue a fresh cookie for this browser.
 */
export async function changeOwnPassword(ctx: AppContext, staffId: string, current: string, next: string, actor: string): Promise<number> {
  const s = await find(ctx, staffId);
  if (!(await verifyPassword(current, s.password_hash))) bail("The current password is wrong.");
  if (Buffer.byteLength(next) < MIN_PASSWORD_LEN) bail(`The new password must be at least ${MIN_PASSWORD_LEN} characters.`);
  s.password_hash = await hashPassword(next);
  s.session_version += 1;
  s.updated_at = now();
  await tx(ctx.sql, async (q) => {
    await staffUpdate(q, s);
    await auditPut(q, actor, "password", staffId, "password changed by staff member");
  });
  return s.session_version;
}

/** Rebuilds the ID card of every live, Active staff member. One failure does not stop the rest. */
export async function rebuildAllCards(ctx: AppContext): Promise<{ rebuilt: number; errors: string[] }> {
  const ids = (await all(ctx)).filter((s) => s.status === "Active" && s.deleted_at === "").map((s) => s.id);
  let rebuilt = 0;
  const errors: string[] = [];
  for (const id of ids) {
    try {
      await issueCard(ctx, id);
      rebuilt++;
    } catch (e) {
      errors.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { rebuilt, errors };
}

/** Changes status. Any change signs the person out at once. Reactivating rebuilds the card. */
export async function setStatus(ctx: AppContext, id: string, f: StatusForm, actor: string): Promise<string | null> {
  if (!STATUSES.includes(f.status)) bail("Invalid status.");
  const s = await find(ctx, id);
  if (s.deleted_at !== "") bail("This record is deleted. Restore it first.");
  const before = snapshot(s);
  s.status = f.status;
  if (f.status === "Exited") {
    if (!isDate(f.exit_date)) bail("Exit date is required.");
    s.exit_date = f.exit_date;
    s.exit_reason = f.reason.trim();
  } else if (f.status === "Active") {
    s.exit_date = "";
    s.exit_reason = "";
  }
  s.session_version += 1;
  s.updated_at = now();
  const after = snapshot(s);
  await tx(ctx.sql, async (q) => {
    await staffUpdate(q, s);
    await auditPut(q, actor, "status", id, f.reason.trim(), before, after);
  });
  return f.status === "Active" ? cardError(ctx, id) : null;
}

/**
 * Deletes a staff record. Nothing is erased: the record, its attendance, payments, photo, card and history stay as
 * company records. The person can no longer sign in, and their cookies stop working. An admin can restore it.
 */
export async function deleteStaff(ctx: AppContext, id: string, actor: string): Promise<void> {
  const s = await find(ctx, id);
  if (s.deleted_at !== "") bail("This record is already deleted.");
  const before = snapshot(s);
  s.deleted_at = now();
  s.session_version += 1;
  s.updated_at = now();
  const after = snapshot(s);
  await tx(ctx.sql, async (q) => {
    await staffUpdate(q, s);
    await auditPut(q, actor, "delete", id, "", before, after);
  });
}

/** Brings a deleted record back. Its card is rebuilt if the person is Active. */
export async function restore(ctx: AppContext, id: string, actor: string): Promise<string | null> {
  const s = await find(ctx, id);
  if (s.deleted_at === "") bail("This record is not deleted.");
  const before = snapshot(s);
  s.deleted_at = "";
  s.session_version += 1;
  s.updated_at = now();
  const after = snapshot(s);
  await tx(ctx.sql, async (q) => {
    await staffUpdate(q, s);
    await auditPut(q, actor, "restore", id, "", before, after);
  });
  return cardError(ctx, id);
}

/** Stores a JPEG photo and rebuilds the card with it. */
export async function uploadPhoto(ctx: AppContext, id: string, jpeg: Uint8Array): Promise<string | null> {
  if (jpeg.length === 0 || jpeg.length > MAX_PHOTO_BYTES) bail("Photo is empty or larger than 3 MB.");
  const s = await find(ctx, id);
  const key = `photos/${s.id}-${Date.now()}.jpg`;
  await ctx.files.put(key, jpeg, "image/jpeg");
  await staffSetFile(ctx.sql, s.id, "photo_id", key, now());
  if (s.photo_id !== "") await ctx.files.remove(s.photo_id).catch(() => undefined);
  return cardError(ctx, id);
}

export async function photoBytes(ctx: AppContext, id: string): Promise<Uint8Array> {
  const s = await find(ctx, id);
  if (s.photo_id === "") bail("No photo on file.");
  return (await ctx.files.get(s.photo_id)) ?? bail("Photo file is missing.");
}

export async function cardBytes(ctx: AppContext, id: string): Promise<Uint8Array> {
  const s = await find(ctx, id);
  if (s.card_id === "") bail("No ID card yet. Ask the administrator to generate one.");
  return (await ctx.files.get(s.card_id)) ?? bail("ID card file is missing.");
}

/** The audit history of one staff member, oldest first. */
export const auditFor = (ctx: AppContext, staffId: string): Promise<AuditRow[]> => auditList(ctx.sql, staffId);

/** The full Aadhaar number, for an admin who asked to see it. Each viewing is written to the audit log. */
export async function revealAadhaar(ctx: AppContext, id: string, actor: string): Promise<string> {
  const s = await find(ctx, id);
  if (s.aadhaar_enc === "") bail("No Aadhaar number on file.");
  const digits = decryptAadhaar(ctx.cfg.aadhaarKey, s.aadhaar_enc);
  if (digits === null) bail("The saved Aadhaar number cannot be read. The encryption key (AADHAAR_KEY) has changed.");
  await auditPut(ctx.sql, actor, "aadhaar_view", id, "full number shown to an admin");
  return digits;
}
