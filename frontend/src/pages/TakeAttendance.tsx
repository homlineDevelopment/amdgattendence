import { useEffect, useState, type FormEvent } from "react";
import jsQR from "jsqr";
import { api } from "../api";
import { errorText, Flash, type Notice } from "../ui";
import type { Marked } from "../types";

interface Position {
  lat: number;
  lng: number;
  accuracy: number;
}

/** Reads the QR code on a photo of an ID card and returns the staff ID it links to, if any. */
async function readStaffIdFromCard(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(pixels.data, pixels.width, pixels.height);
  if (!code) return null;
  const match = code.data.match(/\/verify\/(AMDG-\d{4,})/);
  return match ? match[1] : null;
}

export function TakeAttendance() {
  const [staffId, setStaffId] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [pos, setPos] = useState<Position | null>(null);
  const [posError, setPosError] = useState<string | null>(null);
  const [result, setResult] = useState<Marked | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  // Read the current location as soon as the page opens.
  function locate() {
    setPosError(null);
    if (!navigator.geolocation) {
      setPosError("This device cannot give a location.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      (err) => setPosError(`Location not available: ${err.message}. Allow location access and try again.`),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  }

  useEffect(() => {
    locate();
  }, []);

  // Preview of the chosen photo
  useEffect(() => {
    if (!photo) {
      setPhotoUrl(null);
      return;
    }
    const url = URL.createObjectURL(photo);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  async function onPhoto(file: File | undefined) {
    setResult(null);
    setNotice(null);
    setPhoto(file ?? null);
    if (!file) return;
    setScanNote("Reading the QR code…");
    try {
      const id = await readStaffIdFromCard(file);
      if (id) {
        setStaffId(id);
        setScanNote(`QR code read: ${id}`);
      } else {
        setScanNote("No QR code found on this photo. Type the staff ID below.");
      }
    } catch {
      setScanNote("Could not read this photo. Type the staff ID below.");
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!photo || !pos) return;
    setBusy(true);
    setNotice(null);
    setResult(null);
    try {
      const form = new FormData();
      form.append("staff_id", staffId.trim().toUpperCase());
      form.append("lat", String(pos.lat));
      form.append("lng", String(pos.lng));
      form.append("photo", photo, "id-card.jpg");
      const marked = await api.markAttendance(form);
      setResult(marked);
      setPhoto(null);
      setStaffId("");
      setScanNote(null);
    } catch (err) {
      setNotice({ ok: false, msg: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  const ready = !!photo && !!pos && staffId.trim().length > 0 && !busy;

  return (
    <>
      <Flash notice={notice} />
      {result && (
        <div className="msg ok big-ok">
          {result.action} recorded for <strong>{result.name}</strong> ({result.staff_id}) on {result.date} at{" "}
          {result.time}.
        </div>
      )}
      <div className="card">
        <h2>Take attendance</h2>
        <p className="muted">
          Photograph the staff member's ID card. The QR code on the card identifies them. The first scan of the day is
          the check-in, and the second is the check-out.
        </p>

        <h4>1. Photo of the ID card</h4>
        <input
          type="file"
          accept="image/*"
          capture="environment"
          onChange={(e) => void onPhoto(e.target.files?.[0])}
        />
        {scanNote && <p className="muted">{scanNote}</p>}
        {photoUrl && <img className="scan-preview" src={photoUrl} alt="ID card preview" />}

        <h4>2. Staff ID</h4>
        <label>
          Staff ID (filled in from the QR code, or type it)
          <input
            placeholder="AMDG-0001"
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
            style={{ textTransform: "uppercase" }}
          />
        </label>

        <h4>3. Current location</h4>
        {pos ? (
          <p className="muted">
            Lat {pos.lat.toFixed(5)}, Lng {pos.lng.toFixed(5)} (accuracy about {Math.round(pos.accuracy)} m)
          </p>
        ) : (
          <p className="muted">{posError ?? "Getting location…"}</p>
        )}
        {!pos && <button className="secondary" onClick={locate}>Try location again</button>}

        <form onSubmit={submit} style={{ marginTop: 12 }}>
          <button disabled={!ready}>Mark attendance</button>
        </form>
      </div>
    </>
  );
}
