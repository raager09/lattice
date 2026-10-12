import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanFiles, setWorkerFactory } from './pool';

class DeadWorker {
  onmessage: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessageerror: ((e: unknown) => void) | null = null;
  terminated = false;
  postMessage() {
    queueMicrotask(() => this.onerror?.({}));
  }
  terminate() {
    this.terminated = true;
  }
}

afterEach(() => setWorkerFactory());

describe('scanFiles with failing workers', () => {
  it('terminates dead workers and resolves every file as a fallback jar', async () => {
    const made: DeadWorker[] = [];
    setWorkerFactory(() => {
      const w = new DeadWorker();
      made.push(w);
      return w as unknown as Worker;
    });
    const files = Array.from({ length: 5 }, (_, i) => new File([new Uint8Array(i)], `m${i}.jar`));
    const onStart = vi.fn();
    const onDone = vi.fn();
    const jars = await scanFiles(files, { onStart, onDone }, new AbortController().signal, 2);
    expect(jars.map((j) => j.id)).toEqual(files.map((f) => f.name));
    expect(jars.every((j) => j.sha1 === '' && j.meta === null)).toBe(true);
    expect(onStart).toHaveBeenCalledTimes(5);
    expect(onDone).toHaveBeenCalledTimes(5);
    expect(made.every((w) => w.terminated)).toBe(true);
  });
});
