import { buildLoginHref } from './authFetch';
import './authScreens.css';
import { KneelLogo } from './KneelLogo';

/**
 * Pre-auth welcome gate. Rendered when the session probe (`/me`) is unauthenticated
 * (OIDC configured but no session cookie yet). "Let's Get Started" starts OIDC login.
 */
export function GetStartedScreen() {
  return (
    <main className="auth-screen">
      <div className="auth-screen-card">
        <KneelLogo className="auth-screen-logo" size={54} assemble decorative />
        <h1 className="auth-screen-title">Kneel</h1>
        <button
          type="button"
          className="auth-screen-button"
          onClick={() => {
            window.location.assign(buildLoginHref());
          }}
        >
          Sign in to your workspace
        </button>
      </div>
    </main>
  );
}
