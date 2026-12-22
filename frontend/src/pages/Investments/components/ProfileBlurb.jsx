import Section from "./Section";

export default function ProfileBlurb({ ticker }) {
  return (
    <Section section={ticker} isEmpty={(d) => !(d && d.results && d.results.description)}>
      {(data) => (
        <p style={{ color: "var(--ink-2)", lineHeight: 1.55, fontSize: 14.5 }}>{data.results.description}</p>
      )}
    </Section>
  );
}
