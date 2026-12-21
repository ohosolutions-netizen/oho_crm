// Warm-instance cache only. Sessions are never cached. Writes invalidate local
// entries, and short TTLs bound staleness across separate Catalyst instances.
export class ReadCache {
  constructor({ttl=3000,maxEntries=64,maxBytes=8*1024*1024,now=Date.now}={}){Object.assign(this,{ttl,maxEntries,maxBytes,now});this.entries=new Map();this.pending=new Map();this.bytes=0;this.generation=0;}
  clear(){this.entries.clear();this.pending.clear();this.bytes=0;this.generation++;}
  async get(key,load){
    const hit=this.entries.get(key);
    if(hit&&hit.expires>this.now()){this.entries.delete(key);this.entries.set(key,hit);return structuredClone(hit.value);}
    if(hit){this.bytes-=hit.bytes;this.entries.delete(key);}
    if(this.pending.has(key))return structuredClone(await this.pending.get(key));
    const generation=this.generation;
    const promise=Promise.resolve().then(load).then(value=>{
      const bytes=Buffer.byteLength(JSON.stringify(value));
      if(generation===this.generation&&bytes<=this.maxBytes){
        while(this.entries.size>=this.maxEntries||this.bytes+bytes>this.maxBytes){const first=this.entries.keys().next().value;const old=this.entries.get(first);this.bytes-=old.bytes;this.entries.delete(first);}
        this.entries.set(key,{value:structuredClone(value),bytes,expires:this.now()+this.ttl});this.bytes+=bytes;
      }
      return value;
    }).finally(()=>{if(this.pending.get(key)===promise)this.pending.delete(key);});
    this.pending.set(key,promise);return structuredClone(await promise);
  }
}
export const pageReads=new ReadCache();
export const invalidateReads=()=>pageReads.clear();
