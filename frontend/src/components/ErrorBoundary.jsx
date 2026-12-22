import React from "react";
import logger from "../lib/logger";

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    logger.error("react_error_boundary", error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="login-shell">
          <div className="login-card" role="alert" style={{ textAlign: "center" }}>
            <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Something went wrong.</h2>
            <p style={{ color: "var(--muted)", marginBottom: 18 }}>
              Try reloading the page. If it keeps happening, please report it.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
