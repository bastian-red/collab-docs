'use client';

/**
 * What a page shows when it could not be drawn, which in practice is the API not
 * answering. A load and not `reset()`: that draws the same failed answer again.
 */
export default function ErrorPage() {
  return (
    <main id="main" className="auth-page">
      <div className="auth-card">
        <p className="brand">collab-docs</p>
        <h1 className="auth-title">This page could not be loaded</h1>
        <p className="muted">
          The service is not answering. What you had saved is still there. Try again in a moment.
        </p>
        <button className="button button-primary" type="button" onClick={() => location.reload()}>
          Try again
        </button>
      </div>
    </main>
  );
}
