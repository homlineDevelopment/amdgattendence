import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { errorText, Flash, money, type Notice } from "../ui";
import type { SalaryRow } from "../types";

/** Everyone's pay per day and this year's bonuses, with a link to change them. Admin only. */
export function SalaryOverviewPage() {
  const [rows, setRows] = useState<SalaryRow[] | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [department, setDepartment] = useState("All");
  const [term, setTerm] = useState("");
  const year = new Date().getFullYear();

  useEffect(() => {
    api.salaryOverview().then(setRows).catch((e) => setNotice({ ok: false, msg: errorText(e) }));
  }, []);

  const departments = useMemo(
    () => Array.from(new Set((rows ?? []).map((r) => r.department).filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [rows],
  );
  const shown = (rows ?? []).filter(
    (r) =>
      (department === "All" || r.department === department) &&
      (!term.trim() || `${r.id} ${r.name}`.toLowerCase().includes(term.trim().toLowerCase())),
  );

  return (
    <>
      <div className="card">
        <h2>Salary &amp; bonus</h2>
        <p className="muted">
          Pay is per day present. A new rate starts on the date you choose and past months keep their old rate. Bonuses are
          added to what a person is owed in the month you pick.
        </p>
        <Flash notice={notice} />
        <div className="row">
          <label>
            Department
            <select value={department} onChange={(e) => setDepartment(e.target.value)}>
              <option value="All">All</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label>
            Search
            <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Name or ID" />
          </label>
        </div>
      </div>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Name</th>
              <th>Department</th>
              <th>Position</th>
              <th>Status</th>
              <th className="num">Pay / day</th>
              <th className="num">Bonus {year}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows === null && (
              <tr>
                <td colSpan={8} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {rows !== null && shown.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  No records
                </td>
              </tr>
            )}
            {shown.map((r) => (
              <tr key={r.id}>
                <td>{r.id}</td>
                <td>{r.name}</td>
                <td>{r.department}</td>
                <td>{r.position}</td>
                <td>
                  <span className={`badge badge-${r.status}`}>{r.status}</span>
                </td>
                <td className="num">{money(r.daily_rate)}</td>
                <td className="num">{money(r.bonus_year)}</td>
                <td>
                  <Link className="button secondary" to={`/staff/${r.id}/salary`}>
                    Change
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
