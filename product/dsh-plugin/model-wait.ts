/** Stop waiting independently of adapter cooperation. Late outcomes are observed but discarded. */
export function modelWait<T>(operation: () => PromiseLike<T> | T, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason)
    signal.addEventListener('abort', aborted, { once: true })
    const cleanup = () => signal.removeEventListener('abort', aborted)
    // Attach both handlers even if abort wins, so a late provider rejection is never unhandled.
    Promise.resolve().then(() => { signal.throwIfAborted(); return operation() }).then(
      value => { cleanup(); if (signal.aborted) reject(signal.reason); else resolve(value) },
      error => { cleanup(); reject(error) },
    )
    if (signal.aborted) { cleanup(); aborted() }
  })
}

/** AsyncIterator.return can itself wait forever behind a non-cooperative next(). */
export async function* modelChunks<T>(source: AsyncIterable<T>, signal: AbortSignal): AsyncIterable<T> {
  const iterator = source[Symbol.asyncIterator]()
  let finished = false
  try {
    while (true) {
      const next = await modelWait(() => iterator.next(), signal)
      if (next.done) { finished = true; return }
      yield next.value
    }
  } finally {
    if (!finished) void Promise.resolve().then(() => iterator.return?.()).catch(() => {})
  }
}
