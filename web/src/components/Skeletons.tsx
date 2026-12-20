export function HomeSkeleton() {
  return (
    <div className="page-shell">
      <div className="skeleton skeleton-hero" />
      <div className="row-section">
        <div className="skeleton skeleton-heading" />
        <div className="carousel-track">
          {Array.from({ length: 5 }, (_, idx) => (
            <div key={idx} className="carousel-item">
              <div className="skeleton skeleton-card" />
            </div>
          ))}
        </div>
      </div>
      <div className="row-section">
        <div className="skeleton skeleton-heading" />
        <div className="carousel-track">
          {Array.from({ length: 5 }, (_, idx) => (
            <div key={idx} className="carousel-item">
              <div className="skeleton skeleton-card" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function GridSkeleton({ count = 8 }: { count?: number | undefined }) {
  return (
    <div className="grid-cards">
      {Array.from({ length: count }, (_, idx) => (
        <div key={idx} className="skeleton skeleton-card" />
      ))}
    </div>
  );
}
