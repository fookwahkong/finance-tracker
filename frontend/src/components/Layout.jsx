import { useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import AssistantWidget from "./AssistantWidget";
import Sidebar, { NAV } from "./Sidebar";

const TITLES = [...NAV.main, ...NAV.manage].reduce(
  (acc, { to, label }) => ({ ...acc, [to]: to === "/dashboard" ? "Overview" : label }),
  {}
);

function userBadge(user) {
  const email = user?.email || "";
  const rawName = user?.user_metadata?.full_name || user?.user_metadata?.name || "";
  const name = rawName || (email ? email.split("@")[0] : "Account");
  const initials = name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("") || "AC";
  return { name, email, initials };
}

export default function Layout() {
  const { pathname } = useLocation();
  const { session } = useAuth();
  const title = pathname.startsWith("/investment/stock/")
    ? "Stock Detail"
    : TITLES[pathname] || "Overview";
  const [navOpen, setNavOpen] = useState(false);
  const { name, email, initials } = userBadge(session?.user);

  return (
    <div className="app">
      <Sidebar open={navOpen} onNavigate={() => setNavOpen(false)} />
      {navOpen && <div className="sidebar-backdrop" onClick={() => setNavOpen(false)} />}
      <main className="main">
        <header className="topbar">
          <button
            type="button"
            className="nav-toggle"
            aria-label="Toggle navigation"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((v) => !v)}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M3 5.5h14M3 10h14M3 14.5h14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
          <div className="topbar-title">{title}</div>
          <div className="topbar-user">
            <div className="avatar" aria-hidden="true">{initials}</div>
            <div className="topbar-user-meta">
              <div className="user-name">{name}</div>
              {email && <div className="user-mail">{email}</div>}
            </div>
          </div>
        </header>
        <div className="page fade-in" key={pathname}>
          <Outlet />
        </div>
      </main>
      <AssistantWidget />
    </div>
  );
}
