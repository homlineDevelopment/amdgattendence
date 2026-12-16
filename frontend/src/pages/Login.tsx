import { useState, type FormEvent } from "react";
import { api } from "../api";
import { errorText, Shell } from "../ui";
import { ScanToMark } from "../ScanToMark";

export function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(email, password);
      onSignedIn();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Shell>
      <div className="card narrow">
        <img className="login-logo" src="/amdg-logo.png" alt="AMDG Group" />
        <h2>Sign in</h2>
        {error && <div className="msg err">{error}</div>}
        <form onSubmit={submit}>
          <label>
            Email
            <input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Password
            <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <button disabled={busy}>Sign in</button>
        </form>
      </div>
      <div className="card narrow">
        <h3>Mark attendance</h3>
        <p className="muted">No sign-in needed. Scan the QR code on your ID card to check in or out. Check-out must be within 50 m of where you checked in.</p>
        <ScanToMark />
      </div>
    </Shell>
  );
}
