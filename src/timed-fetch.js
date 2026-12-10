// Single timeout-fetch primitive for all backend callers.
// Aborts on timeoutMs. Returns the raw Response — callers own status handling
// and body parsing.
// A caller-passed signal is forwarded into the internal controller (a caller abort
// aborts the fetch); the listener is removed when the timer fires or the fetch fails,
// so a caller abort during a body read after headers also aborts it.
async function timedFetch(url, { timeoutMs = 4000, fetchImpl = fetch, signal: callerSignal, ...opts } = {}) {
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  const onTimeout = () => {
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    controller.abort();
  };
  const timer = setTimeout(onTimeout, timeoutMs);
  // Timer outlives fetch resolve so it still bounds callers' body reads (res.json()).
  timer.unref();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  try {
    return await fetchImpl(url, { ...opts, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    throw err;
  }
}

module.exports = { timedFetch };
