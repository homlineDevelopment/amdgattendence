// Shapes of the JSON returned by the Rust API (rust/src/model.rs and rust/src/api.rs).

export interface Staff {
  id: string;
  photo_id: string;
  name: string;
  address: string;
  mobile: string;
  email: string;
  dob: string;
  join_date: string;
  position: string;
  role: string;
  department: string;
  exit_date: string;
  exit_reason: string;
  notes: string;
  status: string;
  card_id: string;
  created_at: string;
  updated_at: string;
  daily_rate: number;
  /** The Aadhaar number with all but the last 4 digits hidden ("XXXX XXXX 1234"), or "". */
  aadhaar_masked: string;
  /** "" for a live record; otherwise when it was deleted (kept as a company record). */
  deleted_at: string;
}

export interface Me {
  email: string;
  is_admin: boolean;
  staff: Staff | null;
}

export interface StaffInput {
  name: string;
  email: string;
  mobile: string;
  dob: string;
  join_date: string;
  position: string;
  role: string;
  department: string;
  address: string;
  notes: string;
  daily_rate: number;
  password: string;
  /** 12 digits, spaces allowed. Blank = none on create, keep the saved one on edit. */
  aadhaar: string;
}

export interface SaveResult {
  id: string;
  card_error: string | null;
  generated_password: string | null;
}

export interface Verified {
  id: string;
  name: string;
  position: string;
  department: string;
  status: string;
}

export interface Marked {
  action: "Login" | "Logout";
  staff_id: string;
  name: string;
  date: string;
  time: string;
}

export interface DaySession {
  id: number;
  login_at: string;
  logout_at: string;
  minutes: number | null;
  open: boolean;
}

/** One staff member's attendance for one day (Asia/Kolkata). */
export interface DayRow {
  staff_id: string;
  name: string;
  date: string;
  status: string;
  completed_minutes: number;
  break_minutes: number;
  sessions: DaySession[];
}

export interface SummaryRow {
  id: string;
  name: string;
  position: string;
  department: string;
  status: string;
  counts: number[];
  total: number;
}

export interface Summary {
  kind: "month" | "year";
  columns: string[];
  rows: SummaryRow[];
}

export interface PayRow {
  id: string;
  name: string;
  position: string;
  department: string;
  status: string;
  daily_rate: number;
  days_present: number;
  earned: number;
  bonus: number;
  paid: number;
  /** earned + bonus - paid */
  balance: number;
}

/** One check-in/check-out pair (a session). Times are UTC; show them in IST. */
export interface SessionRow {
  id: number;
  staff_id: string;
  name: string;
  department: string;
  date: string;
  login_at: string;
  logout_at: string;
  minutes: number | null;
  open: boolean;
  incomplete: boolean;
}

/** One entry of a staff member's history (audit log). */
export interface AuditRow {
  at: string;
  actor: string;
  action: string;
  reason: string;
  before: string;
  after: string;
}

export interface Payment {
  id: number;
  staff_id: string;
  period: string;
  amount: number;
  paid_on: string;
  note: string;
  created_at: string;
}

/** Filters shared by the attendance and payment reports. "All" or empty means no filter. */
export interface ReportFilters {
  position: string;
  department: string;
  status: string;
  q: string;
}

/** One pay-per-day rate and the day it starts. */
export interface SalaryRate {
  id: number;
  staff_id: string;
  effective_from: string;
  daily_rate: number;
  reason: string;
  actor: string;
  created_at: string;
}

/** A bonus for one month, added to what the person is owed. */
export interface Bonus {
  id: number;
  staff_id: string;
  period: string;
  amount: number;
  awarded_on: string;
  reason: string;
  actor: string;
  created_at: string;
}

export interface SalaryDetail {
  staff_id: string;
  current_rate: number;
  /** newest first */
  rates: SalaryRate[];
  bonuses: Bonus[];
}

export interface SalaryRow {
  id: string;
  name: string;
  position: string;
  department: string;
  status: string;
  daily_rate: number;
  /** bonuses given for the current year */
  bonus_year: number;
}

export interface DepartmentRow {
  /** "" = no department */
  name: string;
  active: number;
  total: number;
}
