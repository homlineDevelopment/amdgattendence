import { maskAadhaar } from "./aadhaar.js";

/** One staff member or intern (a row of the staff table). */
export interface Staff {
  id: string;
  photo_id: string; // storage key of the photo; "" = no photo
  name: string;
  address: string;
  mobile: string;
  email: string;
  join_date: string;
  position: string;
  role: string;
  department: string;
  exit_date: string;
  exit_reason: string;
  notes: string;
  status: string;
  card_id: string; // storage key of the ID card PDF; "" = no card yet
  password_hash: string; // never sent to the browser
  created_at: string;
  updated_at: string;
  dob: string;
  daily_rate: number; // pay per day present, whole units (the rate now)
  deleted_at: string; // "" = live record
  session_version: number; // bumped to sign out existing sessions
  aadhaar_enc: string; // encrypted Aadhaar number; never sent to the browser
  aadhaar_last4: string;
  aadhaar_hash: string; // keyed hash for duplicate checks; never sent to the browser
}

/** What the browser may see: no password hash, session version or Aadhaar data, only the masked Aadhaar number. */
export type PublicStaff = Omit<Staff, "password_hash" | "session_version" | "aadhaar_enc" | "aadhaar_last4" | "aadhaar_hash"> & {
  aadhaar_masked: string;
};

export function publicStaff(s: Staff): PublicStaff {
  const { password_hash: _p, session_version: _v, aadhaar_enc: _e, aadhaar_last4: last4, aadhaar_hash: _h, ...rest } = s;
  return { ...rest, aadhaar_masked: maskAadhaar(last4) };
}

/** Who a signed-in email is: an admin or a staff member, the live staff record, and the session version. */
export interface Account {
  is_admin: boolean;
  staff: Staff | null;
  version: number;
}

/** One pay-per-day rate and the day it starts to apply. */
export interface SalaryRate {
  id: number;
  staff_id: string;
  effective_from: string; // YYYY-MM-DD
  daily_rate: number;
  reason: string;
  actor: string;
  created_at: string;
}

/** One entry of the audit log, shown in a staff member's history. */
export interface AuditRow {
  at: string;
  actor: string;
  action: string;
  reason: string;
  before: string;
  after: string;
}

/** A payment made to one staff member for one month. */
export interface Payment {
  id: number;
  staff_id: string;
  period: string; // YYYY-MM
  amount: number;
  paid_on: string;
  note: string;
  created_at: string;
}

/** A bonus for one month, added to what the person is owed. */
export interface Bonus {
  id: number;
  staff_id: string;
  period: string; // YYYY-MM
  amount: number;
  awarded_on: string;
  reason: string;
  actor: string;
  created_at: string;
}
