/** A list of paths the person can take: each row says what it changes. */
export type Choice = { title: string; note?: string; onClick: () => void };

export function Choices({ items, label }: { items: Choice[]; label?: string }) {
  return (
    <div className="choices" role="group" aria-label={label}>
      {items.map((c) => (
        <button type="button" key={c.title} onClick={c.onClick}>
          <span><b>{c.title}</b>{c.note && <small>{c.note}</small>}</span>
          <span className="chev" aria-hidden>›</span>
        </button>
      ))}
    </div>
  );
}
