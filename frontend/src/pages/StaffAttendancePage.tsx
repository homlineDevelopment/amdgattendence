import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { clockIst, errorText, Flash, hm, pad2, type Notice } from "../ui";
import type { SessionRow, Staff } from "../types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** One staff member's check-ins and check-outs for a month, with totals. Admin only. */
export function StaffAttendancePage() {
  const { id = "" } = useParams();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [staff, setStaff] = useState<Staff | null>(null);
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const lastDay = new Date(year, month, 0).getDate();
  const from = `${year}-${pad2(month)}-01`;
  const to = `${year}-${pad2(month)}-${pad2(lastDay)}`;

  useEffect(() => {
    api.getStaff(id).then(setStaff).catch((e) => setNotice({ ok: false, msg: errorText(e) }));
  }, [id]);

  useEffect(() => {
    let active = true;
    setRows(null);
    setNotice(null);
    api
      .sessions({ from, to, staff_id: id })
      .then((r) => {
        if (active) setRows(r);
      })
      .catch((e) => {
        if (active) setNotice({ ok: false, msg: errorText(e) });
      });
    return () => {
      active = false;
    };
  }, [id, from, to]);

  const totals = useMemo(() => {
    const list = rows ?? [];
    const days = new Set(list.map((r) => r.date)).size;
    const minutes = list.reduce((t, r) => t + (r.minutes ?? 0), 0);
    return { days, minutes, average: days ? Math.round(minutes / days) : 0, missing: list.filter((r) => r.incomplete).length };
  }, [rows]);

  const years = [now.getFullYear(), now.getFullYear() - 1, now.getFullYear() - 2];

  return (
    <>
      <div className="card">
        <p>
          <Link to={`/staff/${id}`}>&larr; Back to {staff ? staff.name : id}</Link>
        </p>
        <h2>Attendance report{staff ? `: ${staff.name}` : ""}</h2>
        <p className="muted">
          {staff ? `${staff.id} · ${staff.position}${staff.department ? ` · ${staff.department}` : ""}` : "Loading…"}
        </p>
        <Flash notice={notice} />
        <div className="row">
          <label>
            Month
            <select value={month} onChange={(e) => setMonth(Number(e.target.value))}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label>
            Year
            <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <a className="button secondary" href={api.sessionsCsvUrl({ from, to, staff_id: id })}>
            Export CSV
          </a>
        </div>
        <div className="row">
          <span className="badge badge-Active">Days present: {totals.days}</span>
          <span className="badge">Total time: {hm(totals.minutes)}</span>
          <span className="badge">Average per day: {hm(totals.average)}</span>
          {totals.missing > 0 && <span className="badge badge-Disabled">Missing check-out: {totals.missing}</span>}
        </div>
      </div>

      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Check-in (IST)</th>
              <th>Check-out (IST)</th>
              <th className="num">Time</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {rows === null && (
              <tr>
                <td colSpan={5} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {rows !== null && rows.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No check-ins in {MONTHS[month - 1]} {year}.
                </td>
              </tr>
            )}
            {rows?.map((r) => (
              <tr key={r.id}>
                <td>{r.date}</td>
                <td>{clockIst(r.login_at)}</td>
                <td>{r.open ? "—" : clockIst(r.logout_at)}</td>
                <td className="num">{r.minutes === null ? "—" : hm(r.minutes)}</td>
                <td>{r.incomplete ? "Missing check-out" : r.open ? "Still in" : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
