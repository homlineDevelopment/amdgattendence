import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { api } from "./api";
import { currentPosition, errorText } from "./ui";

type Result = { ok: boolean; msg: string };

/** A QR-code icon with a light bar that sweeps up and down over it, like a scanner. */
function ScanIcon() {
  return (
    <svg className="scan-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3" />
      <rect x="7" y="7" width="3" height="3" />
      <rect x="14" y="7" width="3" height="3" />
      <rect x="7" y="14" width="3" height="3" />
      <path className="scan-icon-line" d="M5 12h14" />
    </svg>
  );
}

/**
 * "Scan to take attendance". Staff hold their ID card to the camera; the card's QR code is sent
 * to the server, which records a check-in or check-out. No sign-in needed. Used on the sign-in
 * page (full width) and on the attendance report (inline).
 */
export function ScanToMark({ inline = false }: { inline?: boolean }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("Point the camera at the QR code on your ID card.");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const workRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const handledRef = useRef(false);

  function stopCamera() {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }

  async function submit(url: string) {
    setBusy(true);
    setStatus("Recording…");
    try {
      const pos = await currentPosition();
      const m = await api.scanCard({ url, lat: pos?.latitude, lng: pos?.longitude });
      setResult({
        ok: true,
        msg: `${m.action === "Login" ? "Checked in" : "Checked out"}: ${m.name} (${m.staff_id}) at ${m.time} IST.`,
      });
      stopCamera();
      setOpen(false);
    } catch (e) {
      // Allow another scan after a short pause, so a bad read does not block the next try.
      setResult({ ok: false, msg: errorText(e) });
      setStatus("Scan again, or close this panel.");
      window.setTimeout(() => {
        handledRef.current = false;
      }, 3000);
    } finally {
      setBusy(false);
    }
  }

  /** Reads one camera frame and looks for a card QR code. */
  function scanFrame() {
    const video = videoRef.current;
    const canvas = workRef.current;
    if (!video || !canvas || video.readyState < 2 || !video.videoWidth || handledRef.current) return;
    const scale = Math.min(1, 720 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(pixels.data, pixels.width, pixels.height);
    if (code && code.data.includes("/verify/")) {
      handledRef.current = true;
      void submit(code.data);
    }
  }

  async function startCamera() {
    setCameraError(null);
    setResult(null);
    handledRef.current = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("This browser cannot open the camera.");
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
      timerRef.current = window.setInterval(scanFrame, 300);
    } catch (e) {
      stopCamera();
      setCameraError(`Camera not available: ${errorText(e)}. Allow camera access and try again.`);
    }
  }

  // Start the camera when the panel opens; stop it when the panel closes or the page is left.
  useEffect(() => {
    if (!open) return;
    setStatus("Point the camera at the QR code on your ID card.");
    void startCamera();
    return () => stopCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <div className={`scan-to-mark${inline ? " inline" : ""}`}>
      {!open && (
        <button type="button" className="scan-icon-button" onClick={() => setOpen(true)}>
          <ScanIcon />
          <span>Scan to take attendance</span>
        </button>
      )}
      {result && <div className={`msg ${result.ok ? "ok" : "err"}`}>{result.msg}</div>}

      {open && (
        <div className="scan-panel" role="dialog" aria-label="Scan ID card to take attendance">
          <div className="scan-qr" aria-hidden="true">
            <video ref={videoRef} playsInline muted />
            <span className="scan-line" />
          </div>
          <p className="muted">{busy ? "Recording…" : status}</p>
          {cameraError && <div className="msg err">{cameraError}</div>}
          <canvas ref={workRef} hidden />
          <button type="button" className="secondary" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
