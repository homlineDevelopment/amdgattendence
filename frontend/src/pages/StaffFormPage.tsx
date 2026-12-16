import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { errorText, money, type Notice } from "../ui";
import type { StaffInput } from "../types";

const EMPTY: StaffInput = {
  name: "",
  email: "",
  mobile: "",
  dob: "",
  join_date: "",
  position: "Staff",
  role: "",
  department: "",
  address: "",
  notes: "",
  daily_rate: 0,
  password: "",
  aadhaar: "",
};

type Field = Exclude<keyof StaffInput, "daily_rate">;

export function StaffFormPage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const [form, setForm] = useState<StaffInput>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedAadhaar, setSavedAadhaar] = useState("");

  useEffect(() => {
    if (!id) return;
    let active = true;
    api
      .getStaff(id)
      .then((s) => {
        if (!active) return;
        setForm({
          name: s.name,
          email: s.email,
          mobile: s.mobile,
          dob: s.dob,
          join_date: s.join_date,
          position: s.position,
          role: s.role,
          department: s.department,
          address: s.address,
          notes: s.notes,
          daily_rate: s.daily_rate,
          password: "",
          aadhaar: "",
        });
        setSavedAadhaar(s.aadhaar_masked ?? "");
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [id]);

  const text = (key: Field) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = isNew ? await api.createStaff(form) : await api.updateStaff(id ?? "", form);
      const notice: Notice = res.card_error
        ? { ok: false, msg: `Saved as ${res.id}, but the ID card could not be built: ${res.card_error}` }
        : { ok: true, msg: isNew ? `Saved as ${res.id}. ID card created.` : "Saved." };
      navigate(`/staff/${res.id}`, { state: { notice, password: res.generated_password } });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const back = isNew ? "/" : `/staff/${id}`;
  return (
    <div className="card">
      <h2>{isNew ? "New staff / intern" : `Edit ${id}`}</h2>
      {error && <div className="msg err">{error}</div>}
      <form onSubmit={submit}>
        <div className="grid">
          <label>
            Full name
            <input required value={form.name} onChange={text("name")} />
          </label>
          <label>
            Login email (Google Workspace)
            <input type="email" required value={form.email} onChange={text("email")} />
          </label>
          <label>
            Mobile number
            <input value={form.mobile} onChange={text("mobile")} />
          </label>
          <label>
            Date of birth
            <input type="date" value={form.dob} onChange={text("dob")} />
          </label>
          <label>
            Join date
            <input type="date" required value={form.join_date} onChange={text("join_date")} />
          </label>
          <label>
            Position
            <select value={form.position} onChange={text("position")}>
              <option value="Staff">Staff</option>
              <option value="Internship">Internship</option>
            </select>
          </label>
          <label>
            Role / designation
            <input value={form.role} onChange={text("role")} />
          </label>
          <label>
            Department
            <input value={form.department} onChange={text("department")} />
          </label>
          {isNew ? (
            <label>
              Pay per day present (starting rate)
              <input
                type="number"
                min={0}
                value={form.daily_rate}
                onChange={(e) => setForm((f) => ({ ...f, daily_rate: Number(e.target.value) || 0 }))}
              />
            </label>
          ) : (
            <div>
              <label>Pay per day present</label>
              <p style={{ margin: "8px 0 4px" }}>
                <strong>{money(form.daily_rate)}</strong>
              </p>
              <p className="hint">
                To change pay or add a bonus, use <Link to={`/staff/${id}/salary`}>Salary &amp; bonus</Link>. It keeps the
                history and does not change past months.
              </p>
            </div>
          )}
          <label>
            {isNew ? "Sign-in password (optional)" : "Reset sign-in password (leave blank to keep)"}
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={form.password}
              onChange={text("password")}
              placeholder={isNew ? "Blank = random password" : "Blank = keep current"}
            />
          </label>
          <label>
            Aadhaar number
            <input
              inputMode="numeric"
              autoComplete="off"
              maxLength={14}
              value={form.aadhaar}
              onChange={text("aadhaar")}
              placeholder={savedAadhaar ? `Saved (${savedAadhaar}). Leave blank to keep` : "12 digits (optional)"}
            />
          </label>
        </div>
        {isNew && (
          <p className="hint">
            If the password is left blank, a random password is created. It is shown once after saving, so write it
            down or give it to the person straight away.
          </p>
        )}
        <label>
          Full residential address
          <textarea rows={2} value={form.address} onChange={text("address")} />
        </label>
        <label>
          Admin notes
          <textarea rows={2} value={form.notes} onChange={text("notes")} />
        </label>
        <div className="row">
          <button disabled={busy}>Save</button>
          <Link className="button secondary" to={back}>
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
