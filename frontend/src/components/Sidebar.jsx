import { NavLink } from "react-router-dom";

export function NavIcon({ name }) {
  const props = {
    width: 18,
    height: 18,
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.65",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
  };
  switch (name) {
    case "dashboard":
      return (
        <svg {...props}>
          <rect x="3" y="3" width="6" height="6" rx="1.5" />
          <rect x="11" y="3" width="6" height="6" rx="1.5" />
          <rect x="3" y="11" width="6" height="6" rx="1.5" />
          <rect x="11" y="11" width="6" height="6" rx="1.5" />
        </svg>
      );
    case "spending":
      return (
        <svg {...props}>
          <rect x="2.5" y="4.5" width="15" height="11" rx="2" />
          <path d="M2.5 8.5h15" />
          <path d="M6 12.5h3" />
        </svg>
      );
    case "travel":
      return (
        <svg {...props}>
          <path d="M10 2.5v15M10 7.5l6.5 3.5-1 1.5-5.5-1.5-5.5 1.5-1-1.5L10 7.5zM7.5 16.5l2.5-1 2.5 1" />
        </svg>
      );
    case "investment":
      return (
        <svg {...props}>
          <path d="M3 14.5l4.5-4.5 3.5 3L17 6.5" />
          <path d="M13 6.5h4v4" />
        </svg>
      );
    case "budget":
      return (
        <svg {...props}>
          <circle cx="10" cy="10" r="7" />
          <path d="M10 3v7l5 3" />
        </svg>
      );
    case "import":
      return (
        <svg {...props}>
          <path d="M10 13V4M6.5 7.5L10 4l3.5 3.5" />
          <path d="M3.5 13.5v1.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-1.5" />
        </svg>
      );
    case "settings":
      return (
        <svg {...props}>
          <circle cx="10" cy="10" r="2.75" />
          <path d="M10 3.2v1.6M10 15.2v1.6M3.2 10h1.6M15.2 10h1.6M5.2 5.2l1.1 1.1M13.7 13.7l1.1 1.1M14.8 5.2l-1.1 1.1M6.3 13.7l-1.1 1.1" />
        </svg>
      );
    default:
      return null;
  }
}

export const NAV = {
  main: [
    { to: "/dashboard", label: "Dashboard", icon: "dashboard" },
    { to: "/spending", label: "Spending", icon: "spending" },
    { to: "/travel", label: "Travel", icon: "travel" },
    { to: "/investment", label: "Investment", icon: "investment" },
  ],
  manage: [
    { to: "/budget", label: "Budget", icon: "budget" },
    { to: "/import", label: "Import Statement", icon: "import" },
    { to: "/settings", label: "Settings", icon: "settings" },
  ],
};

function Links({ items, label, onNavigate }) {
  return (
    <nav className="sidebar-nav" aria-label={label}>
      {items.map(({ to, label: text, icon, soon }) => (
        <NavLink
          key={to}
          to={to}
          onClick={onNavigate}
          className={({ isActive }) => `side-link${isActive ? " active" : ""}${soon ? " soon" : ""}`}
        >
          <span className="ico"><NavIcon name={icon} /></span>
          <span>{text}</span>
          {soon && <span className="soon-tag">SOON</span>}
        </NavLink>
      ))}
    </nav>
  );
}

export default function Sidebar({ open = false, onNavigate }) {
  return (
    <aside className={`sidebar${open ? " open" : ""}`}>
      <div className="sidebar-brand">
        <div className="brand-mark" aria-hidden="true">FT</div>
        <div className="brand-name">Finance Tracker</div>
      </div>

      <div className="sidebar-section">MAIN MENU</div>
      <Links items={NAV.main} label="Main menu" onNavigate={onNavigate} />

      <div className="sidebar-section mt">MANAGEMENT</div>
      <Links items={NAV.manage} label="Management" onNavigate={onNavigate} />
    </aside>
  );
}
