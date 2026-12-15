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
  action: "Check-in" | "Check-out";
  staff_id: string;
  name: string;
  date: string;
  time: string;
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
  paid: number;
  balance: number;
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
