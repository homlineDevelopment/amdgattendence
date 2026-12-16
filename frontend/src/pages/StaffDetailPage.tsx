import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { clockIst, daysAgoLocal, errorText, Flash, hm, InfoTable, money, PhotoOf, todayLocal, useLocationState, type Notice } from "../ui";
import type { AuditRow, Payment, SessionRow, Staff } from "../types";

type ActionResult = { card_error?: string | null; ok?: boolean } | undefined;

interface Correction {
  amount: string;
  paid_on: string;
  note: string;
  reason: string;
}

const ACTION_LABELS: Record<string, string> = {
  create: "Record created",
  update: "Details changed",
  status: "Status changed",
  delete: "Record deleted",
  restore: "Record restored",
  password: "Password changed",
  payment: "Payment recorded",
  payment_correction: "Payment corrected",
  aadhaar_view: "Aadhaar number viewed",
  salary: "Salary changed",
  bonus: "Bonus added",
  department: "Department changed",
};

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
}

export function StaffDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const init = useLocationState<{ notice?: Notice; password?: string | null }>();
  const [staff, setStaff] = useState<Staff | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [history, setHistory] = useState<AuditRow[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [aadhaar, setAadhaar] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(init.notice ?? null);
  const [shownPassword, setShownPassword] = useState<string | null>(init.password ?? null);
  const [exitDate, setExitDate] = useState("");
  const [exitReason, setExitReason] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [correction, setCorrection] = useState<Correction>({ amount: "", paid_on: "", note: "", reason: "" });
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const [s, p, h, a] = await Promise.all([
      api.getStaff(id),
      api.paymentsForStaff(id),
      api.staffHistory(id),
      api.myHistory(id, daysAgoLocal(30), todayLocal()).catch(() => [] as SessionRow[]),
    ]);
    setStaff(s);
    setPayments(p);
    setHistory(h);
    setSessions([...a].sort((x, y) => y.login_at.localeCompare(x.login_at)));
  }, [id]);

  useEffect(() => {
    reload().catch((e) => setLoadError(errorText(e)));
  }, [reload]);

  /** Shows the full Aadhaar number for 30 seconds. Each viewing is recorded in the person's history. */
  async function showAadhaar() {
    setNotice(null);
    try {
      const r = await api.revealAadhaar(id);
      setAadhaar(r.formatted);
      setTimeout(() => setAadhaar(null), 30_000);
      void reload();
    } catch (e) {
      setNotice({ ok: false, msg: errorText(e) });
    }
  }

  /** Runs an action, shows the result, then reloads the record. */
  async function act(fn: () => Promise<ActionResult>, okMsg: string) {
    setBusy(true);
    setNotice(null);
    try {
      const r = await fn();
      if (r?.card_error) setNotice({ ok: false, msg: `${okMsg} But the ID card could not be built: ${r.card_error}` });
      else setNotice({ ok: true, msg: okMsg });
      await reload();
    } catch (e) {
      setNotice({ ok: false, msg: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function uploadPhoto(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const input = form.elements.namedItem("photo") as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) {
      setNotice({ ok: false, msg: "Choose a photo first." });
      return;
    }
    await act(() => api.uploadPhoto(id, file), "Photo updated.");
    form.reset();
  }

  async function recordExit(e: FormEvent) {
    e.preventDefault();
    await act(() => api.setStatus(id, { status: "Exited", exit_date: exitDate, reason: exitReason }), "Status updated: Exited.");
  }

  function startCorrection(p: Payment) {
    setEditing(p.id);
    setCorrection({ amount: String(p.amount), paid_on: p.paid_on, note: p.note, reason: "" });
  }

  async function saveCorrection(e: FormEvent, p: Payment) {
    e.preventDefault();
    await act(
      () =>
        api.correctPayment(p.id, {
          amount: Number(correction.amount),
          paid_on: correction.paid_on,
          note: correction.note,
          reason: correction.reason,
        }),
      "Payment corrected.",
    );
    setEditing(null);
  }

  /** "Delete record" is a soft delete: the record and its history are kept, and sign-in is blocked. */
  async function remove() {
    setBusy(true);
    try {
      await api.deleteStaff(id);
      navigate("/", {
        state: { notice: { ok: true, msg: `Deleted ${id}. The record is kept and can be restored from the Deleted filter.` } },
      });
    } catch (e) {
      setNotice({ ok: false, msg: errorText(e) });
      setBusy(false);
    }
  }

  if (loadError) return <Flash notice={{ ok: false, msg: loadError }} />;
  if (!staff) return <p className="center muted">Loading…</p>;

  const deleted = staff.deleted_at !== "";
  const setStatus = (status: string) => () =>
    act(() => api.setStatus(id, { status, exit_date: "", reason: "" }), `Status updated: ${status}.`);

  return (
    <>
      <Flash notice={notice} />
      {shownPassword && (
        <div className="card password-box">
          <strong>Sign-in password:</strong> <code>{shownPassword}</code>
          <p className="muted">
            Give this to {staff.name} and keep it safe. It is shown only now. The person can change it after signing in.
          </p>
          <button className="secondary" onClick={() => setShownPassword(null)}>
            Hide
          </button>
        </div>
      )}

      {deleted && (
        <div className="msg err">
          This record was deleted on {when(staff.deleted_at)}. The person cannot sign in. The record and its history are
          kept as company records. Use Restore to bring it back.
        </div>
      )}

      <div className="card">
        <p>
          <Link to="/">&larr; Back to list</Link>
        </p>
        <div className="grid">
          <div>
            <PhotoOf staff={staff} />
            <form onSubmit={uploadPhoto}>
              <label>
                Replace photo (JPG or PNG)
                <input type="file" name="photo" accept="image/jpeg,image/png" />
              </label>
              <button disabled={busy || deleted}>Upload photo</button>
            </form>
          </div>
          <div>
            <h3>
              {staff.name} <span className={`badge badge-${staff.status}`}>{deleted ? "Deleted" : staff.status}</span>
            </h3>
            <InfoTable staff={staff} />
            {staff.aadhaar_masked && (
              <p>
                {aadhaar ? (
                  <>
                    Aadhaar number: <strong>{aadhaar}</strong>{" "}
                    <button type="button" className="secondary" onClick={() => setAadhaar(null)}>
                      Hide
                    </button>
                  </>
                ) : (
                  <button type="button" className="secondary" onClick={() => void showAadhaar()}>
                    Show full Aadhaar number
                  </button>
                )}
              </p>
            )}
          </div>
        </div>

        <h4>Actions</h4>
        <div className="row">
          <Link className="button secondary" to={`/staff/${staff.id}/edit`}>
            Edit details
          </Link>
          <Link className="button secondary" to={`/staff/${staff.id}/attendance`}>
            Attendance report
          </Link>
          <Link className="button secondary" to={`/staff/${staff.id}/salary`}>
            Salary &amp; bonus
          </Link>
          <Link className="button secondary" to={`/departments?staff=${encodeURIComponent(staff.id)}`}>
            Change department
          </Link>
          <button
            disabled={busy || deleted || staff.status !== "Active"}
            onClick={() => act(() => api.regenerateCard(id), "ID card regenerated.")}
          >
            Regenerate ID card
          </button>
          {staff.card_id && (
            <a className="button secondary" href={`/api/staff/${staff.id}/card`} target="_blank" rel="noreferrer">
              Open current ID card
            </a>
          )}
          <button
            className="secondary"
            disabled={busy || deleted}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api.resetPassword(id);
                setShownPassword(r.password);
                setNotice({ ok: true, msg: "Password reset. The person's other sessions have been signed out." });
                await reload();
              } catch (e) {
                setNotice({ ok: false, msg: errorText(e) });
              } finally {
                setBusy(false);
              }
            }}
          >
            Reset password
          </button>
        </div>

        {!deleted && (
          <>
            <h4>Access</h4>
            <div className="row">
              {staff.status === "Active" ? (
                <button className="danger" disabled={busy} onClick={setStatus("Disabled")}>
                  Disable access
                </button>
              ) : (
                <button disabled={busy} onClick={setStatus("Active")}>
                  Reactivate
                </button>
              )}
            </div>
            {staff.status !== "Exited" && (
              <form className="grid" style={{ marginTop: 12 }} onSubmit={recordExit}>
                <label>
                  Exit date
                  <input type="date" required value={exitDate} onChange={(e) => setExitDate(e.target.value)} />
                </label>
                <label>
                  Reason for exit (optional)
                  <input value={exitReason} onChange={(e) => setExitReason(e.target.value)} />
                </label>
                <div>
                  <button className="danger" disabled={busy}>
                    Record exit
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>

      <div className="card table-wrap">
        <h4>Attendance (last 30 days)</h4>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Check-in (IST)</th>
              <th>Check-out (IST)</th>
              <th className="num">Time</th>
            </tr>
          </thead>
          <tbody>
            {sessions.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  No check-ins in the last 30 days.
                </td>
              </tr>
            )}
            {sessions.slice(0, 10).map((r) => (
              <tr key={r.id}>
                <td>{r.date}</td>
                <td>{clockIst(r.login_at)}</td>
                <td>{r.open ? (r.incomplete ? "Missing check-out" : "Still in") : clockIst(r.logout_at)}</td>
                <td className="num">{r.minutes === null ? "—" : hm(r.minutes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          <Link className="button secondary" to={`/staff/${staff.id}/attendance`}>
            Full attendance report &rarr;
          </Link>
        </p>
      </div>

      <div className="card table-wrap">
        <h4>Payments</h4>
        {payments.length === 0 ? (
          <p className="muted">No payments recorded yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th>Paid on</th>
                <th className="num">Amount</th>
                <th>Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <Fragment key={p.id}>
                  <tr>
                    <td>{p.period}</td>
                    <td>{p.paid_on}</td>
                    <td className="num">{money(p.amount)}</td>
                    <td>{p.note || "—"}</td>
                    <td>
                      <button className="secondary" disabled={busy} onClick={() => startCorrection(p)}>
                        Correct
                      </button>
                    </td>
                  </tr>
                  {editing === p.id && (
                    <tr>
                      <td colSpan={5}>
                        <form className="grid" onSubmit={(e) => void saveCorrection(e, p)}>
                          <label>
                            Amount
                            <input
                              type="number"
                              min={1}
                              required
                              value={correction.amount}
                              onChange={(e) => setCorrection({ ...correction, amount: e.target.value })}
                            />
                          </label>
                          <label>
                            Paid on
                            <input
                              type="date"
                              required
                              value={correction.paid_on}
                              onChange={(e) => setCorrection({ ...correction, paid_on: e.target.value })}
                            />
                          </label>
                          <label>
                            Note
                            <input value={correction.note} onChange={(e) => setCorrection({ ...correction, note: e.target.value })} />
                          </label>
                          <label>
                            Reason for the correction (required)
                            <input
                              required
                              value={correction.reason}
                              onChange={(e) => setCorrection({ ...correction, reason: e.target.value })}
                            />
                          </label>
                          <div className="row">
                            <button disabled={busy}>Save correction</button>
                            <button type="button" className="secondary" onClick={() => setEditing(null)}>
                              Cancel
                            </button>
                          </div>
                        </form>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">Record new payments on the Payments page. Corrections keep the old values in the history below.</p>
      </div>

      <div className="card table-wrap">
        <h4>History</h4>
        {history.length === 0 ? (
          <p className="muted">No changes recorded yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When (IST)</th>
                <th>Who</th>
                <th>Change</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h, i) => (
                <tr key={i}>
                  <td>{when(h.at)}</td>
                  <td>{h.actor}</td>
                  <td>{ACTION_LABELS[h.action] ?? h.action}</td>
                  <td>{h.reason || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {!deleted && (
        <div className="card">
          <h4>Delete record</h4>
          <p className="muted">
            The record, its attendance, payments, photo, ID card and history are kept as company records. The person can
            no longer sign in. An admin can restore the record later from the Deleted filter.
          </p>
          <label>
            Type <strong>{staff.id}</strong> to confirm
            <input value={confirmDelete} onChange={(e) => setConfirmDelete(e.target.value)} />
          </label>
          <button className="danger" disabled={busy || confirmDelete.trim() !== staff.id} onClick={() => void remove()}>
            Delete record
          </button>
        </div>
      )}

      {deleted && (
        <div className="card">
          <h4>Restore record</h4>
          <p className="muted">Brings the record back. The person can sign in again if their status is Active.</p>
          <button
            disabled={busy}
            onClick={() => act(() => api.restoreStaff(id), "Record restored.")}
          >
            Restore record
          </button>
        </div>
      )}
    </>
  );
}
