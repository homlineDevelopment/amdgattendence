import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { errorText, Flash, money, pad2, todayLocal, type Notice } from "../ui";
import type { SalaryDetail, Staff } from "../types";

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/** Pay per day and bonuses of one person: change the rate from a date, add a bonus, see the history. Admin only. */
export function StaffSalaryPage() {
  const { id = "" } = useParams();
  const [staff, setStaff] = useState<Staff | null>(null);
  const [detail, setDetail] = useState<SalaryDetail | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const [rate, setRate] = useState("");
  const [from, setFrom] = useState(todayLocal());
  const [rateReason, setRateReason] = useState("");

  const [period, setPeriod] = useState(thisMonth());
  const [amount, setAmount] = useState("");
  const [awardedOn, setAwardedOn] = useState(todayLocal());
  const [bonusReason, setBonusReason] = useState("");

  const load = useCallback(async () => {
    const [s, d] = await Promise.all([api.getStaff(id), api.salaryDetail(id)]);
    setStaff(s);
    setDetail(d);
    setRate((r) => (r === "" ? String(d.current_rate) : r));
  }, [id]);

  useEffect(() => {
    load().catch((e) => setNotice({ ok: false, msg: errorText(e) }));
  }, [load]);

  async function run(fn: () => Promise<unknown>, okMsg: string, after: () => void) {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
      after();
      await load();
      setNotice({ ok: true, msg: okMsg });
    } catch (e) {
      setNotice({ ok: false, msg: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  function changeSalary(e: FormEvent) {
    e.preventDefault();
    void run(
      () => api.setSalary(id, { effective_from: from, daily_rate: Number(rate), reason: rateReason }),
      `Pay per day set to ${money(Number(rate))} from ${from}.`,
      () => setRateReason(""),
    );
  }

  function addBonus(e: FormEvent) {
    e.preventDefault();
    void run(
      () => api.addBonus(id, { period, amount: Number(amount), awarded_on: awardedOn, reason: bonusReason }),
      `Bonus of ${money(Number(amount))} added for ${period}.`,
      () => {
        setAmount("");
        setBonusReason("");
      },
    );
  }

  const deleted = !!staff?.deleted_at;

  return (
    <>
      <div className="card">
        <p>
          <Link to={`/staff/${id}`}>&larr; Back to {staff ? staff.name : id}</Link>
        </p>
        <h2>Salary &amp; bonus{staff ? `: ${staff.name}` : ""}</h2>
        <p className="muted">
          {staff ? `${staff.id} · ${staff.position}${staff.department ? ` · ${staff.department}` : ""}` : "Loading…"}
        </p>
        <Flash notice={notice} />
        {detail && (
          <p>
            Pay per day now: <strong>{money(detail.current_rate)}</strong>
          </p>
        )}
        {deleted && <div className="msg err">This record is deleted. Restore it before changing pay.</div>}
      </div>

      <div className="grid">
        <div className="card">
          <h3>Change salary</h3>
          <form onSubmit={changeSalary}>
            <label>
              New pay per day present
              <input type="number" min={0} required value={rate} onChange={(e) => setRate(e.target.value)} />
            </label>
            <label>
              Starts on
              <input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label>
              Reason
              <input required value={rateReason} onChange={(e) => setRateReason(e.target.value)} placeholder="e.g. Annual review" />
            </label>
            <p className="hint">Days before the start date keep the old rate, so past months do not change.</p>
            <button disabled={busy || deleted}>Save new salary</button>
          </form>
        </div>

        <div className="card">
          <h3>Add bonus</h3>
          <form onSubmit={addBonus}>
            <label>
              For month
              <input type="month" required value={period} onChange={(e) => setPeriod(e.target.value)} />
            </label>
            <label>
              Amount
              <input type="number" min={1} required value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <label>
              Given on
              <input type="date" required value={awardedOn} onChange={(e) => setAwardedOn(e.target.value)} />
            </label>
            <label>
              Reason
              <input required value={bonusReason} onChange={(e) => setBonusReason(e.target.value)} placeholder="e.g. Festival bonus" />
            </label>
            <p className="hint">Added to what this person is owed for that month in the payments report.</p>
            <button disabled={busy || deleted}>Add bonus</button>
          </form>
        </div>
      </div>

      <div className="card table-wrap">
        <h4>Salary history</h4>
        <table>
          <thead>
            <tr>
              <th>Starts on</th>
              <th className="num">Pay / day</th>
              <th>Reason</th>
              <th>Set by</th>
            </tr>
          </thead>
          <tbody>
            {detail === null && (
              <tr>
                <td colSpan={4} className="muted">
                  Loading…
                </td>
              </tr>
            )}
            {detail?.rates.map((r) => (
              <tr key={r.id}>
                <td>{r.effective_from}</td>
                <td className="num">{money(r.daily_rate)}</td>
                <td>{r.reason}</td>
                <td>{r.actor}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card table-wrap">
        <h4>Bonuses</h4>
        <table>
          <thead>
            <tr>
              <th>Month</th>
              <th className="num">Amount</th>
              <th>Given on</th>
              <th>Reason</th>
              <th>Added by</th>
            </tr>
          </thead>
          <tbody>
            {detail && detail.bonuses.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No bonuses yet.
                </td>
              </tr>
            )}
            {detail?.bonuses.map((b) => (
              <tr key={b.id}>
                <td>{b.period}</td>
                <td className="num">{money(b.amount)}</td>
                <td>{b.awarded_on}</td>
                <td>{b.reason}</td>
                <td>{b.actor}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
