import { Navigate } from 'react-router-dom';
import { looksPaired } from '../lib/identity';

export function Landing() {
  if (looksPaired()) return <Navigate to="/app" replace />;
  return <main className="page"><h1>ccpocket</h1><p>Control Claude Code on your PC from your phone.</p></main>;
}
