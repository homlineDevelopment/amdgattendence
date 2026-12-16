import { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { api, ApiError } from "./api";
import { errorText, Shell } from "./ui";
import type { Me } from "./types";
import { Login } from "./pages/Login";
import { AdminHome } from "./pages/AdminHome";
import { StaffFormPage } from "./pages/StaffFormPage";
import { StaffDetailPage } from "./pages/StaffDetailPage";
import { MyProfile } from "./pages/MyProfile";
import { VerifyPage } from "./pages/VerifyPage";
import { TakeAttendance } from "./pages/TakeAttendance";
import { AttendanceReport } from "./pages/AttendanceReport";
import { PaymentsPage } from "./pages/PaymentsPage";
import { StaffAttendancePage } from "./pages/StaffAttendancePage";
import { StaffSalaryPage } from "./pages/StaffSalaryPage";
import { SalaryOverviewPage } from "./pages/SalaryOverviewPage";
import { DepartmentsPage } from "./pages/DepartmentsPage";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Public: the page the ID card's QR code opens */}
        <Route path="/verify/:id" element={<VerifyPage />} />
        <Route path="*" element={<Portal />} />
      </Routes>
    </BrowserRouter>
  );
}

type Session =
  | { state: "loading" }
  | { state: "signed-out" }
  | { state: "blocked"; message: string }
  | { state: "ready"; me: Me };

function Portal() {
  const [session, setSession] = useState<Session>({ state: "loading" });

  const load = useCallback(async () => {
    try {
      setSession({ state: "ready", me: await api.me() });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setSession({ state: "signed-out" });
      else setSession({ state: "blocked", message: errorText(e) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const signOut = async () => {
    await api.logout();
    await load();
  };

  if (session.state === "loading") {
    return (
      <Shell>
        <p className="center muted">Loading…</p>
      </Shell>
    );
  }
  if (session.state === "signed-out") {
    return <Login onSignedIn={() => void load()} />;
  }
  if (session.state === "blocked") {
    return (
      <Shell>
        <div className="card narrow">
          <div className="msg err">{session.message}</div>
          <button onClick={() => void signOut()}>Sign out</button>
        </div>
      </Shell>
    );
  }

  const { me } = session;
  if (!me.is_admin) {
    return (
      <Shell email={me.email} onSignOut={() => void signOut()}>
        <MyProfile staffId={me.staff?.id ?? null} />
      </Shell>
    );
  }
  return (
    <Shell admin email={me.email} onSignOut={() => void signOut()}>
      <Routes>
        <Route path="/" element={<AdminHome />} />
        <Route path="/staff/new" element={<StaffFormPage />} />
        <Route path="/staff/:id" element={<StaffDetailPage />} />
        <Route path="/staff/:id/edit" element={<StaffFormPage />} />
        <Route path="/staff/:id/attendance" element={<StaffAttendancePage />} />
        <Route path="/staff/:id/salary" element={<StaffSalaryPage />} />
        <Route path="/attendance" element={<TakeAttendance />} />
        <Route path="/reports/attendance" element={<AttendanceReport />} />
        <Route path="/payments" element={<PaymentsPage />} />
        <Route path="/salary" element={<SalaryOverviewPage />} />
        <Route path="/departments" element={<DepartmentsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}
