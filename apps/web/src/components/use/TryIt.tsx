/**
 * Try it (docs/DESIGN.md §4.7): a night console that sends one chat completion through the gateway
 * with the key in use, drawing on a series the wallet holds in delivery; the answer streams into a box
 * that scrolls on its own, then the line of what was served and metered.
 */
import { fullNameOf } from '../atlas/SeriesLabel.js';
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { explainError } from '../../lib/errors.js';
import { streamChat, type ChatResult } from '../../lib/gateway.js';
import { nameOf } from '../../lib/market.js';
import { gatewayBase, useGatewayModels } from '../../lib/pageQueries.js';
import { useGatewayStatus } from '../../lib/services.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import type { Holding } from '../../lib/use.js';
import { buttonClass, cx, LABEL, NIGHT_PANEL } from '../atlas/classes.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { useFocusWhenScrolling } from '../DataTable.js';
import { ServiceNotice } from '../ServiceNotice.js';
import { SelectField, TextField } from '../TextField.js';
import { NBSP } from '../atlas/tokens.js';
import { CaptionLine, CautionText, glueLast, PanelHead } from './parts.js';
import { dTokText } from './Usage.js';

type Run =
  | { readonly kind: 'idle' }
  | { readonly kind: 'streaming'; readonly text: string }
  | { readonly kind: 'done'; readonly text: string; readonly result: ChatResult }
  | { readonly kind: 'failed'; readonly text: string; readonly error: string };

/** Why the Demo snapshot's console cannot send: it replays a recorded gateway, and no key can be signed there. */
export const RECORDED_CONSOLE = 'The Demo snapshot is a recording: no key can be signed and no request sent. Run the stack locally with pnpm dev to try one';

/**
 * Parts of a line joined by " · ", each part kept whole and each dot glued to the part before it, so the
 * line breaks only between parts (docs/DESIGN.md §6.5). The words inside a part keep their plain spaces
 * ("served by …", "metered … dTok": the buyer journey and the video recorder match them).
 */
function PartsLine({ parts }: { readonly parts: readonly ReactNode[] }) {
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          <span className="whitespace-nowrap">{part}</span>
          {i < parts.length - 1 ? `${NBSP}· ` : null}
        </Fragment>
      ))}
    </>
  );
}

/** "served by Halden Compute"; a seller without a name is its address, which may wrap anywhere. */
function servedBy(name: string | undefined, address: string): ReactNode {
  return name ? (
    `served by ${name}`
  ) : (
    <>
      served by <span className="whitespace-normal break-code font-mono">{address}</span>
    </>
  );
}

/** Why the try-it box cannot send, or undefined when it can. */
export function tryItBlocker(i: {
  readonly base: string | null;
  readonly apiKey: string | undefined;
  readonly drawable: number;
  readonly prompt: string;
  /** The Demo snapshot: a recording, nothing to send to. */
  readonly recorded?: boolean | undefined;
}): string | undefined {
  if (i.base === null) return 'No gateway is configured for this network';
  if (i.recorded) return RECORDED_CONSOLE;
  if (i.apiKey === undefined) return 'Sign an API key first';
  if (i.drawable === 0) return 'Hold units of a series in its delivery window to draw throughput';
  if (i.prompt.trim() === '') return 'Write a prompt';
  return undefined;
}

