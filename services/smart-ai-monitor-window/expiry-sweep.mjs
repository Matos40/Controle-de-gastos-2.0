import {gateway} from './controller.mjs';

export const sweepJob = 'projects/raytech-3d/locations/us-central1/jobs/raytech-monitor-window-expiry';
export const sweepPath = '/internal/sweep-expired';
export const sweepCaller = 'raytech-mon-prod-trial-stop@raytech-3d.iam.gserviceaccount.com';

export function isExpiryJobReady(job, closerOrigin) {
  const target=job?.httpTarget;
  return job?.name===sweepJob && job.state==='ENABLED' && job.schedule==='* * * * *' &&
    job.timeZone==='Etc/UTC' && target?.uri===closerOrigin+sweepPath &&
    target.httpMethod==='POST' && !target.body &&
    target.oidcToken?.serviceAccountEmail===sweepCaller && target.oidcToken.audience===closerOrigin;
}

export function createExpirySweep({store, close, now=Date.now}) {
  return async headers=>{
    const time=headers['x-cloudscheduler-scheduletime'];
    const scheduled = typeof time==='string' ? Date.parse(time) : NaN;
    if(headers['x-cloudscheduler-jobname']!==sweepJob.split('/').at(-1) || !Number.isFinite(scheduled) || scheduled>now()){
      throw Error('UNVERIFIED_SWEEP');
    }
    const {record}=await store.read();
    if(!record||record.state==='closed')return 'idle';
    if(record.resource!==gateway||!Number.isSafeInteger(record.deadline)||!record.id){
      throw Error('INVALID_SWEEP_RESERVATION');
    }
    if(record.deadline>scheduled||record.deadline>now())return 'not_due';
    await close({id:record.id,scheduled:true});
    return 'processed_due';
  };
}

export function createRecurringClosureCheck({getJob,closerOrigin,now=Date.now}) {
  return async plan=>{
    if(plan.job!==sweepJob)return false;
    const job=await getJob(sweepJob);
    if(!isExpiryJobReady(job,closerOrigin)||!job.status||(job.status.code??0)!==0)return false;
    const clock=now(), last=Date.parse(job.lastAttemptTime), next=Date.parse(job.scheduleTime);
    return last<=clock && clock-last<=120_000 && next>=clock && next-clock<=90_000;
  };
}
