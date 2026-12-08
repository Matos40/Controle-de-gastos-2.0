const bucket = 'raytech-3d-monitor-prod-read-quota';
const object = 'control/on-demand-window-v1.json';
const metadata = `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}`;
const upload = `https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o`;

export function createWindowStore(request) {
  return {
    async read() {
      const info = await request(metadata);
      if (info.status === 404) return {generation:'0',record:null};
      if (!info.ok) throw Error('WINDOW_METADATA');
      const {generation} = await info.json();
      if (typeof generation !== 'string' || !/^[1-9]\d*$/.test(generation)) {
        throw Error('WINDOW_GENERATION');
      }
      const body = await request(metadata + '?' + new URLSearchParams({alt:'media',generation}));
      if (!body.ok) throw Error('WINDOW_READ');
      const record = await body.json();
      if (!record || typeof record.id !== 'string' || !Number.isSafeInteger(record.deadline) ||
          !Number.isSafeInteger(record.nextOpen) ||
          !['arming','opening','open','closing','closed'].includes(record.state) ||
          record.rearmCount !== undefined && (!Number.isInteger(record.rearmCount) || record.rearmCount < 0 || record.rearmCount > 1) ||
          record.rearmedFrom !== undefined && typeof record.rearmedFrom !== 'string' ||
          record.rearmedAt !== undefined && !Number.isSafeInteger(record.rearmedAt) ||
          record.rearmedBy !== undefined && typeof record.rearmedBy !== 'string') {
        throw Error('WINDOW_RECORD');
      }
      return {generation,record};
    },
    async replace(generation, record) {
      if (typeof generation !== 'string' || !/^\d+$/.test(generation)) throw Error('WINDOW_GENERATION');
      const params = new URLSearchParams({uploadType:'media',name:object,ifGenerationMatch:generation});
      const response = await request(upload + '?' + params,{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(record)
      });
      if (response.status === 412) return false;
      if (!response.ok) throw Error('WINDOW_WRITE');
      return true;
    }
  };
}
