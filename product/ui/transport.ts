let instanceScope: string | undefined

export function setProductConnection(scope: string) {
  instanceScope = scope
}

/** Only product-owned requests carry the selected instance identity. */
export function productFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  if (instanceScope) headers.set('X-Huohuo-Instance', instanceScope)
  return fetch(input, { ...init, headers })
}
