import type {
  AuditRow,
  DayRow,
  DepartmentRow,
  Marked,
  Me,
  Payment,
  PayRow,
  ReportFilters,
  SalaryDetail,
  SalaryRow,
  SaveResult,
  Staff,
  StaffInput,
  SessionRow,
  Summary,
  Verified,
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** Builds a query string, leaving out empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "" || value === "All") continue;
    search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

const enc = encodeURIComponent;

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data as { error?: string }).error ?? `Request failed (${res.status}).`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parse<T>(res);
}

async function postForm<T>(url: string, form: FormData): Promise<T> {
  const res = await fetch(url, { method: "POST", credentials: "same-origin", body: form });
  return parse<T>(res);
}

export const api = {
  me: () => request<Me>("GET", "/api/me"),
  login: (email: string, password: string) => request<{ ok: boolean }>("POST", "/api/login", { email, password }),
  logout: () => request<{ ok: boolean }>("POST", "/api/logout"),

  listStaff: (filter: string, q: string) => request<Staff[]>("GET", `/api/staff${qs({ filter, q })}`),
  getStaff: (id: string) => request<Staff>("GET", `/api/staff/${enc(id)}`),
  createStaff: (f: StaffInput) => request<SaveResult>("POST", "/api/staff", f),
  updateStaff: (id: string, f: StaffInput) => request<SaveResult>("PUT", `/api/staff/${enc(id)}`, f),
  setStatus: (id: string, body: { status: string; exit_date: string; reason: string }) =>
    request<{ status: string; card_error: string | null }>("POST", `/api/staff/${enc(id)}/status`, body),
  /** "Delete record" keeps the record; it only blocks sign-in. */
  deleteStaff: (id: string) => request<void>("DELETE", `/api/staff/${enc(id)}`),
  restoreStaff: (id: string) => request<{ card_error: string | null }>("POST", `/api/staff/${enc(id)}/restore`),
  staffHistory: (id: string) => request<AuditRow[]>("GET", `/api/staff/${enc(id)}/history`),
  resetPassword: (id: string) => request<{ password: string }>("POST", `/api/staff/${enc(id)}/password/auto`),
  /** Staff change their own password. The server sends a fresh cookie for this browser. */
  changeMyPassword: (current: string, next: string) =>
    request<{ ok: boolean }>("POST", "/api/me/password", { current, new: next }),
  regenerateCard: (id: string) => request<{ card_error: string | null }>("POST", `/api/staff/${enc(id)}/card`),
  uploadPhoto: (id: string, file: File) => {
    const form = new FormData();
    form.append("photo", file);
    return postForm<{ card_error: string | null }>(`/api/staff/${enc(id)}/photo`, form);
  },
  rebuildCards: () => request<{ rebuilt: number; errors: string[] }>("POST", "/api/cards/rebuild"),
  verify: (id: string, code: string) => request<Verified>("GET", `/api/verify/${enc(id)}${qs({ t: code })}`),

  markAttendance: (form: FormData) => postForm<Marked>("/api/attendance/mark", form),
  myDay: (staffId: string) => request<DayRow>("GET", `/api/attendance/my/day${qs({ staff_id: staffId })}`),
  /** Public: check in or out by scanning an ID card's QR code. No sign-in needed. */
  scanCard: (body: { url: string; lat?: number; lng?: number }) =>
    request<Marked>("POST", "/api/attendance/scan", body),
  attendanceSummary: (params: Record<string, string | number | undefined>) =>
    request<Summary>("GET", `/api/attendance/summary${qs(params)}`),
  attendanceCsvUrl: (params: Record<string, string | number | undefined>) => `/api/attendance/export.csv${qs(params)}`,
  /** Admin: every check-in/check-out in a date range. */
  sessions: (params: Record<string, string | number | undefined>) =>
    request<SessionRow[]>("GET", `/api/attendance/sessions${qs(params)}`),
  sessionsCsvUrl: (params: Record<string, string | number | undefined>) =>
    `/api/attendance/sessions.csv${qs(params)}`,
  /** A staff member's own check-ins/check-outs in a date range (admins may name any staff member). */
  myHistory: (staffId: string, from: string, to: string) =>
    request<SessionRow[]>("GET", `/api/attendance/my/history${qs({ staff_id: staffId, from, to })}`),

  paymentReport: (period: string, f: ReportFilters) =>
    request<PayRow[]>("GET", `/api/payments/report${qs({ period, ...f })}`),
  paymentCsvUrl: (period: string, f: ReportFilters) => `/api/payments/report.csv${qs({ period, ...f })}`,
  recordPayment: (body: { staff_id: string; period: string; amount: number; paid_on: string; note: string }) =>
    request<{ ok: boolean }>("POST", "/api/payments", body),
  paymentsForStaff: (id: string) => request<Payment[]>("GET", `/api/payments/staff/${enc(id)}`),
  /** Corrects a recorded payment. A reason is required; the old values stay in the history. */
  correctPayment: (
    id: number,
    body: { amount: number; paid_on: string; note: string; reason: string },
  ) => request<{ ok: boolean }>("PUT", `/api/payments/item/${id}`, body),

  /** Admin: pay rate history and bonuses of one person. */
  salaryDetail: (id: string) => request<SalaryDetail>("GET", `/api/staff/${enc(id)}/salary`),
  /** Admin: a new pay per day from a date. Earlier days keep the old rate. */
  setSalary: (id: string, body: { effective_from: string; daily_rate: number; reason: string }) =>
    request<{ ok: boolean }>("POST", `/api/staff/${enc(id)}/salary`, body),
  addBonus: (id: string, body: { period: string; amount: number; awarded_on: string; reason: string }) =>
    request<{ ok: boolean }>("POST", `/api/staff/${enc(id)}/bonus`, body),
  /** Admin: the full Aadhaar number. Each viewing is recorded in the person's history. */
  revealAadhaar: (id: string) => request<{ aadhaar: string; formatted: string }>("GET", `/api/staff/${enc(id)}/aadhaar`),
  salaryOverview: () => request<SalaryRow[]>("GET", "/api/salary/overview"),

  departments: () => request<DepartmentRow[]>("GET", "/api/departments"),
  renameDepartment: (from: string, to: string) =>
    request<{ changed: number }>("POST", "/api/departments/rename", { from, to }),
  moveStaff: (staff_ids: string[], department: string) =>
    request<{ changed: number }>("POST", "/api/departments/move", { staff_ids, department }),
};
