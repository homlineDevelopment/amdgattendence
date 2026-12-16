import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { errorText, Flash, type Notice } from "../ui";
import type { DepartmentRow, Staff } from "../types";

/** Departments with headcounts: rename one, or move chosen people to another. Admin only. */
export function DepartmentsPage() {
  const [params] = useSearchParams();
  const [departments, setDepartments] = useState<DepartmentRow[] | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(params.get("staff") ? [params.get("staff") as string] : []));
  const [target, setTarget] = useState("");

  const load = useCallback(async () => {
    const [d, s] = await Promise.all([api.departments(), api.listStaff("All", "")]);
    setDepartments(d);
    setStaff(s);
  }, []);

  useEffect(() => {
    load().catch((e) => setNotice({ ok: false, msg: errorText(e) }));
  }, [load]);

  async function run(fn: () => Promise<{ changed: number }>, okMsg: (n: number) => string, after: () => void) {
    setBusy(true);
    setNotice(null);
    try {
      const r = await fn();
      after();
      await load();
      setNotice({ ok: true, msg: okMsg(r.changed) });
    } catch (e) {
      setNotice({ ok: false, msg: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  function rename(e: FormEvent, from: string) {
    e.preventDefault();
    void run(
      () => api.renameDepartment(from, newName),
      (n) => `Renamed to "${newName.trim()}": ${n} ${n === 1 ? "person" : "people"} updated.`,
      () => setRenaming(null),
    );
  }

  function move(e: FormEvent) {
    e.preventDefault();
    void run(
      () => api.moveStaff([...chosen], target),
      (n) => `Moved to "${target.trim()}": ${n} ${n === 1 ? "person" : "people"} updated.`,
      () => setChosen(new Set()),
    );
  }

  function toggle(id: string) {
    setChosen((c) => {
      const next = new Set(c);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const live = staff.filter((s) => !s.deleted_at);

  return (
    <>
      <div className="card">
        <h2>Departments</h2>
        <p className="muted">
          Rename a department for everyone in it, or move chosen people to another department. Each change is saved in the
          person's history and their ID card is refreshed.
        </p>
        <Flash notice={notice} />
      </div>

      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Department</th>
              <th className="num">Active</th>
              <th className="num">Total</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {departments === null && (
              <tr>
                <td colSpan={4} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {departments?.map((d) => (
              <tr key={d.name || "(none)"}>
                <td>{d.name || <span className="muted">(no department)</span>}</td>
                <td className="num">{d.active}</td>
                <td className="num">{d.total}</td>
                <td>
                  {renaming === d.name ? (
                    <form className="inline-form" onSubmit={(e) => rename(e, d.name)}>
                      <label>
                        New name
                        <input required autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} />
                      </label>
                      <button disabled={busy}>Save</button>
                      <button type="button" className="secondary" onClick={() => setRenaming(null)}>
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <button
                      className="secondary"
                      onClick={() => {
                        setRenaming(d.name);
                        setNewName(d.name);
                      }}
                    >
                      {d.name ? "Rename" : "Name it"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3>Move people to a department</h3>
        <form onSubmit={move}>
          <label>
            Move to
            <input
              required
              list="department-names"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="Pick one or type a new department"
            />
          </label>
          <datalist id="department-names">
            {departments?.filter((d) => d.name).map((d) => <option key={d.name} value={d.name} />)}
          </datalist>
          <div className="table-wrap" style={{ maxHeight: 320, overflow: "auto", margin: "8px 0 12px" }}>
            <table>
              <thead>
                <tr>
                  <th />
                  <th>ID</th>
                  <th>Name</th>
                  <th>Department now</th>
                  <th>Salary</th>
                </tr>
              </thead>
              <tbody>
                {live.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Choose ${s.name}`}
                        checked={chosen.has(s.id)}
                        onChange={() => toggle(s.id)}
                        style={{ width: "auto", margin: 0 }}
                      />
                    </td>
                    <td>{s.id}</td>
                    <td>{s.name}</td>
                    <td>{s.department}</td>
                    <td>
                      <Link to={`/staff/${s.id}/salary`}>Salary</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button disabled={busy || chosen.size === 0}>
            Move {chosen.size} {chosen.size === 1 ? "person" : "people"}
          </button>
        </form>
      </div>
    </>
  );
}
