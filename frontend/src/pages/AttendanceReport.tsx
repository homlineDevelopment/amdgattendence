import { useEffect, useState } from "react";
import { api } from "../api";
import { clockIst, errorText, Flash, hm, pad2, type Notice } from "../ui";
import { ScanToMark } from "../ScanToMark";
import type { SessionRow, Summary } from "../types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

type View = "month" | "year" | "details";

export function AttendanceReport() {
  const now = new Date();
  const [view, setView] = useState<View>("month");
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [position, setPosition] = useState("All");
  const [status, setStatus] = useState("All");
  const [department, setDepartment] = useState("");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [data, setData] = useState<Summary | null>(null);
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const monthParam = view === "year" ? undefined : month;
  const filters = { position, status, department, q: term };
  // The details view covers one calendar month: first to last day.
  const lastDay = new Date(year, month, 0).getDate();
  const from = `${year}-${pad2(month)}-01`;
  const to = `${year}-${pad2(month)}-${pad2(lastDay)}`;

  useEffect(() => {
    let active = true;
    setNotice(null);
    if (view === "details") {
      setSessions(null);
      api
        .sessions({ from, to, ...filters })
        .then((rows) => {
          if (active) setSessions(rows);
        })
        .catch((e) => {
          if (active) setNotice({ ok: false, msg: errorText(e) });
        });
    } else {
      setData(null);
      api
        .attendanceSummary({ year, month: monthParam, ...filters })
        .then((s) => {
          if (active) setData(s);
        })
        .catch((e) => {
          if (active) setNotice({ ok: false, msg: errorText(e) });
        });
    }
    return () => {
      active = false;
    };
    // filters are primitives captured above; re-run when any of them change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, year, month, position, status, department, term]);

  const csvUrl =
    view === "details"
      ? api.sessionsCsvUrl({ from, to, ...filters })
      : api.attendanceCsvUrl({ year, month: monthParam, ...filters });
  const cellText = (count: number) => (data?.kind === "month" ? (count ? "✓" : "") : String(count));
  const totalMinutes = (sessions ?? []).reduce((sum, s) => sum + (s.minutes ?? 0), 0);

  return (
    <>
      <Flash notice={notice} />
      <div className="card">
        <h2>Attendance reports</h2>
        <div className="scan-bar">
          <ScanToMark inline />
        </div>
        <div className="toolbar">
          <label>
            View
            <select value={view} onChange={(e) => setView(e.target.value as View)}>
              <option value="month">Monthly (day by day)</option>
              <option value="year">Yearly (month totals)</option>
              <option value="details">Check-in / check-out details</option>
            </select>
          </label>
          <label>
            Year
            <input type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
          </label>
          {view !== "year" && (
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
          )}
          <label>
            Position
            <select value={position} onChange={(e) => setPosition(e.target.value)}>
              <option value="All">All</option>
              <option value="Staff">Staff</option>
              <option value="Internship">Interns</option>
            </select>
          </label>
          <label>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="All">All</option>
              <option value="Active">Active</option>
              <option value="Disabled">Disabled</option>
              <option value="Exited">Exited</option>
            </select>
          </label>
          <label>
            Department
            <input value={department} onChange={(e) => setDepartment(e.target.value)} />
          </label>
          <form
            className="toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              setTerm(q.trim());
            }}
          >
            <label>
              Search
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, email or ID" />
            </label>
          </form>
          <a className="button" href={csvUrl}>
            Export CSV
          </a>
        </div>
        <p className="muted">
          {view === "month" && `${MONTHS[month - 1]} ${year}: ✓ = present that day. Total = days present.`}
          {view === "year" && `${year}: each column shows the days present in that month.`}
          {view === "details" &&
            `${MONTHS[month - 1]} ${year}: one line per check-in and check-out. "Still in" = not checked out yet. "No check-out" = the day ended without a check-out.`}
        </p>
      </div>

      {view === "details" ? (
        <div className="card table-wrap">
          {!sessions ? (
            <p className="muted">Loading…</p>
          ) : sessions.length === 0 ? (
            <p className="muted">No check-ins match these filters.</p>
          ) : (
            <>
              <p className="muted">
                {sessions.length} {sessions.length === 1 ? "session" : "sessions"} · total time {hm(totalMinutes)}
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>ID</th>
                    <th>Name</th>
                    <th>Department</th>
                    <th>Check in</th>
                    <th>Check out</th>
                    <th className="num">Time worked</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id}>
                      <td>{s.date}</td>
                      <td>{s.staff_id}</td>
                      <td>{s.name}</td>
                      <td>{s.department}</td>
                      <td>{clockIst(s.login_at)}</td>
                      <td>{s.open ? "—" : clockIst(s.logout_at)}</td>
                      <td className="num">{s.minutes !== null ? hm(s.minutes) : "—"}</td>
                      <td>
                        {s.open && <span className="tag">Still in</span>}
                        {s.incomplete && <span className="tag warn">No check-out</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      ) : (
        <div className="card table-wrap">
          {!data ? (
            <p className="muted">Loading…</p>
          ) : data.rows.length === 0 ? (
            <p className="muted">No staff match these filters.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Name</th>
                  <th>Position</th>
                  {data.columns.map((c) => (
                    <th key={c} className="num">
                      {c}
                    </th>
                  ))}
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.id}</td>
                    <td>{r.name}</td>
                    <td>{r.position}</td>
                    {r.counts.map((c, i) => (
                      <td key={i} className="cell">
                        {cellText(c)}
                      </td>
                    ))}
                    <td className="num">
                      <strong>{r.total}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </>
  );
}
