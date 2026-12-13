import { useState } from 'react';
import { IconOff } from './icons';

/**
 * Opens the Tailscale app on Android. If Android can't open it directly it shows Tailscale's Play Store page, which has
 * an Open button. (iPhone has no such link, so there the text alone has to do.)
 */
export const OPEN_TAILSCALE = 'intent:#Intent;package=com.tailscale.ipn;end';
const isAndroid = () => /Android/i.test(navigator.userAgent);

/** Shown when the phone can't reach the PC at all: almost always Tailscale switched off on the phone. */
export function Unreachable({ onRetry }: { onRetry: () => void }) {
  const [trying, setTrying] = useState(false);
  const retry = () => { setTrying(true); onRetry(); window.setTimeout(() => setTrying(false), 2500); };
  return (
    <div className="unreachable" role="alert" data-testid="unreachable">
      <div className="row nowrap"><span className="tile sm bad"><IconOff /></span><b>Can't reach your PC</b></div>
      <span className="small">Turn on Tailscale on this phone. It must say Connected. If it already does, check that your PC is on and awake.</span>
      <div className="acts">
        {isAndroid() && <a className="btn primary" href={OPEN_TAILSCALE} data-testid="open-tailscale">Open Tailscale</a>}
        <button type="button" onClick={retry} disabled={trying} data-testid="retry">{trying ? 'Trying…' : 'Try again'}</button>
      </div>
    </div>
  );
}
