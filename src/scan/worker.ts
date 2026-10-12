import { scanJar } from './scan-jar';

const post = (m: unknown) => (self as unknown as { postMessage(m: unknown): void }).postMessage(m);

self.onmessage = async (e: MessageEvent<{ seq: number; file: File }>) => {
  const { seq, file } = e.data;
  try {
    post({ seq, ok: true, jar: await scanJar(file) });
  } catch (err) {
    post({ seq, ok: false, message: err instanceof Error ? err.message : String(err) });
  }
};
