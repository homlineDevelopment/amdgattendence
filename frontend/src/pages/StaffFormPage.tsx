import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { errorText, type Notice } from "../ui";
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
};

type Field = Exclude<keyof StaffInput, "daily_rate">;

export function StaffFormPage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const [form, setForm] = useState<StaffInput>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
        });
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
          <label>
            Pay per day present
            <input
              type="number"
              min={0}
              value={form.daily_rate}
              onChange={(e) => setForm((f) => ({ ...f, daily_rate: Number(e.target.value) || 0 }))}
            />
          </label>
          <label>
            {isNew ? "Sign-in password (optional)" : "Reset sign-in password (leave blank to keep)"}
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={form.password}
              onChange={text("password")}
              placeholder={isNew ? "Blank = automatic" : "Blank = keep current"}
            />
          </label>
        </div>
        {isNew && (
          <p className="hint">
            Automatic password (when left blank): last 4 digits of the mobile number, then the date of birth as
            DDMMYYYY. Example: mobile ending 3210, born 15 Mar 1990 gives <code>321015031990</code>. The
            password is shown once after saving.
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
