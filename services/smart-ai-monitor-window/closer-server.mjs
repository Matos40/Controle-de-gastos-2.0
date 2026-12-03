import {createServer} from 'node:http';
import {gateway} from './controller.mjs';
import {createGatewayLifecycle} from './gateway-lifecycle.mjs';
import {createWindowStore} from './window-store.mjs';

const run = 'https://run.googleapis.com/v2/';
const serviceName = 'raytech-monitor-production-window-closer';
const metadata = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

function makeRuntime(transport = fetch) {
  let credential;
  async function request(url, options = {}) {
    if (!credential || credential.expiresAt <= Date.now()) {
      const response = await transport(metadata,{headers:{'Metadata-Flavor':'Google'},redirect:'error',signal:AbortSignal.timeout(5000)});
      if (!response.ok) throw Error('WORKLOAD_IDENTITY');
      const result = await response.json();
      if (!result.access_token || !Number.isFinite(result.expires_in)) throw Error('WORKLOAD_IDENTITY');
      credential={token:result.access_token,expiresAt:Date.now() + (result.expires_in - 60) * 1000};
    }
    return transport(url,{...options,redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{...options.headers,Authorization:'Bearer ' + credential.token}});
  }
  async function rpc(url, options) {
    const response=await request(url,options);
    if (!response.ok) throw Object.assign(Error('CLOUD_RUN_IAM'),{code:response.status});
    return response.json();
  }
  const iam={
    readService: name => rpc(run + name),
    getIamPolicy: name => rpc(run + name + ':getIamPolicy?options.requestedPolicyVersion=3'),
    setIamPolicy: (name,policy) => rpc(run + name + ':setIamPolicy',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({policy})
    })
  };
  return createGatewayLifecycle({store:createWindowStore(request),iam,publicWindows:process.env.RAYTECH_MONITOR_PUBLIC_WINDOW_CLOSER==='enabled'});
}

// Cloud Run Invoker IAM must admit only the Scheduler identity. This server
// supplies no alternate authentication path and performs no opening operation.
export function createCloserServer(lifecycle) {
  return createServer(async (req,res)=>{
    if (req.method!=='POST'||req.url!=='/internal/close-window') {
      res.writeHead(404).end();
      return;
    }
    try {
      let body='';
      for await (const chunk of req) {
        body+=chunk;
        if (Buffer.byteLength(body)>256) {
          res.writeHead(413).end();
          return;
        }
      }
      let payload;
      try { payload = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
      if (!payload || Object.keys(payload).length!==1 ||
          typeof payload.id!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(payload.id)) {
        res.writeHead(400).end();
        return;
      }
      await lifecycle.close({id:payload.id,scheduled:true});
      res.writeHead(204).end();
    } catch {
      res.writeHead(503).end();
    }
  });
}

if (process.env.RAYTECH_MONITOR_CLOSER === 'enabled') {
  if (process.env.K_SERVICE !== serviceName || !gateway.endsWith('/raytech-monitor-production-gateway')) {
    throw Error('UNEXPECTED_RUNTIME');
  }
  createCloserServer(makeRuntime()).listen(Number(process.env.PORT || 8080),'0.0.0.0');
}
