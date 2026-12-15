import { useEffect, useRef, useState, type FormEvent } from "react";
import jsQR from "jsqr";
import { api } from "../api";
import { errorText, Flash, type Notice } from "../ui";
import type { Marked } from "../types";

interface Position {
  lat: number;
  lng: number;
  accuracy: number;
}

/** Pulls the staff ID out of a card's QR link (the link opens /verify/AMDG-0001?t=...). */
function idFromQr(data: string): string | null {
  const match = data.match(/\/verify\/(AMDG-\d{4,})/);
  return match ? match[1] : null;
}

/** Reads the QR code on a photo file (used by the "choose a photo" fallback). */
async function readStaffIdFromFile(file: File): Promise<string | null> {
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
  return code ? idFromQr(code.data) : null;
}

export function TakeAttendance() {
  const [staffId, setStaffId] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [pos, setPos] = useState<Position | null>(null);
  const [posError, setPosError] = useState<string | null>(null);
  const [result, setResult] = useState<Marked | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  // Live camera: the video shows the stream, a work canvas reads frames for the QR code.
  const videoRef = useRef<HTMLVideoElement>(null);
  const workRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);

  function stopCamera() {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
  }

  /** Reads one frame from the live video and looks for a card QR code. */
  function scanFrame() {
    const video = videoRef.current;
    const canvas = workRef.current;
    if (!video || !canvas || video.readyState < 2 || !video.videoWidth) return;
    const scale = Math.min(1, 720 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(pixels.data, pixels.width, pixels.height);
    const id = code ? idFromQr(code.data) : null;
    if (id) {
      setStaffId(id);
      setScanNote(`QR code read: ${id}. Capture the card photo when it is in frame.`);
    }
  }

  async function startCamera() {
    setCameraError(null);
    setNotice(null);
    setResult(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("This browser cannot open the camera. Choose a photo instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play();
      setCameraOn(true);
      setScanNote("Point the camera at the card's QR code.");
      timerRef.current = window.setInterval(scanFrame, 300);
    } catch (e) {
      stopCamera();
      setCameraError(`Camera not available: ${errorText(e)}. Allow camera access, or choose a photo instead.`);
    }
  }

  /** Takes a still from the live video as the card photo, then turns the camera off. */
  async function capturePhoto() {
    const video = videoRef.current;
    const canvas = workRef.current;
    if (!video || !canvas || !video.videoWidth) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob) {
      setNotice({ ok: false, msg: "Could not capture the photo. Try again." });
      return;
    }
    setPhoto(new File([blob], "id-card.jpg", { type: "image/jpeg" }));
    stopCamera();
  }

  // Stop the camera when the page is left.
  useEffect(() => stopCamera, []);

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

  // Preview of the captured or chosen photo
  useEffect(() => {
    if (!photo) {
      setPhotoUrl(null);
      return;
    }
    const url = URL.createObjectURL(photo);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  async function onFile(file: File | undefined) {
    setResult(null);
    setNotice(null);
    setPhoto(file ?? null);
    if (!file) return;
    setScanNote("Reading the QR code…");
    try {
      const id = await readStaffIdFromFile(file);
      setScanNote(id ? `QR code read: ${id}` : "No QR code found on this photo. Type the staff ID below.");
      if (id) setStaffId(id);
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
          Hold the staff member's ID card to the camera. The QR code identifies them. Capture the photo, then mark
          attendance. The first scan of the day is the check-in, and the second is the check-out.
        </p>

        <h4>1. Live camera</h4>
        <div className="camera-box">
          <video ref={videoRef} hidden={!cameraOn} playsInline muted />
          {cameraOn ? (
            <div className="row">
              <button onClick={() => void capturePhoto()}>Capture photo</button>
              <button className="secondary" onClick={stopCamera}>
                Close camera
              </button>
            </div>
          ) : (
            !photo && (
              <button onClick={() => void startCamera()}>Open camera</button>
            )
          )}
        </div>
        {cameraError && <div className="msg err">{cameraError}</div>}
        <canvas ref={workRef} hidden />

        {!cameraOn && !photo && (
          <p className="muted">
            Or <label style={{ display: "inline" }}>choose a photo from this device
              <input
                type="file"
                accept="image/*"
                capture="environment"
                style={{ display: "none" }}
                onChange={(e) => void onFile(e.target.files?.[0])}
              />
            </label>
          </p>
        )}

        {scanNote && <p className="muted">{scanNote}</p>}
        {photoUrl && (
          <div>
            <img className="scan-preview" src={photoUrl} alt="ID card preview" />
            <div className="row" style={{ marginTop: 8 }}>
              <button className="secondary" onClick={() => { setPhoto(null); void startCamera(); }}>
                Retake photo
              </button>
            </div>
          </div>
        )}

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
        {!pos && (
          <button className="secondary" onClick={locate}>
            Try location again
          </button>
        )}

        <form onSubmit={submit} style={{ marginTop: 12 }}>
          <button disabled={!ready}>Mark attendance</button>
        </form>
      </div>
    </>
  );
}
