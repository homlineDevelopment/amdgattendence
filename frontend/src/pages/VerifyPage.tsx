import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { errorText, Shell } from "../ui";
import type { Verified } from "../types";

/** Opened by the QR code on an ID card. Shows only the basic details. */
export function VerifyPage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const code = params.get("t") ?? "";
  const [result, setResult] = useState<Verified | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .verify(id, code)
      .then((r) => {
        if (active) setResult(r);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [id, code]);

  return (
    <Shell>
      <div className="card narrow">
        <h2>ID card check</h2>
        {error && <div className="msg err">{error}</div>}
        {!error && !result && <p className="muted">Checking…</p>}
        {result && (
          <>
            <div className="msg ok">
              {result.status === "Active"
                ? "Valid: this person is currently active."
                : `Record found. Status: ${result.status}.`}
            </div>
            <table>
              <tbody>
                <tr>
                  <th>Name</th>
                  <td>{result.name}</td>
                </tr>
                <tr>
                  <th>ID</th>
                  <td>{result.id}</td>
                </tr>
                <tr>
                  <th>Position</th>
                  <td>{result.position}</td>
                </tr>
                <tr>
                  <th>Department</th>
                  <td>{result.department || "—"}</td>
                </tr>
              </tbody>
            </table>
          </>
        )}
      </div>
    </Shell>
  );
}
