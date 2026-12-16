import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { Staff } from "./types";

export interface Notice {
  ok: boolean;
  msg: string;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong.";
}

/** Today's date in the browser's local time (YYYY-MM-DD). */
export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function money(n: number): string {
  return n.toLocaleString("en-IN");
}

/** Minutes as "2h 05m". */
export function hm(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${pad2(m)}m`;
}

/** A UTC timestamp shown as the clock time in India (IST). */
export function clockIst(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
}

/** The date `days` days before today, in the browser's local time (YYYY-MM-DD). */
export function daysAgoLocal(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Reads the state passed by navigate(...) once, then clears it so it does not persist on reload. */
export function useLocationState<T extends object>(): T {
  const location = useLocation();
  const navigate = useNavigate();
  const [initial] = useState<T>(() => (location.state as T | null) ?? ({} as T));
  useEffect(() => {
    if (location.state) navigate(location.pathname + location.search, { replace: true, state: null });
    // runs once per navigation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  return initial;
}

/** Best-effort location. Resolves undefined if the browser denies it or takes too long. */
export function currentPosition(): Promise<GeolocationCoordinates | undefined> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(undefined);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(p.coords),
      () => resolve(undefined),
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 60_000 },
    );
  });
}

export function Shell({
  email,
  admin,
  onSignOut,
  children,
}: {
  email?: string;
  admin?: boolean;
  onSignOut?: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <header className="top">
        <Link to="/" className="brand">
          <img className="brand-logo" src="/amdg-logo.png" alt="AMDG Group" />
          <span className="brand-name">
            Staff &amp; Intern Portal
          </span>
        </Link>
        {admin && (
          <nav className="nav">
            <Link to="/">Staff</Link>
            <Link to="/attendance">Take attendance</Link>
            <Link to="/reports/attendance">Attendance reports</Link>
            <Link to="/payments">Payments</Link>
            <Link to="/salary">Salary &amp; bonus</Link>
            <Link to="/departments">Departments</Link>
          </nav>
        )}
        {email && (
          <div className="row">
            <span className="who">{email}</span>
            <button className="secondary" onClick={onSignOut}>
              Sign out
            </button>
          </div>
        )}
      </header>
      <main>{children}</main>
    </>
  );
}

export function Flash({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return <div className={`msg ${notice.ok ? "ok" : "err"}`}>{notice.msg}</div>;
}

export function InfoTable({ staff }: { staff: Staff }) {
  const rows: [string, string][] = [
    ["ID", staff.id],
    ["Position", staff.position],
    ["Role", staff.role],
    ["Department", staff.department],
    ["Email", staff.email],
    ["Mobile", staff.mobile],
    ["Address", staff.address],
    ["Date of birth", staff.dob],
    ["Aadhaar", staff.aadhaar_masked ?? ""],
    ["Joined", staff.join_date],
    ["Status", staff.status],
    ["Daily pay rate", staff.daily_rate ? money(staff.daily_rate) : ""],
    ["Exit date", staff.exit_date],
    ["Exit reason", staff.exit_reason],
    ["Admin notes", staff.notes],
  ];
  return (
    <table>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <th className="label">{k}</th>
            <td>{v || "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PhotoOf({ staff }: { staff: Staff }) {
  if (!staff.photo_id) return <div className="photo placeholder">No photo</div>;
  return (
    <img
      className="photo"
      alt=""
      src={`/api/staff/${encodeURIComponent(staff.id)}/photo?v=${encodeURIComponent(staff.updated_at)}`}
    />
  );
}
