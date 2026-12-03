/**
 * Try it (docs/DESIGN.md §9.5): one chat completion streamed from the gateway with the key in use,
 * drawing on the series the wallet holds; shows the text as it arrives and what was metered.
 */
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { explainError } from '../../lib/errors.js';
import { streamChat, type ChatResult } from '../../lib/gateway.js';
import { nameOf } from '../../lib/market.js';
import { gatewayBase, useGatewayModels } from '../../lib/pageQueries.js';
import { useGatewayStatus } from '../../lib/services.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import type { Holding } from '../../lib/use.js';
import { ServiceNotice } from '../ServiceNotice.js';
import { SelectField, TextField } from '../TextField.js';
import { dTokText } from './Usage.js';

type Run =
  | { readonly kind: 'idle' }
  | { readonly kind: 'streaming'; readonly text: string }
  | { readonly kind: 'done'; readonly text: string; readonly result: ChatResult }
  | { readonly kind: 'failed'; readonly text: string; readonly error: string };

/** Why the try-it box cannot send, or undefined when it can. */
export function tryItBlocker(i: { readonly base: string | null; readonly apiKey: string | undefined; readonly drawable: number; readonly prompt: string }): string | undefined {
  if (i.base === null) return 'No gateway is configured for this network';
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

  if (base === null || gateway.state !== 'up') {
    return <ServiceNotice service="gateway" status={gateway} what="Try it sends one chat request through the metering gateway and draws on the units you hold." />;
  }

  const blocker = tryItBlocker({ base, apiKey, drawable: drawable.length, prompt });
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
  const seriesOptions = [{ value: 'any', label: 'any series you hold in delivery' }, ...drawable.map((h) => ({ value: String(h.seriesId), label: h.ticker }))];
  const meta = run.kind === 'done' ? run.result : null;

  return (
    <div className="ticket stack use-try">
      <div className="ticket__grid">
        <SelectField label="Model" value={model} options={modelOptions} onChange={setModel} hint={models.error ? 'the gateway did not list its models' : undefined} />
        <SelectField label="Series" value={series} options={seriesOptions} onChange={setSeries} />
      </div>
      <TextField label="Prompt" value={prompt} onChange={setPrompt} rows={3} />
      <div className="row">
        {streaming ? (
          <button type="button" className="btn" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="button" className="btn btn--primary" disabled={blocker !== undefined} onClick={() => void send()}>
            Send
          </button>
        )}
        {blocker && !streaming ? <span className="reason">{blocker}</span> : null}
        {streaming ? <span className="caption">streaming from {base}…</span> : null}
      </div>
      {run.kind !== 'idle' ? (
        <div className="use-try__out" aria-live="polite">
          <pre className="code use-try__text">{run.text || (streaming ? '…' : '')}</pre>
          {run.kind === 'failed' ? <div className="reason reason--critical">{run.error}</div> : null}
          {meta ? (
            <p className="caption">
              {meta.model ?? 'model not reported'}
              {meta.tne ? (
                <>
                  {' '}
                  · series #{String(meta.tne.seriesId)} · served by {nameOf(names, protocol.chainId, meta.tne.provider) ?? meta.tne.provider} · metered{' '}
                  {dTokText(meta.tne.dTok)} dTok · receipt <span className="mono">{meta.tne.receiptId.slice(0, 8)}</span>
                </>
              ) : (
                ' · no metering block in the stream'
              )}
              {meta.finishReason ? ` · finish ${meta.finishReason}` : ''}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
