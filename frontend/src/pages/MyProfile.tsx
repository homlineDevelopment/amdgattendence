import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, Flash, InfoTable, PhotoOf } from "../ui";
import type { Staff } from "../types";

export function MyProfile({ staffId }: { staffId: string | null }) {
  const [staff, setStaff] = useState<Staff | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    return () => {
      active = false;
    };
  }, [staffId]);

  if (!staffId) return <Flash notice={{ ok: false, msg: "No staff record is linked to this account." }} />;
  if (error) return <Flash notice={{ ok: false, msg: error }} />;
  if (!staff) return <p className="center muted">Loading…</p>;

  return (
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
  );
}
