// Optional Windows telemetry for a specific child PID. Never attribute all-system
// usage to this job and never infer zero allocation from missing driver counters.
import { execFile } from 'node:child_process'
import path from 'node:path'

export function gpuSamples(pid) {
  if(process.platform!=='win32' || !Number.isSafeInteger(pid) || pid<=0) return Promise.resolve(null)
  const executable=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const code=[
    '$ErrorActionPreference="Stop"',
    '$n='+pid,
    '$p="pid_"+$n+"_*"',
    '$rows=@()',
    'for($i=0; $i -lt 50; $i++){',
    '  if(-not (Get-Process -Id $n -ErrorAction SilentlyContinue)){break}',
    '  $eng=Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Property Name,UtilizationPercentage',
    '  $mem=Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -Property Name,DedicatedUsage,SharedUsage',
    '  $a=@($eng | Where-Object { $_.Name -like $p })',
    '  $b=@($mem | Where-Object { $_.Name -like $p })',
    '  if(-not (Get-Process -Id $n -ErrorAction SilentlyContinue)){break}',
    '  $rows+=@{available=[bool]($eng -and $mem);engineRows=$a.Count;memoryRows=$b.Count;usage=($a | Measure-Object -Property UtilizationPercentage -Maximum).Maximum;dedicated=($b | Measure-Object -Property DedicatedUsage -Sum).Sum;shared=($b | Measure-Object -Property SharedUsage -Sum).Sum}',
    '  Start-Sleep -Milliseconds 400',
    '}',
    'ConvertTo-Json -InputObject $rows -Compress'
  ].join('\n')
  return new Promise(resolve=>execFile(executable,['-NoProfile','-NonInteractive','-Command',code],
    {windowsHide:true,timeout:90000,maxBuffer:64000},(error,stdout)=>{
      if(error)return resolve({available:false,count:0,reason:'counters-unavailable'})
      try {
        const rows=JSON.parse(stdout.trim())
        const max=k=>Math.max(0,...rows.map(e=>Number(e[k]||0)))
        resolve({count:rows.length,available:rows.some(r=>r.available),
          memoryRows:max('memoryRows'),engineRows:max('engineRows'),
          peakUsage:max('engineRows')?max('usage'):null,
          dedicated:max('memoryRows')?max('dedicated'):null,shared:max('memoryRows')?max('shared'):null})
      } catch {resolve({count:0,available:false,reason:'no-samples'})}
    }))
}
