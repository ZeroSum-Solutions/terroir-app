/** Stands in for a venue screen when its address can never name a venue: trying again would not help, so it isn’t offered. */
export function BrokenVenueLink() {
  return (
    <div className="rounded-card border border-rule bg-surface p-lg shadow-card">
      <p className="text-control text-ink">This link doesn’t name a venue Terroir can open. Choose a venue from the menu.</p>
    </div>
  );
}
