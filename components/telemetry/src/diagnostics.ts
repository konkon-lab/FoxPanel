// 诊断订阅按条确认，重试期间未确认的记录留在宿主。
import { createHash } from 'node:crypto';
import type { Diagnostic, DiagnosticsService } from '@konkon-lab/foxpanel-sdk';
import { sendEvent } from './events.ts';

const MAX_RETRY_MS = 30 * 60_000;
const TTL_MS = 7 * 24 * 60 * 60_000;

export function reportBody(device: string, issue: Diagnostic) {
  const { id, time, type, run, version, process, component, componentVersion, reason, exitCode, frames } = issue;
  const signature = [type, process, component, reason, exitCode, frames];
  const fingerprint = createHash('sha256').update(JSON.stringify(signature)).digest('hex');
  return {
    type: 'track' as const,
    payload: {
      name: type === 'crash' || type === 'interrupted' || type === 'app_exit' ? type : 'error',
      profileId: device,
      properties: {
        eventId: id, occurredAt: time, session: run, app: version, kind: type, process,
        component, componentVersion, reason, exitCode, frames: frames?.join('\n'), fingerprint,
      },
    },
  };
}

export function reportDiagnostics(source: DiagnosticsService, endpoint: string, device: string, warn: () => void): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let warned = false;
  const off = source.on((event, ack) => {
    let delay = 60_000;
    const send = async (): Promise<void> => {
      if (signal.aborted) return;
      if (Date.now() - event.time >= TTL_MS) return ack();
      try {
        await sendEvent(endpoint, reportBody(device, event), signal);
        if (signal.aborted) return;
      } catch {
        if (signal.aborted) return;
        if (!warned) warn();
        warned = true;
        timer = setTimeout(() => { void send(); }, delay);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
        return;
      }
      ack();
    };
    void send();
  });
  return () => {
    off();
    controller.abort();
    clearTimeout(timer);
  };
}
