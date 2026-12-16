import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { errorText, Flash, money, pad2, todayLocal, type Notice } from "../ui";
import type { PayRow } from "../types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function PaymentsPage() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [position, setPosition] = useState("All");
  const [status, setStatus] = useState("All");
  const [department, setDepartment] = useState("");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [rows, setRows] = useState<PayRow[] | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(todayLocal());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const period = `${year}-${pad2(month)}`;
  const filters = { position, status, department, q: term };

  async function load() {
    setRows(null);
    try {
      setRows(await api.paymentReport(period, filters));
    } catch (e) {
      setNotice({ ok: false, msg: errorText(e) });
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, position, status, department, term]);

  function openPayment(r: PayRow) {
    setOpenId(r.id);
    setAmount(String(Math.max(r.balance, 0)));
    setPaidOn(todayLocal());
    setNote("");
  }

  async function record(e: FormEvent, r: PayRow) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      await api.recordPayment({
        staff_id: r.id,
        period,
        amount: Number(amount),
        paid_on: paidOn,
        note,
      });
      setNotice({ ok: true, msg: `Payment of ${money(Number(amount))} recorded for ${r.name}.` });
      setOpenId(null);
      await load();
    } catch (err) {
      setNotice({ ok: false, msg: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  const totals = rows?.reduce(
    (t, r) => ({ earned: t.earned + r.earned, bonus: t.bonus + r.bonus, paid: t.paid + r.paid, balance: t.balance + r.balance }),
    { earned: 0, bonus: 0, paid: 0, balance: 0 },
  );

  return (
    <>
      <Flash notice={notice} />
      <div className="card">
        <h2>Payments</h2>
        <div className="toolbar">
          <label>
            Year
            <input type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
          </label>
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
          <a className="button" href={api.paymentCsvUrl(period, filters)}>
            Export CSV
          </a>
        </div>
        <p className="muted">
          Earned = each day present at the pay rate in force that day. Bonus = bonuses given for the month. Balance =
          earned + bonus minus payments recorded for this month.
        </p>
      </div>

      <div className="card table-wrap">
        {!rows ? (
          <p className="muted">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="muted">No staff match these filters.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Name</th>
                <th>Position</th>
                <th className="num">Rate / day</th>
                <th className="num">Days</th>
                <th className="num">Earned</th>
                <th className="num">Bonus</th>
                <th className="num">Paid</th>
                <th className="num">Balance</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.id}</td>
                  <td>{r.name}</td>
                  <td>{r.position}</td>
                  <td className="num">{money(r.daily_rate)}</td>
                  <td className="num">{r.days_present}</td>
                  <td className="num">{money(r.earned)}</td>
                  <td className="num">{money(r.bonus)}</td>
                  <td className="num">{money(r.paid)}</td>
                  <td className="num">
                    <strong>{money(r.balance)}</strong>
                  </td>
                  <td>
                    {openId === r.id ? (
                      <form className="inline-form" onSubmit={(e) => void record(e, r)}>
                        <label>
                          Amount
                          <input
                            type="number"
                            min={1}
                            required
                            value={amount}
                            onChange={(e) => setAmount(e.target.value)}
                          />
                        </label>
                        <label>
                          Paid on
                          <input type="date" required value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
                        </label>
                        <label>
                          Note
                          <input value={note} onChange={(e) => setNote(e.target.value)} />
                        </label>
                        <button disabled={busy}>Save payment</button>
                        <button type="button" className="secondary" onClick={() => setOpenId(null)}>
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <button className="secondary" onClick={() => openPayment(r)}>
                        Record payment
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {totals && (
                <tr>
                  <th colSpan={5}>Totals</th>
                  <th className="num">{money(totals.earned)}</th>
                  <th className="num">{money(totals.bonus)}</th>
                  <th className="num">{money(totals.paid)}</th>
                  <th className="num">{money(totals.balance)}</th>
                  <th />
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
