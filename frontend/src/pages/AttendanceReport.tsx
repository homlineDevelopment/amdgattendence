import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, Flash, type Notice } from "../ui";
import type { Summary } from "../types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function AttendanceReport() {
  const now = new Date();
  const [mode, setMode] = useState<"month" | "year">("month");
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [position, setPosition] = useState("All");
  const [status, setStatus] = useState("All");
  const [department, setDepartment] = useState("");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [data, setData] = useState<Summary | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const monthParam = mode === "month" ? month : undefined;
  const filters = { position, status, department, q: term };

  useEffect(() => {
    let active = true;
    setData(null);
    api
      .attendanceSummary({ year, month: monthParam, ...filters })
      .then((s) => {
        if (active) setData(s);
      })
      .catch((e) => {
        if (active) setNotice({ ok: false, msg: errorText(e) });
      });
    return () => {
      active = false;
    };
    // filters are primitives captured above; re-run when any of them change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, monthParam, position, status, department, term]);

  const csvUrl = api.attendanceCsvUrl({ year, month: monthParam, ...filters });
  const cellText = (count: number) => (data?.kind === "month" ? (count ? "✓" : "") : String(count));

  return (
    <>
      <Flash notice={notice} />
      <div className="card">
        <h2>Attendance reports</h2>
        <div className="toolbar">
          <label>
            View
            <select value={mode} onChange={(e) => setMode(e.target.value as "month" | "year")}>
              <option value="month">Monthly (day by day)</option>
              <option value="year">Yearly (month totals)</option>
            </select>
          </label>
          <label>
            Year
            <input type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
          </label>
          {mode === "month" && (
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
          {mode === "month"
            ? `${MONTHS[month - 1]} ${year}: ✓ = present that day. Total = days present.`
            : `${year}: each column shows the days present in that month.`}
        </p>
      </div>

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
    </>
  );
}
