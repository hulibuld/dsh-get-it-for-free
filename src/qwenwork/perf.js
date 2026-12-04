const WINDOW = 20;

const samples = [];

export function recordSample(sample) {
  if (
    typeof sample?.ttftMs !== 'number' ||
    typeof sample.charsPerSec !== 'number' ||
    typeof sample.totalMs !== 'number' ||
    typeof sample.outputChars !== 'number'
  ) {
    return;
  }
  if (!Number.isFinite(sample.charsPerSec) || sample.charsPerSec <= 0) return;
  if (sample.outputChars <= 0) return;
  if (!Number.isFinite(sample.ttftMs) || sample.ttftMs < 0) return;
  samples.push({
    ttftMs: Math.round(sample.ttftMs),
    charsPerSec: Math.round(sample.charsPerSec * 10) / 10,
    totalMs: Math.round(sample.totalMs),
    outputChars: Math.round(sample.outputChars),
  });
  if (samples.length > WINDOW) samples.shift();
}