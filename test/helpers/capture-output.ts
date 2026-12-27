import * as sinon from "sinon";
import { stripAnsi } from "../../src/core/output";

export interface CapturedOutput {
  stdout: string;
  stderr: string;
  /** Both streams in the order they were written. */
  combined: string;
}

type StreamWrite = typeof process.stdout.write;

interface StreamCapture {
  stdout: string[];
  stderr: string[];
  combined: string[];
  restore(): void;
}

function collectInto(...sinks: string[][]): StreamWrite {
  return (chunk: Parameters<StreamWrite>[0]): boolean => {
    for (const sink of sinks) {
      sink.push(String(chunk));
    }
    return true;
  };
}

function startCapture(): StreamCapture {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const combined: string[] = [];
  const stdoutStub = sinon
    .stub(process.stdout, "write")
    .callsFake(collectInto(stdout, combined));
  const stderrStub = sinon
    .stub(process.stderr, "write")
    .callsFake(collectInto(stderr, combined));
  return {
    stdout,
    stderr,
    combined,
    restore: () => {
      stdoutStub.restore();
      stderrStub.restore();
    },
  };
}

function collected(capture: StreamCapture): CapturedOutput {
  return {
    stdout: capture.stdout.join(""),
    stderr: capture.stderr.join(""),
    combined: capture.combined.join(""),
  };
}

export function captureOutput(emit: () => void): CapturedOutput {
  const capture = startCapture();
  try {
    emit();
  } finally {
    capture.restore();
  }
  return collected(capture);
}

export async function captureOutputAsync<T>(
  emit: () => Promise<T>,
): Promise<CapturedOutput> {
  const capture = startCapture();
  try {
    await emit();
  } finally {
    capture.restore();
  }
  return collected(capture);
}

/**
 * Collects everything written to stderr until `sinon.restore()`, and returns
 * a reader for the text written so far, without ANSI sequences.
 */
export function collectStderr(): () => string {
  const chunks: string[] = [];
  sinon.stub(process.stderr, "write").callsFake(collectInto(chunks));
  return () => stripAnsi(chunks.join(""));
}
