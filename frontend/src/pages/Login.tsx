import { useState, type FormEvent } from "react";
import { api } from "../api";
import { errorText, Shell } from "../ui";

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
    </Shell>
  );
}
