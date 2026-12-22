import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import AssistantWidget from "./AssistantWidget";
import Sidebar, { NAV, NavIcon } from "./Sidebar";

const PRIVACY_KEY = "ft_privacy_mode";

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

function readPrivacy() {
  try {
    return localStorage.getItem(PRIVACY_KEY) === "1";
  } catch {
    return false;
  }
}

export default function Layout() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { session, signOut } = useAuth();
  const title = pathname.startsWith("/investment/stock/")
    ? "Stock Detail"
    : TITLES[pathname] || "Overview";
  const [navOpen, setNavOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [privacyHidden, setPrivacyHidden] = useState(readPrivacy);
  const { name, email, initials } = userBadge(session?.user);

  useEffect(() => {
    document.documentElement.dataset.privacy = privacyHidden ? "hidden" : "";
    try {
      localStorage.setItem(PRIVACY_KEY, privacyHidden ? "1" : "0");
    } catch {
      // Ignore storage errors in restricted browsing contexts.
    }
  }, [privacyHidden]);

  useEffect(() => {
    if (!userMenuOpen) return;
    const close = () => setUserMenuOpen(false);
    const onKey = (e) => { if (e.key === "Escape") setUserMenuOpen(false); };
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [userMenuOpen]);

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

          <div className="topbar-actions">
            <button
              type="button"
              className="cmd-trigger"
              aria-label="Open assistant"
              aria-expanded={assistantOpen}
              onClick={() => setAssistantOpen(true)}
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M10 2.5l1.9 4.7 4.6 1.8-4.6 1.8L10 15.5l-1.9-4.7-4.6-1.8 4.6-1.8L10 2.5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
              <span className="cmd-trigger-label">Ask assistant</span>
              <kbd className="cmd-kbd">⌘K</kbd>
            </button>

            <button
              type="button"
              className={`btn btn-ghost btn-icon privacy-btn${privacyHidden ? " is-active" : ""}`}
              aria-label={privacyHidden ? "Show balances" : "Hide balances"}
              aria-pressed={privacyHidden}
              title={privacyHidden ? "Show balances" : "Hide balances (Privacy Mode)"}
              onClick={() => setPrivacyHidden((v) => !v)}
            >
              {privacyHidden ? (
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M3 3l14 14M8.5 8.6a2.3 2.3 0 0 0 2.9 2.9M5.2 6.5C3.5 7.7 2.4 9.3 2 10c1.4 2.7 4.5 5 8 5 1.3 0 2.5-.3 3.6-.8M14.8 13.5c1.7-1.2 2.8-2.8 3.2-3.5-1.4-2.7-4.5-5-8-5-.9 0-1.8.2-2.6.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M2 10c1.4-2.7 4.5-5 8-5s6.6 2.3 8 5c-1.4 2.7-4.5 5-8 5s-6.6-2.3-8-5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                  <circle cx="10" cy="10" r="2.3" stroke="currentColor" strokeWidth="1.6" />
                </svg>
              )}
            </button>

            <div className="dd" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="topbar-user-btn"
                aria-label="Account menu"
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                onClick={() => setUserMenuOpen((v) => !v)}
              >
                <div className="avatar" aria-hidden="true">{initials}</div>
                <div className="topbar-user-meta">
                  <div className="user-name">{name}</div>
                  {email && <div className="user-mail">{email}</div>}
                </div>
              </button>
              {userMenuOpen && (
                <div className="dd-menu user-menu" role="menu">
                  <div className="user-menu-head">
                    <div className="user-name">{name}</div>
                    {email && <div className="user-mail">{email}</div>}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    className="dd-item"
                    onClick={() => { setUserMenuOpen(false); setPrivacyHidden((v) => !v); }}
                  >
                    {privacyHidden ? "Show balances" : "Hide balances"}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="dd-item"
                    onClick={() => { setUserMenuOpen(false); navigate("/settings"); }}
                  >
                    Settings &amp; Export
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="dd-item danger"
                    onClick={() => { setUserMenuOpen(false); signOut(); }}
                  >
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="page fade-in" key={pathname}>
          <Outlet />
        </div>
      </main>

      <nav className="mobile-tabbar" aria-label="Mobile navigation">
        <NavLink to="/dashboard" className={({ isActive }) => `mobile-tab${isActive ? " is-active" : ""}`}>
          <NavIcon name="dashboard" />
          <span>Overview</span>
        </NavLink>
        <NavLink to="/spending" className={({ isActive }) => `mobile-tab${isActive ? " is-active" : ""}`}>
          <NavIcon name="spending" />
          <span>Spending</span>
        </NavLink>
        <button
          type="button"
          className="mobile-tab mobile-tab-ask"
          aria-label="Open assistant"
          onClick={() => setAssistantOpen(true)}
        >
          <span className="mobile-tab-ask-pill" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
              <path d="M10 2.5l1.9 4.7 4.6 1.8-4.6 1.8L10 15.5l-1.9-4.7-4.6-1.8 4.6-1.8L10 2.5z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
            </svg>
          </span>
          <span>Ask</span>
        </button>
        <NavLink to="/investment" className={({ isActive }) => `mobile-tab${isActive ? " is-active" : ""}`}>
          <NavIcon name="investment" />
          <span>Invest</span>
        </NavLink>
        <NavLink to="/budget" className={({ isActive }) => `mobile-tab${isActive ? " is-active" : ""}`}>
          <NavIcon name="budget" />
          <span>Budget</span>
        </NavLink>
      </nav>

      <AssistantWidget open={assistantOpen} onOpenChange={setAssistantOpen} hideTrigger />
    </div>
  );
}
