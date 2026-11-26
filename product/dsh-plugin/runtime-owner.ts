/** Reference-counted runtime ownership; re-read the generation after every wait. */
export function runtimeOwners<T extends {close(): Promise<void>}>() {
  const owners = new Map<string, {runtime:T; refs:number; closing?:Promise<void>}>()
  return async (root:string, create:()=>T) => {
    let entry
    while (true) {
      entry=owners.get(root)
      if (!entry?.closing) break
      const previous=entry
      await previous.closing
      if (owners.get(root)===previous) owners.delete(root)
    }
    if (!entry) { entry={runtime:create(),refs:0};owners.set(root,entry) }
    entry.refs++
    const owned=entry
    let released=false
    return {runtime:owned.runtime,release:async()=>{
      if (released) return
      released=true
      if (--owned.refs===0) {
        owned.closing=owned.runtime.close()
        await owned.closing
        if (owners.get(root)===owned) owners.delete(root)
      }
    }}
  }
}
