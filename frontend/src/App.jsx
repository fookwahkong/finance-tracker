import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import ErrorBoundary from "./components/ErrorBoundary";
import Layout from "./components/Layout";
import Login from "./pages/Login";
import { useAuth } from "./auth/AuthContext";
import Dashboard from "./pages/Dashboard";
import Spending from "./pages/Spending";
import Travel from "./pages/Travel";
import Settings from "./pages/Settings";
import Import from "./pages/Import";
import Budget from "./pages/Budget";
import Investments from "./pages/Investments";
import StockRoute from "./pages/Investments/StockRoute";

export default function App() {
  const { session, loading } = useAuth();

  if (loading) {
    return (
      <div className="login-shell" aria-busy="true" aria-label="Loading">
        <div className="login-card skeleton-stack">
          <div className="skeleton skeleton-title" />
          <div className="skeleton skeleton-line" style={{ width: "75%" }} />
          <div className="skeleton skeleton-line" style={{ height: 40, marginTop: 12 }} />
          <div className="skeleton skeleton-line" style={{ height: 40 }} />
        </div>
      </div>
    );
  }
  if (!session) return <Login />;

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/spending" element={<Spending />} />
            <Route path="/travel" element={<Travel />} />
            <Route path="/import" element={<Import />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/investment" element={<Investments />} />
            <Route path="/investment/stock/:symbol" element={<StockRoute />} />
            <Route path="/budget" element={<Budget />} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
