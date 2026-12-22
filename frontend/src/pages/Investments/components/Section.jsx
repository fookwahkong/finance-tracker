// Renders one independently-fetched section's lifecycle. Keeps a failed
// endpoint from blanking the rest of the page (spec: section-level errors).
export default function Section({ section, isEmpty, children }) {
  if (!section || section.status === "loading") {
    return (
      <div className="skeleton-stack" aria-busy="true" aria-label="Loading">
        <div className="skeleton skeleton-line" style={{ width: "60%" }} />
        <div className="skeleton skeleton-line" style={{ width: "90%" }} />
      </div>
    );
  }
  if (section.status === "error") {
    return <p className="field-error" role="alert">{section.error}</p>;
  }
  if (isEmpty && isEmpty(section.data)) {
    return <p style={{ color: "var(--muted)", fontSize: 14 }}>No data.</p>;
  }
  return children(section.data);
}