export function TryIt({
  protocol,
  apiKey,
  holdings,
  names,
}: {
  readonly protocol: DeployedProtocol;
  readonly apiKey: string | undefined;
  readonly holdings: readonly Holding[];
  readonly names: ReadonlyMap<string, string>;
}) {
  const gateway = useGatewayStatus(protocol.chainId);
  const base = gatewayBase(protocol.chainId);
  const models = useGatewayModels(protocol.chainId, gateway.state === 'up');
  const queryClient = useQueryClient();
  const drawable = holdings.filter((h) => h.phase === 'delivering');
  const [model, setModel] = useState('auto');
  const [series, setSeries] = useState<string>('any');
  const [prompt, setPrompt] = useState('In two sentences: what is a delivery window?');
  const [run, setRun] = useState<Run>({ kind: 'idle' });
  const abort = useRef<AbortController | null>(null);
  const out = useFocusWhenScrolling<HTMLDivElement>();

  if (base === null || gateway.state !== 'up') {
    return <ServiceNotice service="gateway" status={gateway} what="Try it sends one chat request through the metering gateway and draws on the units you hold." />;
  }

  const recorded = isSnapshotChain(protocol.chainId);
  const blocker = tryItBlocker({ base, apiKey, drawable: drawable.length, prompt, recorded });
  const streaming = run.kind === 'streaming';

  const send = async (): Promise<void> => {
    if (apiKey === undefined) return;
    const controller = new AbortController();
    abort.current = controller;
    let text = '';
    setRun({ kind: 'streaming', text });
    try {
      const result = await streamChat(
        base,
        apiKey,
        { model, messages: [{ role: 'user', content: prompt.trim() }], seriesId: series === 'any' ? undefined : BigInt(series), maxTokens: 256 },
        {
          signal: controller.signal,
          onDelta: (d) => {
            text += d;
            setRun({ kind: 'streaming', text });
          },
        },
      );
      setRun({ kind: 'done', text: result.content, result });
    } catch (e) {
      const stopped = controller.signal.aborted;
      setRun({ kind: 'failed', text, error: stopped ? 'Stopped' : explainError(e).title });
      if (!stopped) gateway.recheck();
    } finally {
      abort.current = null;
      void queryClient.invalidateQueries({ queryKey: [protocol.chainId, 'gateway-usage'] });
    }
  };

  const modelOptions = [{ value: 'auto', label: 'auto · any model your sellers serve' }, ...(models.data ?? []).map((m) => ({ value: m.id, label: m.id }))];
  const seriesOptions = [{ value: 'any', label: 'any series you hold in delivery' }, ...drawable.map((h) => ({ value: String(h.seriesId), label: fullNameOf(h.ticker) }))];
  const meta = run.kind === 'done' ? run.result : null;
  const state = streaming ? (
    <StatusDot tone={recorded ? 'ink' : 'live'} label="Streaming" />
  ) : run.kind === 'done' ? (
    <StatusDot tone="ink" label="Done" />
  ) : run.kind === 'failed' ? (
    <StatusDot tone="down" label={run.error === 'Stopped' ? 'Stopped' : 'Failed'} />
  ) : recorded ? (
    <StatusDot tone="ink" label="Recorded" title="The Demo snapshot replays a recorded gateway: nothing can be sent" />
  ) : (
    <StatusDot tone="muted" hollow label="Ready" />
  );

  return (
    <div className={cx(NIGHT_PANEL, 'min-w-0 p-5 md:p-6')}>
      <PanelHead label="Console" caption={<CaptionLine text="POST /v1/chat/completions · streamed · metered against your units" />} aside={state} />
      <div className="mt-6 grid min-w-0 gap-x-8 gap-y-6 lg:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-5 lg:col-span-5">
          <SelectField label="Model" value={model} options={modelOptions} onChange={setModel} hint={models.error ? 'the gateway did not list its models' : undefined} />
          <SelectField label="Series" value={series} options={seriesOptions} onChange={setSeries} />
          <TextField label="Prompt" value={prompt} onChange={setPrompt} rows={3} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {streaming ? (
              <button type="button" className={buttonClass('secondary', 'md')} onClick={() => abort.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="button" className={buttonClass('ink', 'md')} disabled={blocker !== undefined} onClick={() => void send()}>
                Send
              </button>
            )}
            {blocker && !streaming ? <span className="min-w-0 text-pretty text-caption text-fg-2">{glueLast(blocker)}</span> : null}
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-3 lg:col-span-7">
          <p className={LABEL}>Answer</p>
          {/* Not a live region: the answer streams in token by token. What was served and metered is announced once, below. */}
          <div
            ref={out}
            role="region"
            aria-label="Answer"
            aria-busy={streaming || undefined}
            className="min-h-40 max-h-80 overflow-y-auto rounded-sm border border-rule bg-inset p-4 font-mono text-code whitespace-pre-wrap break-code text-fg"
          >
            {run.kind === 'idle' ? <span className="text-fg-3">The streamed answer appears here, token by token.</span> : run.text || (streaming ? '…' : '')}
          </div>
          {run.kind === 'failed' && run.error !== 'Stopped' ? (
            <p role="alert" className="max-w-none text-caption">
              <CautionText>{run.error}</CautionText>
            </p>
          ) : null}
          <div role="status" className="min-w-0">
            {meta ? (
              <p className="max-w-none text-caption text-fg-2">
                <PartsLine
                  parts={[
                    meta.model ?? 'model not reported',
                    ...(meta.tne
                      ? [
                          `series #${String(meta.tne.seriesId)}`,
                          servedBy(nameOf(names, protocol.chainId, meta.tne.provider), meta.tne.provider),
                          `metered ${dTokText(meta.tne.dTok)} dTok`,
                          <>
                            receipt <span className="font-mono">{meta.tne.receiptId.slice(0, 8)}</span>
                          </>,
                        ]
                      : ['no metering block in the stream']),
                    ...(meta.finishReason ? [`finish ${meta.finishReason}`] : []),
                  ]}
                />
              </p>
            ) : streaming ? (
              <p className="max-w-none text-caption text-fg-3">streaming from the gateway…</p>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
