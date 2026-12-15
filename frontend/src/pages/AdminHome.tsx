import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { errorText, Flash, useLocationState, type Notice } from "../ui";
import type { Staff } from "../types";

const FILTERS: [string, string][] = [
  ["All", "All"],
  ["Staff", "Staff"],
  ["Internship", "Interns"],
  ["Active", "Active"],
  ["Disabled", "Disabled"],
  ["Exited", "Exited"],
  ["Deleted", "Deleted records"],
];

export function AdminHome() {
  const init = useLocationState<{ notice?: Notice }>();
  const [notice, setNotice] = useState<Notice | null>(init.notice ?? null);
  const [filter, setFilter] = useState("All");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [rows, setRows] = useState<Staff[] | null>(null);
  const [rebuilding, setRebuilding] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    api
      .listStaff(filter, term)
      .then((r) => {
        if (active) setRows(r);
      })
      .catch((e) => {
        if (active) setNotice({ ok: false, msg: errorText(e) });
      });
    return () => {
      active = false;
    };
  }, [filter, term]);

  function search(e: FormEvent) {
    e.preventDefault();
    setTerm(q.trim());
  }

  return (
    <>
      <Flash notice={notice} />
      <div className="card">
        <form className="grid" onSubmit={search}>
          <input placeholder="Search name, email or ID" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            {FILTERS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </form>
        <div className="row" style={{ marginTop: 8 }}>
          <Link className="button" to="/staff/new">
            + New staff / intern
          </Link>
          <button
            className="secondary"
            disabled={rebuilding}
            onClick={async () => {
              setRebuilding(true);
              setNotice(null);
              try {
                const r = await api.rebuildCards();
                const msg = `Rebuilt ${r.rebuilt} ID card(s).`;
                setNotice(
                  r.errors.length
                    ? { ok: false, msg: `${msg} Errors: ${r.errors.join("; ")}` }
                    : { ok: true, msg },
                );
              } catch (e) {
                setNotice({ ok: false, msg: errorText(e) });
              } finally {
                setRebuilding(false);
              }
            }}
          >
            Rebuild all ID cards
          </button>
        </div>
      </div>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Name</th>
              <th>Email</th>
              <th>Position</th>
              <th>Department</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows === null && (
              <tr>
                <td colSpan={6} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {rows !== null && rows.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No records
                </td>
              </tr>
            )}
            {rows?.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => navigate(`/staff/${r.id}`)}>
                <td>{r.id}</td>
                <td>{r.name}</td>
                <td>{r.email}</td>
                <td>{r.position}</td>
                <td>{r.department}</td>
                <td>
                  <span className={`badge badge-${r.status}`}>{r.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
