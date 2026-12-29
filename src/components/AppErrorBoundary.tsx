import React from 'react';

/** Shows what went wrong, with a reload button, instead of leaving an empty dark page. */
export class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, { message: string | null }> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  render() {
    if (this.state.message === null) return this.props.children;
    return (
      <div
        role="alert"
        style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: '#0b1a26', color: '#e8f6fb', fontFamily: 'Inter, system-ui, sans-serif', textAlign: 'center' }}
      >
        <div>
          <h1 style={{ fontSize: 24, margin: '0 0 8px' }}>The 3D view could not start</h1>
          <p style={{ color: '#a9c8d7', maxWidth: 520 }}>
            Close other heavy browser tabs, then reload. If it happens again, share this message: {this.state.message}
          </p>
          <button type="button" onClick={() => window.location.reload()} style={{ padding: '8px 18px', borderRadius: 8, border: 0, background: '#0ea5e9', color: '#fff', cursor: 'pointer' }}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
