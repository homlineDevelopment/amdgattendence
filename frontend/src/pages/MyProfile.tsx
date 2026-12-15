import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { clockIst, currentPosition, daysAgoLocal, errorText, Flash, hm, InfoTable, money, PhotoOf, todayLocal, type Notice } from "../ui";
import type { DayRow, Payment, SessionRow, Staff } from "../types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Lets a staff member change their own password. Their other devices are signed out. */
function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== again) {
      setNotice({ ok: false, msg: "The new passwords do not match." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api.changeMyPassword(current, next);
      setCurrent("");
      setNext("");
      setAgain("");
      setNotice({ ok: true, msg: "Password changed. You are still signed in on this device; other devices were signed out." });
    } catch (err) {
      setNotice({ ok: false, msg: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h2>Change my password</h2>
      <Flash notice={notice} />
      <form className="grid" onSubmit={submit}>
        <label>
          Current password
          <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label>
          New password (at least 8 characters)
          <input type="password" autoComplete="new-password" minLength={8} required value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <label>
          Repeat new password
          <input type="password" autoComplete="new-password" minLength={8} required value={again} onChange={(e) => setAgain(e.target.value)} />
        </label>
        <div>
          <button disabled={busy}>Change password</button>
        </div>
      </form>
    </div>
  );
}

/** "2026-12" -> "December 2026". */
function periodLabel(period: string): string {
  const [y, m] = period.split("-");
  const name = MONTHS[Number(m) - 1];
  return name && y ? `${name} ${y}` : period;
}

export function MyProfile({ staffId }: { staffId: string | null }) {
  const [staff, setStaff] = useState<Staff | null>(null);
  const [day, setDay] = useState<DayRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; msg: string } | null>(null);

  // Attendance history: every check-in and check-out in a date range (default: last 30 days).
  const [from, setFrom] = useState(daysAgoLocal(29));
  const [to, setTo] = useState(todayLocal());
  const [history, setHistory] = useState<SessionRow[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [payments, setPayments] = useState<Payment[] | null>(null);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);

  const loadDay = useCallback(
    (id: string) =>
      api
        .myDay(id)
        .then(setDay)
        .catch((e) => setError(errorText(e))),
    [],
  );

  const loadHistory = useCallback((id: string, f: string, t: string) => {
    setHistoryError(null);
    return api
      .myHistory(id, f, t)
      .then(setHistory)
      .catch((e) => setHistoryError(errorText(e)));
  }, []);

  const loadPayments = useCallback(
    (id: string) =>
      api
        .paymentsForStaff(id)
        .then(setPayments)
        .catch((e) => setPaymentsError(errorText(e))),
    [],
  );

  useEffect(() => {
    if (!staffId) return;
    let active = true;
    api
      .getStaff(staffId)
      .then((s) => {
        if (active) setStaff(s);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    void loadDay(staffId);
    void loadHistory(staffId, daysAgoLocal(29), todayLocal());
    void loadPayments(staffId);
    return () => {
      active = false;
    };
  }, [staffId, loadDay, loadHistory, loadPayments]);

  const working = !!day?.sessions.some((s) => s.open);
  const workedMinutes = (history ?? []).reduce((sum, s) => sum + (s.minutes ?? 0), 0);
  const totalPaid = (payments ?? []).reduce((sum, p) => sum + p.amount, 0);

  function showHistory(e: FormEvent) {
    e.preventDefault();
    if (staffId) void loadHistory(staffId, from, to);
  }

  async function mark(action: "login" | "logout") {
    if (!staffId) return;
    setBusy(true);
    setNotice(null);
    try {
      const pos = await currentPosition();
      const form = new FormData();
      form.append("staff_id", staffId);
      form.append("action", action);
      if (pos) {
        form.append("lat", String(pos.latitude));
        form.append("lng", String(pos.longitude));
      }
      const m = await api.markAttendance(form);
      setNotice({
        ok: true,
        msg: `${m.action === "Login" ? "Checked in" : "Checked out"} at ${m.time} (IST).${pos ? "" : " Location was not shared."}`,
      });
      await loadDay(staffId);
      await loadHistory(staffId, from, to);
    } catch (e) {
      setNotice({ ok: false, msg: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!staffId) return <Flash notice={{ ok: false, msg: "No staff record is linked to this account." }} />;
  if (error) return <Flash notice={{ ok: false, msg: error }} />;
  if (!staff) return <p className="center muted">Loading…</p>;

  return (
    <>
      <div className="card attendance-card">
        <h2>My attendance today</h2>
        <p className="muted">
          {day ? `${working ? "Working now" : day.sessions.length ? "Not working right now" : "Not checked in yet"}` : "Loading…"}
          {day && day.completed_minutes > 0 && ` · Completed work: ${hm(day.completed_minutes)}`}
        </p>
        <div className="row attendance-actions">
          <button className="check-in" disabled={busy || !day || working} onClick={() => void mark("login")}>
            Check in
          </button>
          <button className="check-out secondary" disabled={busy || !day || !working} onClick={() => void mark("logout")}>
            Check out
          </button>
        </div>
        <p className="muted">Check-out must be within 50 m of where you checked in.</p>
        {notice && <Flash notice={notice} />}
        {day && day.sessions.length > 0 && (
          <ul className="session-list">
            {day.sessions.map((s) => (
              <li key={s.id}>
                {clockIst(s.login_at)} – {s.open ? "still in" : clockIst(s.logout_at)}
                {s.minutes !== null && <span className="muted"> · {hm(s.minutes)}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card">
        <h2>My attendance history</h2>
        <form className="toolbar" onSubmit={showHistory}>
          <label>
            From
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            To
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button>Show</button>
        </form>
        {historyError && <Flash notice={{ ok: false, msg: historyError }} />}
        {!history ? (
          <p className="muted">Loading…</p>
        ) : history.length === 0 ? (
          <p className="muted">No check-ins in this period.</p>
        ) : (
          <>
            <p className="muted">
              {history.length} {history.length === 1 ? "session" : "sessions"} · total time {hm(workedMinutes)}
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Check in</th>
                    <th>Check out</th>
                    <th className="num">Time worked</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((s) => (
                    <tr key={s.id}>
                      <td>{s.date}</td>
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
            </div>
          </>
        )}
      </div>

      <div className="card">
        <h2>My payments</h2>
        {paymentsError && <Flash notice={{ ok: false, msg: paymentsError }} />}
        {!payments ? (
          <p className="muted">Loading…</p>
        ) : payments.length === 0 ? (
          <p className="muted">No payments recorded yet.</p>
        ) : (
          <>
            <p className="muted">Total received: {money(totalPaid)}</p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>For month</th>
                    <th>Paid on</th>
                    <th className="num">Amount</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td>{periodLabel(p.period)}</td>
                      <td>{p.paid_on}</td>
                      <td className="num">{money(p.amount)}</td>
                      <td>{p.note || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <ChangePassword />

      <div className="card">
        <h2>My profile</h2>
        <div className="grid">
          <div>
            <PhotoOf staff={staff} />
          </div>
          <div>
            <h3>{staff.name}</h3>
            <InfoTable staff={staff} />
          </div>
        </div>
        <div style={{ marginTop: 16 }}>
          {staff.card_id ? (
            <a className="button" href={`/api/staff/${staff.id}/card`} target="_blank" rel="noreferrer">
              Open my ID card (PDF)
            </a>
          ) : (
            <p className="muted">Your ID card has not been generated yet.</p>
          )}
        </div>
      </div>
    </>
  );
}
