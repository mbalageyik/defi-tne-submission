/**
 * What a page shows in place of a part that needs a local service (the metering gateway or the keeper's
 * dev server) that this build or this machine does not have. Calm, not an error: nothing failed, the
 * part runs with the local stack, and the notice gives the command that starts it.
 */
import type { ServiceStatus } from '../lib/services.js';
import { buttonClass, cx, INSET } from './atlas/classes.js';
import { Command } from './States.js';

const NAMES = { gateway: 'gateway', keeper: "keeper's dev server" } as const;

export interface ServiceNoticeProps {
  readonly service: keyof typeof NAMES;
  readonly status: ServiceStatus;
  /** One sentence on what the part does when the service runs. */
  readonly what: string;
}

/** The label of the notice for a service in `state`. */
export function serviceNoticeLabel(service: keyof typeof NAMES, state: ServiceStatus['state']): string {
  if (state === 'none') return 'Runs with the local stack';
  if (state === 'checking') return `Asking the ${NAMES[service]}`;
  return service === 'gateway' ? 'Gateway not running' : 'Keeper not running';
}

export function ServiceNotice({ service, status, what }: ServiceNoticeProps) {
  const name = NAMES[service];
  return (
    <div className={cx(INSET, 'p-5')} role="status">
      <div className="type-label text-fg-3">{serviceNoticeLabel(service, status.state)}</div>
      <p className="mt-2 max-w-prose text-ui text-fg-2 [&_code]:break-code [&_code]:rounded-xs [&_code]:bg-surface [&_code]:px-1 [&_code]:font-mono [&_code]:text-caption [&_code]:text-fg">
        {what}{' '}
        {status.state === 'none' ? (
          <>
            This public build reads the chain directly and hosts no {name}. To see it work, run the whole stack on your machine
            with <Command>pnpm dev</Command> (chain, contracts, demo data, gateway, keeper and this app) and open the app it serves.
          </>
        ) : status.state === 'checking' ? (
          <>Asking the {name} at {status.base}…</>
        ) : (
          <>
            The {name} at <code>{status.base}</code> is not answering. Start the local stack with <Command>pnpm dev</Command>, then check
            again.
          </>
        )}
      </p>
      {status.state === 'down' ? (
        <div className="mt-4">
          <button type="button" className={buttonClass('secondary', 'sm')} onClick={status.recheck}>
            Check again
          </button>
        </div>
      ) : null}
    </div>
  );
}
