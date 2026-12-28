import { buildLoginHref } from './authFetch';
import './authScreens.css';
import mark from './keel.svg';

/**
 * Pre-auth welcome gate. Rendered when the session probe (`/me`) is unauthenticated
 * (OIDC configured but no session cookie yet). "Let's Get Started" starts OIDC login.
 */
export function GetStartedScreen() {
  return (
    <main className="auth-screen">
      <div className="auth-screen-card">
        <img src={mark} alt="" className="auth-screen-logo" />
        <h1 className="auth-screen-title">Keel</h1>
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
