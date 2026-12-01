import {trialService,trialWindow} from './trial-quota.mjs';

const region='projects/raytech-3d/locations/us-central1';
const resource=region+'/services/'+trialService;
const role='projects/raytech-3d/roles/raytechMonitorTrialDelete';
const janitor='raytech-mon-prod-trial-stop@raytech-3d.iam.gserviceaccount.com';
const uid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function shutdownPlan({window,service,expectedUid,now=Date.now()}) {
  window=trialWindow(window.id,window.startsAt,window.expiresAt);
  // Cron has minute precision. The application closes admissions at window.end.
  const deadline=new Date(Math.ceil(window.end/60_000)*60_000);
  if(window.end<=now||window.end-now>20*60*1000||
    service?.name!==resource||service?.uid!==expectedUid||!uid.test(expectedUid??'')||
    service?.labels?.['raytech-monitor-trial']!==window.id||typeof service?.etag!=='string'||!service.etag)
    throw Error('INVALID_TRIAL_SHUTDOWN_TARGET');

  const uri='https://run.googleapis.com/v2/'+resource+'?'+new URLSearchParams({etag:service.etag});
  const closeTime=new Date(window.end+2*60*1000).toISOString();

  return Object.freeze({
    target:{name:resource,uid:expectedUid,etag:service.etag},
    appCutoffUtc:window.expiresAt,
    firstDeleteUtc:deadline.toISOString(),
    rolePermissions:['run.services.delete'],
    policyResource:resource,
    binding:{role,members:['serviceAccount:'+janitor],condition:{
      title:'MonitorProductionTrialDeletion',
      // Resource scope comes from this service's policy, not a CEL resource attribute.
      expression:'request.time < timestamp("'+closeTime+'")',
    }},
    job:{
      name:region+'/jobs/monitor-prod-'+window.id,
      schedule:[deadline.getUTCMinutes(),deadline.getUTCHours(),deadline.getUTCDate(),deadline.getUTCMonth()+1,'*'].join(' '),
      timeZone:'Etc/UTC',attemptDeadline:'30s',retryConfig:{retryCount:2,maxRetryDuration:'60s',minBackoffDuration:'5s'},
      httpTarget:{uri,httpMethod:'DELETE',oauthToken:{serviceAccountEmail:janitor,scope:'https://www.googleapis.com/auth/cloud-platform'}},
    },
    immediateStop:{uri,method:'DELETE'},
  });
}
