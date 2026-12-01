// Developer overlay. Collects bounded timing samples only while open.
export function createDiagnostics(output) {
  let active = new URLSearchParams(globalThis.location?.search || '').get('profile') === '1';
  let lastFrame, lastRefresh = 0;
  const capacity = 240;
  const frames = new Float64Array(capacity);
  const work = new Float64Array(capacity);
  let count = 0, cursor = 0;
  output.hidden = !active;
  window.addEventListener('keydown', event => {
    if (event.code !== 'F3' || event.repeat) return;
    event.preventDefault();
    active = !active;
    output.hidden = !active;
    count = cursor = 0;
    lastFrame = undefined;
  });
  function summary(values) {
    const sorted = values.slice(0, count).sort();
    return [0.5, 0.95, 0.99].map(p => sorted[Math.ceil(p * count) - 1].toFixed(1)).join(' / ');
  }
  return {
    begin() { return active ? performance.now() : 0; },
    end(stamp, start, tick, renderer) {
      if (!active) return;
      if (lastFrame !== undefined && stamp > lastFrame) {
        frames[cursor] = stamp - lastFrame;
        work[cursor] = performance.now() - start;
        cursor = (cursor + 1) % capacity;
        count = Math.min(count + 1, capacity);
      }
      lastFrame = stamp;
      if (count === 0 || stamp - lastRefresh < 400) return;
      lastRefresh = stamp;
      const stream = renderer.streamingStats;
      const residency = stream ? [
        'Chunks     ' + stream.resident + ' resident, ' + stream.queued + ' queued',
        'Mesh data  ' + (stream.bytes / 1048576).toFixed(2) + ' MiB, ' + stream.evictions + ' evictions',
      ] : [];
      output.textContent = [
        'PLITZ FRAME PROFILER',
        'Renderer   ' + (renderer.backend || 'unknown'),
        'Sim tick   ' + tick + ' @ 60 Hz',
        'Samples    ' + count,
        ...residency,
        '                 p50 / p95 / p99 (ms)',
        'Frame interval   ' + summary(frames),
        'Main thread      ' + summary(work),
        'F3 closes this panel'
      ].join('\n');
    }
  };
}
